/**
 * The diary on a phone: the same page as the desktop, in a WebView, talking to
 * the same core, in a Bare worker. This file is the bridge between them and
 * the keeper of the two secrets the core needs: who this device is and the
 * diary key.
 */
import { useEffect, useRef, useState } from 'react'
import { AppState, Linking, SafeAreaView, StatusBar, StyleSheet, Text, View } from 'react-native'
import { WebView } from 'react-native-webview'
import * as SecureStore from 'expo-secure-store'
import * as Crypto from 'expo-crypto'
import { Paths } from 'expo-file-system'
import b4a from 'b4a'
import core from 'expo-bare-kit/workers/core'
import { createRpc } from '../src/core/rpc.js'
import html from './web/index.html.js'

const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')

async function loadOrCreate (key, make) {
  const have = await SecureStore.getItemAsync(key)
  if (have) return JSON.parse(have)
  const made = await make()
  await SecureStore.setItemAsync(key, JSON.stringify(made))
  return made
}

export default function App () {
  const web = useRef(null)
  const rpcRef = useRef(null)
  const ctx = useRef({ root: null, device: null })
  const [status, setStatus] = useState('starting')

  const post = (obj) => { if (web.current) web.current.postMessage(JSON.stringify(obj)) }

  async function pairWith (text) {
    const rpc = rpcRef.current
    const { root, device } = ctx.current
    await rpc.call('close')
    await rpc.call('reset', { root })
    const r = await rpc.call('pair', { text, root, device })
    await SecureStore.setItemAsync('diary.key', JSON.stringify(r.diaryKey))
    await rpc.call('open', { root, device, key: r.diaryKey })
    await rpc.call('addPeer', { indexKey: r.inviterIndexKey })
    post({ event: 'changed' })
    return { ok: true }
  }

  async function handlePageMessage (raw) {
    let msg
    try { msg = JSON.parse(raw) } catch { return }
    if (msg.event === 'log') { console.log('diary: page ' + JSON.stringify(msg.data)); return }
    if (msg.event) return // flushed etc.: nothing to do on this side yet
    const rpc = rpcRef.current
    try {
      const result = msg.method === 'pair'
        ? await pairWith(msg.params.text)
        : await rpc.call(msg.method, msg.params)
      post({ id: msg.id, result: result === undefined ? null : result })
    } catch (err) {
      if (__DEV__) console.log('diary: ' + msg.method + ' failed: ' + ((err && err.message) || String(err)))
      post({ id: msg.id, error: (err && err.message) || String(err) })
    }
  }

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const root = Paths.document.uri.replace(/^file:\/\//, '').replace(/\/$/, '') + '/diary'
        // One worker per app session: a fast refresh re-runs this effect, and a second
        // worker would find the store locked by the first.
        if (!globalThis.__diaryWorker) {
          console.log('diary: starting worker')
          const { ipc } = await core.start()
          console.log('diary: worker started')
          globalThis.__diaryWorker = { ipc, listeners: new Set() }
          ipc.on('data', (d) => { for (const cb of globalThis.__diaryWorker.listeners) cb(b4a.toString(d)) })
        }
        const worker = globalThis.__diaryWorker
        worker.listeners.clear()
        // The IPC carries bytes; the RPC framing wants text in both directions.
        const rpc = createRpc(
          {
            write: (s) => worker.ipc.write(typeof s === 'string' ? b4a.from(s) : s),
            on: (ev, cb) => { if (ev === 'data') worker.listeners.add(cb) }
          },
          { onEvent: (event, data) => post({ event, data }) }
        )
        rpcRef.current = rpc
        const hello = await Promise.race([
          rpc.call('hello'),
          new Promise((_, reject) => setTimeout(() => reject(new Error('the worker did not answer hello within 10s')), 10000))
        ])
        console.log('diary: hello', JSON.stringify(hello))
        const device = await loadOrCreate('diary.device', async () => ({ id: hex(Crypto.getRandomBytes(32)), label: 'phone' }))
        // The diary key comes from the worker's randomness, not the JS side's development fallback.
        const key = await loadOrCreate('diary.key', () => rpc.call('randomKey'))
        ctx.current = { root, device }
        const opened = await rpc.call('open', { root, device, key })
        console.log('diary: opened', JSON.stringify(opened))
        if (!cancelled) setStatus(`ready (${hello.runtime})`)
      } catch (err) {
        if (!cancelled) setStatus('failed: ' + ((err && err.message) || String(err)))
      }
    })()

    // Leaving the app is not finishing. What is written so far goes to disk now,
    // and the sitting goes on when the writer comes back; the core ends it on its
    // own only when the day has turned and an hour has passed in silence.
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'background' || state === 'inactive') post({ event: 'flush' })
    })

    // diary://pair?invite=<text> joins another diary (and lets a test drive pairing).
    // diary://dev?open=drawer toggles the drawer, for tests that cannot tap.
    const onUrl = ({ url }) => {
      const m = /invite=([^&]+)/.exec(url || '')
      if (m && rpcRef.current) {
        console.log('diary: pairing from link')
        pairWith(decodeURIComponent(m[1]))
          .then(() => console.log('diary: paired'))
          .catch((err) => { console.log('diary: pair failed ' + err.message); setStatus('pair failed: ' + err.message) })
      }
      if (/open=drawer/.test(url || '') && web.current) {
        web.current.injectJavaScript("window.dispatchEvent(new KeyboardEvent('keydown', { key: '\\\\', metaKey: true, bubbles: true })); true;")
      }
    }
    const linkSub = Linking.addEventListener('url', onUrl)
    Linking.getInitialURL().then((url) => { if (url) onUrl({ url }) }).catch(() => {})

    // Development only, simulator only: a command channel for tests that cannot
    // tap the screen. The Mac may serve command.json on its loopback port 8790:
    //   {"id": 1, "pair": "<invite>"}  or  {"id": 2, "js": "<run inside the page>"}
    // Each id runs once. Nothing here exists in a release build.
    let devTimer = null
    if (__DEV__) {
      const devUrl = 'http://localhost:8790/command.json'
      console.log('diary: dev channel ' + devUrl)
      // Remembered across fast refreshes, so a reload does not run the last command again.
      const poll = async () => {
        try {
          const res = await fetch(devUrl, { cache: 'no-store' })
          if (res.ok) {
            const cmd = await res.json()
            if (!globalThis.__diaryDevSeen) { globalThis.__diaryDevSeen = true; console.log('diary: dev channel answering, id ' + (cmd && cmd.id) + ', page ' + (web.current ? 'mounted' : 'not mounted')) }
            if (cmd && cmd.id !== undefined && cmd.id !== globalThis.__diaryDevLastId) {
              globalThis.__diaryDevLastId = cmd.id
              if (cmd.pair && rpcRef.current) {
                console.log('diary: dev pair')
                pairWith(cmd.pair)
                  .then(() => console.log('diary: paired'))
                  .catch((err) => console.log('diary: pair failed ' + err.message))
              }
              if (cmd.js && web.current) { console.log('diary: dev js'); web.current.injectJavaScript(cmd.js + '; true;') }
            }
          }
        } catch {}
        if (!cancelled) devTimer = setTimeout(poll, 1500)
      }
      devTimer = setTimeout(poll, 1500)
    }

    return () => {
      cancelled = true
      if (devTimer) clearTimeout(devTimer)
      sub.remove()
      linkSub.remove()
      // Release the store so the next start (a reload) can open it.
      if (rpcRef.current) rpcRef.current.call('close').catch(() => {})
    }
  }, [])

  const ready = status.startsWith('ready')
  return (
    <SafeAreaView style={styles.root}>
      <StatusBar barStyle="dark-content" />
      {ready
        ? (
          <WebView
            ref={web}
            style={styles.web}
            originWhitelist={['*']}
            source={{ html, baseUrl: 'https://diary.local/' }}
            onMessage={(e) => handlePageMessage(e.nativeEvent.data)}
            // iOS may end the page's process while the app is in the background; the page
            // comes back blank, loads again, and takes the open entry up from disk.
            onContentProcessDidTerminate={() => { console.log('diary: page process ended; reloading'); if (web.current) web.current.reload() }}
            javaScriptEnabled
            keyboardDisplayRequiresUserAction={false}
            hideKeyboardAccessoryView
            scrollEnabled={false}
            bounces={false}
            allowsBackForwardNavigationGestures={false}
          />
          )
        : (
          <View style={styles.center}><Text style={styles.status}>{status}</Text></View>
          )}
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#fcfcfb' },
  web: { flex: 1, backgroundColor: '#fcfcfb' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  status: { color: '#8a8a88', fontSize: 13 }
})
