import { app, BrowserWindow, ipcMain, Menu, safeStorage } from 'electron'
import { writeFile, readFile, rm } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import Hyperswarm from 'hyperswarm'
import { createStore } from './files.js'
import { getDeviceId } from './device.js'
import { createHyper, peekKeys } from '../core/hyper.js'
import { createSync } from '../core/sync.js'
import { createInviter, acceptInvite } from '../core/pairing.js'
import { loadOrCreateKey, saveKey } from './key.js'
import { encodeHeader, encodeEvent, encodeEnd, parseEntry } from '../trace/record.js'

const here = dirname(fileURLToPath(import.meta.url))

if (process.env.DIARY_USER_DATA) app.setPath('userData', process.env.DIARY_USER_DATA)

const IDLE_BEFORE_ROLLOVER_FINISH_MS = 60 * 60 * 1000
const RENDERER_FINISH_WAIT_MS = 1500
// A local test network for two instances on one machine: JSON [{host, port}].
const BOOTSTRAP = process.env.DIARY_BOOTSTRAP ? JSON.parse(process.env.DIARY_BOOTSTRAP) : undefined

let store
let device
let win
let key = null                // the diary key
let hyper = null              // the Holepunch layer, or null if it failed to open
let sync = null               // swarm replication, or null
let inviter = null
let settling = Promise.resolve() // the reconcile a list must wait for
let open = null // { id, startedMs } while an entry is being written
let lastEventAt = 0
let closing = false
let quitting = false

function todayTitle (date = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
      .formatToParts(date).filter((p) => p.type !== 'literal').map((p) => [p.type, p.value])
  )
  return `${parts.weekday} ${parts.day} ${parts.month} ${parts.year}`
}

function localDateKey (ms) {
  return new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms))
}

/** Open the encrypted store and start syncing; if anything fails, the diary runs from files alone. */
async function openHyper (userData, swarm) {
  try {
    key = await loadOrCreateKey(userData, safeStorage)
    const h = createHyper(join(userData, 'store'), { key, device })
    await h.ready()
    hyper = h
    sync = createSync({ hyper, key, bootstrap: BOOTSTRAP, swarm })
    await sync.start()
    inviter = createInviter({ swarm: sync.swarm, hyper, key })
    hyper.onChange(() => { if (win && !win.isDestroyed()) win.webContents.send('diary:changed') })
  } catch (err) {
    console.error('store unavailable, listing from files:', err)
    hyper = null
    sync = null
    inviter = null
  }
}

async function closeHyper () {
  if (inviter) await inviter.close().catch(() => {})
  if (sync) await sync.stop().catch((err) => console.error('sync stop failed:', err))
  if (hyper) await hyper.close().catch((err) => console.error('store close failed:', err))
  inviter = null
  sync = null
  hyper = null
}

function reconcile () {
  if (!hyper) return Promise.resolve()
  settling = hyper.reconcile(store).catch((err) => console.error('reconcile failed:', err))
  return settling
}

/** Every device's entries, each row carrying its device's label. */
async function listEntries () {
  await settling
  if (!hyper) return store.listEntries()
  const t0 = Date.now()
  const labels = new Map([[device.id, device.label]])
  for (const p of await hyper.peers()) if (p.id) labels.set(p.id, p.label || 'another device')
  const rows = await hyper.listAll()
  if (process.env.DIARY_DEBUG) console.log(`list: ${rows.length} rows (${rows.filter((r) => r.remote).length} remote) in ${Date.now() - t0}ms`)
  return rows.map((r) => ({ ...r, label: labels.get(r.device) || 'another device' }))
}

/** An entry's parsed record: from its file here, or from a journal if it lives on another device. */
async function readEntry (id) {
  try {
    return await store.readEntry(id)
  } catch (err) {
    if (!hyper) throw err
    const text = await hyper.readText(id)
    if (text === null) throw err
    return parseEntry(text)
  }
}

/**
 * Join another device's diary with its invite. This device's store is recreated
 * under the shared key; its entry files stay and are re-indexed.
 */
function pairWith (text) {
  const run = pairNow(text)
  settling = run.catch(() => {})
  return run
}

async function pairNow (text) {
  const userData = app.getPath('userData')
  await closeHyper()
  await rm(join(userData, 'store'), { recursive: true, force: true })
  const keys = await peekKeys(join(userData, 'store'), device)
  const swarm = new Hyperswarm(BOOTSTRAP ? { bootstrap: BOOTSTRAP } : {})
  try {
    const result = await acceptInvite({ swarm, text: text.trim(), device, indexKey: keys.indexKey, journalKey: keys.journalKey })
    await saveKey(userData, safeStorage, result.diaryKey)
    await openHyper(userData, swarm)
    if (!hyper) throw new Error('store failed to open after pairing')
    await hyper.addPeer({ indexKey: result.inviterIndexKey })
    await reconcile()
    return { ok: true }
  } catch (err) {
    await swarm.destroy().catch(() => {})
    // Fall back to a diary of our own again.
    if (!hyper) await openHyper(userData)
    await reconcile()
    throw err
  }
}

