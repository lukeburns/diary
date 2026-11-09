/**
 * A finished entry's shape: the final text at full ink and everything cut kept
 * in place at a fifth of it. The date line above, the entries that were open
 * beside it below the date.
 */
import { buildStill } from '../../trace/still.js'
import { formatDate } from '../dates.js'

export function renderStill (container, entry, { ordinal, besideOf }) {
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

  const besideIds = [...new Set(entry.events.filter((e) => e.p && e.p.open).map((e) => e.p.open))]
  const besideLabels = besideIds.map(besideOf).filter(Boolean)
  if (besideLabels.length) {
    const beside = document.createElement('div')
    beside.className = 'beside'
    beside.textContent = `beside: ${besideLabels.join('; ')}`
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
