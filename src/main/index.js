import { app, BrowserWindow, ipcMain, Menu } from 'electron'
import { writeFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createStore } from './files.js'
import { getDeviceId } from './device.js'

const here = dirname(fileURLToPath(import.meta.url))

if (process.env.DIARY_USER_DATA) app.setPath('userData', process.env.DIARY_USER_DATA)

const IDLE_BEFORE_ROLLOVER_FINISH_MS = 60 * 60 * 1000
const FLUSH_WAIT_MS = 400

let store
let device
let win
let open = null // { id, startedMs } while an entry is being written
let lastEventAt = 0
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

async function finishOpen () {
  if (!open) return
  const { id, startedMs } = open
  open = null
  await store.finishEntry(id, Date.now() - startedMs)
  return id
}

/** Ask the renderer to send any batched events, then wait briefly for its reply. */
function flushRenderer () {
  if (!win || win.isDestroyed()) return Promise.resolve()
  return new Promise((resolve) => {
    const done = () => { ipcMain.removeListener('diary:flushed', done); resolve() }
    ipcMain.once('diary:flushed', done)
    win.webContents.send('diary:flush')
    setTimeout(done, FLUSH_WAIT_MS)
  })
}

function registerIpc () {
  ipcMain.handle('diary:list', () => store.listEntries())
  ipcMain.handle('diary:read', (_e, id) => store.readEntry(id))
  ipcMain.handle('diary:create', async (_e, opts = {}) => {
    const started = Number.isFinite(opts.startedMs) ? new Date(opts.startedMs) : new Date()
    const entry = await store.createEntry({ device: device.id, started })
    open = { id: entry.id, startedMs: Date.parse(entry.started) }
    lastEventAt = Date.now()
    return entry
  })
  ipcMain.handle('diary:append', async (_e, id, events) => {
    await store.appendEvents(id, events)
    lastEventAt = Date.now()
  })
  ipcMain.handle('diary:finish', async (_e, id, t) => {
    if (open && open.id === id) open = null
    await store.finishEntry(id, t)
  })
  ipcMain.handle('diary:device', () => device)
  ipcMain.handle('diary:dev', () => ({
    openPast: !!process.env.DIARY_OPEN_PAST,
    replay: !!process.env.DIARY_REPLAY
  }))
}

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
    webPreferences: {
      preload: join(here, '..', 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  })
  win.on('page-title-updated', (e) => e.preventDefault())
  win.loadFile(join(here, '..', 'renderer', 'index.html'))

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

// A new calendar day plus an hour of silence finishes the open entry (spec §6.6).
function watchRollover () {
  setInterval(async () => {
    if (!open) return
    if (localDateKey(Date.now()) === localDateKey(open.startedMs)) return
    if (Date.now() - lastEventAt < IDLE_BEFORE_ROLLOVER_FINISH_MS) return
    await flushRenderer()
    const id = await finishOpen()
    if (win && !win.isDestroyed()) win.webContents.send('diary:finished', id)
  }, 60 * 1000)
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

app.whenReady().then(async () => {
  installMenu()
  const userData = app.getPath('userData')
  device = await getDeviceId(userData)
  store = createStore(userData)
  await store.sealUnsealed()
  registerIpc()
  createWindow()
  watchRollover()
})

// Electron does not signal background work on exit, so finish the open entry
// before letting quit proceed. Always app.quit(), never app.exit().
app.on('before-quit', (e) => {
  if (quitting) return
  quitting = true
  if (!open && !win) return
  e.preventDefault()
  flushRenderer()
    .then(finishOpen)
    .catch(() => {})
    .finally(() => app.quit())
})

app.on('window-all-closed', () => app.quit())
