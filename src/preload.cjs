// The only bridge between the page and the machine. Sandboxed, so CommonJS.
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('diary', {
  listEntries: () => ipcRenderer.invoke('diary:list'),
  readEntry: (id) => ipcRenderer.invoke('diary:read', id),
  createEntry: (opts) => ipcRenderer.invoke('diary:create', opts),
  appendEvents: (id, events) => ipcRenderer.invoke('diary:append', id, events),
  finishEntry: (id, t) => ipcRenderer.invoke('diary:finish', id, t),
  device: () => ipcRenderer.invoke('diary:device'),
  peers: () => ipcRenderer.invoke('diary:peers'),
  invite: () => ipcRenderer.invoke('diary:invite'),
  pair: (text) => ipcRenderer.invoke('diary:pair', text),
  devFlags: () => ipcRenderer.invoke('diary:dev'),
  onFlushRequest: (cb) => { ipcRenderer.on('diary:flush', () => cb()) },
  flushed: () => ipcRenderer.send('diary:flushed'),
  onFinishRequest: (cb) => { ipcRenderer.on('diary:finish-request', () => cb()) },
  onChanged: (cb) => { ipcRenderer.on('diary:changed', () => cb()) }
})
