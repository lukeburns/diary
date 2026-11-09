import { formatShort } from './dates.js'

export function renderTabs (el, state, { entryById, writingEntry, onSelect }) {
  el.replaceChildren()
  state.tabs.forEach((tab, i) => {
    const b = document.createElement('div')
    b.className = 'tab ' + tab.kind + (i === state.active ? ' active' : '')
    if (tab.kind === 'writing') {
      if (writingEntry) {
        b.classList.add('open')
        b.textContent = formatShort(writingEntry.started, writingEntry.tz)
      } else {
        b.textContent = 'today'
      }
    } else {
      const e = entryById(tab.entryId)
      b.textContent = e ? formatShort(e.started, e.tz) : '…'
    }
    b.addEventListener('click', () => onSelect(i))
    el.append(b)
  })
}
