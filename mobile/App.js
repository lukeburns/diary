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
    if (msg.event) return // flushed etc.: nothing to do on this side yet
    const rpc = rpcRef.current
    try {
      const result = msg.method === 'pair'
        ? await pairWith(msg.params.text)
        : await rpc.call(msg.method, msg.params)
      post({ id: msg.id, result: result === undefined ? null : result })
    } catch (err) {
      post({ id: msg.id, error: (err && err.message) || String(err) })
    }
  }

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const root = Paths.document.uri.replace(/^file:\/\//, '').replace(/\/$/, '') + '/diary'
        const { ipc } = await core.start()
        const rpc = createRpc(
          { write: (s) => ipc.write(b4a.from(s)), on: (ev, cb) => ipc.on(ev, cb) },
          { onEvent: (event, data) => post({ event, data }) }
        )
        rpcRef.current = rpc
        const hello = await rpc.call('hello')
        const device = await loadOrCreate('diary.device', async () => ({ id: hex(Crypto.getRandomBytes(32)), label: 'phone' }))
        // The diary key comes from the worker's randomness, not the JS side's development fallback.
        const key = await loadOrCreate('diary.key', () => rpc.call('randomKey'))
        ctx.current = { root, device }
        await rpc.call('open', { root, device, key })
        if (!cancelled) setStatus(`ready (${hello.runtime})`)
      } catch (err) {
        if (!cancelled) setStatus('failed: ' + ((err && err.message) || String(err)))
      }
    })()

    // Leaving the app finishes the open entry, as quitting does on the desktop.
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'background' || state === 'inactive') post({ event: 'finish' })
    })

    // diary://pair?invite=<text> joins another diary (and lets a test drive pairing).
    const onUrl = ({ url }) => {
      const m = /invite=([^&]+)/.exec(url || '')
      if (m && rpcRef.current) pairWith(decodeURIComponent(m[1])).catch((err) => setStatus('pair failed: ' + err.message))
    }
    const linkSub = Linking.addEventListener('url', onUrl)
    Linking.getInitialURL().then((url) => { if (url) onUrl({ url }) }).catch(() => {})

    return () => { cancelled = true; sub.remove(); linkSub.remove() }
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
