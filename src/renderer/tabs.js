import { formatShort } from './dates.js'

/**
 * One tab per open page: the writing tab first, past entries after it. The tab
 * in hand, when it is a past entry, carries the one way to put it down. When
 * there are more tabs than fit, the row scrolls and the tab in hand stays in view.
 */
export function renderTabs (el, state, { entryById, writingEntry, onSelect, onClose }) {
  el.replaceChildren()
  state.tabs.forEach((tab, i) => {
    const b = document.createElement('div')
    b.className = 'tab ' + tab.kind + (i === state.active ? ' active' : '')
    const label = document.createElement('span')
    label.className = 'label'
    if (tab.kind === 'writing') {
      if (writingEntry) {
        b.classList.add('open')
        label.textContent = formatShort(writingEntry.started, writingEntry.tz)
      } else {
        label.textContent = 'today'
      }
    } else {
      const e = entryById(tab.entryId)
      label.textContent = e ? formatShort(e.started, e.tz) : '…'
    }
    b.append(label)
    if (tab.kind === 'past' && i === state.active && onClose) {
      const x = document.createElement('button')
      x.type = 'button'
      x.className = 'x'
      x.textContent = '×'
      x.setAttribute('aria-label', 'close this entry')
      x.addEventListener('click', (ev) => { ev.stopPropagation(); onClose(i) })
      b.append(x)
    }
    b.addEventListener('click', () => onSelect(i))
    el.append(b)
  })
  const active = el.children[state.active]
  if (active) {
    const pad = parseFloat(getComputedStyle(el).paddingLeft) || 0
    if (active.offsetLeft < el.scrollLeft + pad) el.scrollLeft = active.offsetLeft - pad
    else if (active.offsetLeft + active.offsetWidth > el.scrollLeft + el.clientWidth - pad) el.scrollLeft = active.offsetLeft + active.offsetWidth + pad - el.clientWidth
  }
}
