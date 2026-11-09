import { formatShort, yearOf } from './dates.js'

/** Every entry, newest first, grouped by year: date and first words. */
export function renderDrawer (el, state, { currentId, writingEntry, onOpen }) {
  el.replaceChildren()
  const rows = []
  if (writingEntry) {
    rows.push({ id: writingEntry.id, started: writingEntry.started, tz: writingEntry.tz, firstWords: '', open: true })
  }
  for (const e of state.entries) if (e.status === 'finished') rows.push(e)

  if (!rows.length) {
    const p = document.createElement('div')
    p.className = 'empty'
    p.textContent = 'Nothing yet. Type on the page.'
    el.append(p)
    return
  }

  let year = null
  for (const r of rows) {
    const y = yearOf(r.started, r.tz)
    if (y !== year) {
      year = y
      const h = document.createElement('div')
      h.className = 'year'
      h.textContent = y
      el.append(h)
    }
    const row = document.createElement('div')
    row.className = 'row' + (r.id === currentId ? ' current' : '') + (r.open ? ' open' : '')
    const d = document.createElement('span')
    d.className = 'd'
    d.textContent = formatShort(r.started, r.tz)
    const w = document.createElement('span')
    w.className = 'w'
    w.textContent = r.open ? 'writing' : r.firstWords
    row.append(d, w)
    if (!r.open) row.addEventListener('click', (ev) => onOpen(r.id, { newTab: ev.metaKey }))
    el.append(row)
  }
}
