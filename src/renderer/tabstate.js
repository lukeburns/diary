/**
 * The desk: which pages are open, and which is in hand. Tab 0 is always the
 * writing tab; the rest hold past entries, each `{ kind: 'past', entryId, mode }`.
 * A page is on the desk once: opening an entry that is already open goes to it
 * rather than laying out a second copy.
 *
 * Each move reports what it opened and what it closed, so the writing tab can
 * record presence: `{ opened, closed }`, either null when nothing changed.
 */

const tabOf = (state, id) => state.tabs.findIndex((t) => t.kind === 'past' && t.entryId === id)

export function openEntry (state, id, { newTab = false } = {}) {
  const have = tabOf(state, id)
  if (have >= 0) {
    state.active = have
    return { opened: null, closed: null }
  }
  const tab = state.tabs[state.active]
  if (newTab || tab.kind === 'writing') {
    state.tabs.push({ kind: 'past', entryId: id, mode: 'still' })
    state.active = state.tabs.length - 1
    return { opened: id, closed: null }
  }
  const closed = tab.entryId
  tab.entryId = id
  tab.mode = 'still'
  return { opened: id, closed }
}

/** Returns the id of the entry whose tab closed, or null when nothing could close. */
export function closeTab (state, i) {
  const tab = state.tabs[i]
  if (!tab || tab.kind !== 'past') return null
  state.tabs.splice(i, 1)
  if (i < state.active) state.active--
  if (state.active >= state.tabs.length) state.active = state.tabs.length - 1
  return tab.entryId
}

/**
 * dir -1 is the previous (older) entry, +1 the next (newer); `list` is newest first.
 * From the writing tab, back opens the newest entry in a new tab; forward does nothing.
 */
export function stepEntry (state, list, dir) {
  const tab = state.tabs[state.active]
  if (tab.kind === 'writing') {
    if (dir === -1 && list.length) return openEntry(state, list[0].id, { newTab: true })
    return null
  }
  const i = list.findIndex((e) => e.id === tab.entryId)
  if (i < 0) return null
  const next = list[i - dir]
  return next ? openEntry(state, next.id) : null
}
