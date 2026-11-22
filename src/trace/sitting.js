/**
 * When a sitting is over without the writer saying so: the local day has turned
 * and nothing has been typed for an hour (spec §6.6). The desktop asks this on a
 * timer. The phone asks it when it wakes, and when it opens and finds an entry
 * left unsealed, which is how a sitting outlives a locked phone, a switch to
 * another app, or the system quietly ending the app in the background.
 */
export const ROLLOVER_IDLE_MS = 60 * 60 * 1000

const dayKey = (ms, tz) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms))

/** `started` is the entry's start, ISO or ms; `lastEventAt` the ms time of the last thing written. */
export function sittingOver ({ started, lastEventAt, now = Date.now(), tz }) {
  const startedMs = typeof started === 'string' ? Date.parse(started) : started
  if (dayKey(now, tz) === dayKey(startedMs, tz)) return false
  return now - lastEventAt >= ROLLOVER_IDLE_MS
}