/**
 * Finish the open entry. The renderer owns the recorder, so ask it first: it
 * stops sampling, writes what it still holds, and calls diary:finish. If it is
 * gone or slow, seal here with what reached the disk.
 */
function finishOpen () {
  if (!open) return Promise.resolve()
  const rendererAlive = win && !win.isDestroyed() && !win.webContents.isDestroyed()
  const asked = rendererAlive
    ? new Promise((resolve) => {
      const check = setInterval(() => { if (!open) { clearInterval(check); resolve() } }, 25)
      setTimeout(() => { clearInterval(check); resolve() }, RENDERER_FINISH_WAIT_MS)
      win.webContents.send('diary:finish-request')
    })
    : Promise.resolve()
  return asked.then(async () => {
    if (!open) return
    const { id, startedMs } = open
    open = null
    await store.finishEntry(id, Date.now() - startedMs)
    await reconcile()
  })
}

function registerIpc () {
  ipcMain.handle('diary:list', () => listEntries())
  ipcMain.handle('diary:read', (_e, id) => readEntry(id))
  ipcMain.handle('diary:create', async (_e, opts = {}) => {
    const started = Number.isFinite(opts.startedMs) ? new Date(opts.startedMs) : new Date()
    const entry = await store.createEntry({ device: device.id, started })
    open = { id: entry.id, startedMs: Date.parse(entry.started) }
    lastEventAt = Date.now()
    // Mirror the new entry into the journal; the file is canonical, so a failure here only costs liveness.
    if (hyper) hyper.begin(entry, encodeHeader({ id: entry.id, device: device.id, started: entry.started, tz: entry.tz }) + '\n', store.root).catch((err) => console.error('journal begin failed:', err))
    return entry
  })
  ipcMain.handle('diary:append', async (_e, id, events) => {
    await store.appendEvents(id, events)
    lastEventAt = Date.now()
    if (hyper && events.length) hyper.appendBatch(id, events.map(encodeEvent).join('\n') + '\n').catch((err) => console.error('journal append failed:', err))
  })
  ipcMain.handle('diary:finish', async (_e, id, t) => {
    if (open && open.id === id) open = null
    await store.finishEntry(id, t)
    if (hyper) await hyper.end(id, encodeEnd(t) + '\n', store).catch((err) => console.error('journal end failed:', err))
    await reconcile()
  })
  ipcMain.handle('diary:device', () => device)
  ipcMain.handle('diary:peers', async () => (hyper ? hyper.peers() : []))
  ipcMain.handle('diary:invite', async () => {
    if (!inviter) throw new Error('the store is not open')
    const { text } = await inviter.invite()
    return text
  })
  ipcMain.handle('diary:pair', (_e, text) => pairWith(text))
  ipcMain.handle('diary:dev', () => ({
    openPast: !!process.env.DIARY_OPEN_PAST,
    replay: !!process.env.DIARY_REPLAY
  }))
}

// Dev runs (screenshots, pairing checks) must never take the keyboard from a person writing in their own diary.
const DEV_RUN = !!(process.env.DIARY_SCREENSHOT || process.env.DIARY_TYPE_AND_CLOSE || process.env.DIARY_INVITE_OUT || process.env.DIARY_PAIR_WITH)

