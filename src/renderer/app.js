import { createWriting } from './views/writing.js'
import { renderStill } from './views/still.js'
import { mountReplay } from './views/replay.js'
import { renderTabs } from './tabs.js'
import { renderDrawer } from './drawer.js'
import { formatDate } from './dates.js'

const api = window.diary

const state = {
  tabs: [{ kind: 'writing', entryId: null }],
  active: 0,
  drawerOpen: false,
  entries: [],      // newest first, from the main process
  cache: new Map()  // id → parsed entry
}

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

const finished = () => state.entries.filter((e) => e.status === 'finished')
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
  render()
}

async function loadEntry (id) {
  if (!state.cache.has(id)) state.cache.set(id, await api.readEntry(id))
  return state.cache.get(id)
}

function openPast (id, { newTab = false } = {}) {
  const tab = activeTab()
  if (newTab || tab.kind === 'writing') {
    state.tabs.push({ kind: 'past', entryId: id, mode: 'still' })
    state.active = state.tabs.length - 1
  } else {
    if (tab.entryId !== id) writing.presence('close', tab.entryId)
    tab.entryId = id
    tab.mode = 'still'
  }
  writing.presence('open', id)
  render()
}

function closeTab (i) {
  const tab = state.tabs[i]
  if (!tab || tab.kind !== 'past') return
  writing.presence('close', tab.entryId)
  state.tabs.splice(i, 1)
  if (state.active >= state.tabs.length) state.active = state.tabs.length - 1
  render()
}

/** dir -1 is the previous (older) entry, +1 the next (newer). ⌘] goes back in time, ⌘[ forward. */
function stepEntry (dir) {
  const tab = activeTab()
  const list = finished()
  if (tab.kind === 'writing') {
    if (dir === -1 && list.length) openPast(list[0].id, { newTab: true })
    return
  }
  const i = list.findIndex((e) => e.id === tab.entryId)
  if (i < 0) return
  const next = list[i - dir]
  if (next) openPast(next.id)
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

function render () {
  stopReplay()
  for (const t of state.tabs) if (t !== activeTab() && t.mode === 'replay') t.mode = 'still'

  renderTabs(els.tabs, state, {
    entryById,
    writingEntry: writing.entry,
    onSelect: (i) => { state.active = i; render() }
  })

  els.drawer.hidden = !state.drawerOpen
  if (state.drawerOpen) {
    const tab = activeTab()
    renderDrawer(els.drawer, state, {
      currentId: tab.kind === 'past' ? tab.entryId : (writing.entry ? writing.entry.id : null),
      writingEntry: writing.entry,
      onOpen: (id, opts) => openPast(id, opts)
    })
  }

  const tab = activeTab()
  if (tab.kind === 'writing') {
    if (els.main.firstChild !== writing.el) els.main.replaceChildren(writing.el)
    writing.renderDate()
    writing.focus()
  } else {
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
      renderStill(els.main, entry, {
        ordinal: ordinalOf(id),
        besideOf: (bid) => {
          const e = entryById(bid)
          return e ? formatDate(e.started, e.tz) : null
        },
        onOpen: (bid, opts) => openPast(bid, opts),
        onScrub: scrubFromStill
      })
    }).catch(console.error)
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

async function init () {
  // The page first: the writing tab must be there before any storage work finishes.
  render()
  await refresh()
  const flags = await api.devFlags()
  if (flags.openPast) {
    const list = finished()
    if (list[0]) openPast(list[0].id, { newTab: true })
    state.drawerOpen = true
    if (flags.replay && activeTab().kind === 'past') activeTab().mode = 'replay'
    render()
  }
}

init().catch(console.error)
