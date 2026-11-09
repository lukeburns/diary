/**
 * The writing tab: a blank page that becomes an entry at the first keystroke.
 *
 * The lab surface records; this file owns the entry's lifetime: create on the
 * first input, flush frames every second and on every presence change, finish
 * on request, then clear. Nothing here renders the shape; the shape is for return.
 */
import { createSurface } from '../../trace/surface.js'
import { createRecorder } from '../../trace/recorder.js'
import { formatDate, formatDay } from '../dates.js'

const FLUSH_MS = 1000

export function createWriting (api, hooks) {
  const el = document.createElement('div')
  el.className = 'col writing'
  const dateline = document.createElement('div')
  dateline.className = 'dateline'
  const dateEl = document.createElement('span')
  const ordinalEl = document.createElement('span')
  ordinalEl.className = 'ordinal'
  dateline.append(dateEl, ordinalEl)
  const host = document.createElement('div')
  host.className = 'writing-host'
  el.append(dateline, host)

  const surface = createSurface(host, { placeholder: '' })
  const textarea = surface.element

  let entry = null       // { id, started, tz } while open
  let startedMs = 0
  let recorder = null
  let sent = 0           // frames already written
  let extra = []         // presence events waiting for the next flush
  let timer = null
  let starting = null    // promise while createEntry is in flight

  function tz () { return Intl.DateTimeFormat().resolvedOptions().timeZone }

  function renderDate () {
    const nowIso = new Date().toISOString()
    if (entry) {
      dateEl.textContent = formatDate(entry.started, entry.tz)
      dateEl.className = 'now'
    } else {
      dateEl.textContent = formatDay(nowIso, tz())
      dateEl.className = ''
    }
    ordinalEl.textContent = hooks.nextOrdinal ? String(hooks.nextOrdinal()) : ''
  }

  async function start () {
    if (entry || starting) return starting
    startedMs = Date.now()
    recorder = createRecorder({ surface, now: () => Date.now() })
    recorder.start()
    starting = api.createEntry({ startedMs }).then((created) => {
      entry = created
      startedMs = Date.parse(created.started)
      sent = 0
      extra = []
      for (const id of hooks.openTabIds()) queuePresence('open', id)
      timer = setInterval(() => { flush().catch(console.error) }, FLUSH_MS)
      starting = null
      renderDate()
      hooks.onStart(entry)
    })
    return starting
  }

  function queuePresence (kind, id) {
    extra.push({ t: Math.max(0, Date.now() - startedMs), p: { [kind]: id } })
  }

  async function flush () {
    if (!entry || !recorder) return
    const all = recorder.session().events
    const fresh = all.slice(sent)
    sent = all.length
    const batch = fresh.concat(extra).sort((a, b) => a.t - b.t)
    extra = []
    if (batch.length) await api.appendEvents(entry.id, batch)
  }

  async function finish () {
    if (starting) await starting
    if (!entry) return null
    clearInterval(timer)
    timer = null
    recorder.stop()
    const t = Date.now() - startedMs
    await flush()
    const id = entry.id
    await api.finishEntry(id, t)
    entry = null
    recorder = null
    sent = 0
    extra = []
    surface.clear()
    renderDate()
    hooks.onFinish(id)
    return id
  }

  // beforeinput fires before the DOM changes, for typing and for a mouse paste alike,
  // so frame zero is always the blank page.
  textarea.addEventListener('beforeinput', () => { start().catch(console.error) })

  api.onFlushRequest(async () => {
    try { await flush() } finally { api.flushed() }
  })

  renderDate()

  return {
    el,
    focus: () => textarea.focus(),
    get entry () { return entry },
    get hasOpen () { return !!entry },
    renderDate,
    presence (kind, id) {
      if (!entry) return
      queuePresence(kind, id)
      flush().catch(console.error)
    },
    finish,
    /** The main process finished the entry (day rollover); drop local state. */
    externallyFinished () {
      clearInterval(timer)
      timer = null
      if (recorder) recorder.stop()
      entry = null
      recorder = null
      sent = 0
      extra = []
      surface.clear()
      renderDate()
    }
  }
}
