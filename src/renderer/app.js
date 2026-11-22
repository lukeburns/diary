import { createWriting } from './views/writing.js'
import { renderStill } from './views/still.js'
import { mountReplay } from './views/replay.js'
import { renderTabs } from './tabs.js'
import { openEntry, closeTab as putDown, stepEntry as stepDesk } from './tabstate.js'
import { renderDrawer } from './drawer.js'
import { formatDate } from './dates.js'

const api = window.diary

const state = {
  tabs: [{ kind: 'writing', entryId: null }],
  active: 0,
  drawerOpen: false,
  entries: [],      // newest first, from the main process, every device
  cache: new Map(), // id → parsed entry (finished ones only)
  pairing: { invite: null, message: null, joining: false }
}

let liveTimer = null // re-reads a remote open entry while it is on screen
let retryTimer = null // tries again while an entry's text has not arrived

const els = {
  tabs: document.getElementById('tabs'),
  drawer: document.getElementById('drawer'),
  main: document.getElementById('main')
}

let replay = null // the mounted player, while a past tab is replaying

function stopReplay () {
  if (replay) replay.destroy()
  replay = null
}

const finished = () => state.entries.filter((e) => e.status === 'finished' || e.remote)
const entryById = (id) => state.entries.find((e) => e.id === id)
const activeTab = () => state.tabs[state.active]
/** Position in the diary, oldest = 1. */
const ordinalOf = (id) => {
  const list = finished()
  const i = list.findIndex((e) => e.id === id)
  return i < 0 ? null : list.length - i
}

const writing = createWriting(api, {
  openTabIds: () => state.tabs.filter((t) => t.kind === 'past').map((t) => t.entryId),
  nextOrdinal: () => finished().length + 1,
  onStart: () => render(),
  onFinish: () => refresh()
})

async function refresh () {
  state.entries = await api.listEntries()
  // Dev hook: open the newest entry as soon as there is one.
  if (state.devOpenPastPending && finished().length) {
    state.devOpenPastPending = false
    openPast(finished()[0].id, { newTab: true })
    return
  }
  render()
}

async function loadEntry (id) {
  const row = entryById(id)
  const live = row && row.remote && row.status === 'open'
  if (live) return api.readEntry(id) // still being written elsewhere: never cache
  if (!state.cache.has(id)) state.cache.set(id, await api.readEntry(id))
  return state.cache.get(id)
}

async function invite () {
  try {
    state.pairing.invite = await api.invite()
    state.pairing.message = null
  } catch (err) {
    state.pairing.message = 'could not make an invite: ' + (err.message || err)
  }
  render()
}

async function pairWith (text) {
  state.pairing.message = 'joining…'
  state.pairing.joining = false
  render()
  try {
    await api.pair(text)
    state.pairing.message = 'joined. entries from the other device will appear as they arrive.'
    state.cache.clear()
  } catch (err) {
    state.pairing.message = 'could not join: ' + (err.message || err)
  }
  await refresh()
}

/** What a move on the desk opened and closed is what the open entry records as presence. */
function moved (change) {
  if (!change) return
  if (change.closed) writing.presence('close', change.closed)
  if (change.opened) writing.presence('open', change.opened)
  render()
}

function openPast (id, opts) {
  moved(openEntry(state, id, opts))
}

function closeTab (i) {
  moved({ opened: null, closed: putDown(state, i) })
}

/** dir -1 is the previous (older) entry, +1 the next (newer). ⌘] goes back in time, ⌘[ forward. */
function stepEntry (dir) {
  moved(stepDesk(state, finished(), dir))
}

function switchTab (dir) {
  const n = state.tabs.length
  state.active = (state.active + dir + n) % n
  render()
}

function toggleDrawer () {
  state.drawerOpen = !state.drawerOpen
  render()
}

async function finishEntry () {
  await writing.finish()
}

async function newEntry () {
  await writing.finish()
  state.active = state.tabs.findIndex((t) => t.kind === 'writing')
  render()
  writing.focus()
}

/** Space on a past tab starts replay, then pauses and resumes it. Esc returns to the still. */
function toggleReplay () {
  const tab = activeTab()
  if (tab.kind !== 'past') return
  if (tab.mode === 'replay' && replay) {
    replay.toggle()
    return
  }
  tab.mode = 'replay'
  tab.startFrac = 0
  tab.autoplay = true
  render()
}

/** Dragging the still's scrubber enters replay, paused, at that point. */
function scrubFromStill (frac) {
  const tab = activeTab()
  if (tab.kind !== 'past') return
  tab.mode = 'replay'
  tab.startFrac = frac
  tab.autoplay = false
  render()
}

function leaveReplay () {
  const tab = activeTab()
  if (tab.kind !== 'past' || tab.mode !== 'replay') return
  tab.mode = 'still'
  render()
}

// What #main is showing: the tab and, for a past entry, which entry in which mode.
// A render that wants the same thing leaves it alone, so opening the drawer or a
// list refresh does not restart a replay in progress.
let shown = null
const mainKey = (tab) => (tab.kind === 'writing' ? 'writing' : `${tab.entryId}:${tab.mode}`)

