// Dates are shown in the zone the entry was written in, never the machine's.

function parts (date, tz, opts) {
  return Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', { timeZone: tz, hourCycle: 'h23', ...opts })
      .formatToParts(date)
      .filter((p) => p.type !== 'literal')
      .map((p) => [p.type, p.value])
  )
}

/** "Sunday 8 November 2026, 11:09" */
export function formatDate (iso, tz) {
  const p = parts(new Date(iso), tz, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' })
  return `${p.weekday} ${p.day} ${p.month} ${p.year}, ${p.hour}:${p.minute}`
}

/** "Sunday 8 November 2026" */
export function formatDay (iso, tz) {
  const p = parts(new Date(iso), tz, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
  return `${p.weekday} ${p.day} ${p.month} ${p.year}`
}

/** "Sun 8 Nov" */
export function formatShort (iso, tz) {
  const p = parts(new Date(iso), tz, { weekday: 'short', day: 'numeric', month: 'short' })
  return `${p.weekday} ${p.day} ${p.month}`
}

/** "11:09" at `offsetMs` after the start. */
export function formatClock (iso, tz, offsetMs = 0) {
  const p = parts(new Date(Date.parse(iso) + offsetMs), tz, { hour: '2-digit', minute: '2-digit' })
  return `${p.hour}:${p.minute}`
}

export function dayKey (iso, tz) {
  const p = parts(new Date(iso), tz, { year: 'numeric', month: '2-digit', day: '2-digit' })
  return `${p.year}-${p.month}-${p.day}`
}

export function yearOf (iso, tz) {
  return parts(new Date(iso), tz, { year: 'numeric' }).year
}
