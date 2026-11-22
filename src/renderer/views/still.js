/**
 * A finished entry's shape: the final text at full ink and everything cut kept
 * in place at a fifth of it. The date line above; the scrubber, resting at the
 * end; and under the date, the entries that were open beside it, each a link.
 */
import { buildStill } from '../../trace/still.js'
import { formatDate } from '../dates.js'
import { createScrubber } from '../scrubber.js'

export function renderStill (container, entry, { ordinal, besideOf, onOpen, onScrub, onPlay }) {
  const header = entry.header || {}
  container.replaceChildren()

  const col = document.createElement('div')
  col.className = 'col reading'

  const dateline = document.createElement('div')
  dateline.className = 'dateline'
  const dateEl = document.createElement('span')
  dateEl.className = 'date'
  dateEl.textContent = header.started ? formatDate(header.started, header.tz) : ''
  const ordinalEl = document.createElement('span')
  ordinalEl.className = 'ordinal'
  ordinalEl.textContent = ordinal ? String(ordinal) : ''
  dateline.append(dateEl, ordinalEl)
  col.append(dateline)

  // The still is the end of the entry; the scrubber rests there. Dragging it enters replay paused; play starts it from the beginning.
  const scrubber = createScrubber(col, { onSeek: (frac) => { if (onScrub) onScrub(frac) }, onToggle: onPlay })
  scrubber.update(1)

  const besideIds = [...new Set(entry.events.filter((e) => e.p && e.p.open).map((e) => e.p.open))]
  const besideItems = besideIds.map((id) => ({ id, label: besideOf(id) })).filter((x) => x.label)
  if (besideItems.length) {
    const beside = document.createElement('div')
    beside.className = 'beside'
    beside.append('beside: ')
    besideItems.forEach((item, i) => {
      if (i) beside.append('; ')
      const a = document.createElement('a')
      a.href = '#'
      a.className = 'beside-link'
      a.textContent = item.label
      a.addEventListener('click', (ev) => {
        ev.preventDefault()
        if (onOpen) onOpen(item.id, { newTab: ev.metaKey })
      })
      beside.append(a)
    })
    col.append(beside)
  }

  const text = document.createElement('div')
  text.className = 'text'
  for (const run of buildStill(entry.events)) {
    const span = document.createElement('span')
    if (!run.alive) span.className = 'dead'
    span.textContent = run.text
    text.append(span)
  }
  col.append(text)

  container.append(col)
  return { dateEl, text }
}
