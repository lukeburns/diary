/**
 * Entries on disk. Files are canonical for entry content.
 *
 *   <root>/entries/<YYYY>/<started local ISO, ':' → '-'>_<id first 8>.ndjson
 *
 * Pure Node, no Electron: the main process wraps this behind IPC, tests use it
 * directly on a temp directory.
 */
import { randomBytes } from 'node:crypto'
import { mkdir, appendFile, writeFile, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { encodeHeader, encodeEvent, encodeEnd, parseEntry, finalText, stats, firstWords } from '../trace/record.js'
import { buildStill } from '../trace/still.js'

/** ISO 8601 with milliseconds and the zone's UTC offset, e.g. 2026-11-08T11:09:36.000-08:00 */
export function localIso (date, tz) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit'
    }).formatToParts(date).filter((p) => p.type !== 'literal').map((p) => [p.type, p.value])
  )
  const y = +parts.year; const mo = +parts.month; const d = +parts.day
  const h = +parts.hour; const mi = +parts.minute; const s = +parts.second
  const wallAsUtc = Date.UTC(y, mo - 1, d, h, mi, s)
  const trueUtc = Math.floor(date.getTime() / 1000) * 1000
  const offsetMin = Math.round((wallAsUtc - trueUtc) / 60000)
  const sign = offsetMin < 0 ? '-' : '+'
  const abs = Math.abs(offsetMin)
  const pad = (n, w = 2) => String(n).padStart(w, '0')
  const ms = pad(date.getUTCMilliseconds(), 3)
  return `${y}-${pad(mo)}-${pad(d)}T${pad(h)}:${pad(mi)}:${pad(s)}.${ms}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
}

const systemTz = () => Intl.DateTimeFormat().resolvedOptions().timeZone

export function createStore (root) {
  const entriesDir = join(root, 'entries')
  const paths = new Map() // id → path
  let openEntryId = null

  async function scanFiles () {
    let years = []
    try { years = await readdir(entriesDir) } catch { return [] }
    const files = []
    for (const y of years.sort()) {
      let names = []
      try { names = await readdir(join(entriesDir, y)) } catch { continue }
      for (const n of names) if (n.endsWith('.ndjson')) files.push(join(entriesDir, y, n))
    }
    return files
  }

  async function readParsed (path) {
    const text = await readFile(path, 'utf8')
    const parsed = parseEntry(text)
    if (parsed.header?.id) paths.set(parsed.header.id, path)
    return { text, parsed }
  }

  async function pathFor (id) {
    if (paths.has(id)) return paths.get(id)
    for (const p of await scanFiles()) {
      const { parsed } = await readParsed(p)
      if (parsed.header?.id === id) return p
    }
    throw new Error(`no entry ${id}`)
  }

  /** Drop a half-written final line so the file is clean NDJSON again. */
  async function repair (path, text) {
    if (text.endsWith('\n')) return text
    const clean = text.slice(0, text.lastIndexOf('\n') + 1)
    await writeFile(path, clean)
    return clean
  }

  async function seal (path, text, parsed) {
    if (parsed.ended) return false
    if (parsed.truncated) await repair(path, text)
    const last = parsed.events.length ? parsed.events[parsed.events.length - 1].t : 0
    await appendFile(path, encodeEnd(last) + '\n')
    return true
  }

  function row (path, parsed) {
    const header = parsed.header || {}
    const final = finalText(parsed.events)
    let words = firstWords(final)
    if (!words) {
      const dead = buildStill(parsed.events).filter((r) => !r.alive).map((r) => r.text).join(' ')
      words = dead ? '…' + firstWords(dead) : ''
    }
    return {
      id: header.id, device: header.device, started: header.started, tz: header.tz,
      status: parsed.ended ? 'finished' : 'open',
      final, firstWords: words, stats: stats(parsed.events), path
    }
  }

  return {
    get openEntryId () { return openEntryId },

    async createEntry ({ device, started = new Date(), tz = systemTz() } = {}) {
      const id = randomBytes(32).toString('hex')
      const startedIso = localIso(started, tz)
      const dir = join(entriesDir, startedIso.slice(0, 4))
      await mkdir(dir, { recursive: true })
      const path = join(dir, `${startedIso.replace(/:/g, '-')}_${id.slice(0, 8)}.ndjson`)
      await writeFile(path, encodeHeader({ id, device, started: startedIso, tz }) + '\n', { flag: 'wx' })
      paths.set(id, path)
      openEntryId = id
      return { id, started: startedIso, tz, path }
    },

    async appendEvents (id, events) {
      if (!events.length) return
      const path = await pathFor(id)
      await appendFile(path, events.map(encodeEvent).join('\n') + '\n')
    },

    async finishEntry (id, t) {
      const path = await pathFor(id)
      const { text, parsed } = await readParsed(path)
      if (!parsed.ended) {
        if (parsed.truncated) await repair(path, text)
        await appendFile(path, encodeEnd(t) + '\n')
      }
      if (openEntryId === id) openEntryId = null
    },

    async listEntries () {
      const rows = []
      for (const p of await scanFiles()) {
        const { parsed } = await readParsed(p)
        if (parsed.header?.id) rows.push(row(p, parsed))
      }
      rows.sort((a, b) => Date.parse(b.started) - Date.parse(a.started))
      return rows
    },

    async readEntry (id) {
      const { parsed } = await readParsed(await pathFor(id))
      return parsed
    },

    async sealUnsealed () {
      const sealed = []
      for (const p of await scanFiles()) {
        const { text, parsed } = await readParsed(p)
        if (await seal(p, text, parsed)) sealed.push(parsed.header?.id)
      }
      return sealed
    }
  }
}
