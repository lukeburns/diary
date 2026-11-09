/**
 * `window.diary` for the renderer inside a React Native WebView.
 *
 * The desktop preload exposes these methods over Electron IPC. Here each call
 * is posted to the native side as JSON; the native side forwards it to the
 * worklet's RPC and posts the reply back. Events from the worklet (changed,
 * finish-request, flush) arrive the same way.
 */
(function () {
  let nextId = 1
  const pending = new Map()
  const listeners = { flush: [], finish: [], changed: [] }

  function post (obj) {
    window.ReactNativeWebView.postMessage(JSON.stringify(obj))
  }

  function call (method, params) {
    const id = nextId++
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject })
      post({ id, method, params })
    })
  }

  function receive (raw) {
    let msg
    try { msg = JSON.parse(raw) } catch { return }
    if (msg.event) {
      for (const cb of listeners[msg.event] || []) { try { cb(msg.data) } catch (e) { console.error(e) } }
      return
    }
    const p = pending.get(msg.id)
    if (!p) return
    pending.delete(msg.id)
    if (msg.error !== undefined) p.reject(new Error(msg.error))
    else p.resolve(msg.result)
  }
  // iOS delivers to window, Android to document.
  window.addEventListener('message', (e) => receive(e.data))
  document.addEventListener('message', (e) => receive(e.data))

  // A finger has no ⌘. Two small controls stand in for the keys the page listens to.
  const press = (key, extra = {}) => window.dispatchEvent(new KeyboardEvent('keydown', { key, metaKey: true, bubbles: true, cancelable: true, ...extra }))
  document.addEventListener('DOMContentLoaded', () => {
    const entries = document.createElement('button')
    entries.id = 'm-entries'
    entries.className = 'm-btn'
    entries.type = 'button'
    entries.textContent = 'entries'
    entries.addEventListener('click', () => press('\\'))
    const finish = document.createElement('button')
    finish.id = 'm-finish'
    finish.className = 'm-btn'
    finish.type = 'button'
    finish.textContent = 'finish'
    finish.addEventListener('click', () => press('Enter'))
    document.body.append(entries, finish)
    // Opening an entry from the drawer closes the drawer on a phone; so does a tap on a tab.
    document.addEventListener('click', (e) => {
      const drawer = document.getElementById('drawer')
      if (!drawer || drawer.hidden) return
      if (e.target.closest('#drawer .row') || e.target.closest('#tabs .tab')) setTimeout(() => press('\\'), 0)
    }, true)
    // While the drawer is up nothing is being written: drop the keyboard and the
    // caret, which iOS otherwise paints above the drawer.
    const drawer = document.getElementById('drawer')
    if (drawer) {
      new MutationObserver(() => {
        if (!drawer.hidden && document.activeElement && document.activeElement.blur) document.activeElement.blur()
      }).observe(drawer, { attributes: true, attributeFilter: ['hidden'] })
    }
    // Leaving replay: a tap on the date line while replaying.
    document.addEventListener('click', (e) => {
      if (e.target.closest('.replaying .dateline')) window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
  })

  window.diary = {
    listEntries: () => call('list'),
    readEntry: (id) => call('read', { id }),
    createEntry: (opts) => call('create', opts || {}),
    appendEvents: (id, events) => call('append', { id, events }),
    finishEntry: (id, t) => call('finish', { id, t }),
    device: () => call('device'),
    peers: () => call('peers'),
    invite: () => call('invite'),
    pair: (text) => call('pair', { text }),
    devFlags: () => Promise.resolve({ openPast: false, replay: false }),
    onFlushRequest: (cb) => { listeners.flush.push(cb) },
    flushed: () => post({ event: 'flushed' }),
    onFinishRequest: (cb) => { listeners.finish.push(cb) },
    onChanged: (cb) => { listeners.changed.push(cb) }
  }
})()