function createWindow () {
  win = new BrowserWindow({
    width: 1100,
    height: 720,
    minWidth: 640,
    minHeight: 400,
    title: todayTitle(),
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 14, y: 12 },
    backgroundColor: '#fcfcfb',
    // Dev runs render offscreen: painted continuously, never shown, never focused.
    show: !DEV_RUN,
    webPreferences: {
      preload: join(here, '..', 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      offscreen: DEV_RUN,
      backgroundThrottling: !DEV_RUN
    }
  })
  if (DEV_RUN) win.webContents.setFrameRate(30)
  win.on('page-title-updated', (e) => e.preventDefault())
  if (process.env.DIARY_DEBUG) {
    const t0 = Date.now()
    win.webContents.on('console-message', (_e, level, message) => console.log(`renderer +${Date.now() - t0}ms [${level}] ${message}`))
  }
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())

  // The red button: finish the open entry with the renderer still alive, then close.
  win.on('close', (e) => {
    if (closing || !open) return
    e.preventDefault()
    closing = true
    finishOpen().catch(() => {}).finally(() => { if (win && !win.isDestroyed()) win.destroy() })
  })
  win.on('closed', () => { win = null })

  win.loadFile(join(here, '..', 'renderer', 'index.html'))

  // Dev hook: type a few words into the page, then press the red button before the
  // one-second flush would have run. The file must still hold the words and an end line.
  if (process.env.DIARY_TYPE_AND_CLOSE) {
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        const typed = await win.webContents.executeJavaScript(`(async () => {
          const until = Date.now() + 5000
          let ta = null
          while (!ta && Date.now() < until) {
            ta = document.querySelector('.writing-host textarea')
            if (!ta) await new Promise((r) => setTimeout(r, 25))
          }
          if (!ta) return 'no textarea on the page'
          ta.focus()
          ta.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, inputType: 'insertText', data: 'h' }))
          ta.value = ${JSON.stringify(process.env.DIARY_TYPE_AND_CLOSE)}
          ta.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }))
          return 'typed'
        })()`)
        const until = Date.now() + 5000
        while (!open && Date.now() < until) await new Promise((r) => setTimeout(r, 25))
        console.log('TYPE_AND_CLOSE ' + typed + (open ? ', entry open' : ', no entry opened within 5s'))
        setTimeout(() => win.close(), 150)
      }, 1200)
    })
  }

  if (process.env.DIARY_SCREENSHOT) {
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        try {
          const image = await win.webContents.capturePage()
          await writeFile(process.env.DIARY_SCREENSHOT, image.toPNG())
        } finally {
          app.quit()
        }
      }, Number(process.env.DIARY_SCREENSHOT_DELAY || 1500))
    })
  }
}

// No "Close Window" item, so ⌘W reaches the page and closes a tab instead.
function installMenu () {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: app.name, submenu: [{ role: 'about' }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }] },
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    { label: 'View', submenu: [{ role: 'toggleDevTools' }] },
    { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'zoom' }] }
  ]))
}

// A new calendar day plus an hour of silence finishes the open entry (spec §6.6).
function watchRollover () {
  setInterval(() => {
    if (!open) return
    if (localDateKey(Date.now()) === localDateKey(open.startedMs)) return
    if (Date.now() - lastEventAt < IDLE_BEFORE_ROLLOVER_FINISH_MS) return
    finishOpen().catch(console.error)
    if (win && !win.isDestroyed()) win.setTitle(todayTitle())
  }, 60 * 1000)
}

/** Dev hooks for two instances on one machine: write an invite out, or pair with one read in. */
async function devPairingHooks () {
  if (process.env.DIARY_INVITE_OUT && inviter) {
    const { text } = await inviter.invite()
    await writeFile(process.env.DIARY_INVITE_OUT, text)
    console.log('INVITE_WRITTEN')
  }
  if (process.env.DIARY_PAIR_WITH) {
    const text = await readFile(process.env.DIARY_PAIR_WITH, 'utf8')
    try {
      await pairWith(text)
      console.log('PAIRED')
    } catch (err) {
      console.log('PAIR_FAILED ' + (err && err.message))
    }
  }
}

app.whenReady().then(async () => {
  // Dev hook: prove the hypercore stack loads and round-trips inside Electron's main process.
  if (process.env.DIARY_HYPER_SPIKE) {
    try {
      const { spike } = await import('../../tools/hyper-spike.mjs')
      console.log('HYPER_SPIKE ' + JSON.stringify(await spike()))
    } catch (err) {
      console.log('HYPER_SPIKE_FAILED ' + (err && err.stack ? err.stack : err))
    }
    app.quit()
    return
  }
  installMenu()
  const userData = app.getPath('userData')
  device = await getDeviceId(userData)
  store = createStore(userData)
  registerIpc()
  createWindow()
  watchRollover()
  // Housekeeping runs behind the window, never in front of it: seal crashed files,
  // open the store, bring the index up to date. Lists wait for it; the page does not.
  settling = (async () => {
    const t0 = Date.now()
    await store.sealUnsealed().catch((err) => console.error('sealUnsealed failed:', err))
    const t1 = Date.now()
    await openHyper(userData)
    const t2 = Date.now()
    await reconcile()
    console.log(`housekeeping: seal ${t1 - t0}ms, store ${t2 - t1}ms, reconcile ${Date.now() - t2}ms`)
    await devPairingHooks()
  })()
})

// Finish the open entry, close the store, then let quit proceed. Always app.quit(), never app.exit().
app.on('before-quit', (e) => {
  if (quitting) return
  quitting = true
  e.preventDefault()
  finishOpen()
    .catch(() => {})
    .then(() => closeHyper())
    .finally(() => app.quit())
})

app.on('window-all-closed', () => app.quit())
