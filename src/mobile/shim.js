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

  // A finger has no ⌘. The page keeps listening for its keys; the phone sends them.
  const press = (key, extra = {}) => window.dispatchEvent(new KeyboardEvent('keydown', { key, metaKey: true, bubbles: true, cancelable: true, ...extra }))
  document.addEventListener('DOMContentLoaded', () => {
    const body = document.body
    const drawer = document.getElementById('drawer')
    const main = document.getElementById('main')
    const tabs = document.getElementById('tabs')

    // One control stands in for ⌘Enter, and only where it means something: the writing tab.
    const finish = document.createElement('button')
    finish.id = 'm-finish'
    finish.className = 'm-btn'
    finish.type = 'button'
    finish.textContent = 'finish'
    finish.addEventListener('click', () => press('Enter'))
    body.append(finish)
    const placeFinish = () => { finish.hidden = drawer && !drawer.hidden ? true : !document.querySelector('#tabs .tab.writing.active') }
    if (tabs) new MutationObserver(placeFinish).observe(tabs, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] })
    placeFinish()

    if (!drawer || !main) return

    // The drawer is the desktop's: a panel at the left with the page beside it.
    // On a phone it slides in from the left edge and pushes the page over.
    const width = () => Math.min(Math.round(window.innerWidth * 0.82), 340)
    const setWidth = () => document.documentElement.style.setProperty('--drawer-w', width() + 'px')
    setWidth()
    window.addEventListener('resize', setWidth)

    // Drawer state lives in the page; mirror it on <body> for the layout, and
    // drop the keyboard and caret while it is up (iOS paints the caret above it).
    const mirror = () => {
      body.classList.toggle('drawer-open', !drawer.hidden)
      if (!drawer.hidden && document.activeElement && document.activeElement.blur) document.activeElement.blur()
      placeFinish()
    }
    new MutationObserver(mirror).observe(drawer, { attributes: true, attributeFilter: ['hidden'] })
    mirror()

    // iOS keeps the page the same height under the keyboard, so the drawer's foot
    // (invite, join) and the bottom of the writing surface would sit beneath the
    // keys, with the caret out of sight. Fit the body to what is visible: the
    // writing surface then ends above the keyboard and scrolls to keep the caret.
    if (window.visualViewport) {
      const bodyEl = document.getElementById('body')
      let lastHeight = ''
      const fit = () => {
        const vv = window.visualViewport
        const full = bodyEl.parentElement.getBoundingClientRect().height - bodyEl.getBoundingClientRect().top
        const visible = vv.offsetTop + vv.height - bodyEl.getBoundingClientRect().top
        const height = visible < full - 1 ? Math.max(120, Math.round(visible)) + 'px' : ''
        if (height !== lastHeight) {
          lastHeight = height
          bodyEl.style.height = height
          bodyEl.style.flex = height ? 'none' : ''
        }
      }
      window.visualViewport.addEventListener('resize', fit)
      window.visualViewport.addEventListener('scroll', fit)
    }

    // Choosing an entry or a tab closes the drawer; so does a tap on the page beside it.
    document.addEventListener('click', (e) => {
      if (drawer.hidden) return
      if (e.target.closest('#drawer .row') || e.target.closest('#tabs .tab')) { setTimeout(() => press('\\'), 0); return }
      if (e.target.closest('#main')) { e.preventDefault(); e.stopPropagation(); press('\\') }
    }, true)

    // The swipe. From the left edge opens; leftward anywhere closes. The panel and
    // the page follow the finger; on release they settle by distance or speed.
    // The page's own state changes only at release: re-rendering mid-drag would
    // replace the element under the finger, and iOS then stops sending the touch.
    let touch = null
    const place = (offset) => {
      drawer.style.transform = `translateX(${offset - width()}px)`
      main.style.transform = `translateX(${offset}px)`
    }
    const settle = (mode, open) => {
      body.classList.remove('dragging')
      if (mode === 'open') { if (open) press('\\'); else drawer.hidden = true }
      else if (!open) press('\\')
      requestAnimationFrame(() => { drawer.style.transform = ''; main.style.transform = '' })
    }
    const end = () => {
      if (!touch) return
      const was = touch
      touch = null
      if (!was.dragging) return
      const w = width()
      const dx = was.x - was.x0
      const speed = dx / Math.max(1, Date.now() - was.t0) // px per ms, signed
      const offset = was.mode === 'open' ? dx : w + dx
      settle(was.mode, Math.abs(speed) > 0.3 ? speed > 0 : offset > w / 2)
    }
    document.addEventListener('touchstart', (e) => {
      if (touch && touch.dragging) end() // a drag whose touch never ended: settle it first
      if (e.touches.length !== 1) { touch = null; return }
      const t = e.touches[0]
      const open = !drawer.hidden
      if (!open && t.clientX > 28) return
      touch = { x0: t.clientX, y0: t.clientY, x: t.clientX, t0: Date.now(), mode: open ? 'close' : 'open', dragging: false }
    }, { passive: true })
    document.addEventListener('touchmove', (e) => {
      if (!touch) return
      const t = e.touches[0]
      const dx = t.clientX - touch.x0
      const dy = t.clientY - touch.y0
      touch.x = t.clientX
      if (!touch.dragging) {
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return
        if (Math.abs(dy) > Math.abs(dx) || (touch.mode === 'open' ? dx < 0 : dx > 0)) { touch = null; return }
        touch.dragging = true
        body.classList.add('dragging')
        place(touch.mode === 'open' ? 0 : width())
        if (touch.mode === 'open') drawer.hidden = false // shown directly; the page learns of it at release
      }
      e.preventDefault()
      const w = width()
      place(Math.max(0, Math.min(w, touch.mode === 'open' ? dx : w + dx)))
    }, { passive: false })
    document.addEventListener('touchend', end)
    document.addEventListener('touchcancel', end)

    // iOS does not scroll a textarea to its caret as it is typed into, so past a
    // screen's worth the writing goes on out of sight. Measure the caret on the
    // surface's mirror and keep it inside the box, a line clear of the edges.
    let revealing = false
    const reveal = (ta) => {
      if (revealing) return
      revealing = true
      requestAnimationFrame(() => {
        revealing = false
        const mirror = ta.parentElement && ta.parentElement.querySelector('.mirror')
        if (!mirror) return
        const text = ta.value + '\u200B'
        if (mirror.textContent !== text) mirror.textContent = text
        const node = mirror.firstChild
        if (!node) return
        const at = Math.min(ta.selectionDirection === 'backward' ? ta.selectionStart : ta.selectionEnd, node.length - 1)
        const range = document.createRange()
        range.setStart(node, at)
        range.setEnd(node, at + 1)
        const rects = range.getClientRects()
        const r = rects[rects.length - 1]
        if (!r || !r.height) return
        const box = mirror.getBoundingClientRect()
        const top = r.top - box.top + mirror.scrollTop
        const line = r.height
        let want = ta.scrollTop
        if (top + line * 2 > ta.scrollTop + ta.clientHeight) want = top + line * 2 - ta.clientHeight
        else if (top - line < ta.scrollTop) want = Math.max(0, top - line)
        if (want !== ta.scrollTop) ta.scrollTop = want
        mirror.scrollTop = ta.scrollTop
      })
    }
    document.addEventListener('input', (e) => { if (e.target && e.target.tagName === 'TEXTAREA') reveal(e.target) })
    document.addEventListener('selectionchange', () => { const a = document.activeElement; if (a && a.tagName === 'TEXTAREA') reveal(a) })

    // A finger has no spacebar. On a past entry, a tap on the words plays or
    // pauses, as Space does; a tap on the date line while replaying leaves, as Escape does.
    const key = (k) => window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }))
    document.addEventListener('click', (e) => {
      if (e.target.closest('a, button, input, #drawer, #tabs, .m-btn, [class*="scrub"]')) return
      const col = e.target.closest('#main .col.reading, #main .col.replaying')
      if (!col) return
      if (e.target.closest('.dateline')) { if (col.classList.contains('replaying')) key('Escape'); return }
      key(' ')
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
