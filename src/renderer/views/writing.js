/**
 * The writing tab: a blank page that becomes an entry at the first keystroke.
 *
 * The lab surface records; this file owns the entry's lifetime: create the
 * entry when the first frame exists, flush every second and on every presence
 * change, finish on request, then clear. An entry left open by an earlier run
 * (a locked phone, the app ended in the background) is taken up again: its words
 * so far are frame zero and the clock runs on from its start. Nothing here
 * renders the shape; the shape is for return.
 */
import { createSurface } from '../../trace/surface.js'
import { createRecorder } from '../../trace/recorder.js'
import { createOutbox } from '../outbox.js'
import { finalText } from '../../trace/record.js'
import { formatDate, formatDay } from '../dates.js'

const FLUSH_MS = 1000
const FIRST_FRAME_POLL_MS = 40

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

  let entry = null       // { id, started, tz } once the store has it
  let startedMs = 0
  let recorder = null
  let outbox = null
  let timer = null
  let creating = null    // promise while createEntry is in flight
  let flushing = null    // promise while a flush is in flight
  let unsaved = false    // the last write failed; shown on the date line

  function tz () { return Intl.DateTimeFormat().resolvedOptions().timeZone }

  function renderDate () {
    if (entry) {
      dateEl.textContent = formatDate(entry.started, entry.tz) + (unsaved ? '   not saved' : '')
      dateEl.className = unsaved ? 'unsaved' : 'now'
    } else {
      dateEl.textContent = formatDay(new Date().toISOString(), tz())
      dateEl.className = ''
    }
    ordinalEl.textContent = hooks.nextOrdinal ? String(hooks.nextOrdinal()) : ''
  }

  /** The recorder starts before the DOM changes; the entry exists once something moved. */
  function armRecorder () {
    if (recorder) return
    startedMs = Date.now()
    recorder = createRecorder({ surface, now: () => Date.now() })
    recorder.start()
    outbox = createOutbox(() => recorder ? recorder.session().events : [])
    const poll = setInterval(() => {
      if (!recorder) { clearInterval(poll); return }
      if (recorder.length > 0) { clearInterval(poll); create().catch(console.error) }
    }, FIRST_FRAME_POLL_MS)
  }

  async function create () {
    if (entry || creating) return creating
    creating = api.createEntry({ startedMs })
      .then((created) => {
        entry = created
        startedMs = Date.parse(created.started)
        for (const id of hooks.openTabIds()) outbox.queue({ t: Math.max(0, Date.now() - startedMs), p: { open: id } })
        timer = setInterval(() => { flush().catch(console.error) }, FLUSH_MS)
        renderDate()
        hooks.onStart(entry)
      })
      .catch((err) => {
        // Nothing on disk yet; the recorder keeps every frame. Try again on the next tick.
        console.error(err)
        unsaved = true
        renderDate()
        setTimeout(() => { creating = null; if (recorder && recorder.length) create().catch(console.error) }, FLUSH_MS)
        throw err
      })
    return creating
  }

  function flush () {
    if (!entry || !outbox) return Promise.resolve()
    if (flushing) return flushing
    const batch = outbox.take()
    if (!batch.length) return Promise.resolve()
    flushing = api.appendEvents(entry.id, batch)
      .then(() => { if (unsaved) { unsaved = false; renderDate() } })
      .catch((err) => {
        console.error(err)
        outbox.fail(batch)
        unsaved = true
        renderDate()
      })
      .finally(() => { flushing = null })
    return flushing
  }

  /** Take up an entry left open. Returns false when there is nothing to take up or something is already in hand. */
  async function resume (row) {
    if (recorder || entry || creating) return false
    const parsed = await api.readEntry(row.id)
    if (parsed.ended) return false
    const text = finalText(parsed.events)
    surface.write({ v: text, s: text.length, e: text.length, dir: 'none', top: 0, left: 0 })
    surface.setEditable(true)
    textarea.scrollTop = textarea.scrollHeight
    entry = { id: row.id, started: row.started, tz: row.tz }
    startedMs = Date.parse(row.started)
    recorder = createRecorder({ surface, now: () => Date.now() })
    recorder.start({ since: startedMs })
    outbox = createOutbox(() => recorder ? recorder.session().events : [])
    timer = setInterval(() => { flush().catch(console.error) }, FLUSH_MS)
    renderDate()
    hooks.onStart(entry)
    return true
  }

  function reset () {
    clearInterval(timer)
    timer = null
    if (recorder) recorder.stop()
    entry = null
    recorder = null
    outbox = null
    creating = null
    unsaved = false
    surface.clear()
    renderDate()
  }

  async function finish () {
    if (!recorder) return null
    if (creating) { try { await creating } catch { return null } }
    if (!entry) { reset(); return null } // nothing ever moved: no entry was created
    clearInterval(timer)
    timer = null
    recorder.stop()               // one last sample
    const t = Date.now() - startedMs
    await flush()
    if (outbox.pending) await flush() // a failed batch gets one more try before sealing
    const id = entry.id
    await api.finishEntry(id, t)
    reset()
    hooks.onFinish(id)
    return id
  }

  // beforeinput fires before the DOM changes, for typing and for a mouse paste alike,
  // so frame zero is always the blank page.
  textarea.addEventListener('beforeinput', armRecorder)

  api.onFlushRequest(async () => {
    try { await flush() } finally { api.flushed() }
  })

  api.onFinishRequest(() => { finish().catch(console.error) })

  renderDate()

  return {
    el,
    focus: () => textarea.focus(),
    get entry () { return entry },
    get hasOpen () { return !!entry },
    renderDate,
    presence (kind, id) {
      if (!entry) return
      outbox.queue({ t: Math.max(0, Date.now() - startedMs), p: { [kind]: id } })
      flush().catch(console.error)
    },
    resume,
    finish
  }
}