function render () {
  for (const t of state.tabs) if (t !== activeTab() && t.mode === 'replay') t.mode = 'still'

  renderTabs(els.tabs, state, {
    entryById,
    writingEntry: writing.entry,
    onSelect: (i) => { state.active = i; render() },
    onClose: closeTab
  })

  els.drawer.hidden = !state.drawerOpen
  if (state.drawerOpen) {
    const tab = activeTab()
    renderDrawer(els.drawer, state, {
      currentId: tab.kind === 'past' ? tab.entryId : (writing.entry ? writing.entry.id : null),
      writingEntry: writing.entry,
      onOpen: (id, opts) => openPast(id, opts),
      onInvite: () => { invite().catch(console.error) },
      onPair: (text) => { pairWith(text).catch(console.error) }
    })
  }

  const tab = activeTab()
  if (tab.kind === 'writing') {
    stopReplay()
    if (liveTimer) { clearInterval(liveTimer); liveTimer = null }
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null }
    shown = { tab, key: 'writing' }
    if (els.main.firstChild !== writing.el) els.main.replaceChildren(writing.el)
    writing.renderDate()
    writing.focus()
  } else {
    const key = mainKey(tab)
    if (shown && shown.tab === tab && shown.key === key) return // already on screen, possibly mid-replay
    stopReplay()
    if (liveTimer) { clearInterval(liveTimer); liveTimer = null }
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null }
    shown = { tab, key }
    const id = tab.entryId
    loadEntry(id).then((entry) => {
      if (activeTab() !== tab) return
      if (tab.mode === 'replay') {
        replay = mountReplay(els.main, entry, {
          ordinal: ordinalOf(id),
          startFrac: tab.startFrac || 0,
          autoplay: tab.autoplay !== false
        })
        return
      }
      const besideOf = (bid) => {
        const e = entryById(bid)
        return e ? formatDate(e.started, e.tz) : null
      }
      const opts = { ordinal: ordinalOf(id), besideOf, onOpen: (bid, o) => openPast(bid, o), onScrub: scrubFromStill, onPlay: toggleReplay }
      renderStill(els.main, entry, opts)
      // An entry being written on another device: re-read it every second while it is on screen.
      const row = entryById(id)
      if (row && row.remote && row.status === 'open') {
        liveTimer = setInterval(async () => {
          if (activeTab() !== tab) return
          try {
            const fresh = await api.readEntry(id)
            if (activeTab() === tab) renderStill(els.main, fresh, opts)
            if (fresh.ended) refresh().catch(console.error)
          } catch (err) { console.error(err) }
        }, 1000)
      }
    }).catch((err) => {
      console.error(err)
      if (activeTab() !== tab) return
      shown = null // nothing is on screen yet: the next render tries again
      const note = document.createElement('div')
      note.className = 'col note'
      note.textContent = (err && err.message) || String(err)
      els.main.replaceChildren(note)
      // Blocks may be on their way: look again in a moment, and on any change announcement.
      retryTimer = setTimeout(() => { retryTimer = null; if (activeTab() === tab) render() }, 3000)
    })
  }
}

window.addEventListener('keydown', (e) => {
  if (!e.metaKey && !e.ctrlKey && !e.altKey && activeTab().kind === 'past') {
    if (e.key === ' ') { if (!e.repeat) toggleReplay(); e.preventDefault(); return }
    if (e.key === 'Escape') { leaveReplay(); e.preventDefault(); return }
    if (replay && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      replay.step(e.key === 'ArrowRight' ? 1 : -1)
      e.preventDefault()
      return
    }
  }
  if (!e.metaKey || e.ctrlKey || e.altKey) return
  const k = e.key
  let handled = true
  if (k === '\\') toggleDrawer()
  else if (k === ']' && !e.shiftKey) stepEntry(-1)
  else if (k === '[' && !e.shiftKey) stepEntry(+1)
  else if (k === '{' || (k === '[' && e.shiftKey)) switchTab(-1)
  else if (k === '}' || (k === ']' && e.shiftKey)) switchTab(+1)
  else if (k === 'Enter' && activeTab().kind === 'writing') finishEntry().catch(console.error)
  else if (k === 'n' || k === 'N') newEntry().catch(console.error)
  else if (k === 'w' || k === 'W') closeTab(state.active)
  else handled = false
  if (handled) e.preventDefault()
})

// Another device wrote something: look again, but not more than a few times a second.
let changedTimer = null
api.onChanged(() => {
  if (changedTimer) return
  changedTimer = setTimeout(() => { changedTimer = null; refresh().catch(console.error) }, 300)
})

/**
 * An entry this device left open goes on where it was: the phone was locked or
 * put down, or the system ended the app in the background. Only the core ends a
 * sitting on its own, when the day has turned and an hour has passed in silence.
 */
async function takeUp () {
  if (writing.entry) return
  const mine = state.entries.find((e) => !e.remote && e.status === 'open')
  if (!mine) return
  try {
    if (await writing.resume(mine)) render()
  } catch (err) {
    console.error(err)
  }
}

async function init () {
  // The page first: the writing tab must be there before any storage work finishes.
  render()
  await refresh()
  await takeUp()
  console.log(`init: ${state.entries.length} entries after first list`)
  const flags = await api.devFlags()
  if (flags.openPast) {
    const list = finished()
    if (list[0]) openPast(list[0].id, { newTab: true })
    else state.devOpenPastPending = true
    state.drawerOpen = true
    if (flags.replay && activeTab().kind === 'past') activeTab().mode = 'replay'
    render()
  }
}

init().catch(console.error)
