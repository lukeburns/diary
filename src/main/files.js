/**
 * Entries on disk. Files are canonical for entry content.
 *
 *   <root>/entries/<YYYY>/<started local ISO, ':' → '-'>_<id first 8>.ndjson
 *   <root>/entries/<YYYY>/<same name>.txt          (final text, written at finish)
 *
 * Pure Node, no Electron: the main process wraps this behind IPC, tests use it
 * directly on a temp directory. Every write goes through one promise chain, so
 * appends to a file land in the order they were issued and never interleave
 * with a finish or a seal.
 */
import { randomBytes } from 'crypto'
import { mkdir, appendFile, writeFile, readFile, readdir, truncate, unlink } from 'fs/promises'
import { join } from 'path'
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
const textPath = (path) => path.replace(/\.ndjson$/, '.txt')

/** The list row for one parsed entry: what the drawer and the index both need. */
export function rowFromParsed (path, parsed) {
  const header = parsed.header || {}
  const final = finalText(parsed.events)
  let words = firstWords(final)
  if (!words) {
    const dead = buildStill(parsed.events).filter((r) => !r.alive).map((r) => r.text).join(' ')
    words = dead ? '…' + firstWords(dead) : ''
  }
  return {
    id: header.id, device: header.device, started: header.started, tz: header.tz, origin: header.origin || null,
    status: parsed.ended ? 'finished' : 'open',
    final, firstWords: words, stats: stats(parsed.events), path
  }
}

export function createStore (root, { log = (msg) => console.error(msg) } = {}) {
  const entriesDir = join(root, 'entries')
  const paths = new Map()     // id → path
  const finished = new Set()  // ids known to be sealed
  let openEntryId = null
  let chain = Promise.resolve()

  /** Run one write at a time, in the order requested. */
  function serial (fn) {
    const run = chain.then(fn, fn)
    chain = run.catch(() => {})
    return run
  }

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
    let parsed
    try {
      parsed = parseEntry(text)
    } catch (err) {
      throw new Error(`${path}: ${err.message}`)
    }
    if (parsed.header?.id) {
      paths.set(parsed.header.id, path)
      if (parsed.ended) finished.add(parsed.header.id)
    }
    return { text, parsed }
  }

  async function pathFor (id) {
    if (paths.has(id)) return paths.get(id)
    for (const p of await scanFiles()) {
      try {
        const { parsed } = await readParsed(p)
        if (parsed.header?.id === id) return p
      } catch (err) {
        log(err.message)
      }
    }
    throw new Error(`no entry ${id}`)
  }

  /** Cut a half-written final line off the end; the rest of the file is untouched. */
  async function repair (path, text) {
    if (text.endsWith('\n')) return text
    const clean = text.slice(0, text.lastIndexOf('\n') + 1)
    await truncate(path, Buffer.byteLength(clean, 'utf8'))
    return clean
  }

  /** Seal in place, or remove a file that never received an event. Returns 'sealed' | 'removed' | false. */
  async function sealFile (path, text, parsed, t) {
    if (parsed.ended) return false
    const id = parsed.header?.id
    if (!parsed.events.length) {
      await unlink(path).catch(() => {})
      if (id) paths.delete(id)
      return 'removed'
    }
    if (parsed.truncated) await repair(path, text)
    const endT = typeof t === 'number' ? t : parsed.events[parsed.events.length - 1].t
    await appendFile(path, encodeEnd(endT) + '\n')
    await writeFile(textPath(path), finalText(parsed.events) + '\n')
    if (id) finished.add(id)
    return 'sealed'
  }

  const row = rowFromParsed

  return {
    get openEntryId () { return openEntryId },
    get root () { return root },

    /** Every entry file on disk, oldest year first. */
    listFiles: scanFiles,

    /** Parse one file by path, without needing its id first. */
    async readPath (path) {
      const { parsed } = await readParsed(path)
      return parsed
    },

    /** The file behind an id. */
    pathOf: pathFor,

    createEntry ({ device, started = new Date(), tz = systemTz(), id = randomBytes(32).toString('hex'), origin } = {}) {
      return serial(async () => {
        const startedIso = localIso(started, tz)
        const dir = join(entriesDir, startedIso.slice(0, 4))
        await mkdir(dir, { recursive: true })
        const path = join(dir, `${startedIso.replace(/:/g, '-')}_${id.slice(0, 8)}.ndjson`)
        await writeFile(path, encodeHeader({ id, device, started: startedIso, tz, origin }) + '\n', { flag: 'wx' })
        paths.set(id, path)
        openEntryId = id
        return { id, started: startedIso, tz, path }
      })
    },

    appendEvents (id, events) {
      return serial(async () => {
        if (!events.length) return
        if (finished.has(id)) throw new Error(`entry ${id.slice(0, 8)} is finished`)
        const path = await pathFor(id)
        if (finished.has(id)) throw new Error(`entry ${id.slice(0, 8)} is finished`)
        await appendFile(path, events.map(encodeEvent).join('\n') + '\n')
      })
    },

    finishEntry (id, t) {
      return serial(async () => {
        const path = await pathFor(id)
        const { text, parsed } = await readParsed(path)
        await sealFile(path, text, parsed, t)
        if (openEntryId === id) openEntryId = null
      })
    },

    async listEntries () {
      const rows = []
      for (const p of await scanFiles()) {
        try {
          const { parsed } = await readParsed(p)
          if (parsed.header?.id) rows.push(row(p, parsed))
        } catch (err) {
          log(err.message)
        }
      }
      rows.sort((a, b) => Date.parse(b.started) - Date.parse(a.started))
      return rows
    },

    async readEntry (id) {
      const { parsed } = await readParsed(await pathFor(id))
      return parsed
    },

    /**
     * Seal every file left without an end line, at its last event. `keep(parsed, path)`
     * may say a file is a sitting still going on: it stays open, repaired if its last
     * write was cut short, and becomes the open entry. A file nothing was written to is
     * removed either way.
     */
    sealUnsealed ({ keep } = {}) {
      return serial(async () => {
        const sealed = []
        for (const p of await scanFiles()) {
          try {
            const { text, parsed } = await readParsed(p)
            if (!parsed.ended && parsed.events.length && keep && keep(parsed, p)) {
              if (parsed.truncated) await repair(p, text)
              if (parsed.header?.id) openEntryId = parsed.header.id
              continue
            }
            if (await sealFile(p, text, parsed) === 'sealed') sealed.push(parsed.header?.id)
          } catch (err) {
            log(err.message)
          }
        }
        return sealed
      })
    }
  }
}
