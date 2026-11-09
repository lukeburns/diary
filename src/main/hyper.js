/**
 * The Holepunch layer: a journal per device, derived from the files and
 * rebuildable from them.
 *
 *   journal  Hypercore  one per device; an entry is a contiguous block range:
 *                       [header line] [batch of event lines]… [end line]
 *   index    Hyperbee   entry/<id>  → record (header fields, status, stats, text,
 *                                     presence, log: { core, from, to }, file stamp)
 *                       device/<id> → { id, label, journalKey }
 *
 * The open entry is mirrored into the journal as it is written, one block per
 * flush, so a follower of this device's journal sees the writing as it happens.
 * Both cores are block-encrypted with one key. Nothing here replicates yet.
 */
import { stat, readFile } from 'node:fs/promises'
import { relative } from 'node:path'
import Corestore from 'corestore'
import Hyperbee from 'hyperbee'
import { rowFromParsed } from './files.js'
import { parseEntry } from '../trace/record.js'

const ENTRY = 'entry/'
const ENTRY_END = 'entry0' // '/' + 1
const LINES_PER_BLOCK = 50 // when re-appending a whole file; live batches are one flush each

export function createHyper (storeDir, { key, device }) {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error('hyper: key must be 32 bytes')
  const store = new Corestore(storeDir)
  let bee = null
  let journal = null
  let readyP = null
  let chain = Promise.resolve()

  function serial (fn) {
    const run = chain.then(fn, fn)
    chain = run.catch(() => {})
    return run
  }

  function ready () {
    if (readyP) return readyP
    readyP = (async () => {
      await store.ready()
      const indexCore = store.get({ name: 'index', encryption: { key } })
      journal = store.get({ name: 'journal-' + device.id, encryption: { key } })
      await Promise.all([indexCore.ready(), journal.ready()])
      bee = new Hyperbee(indexCore, { keyEncoding: 'utf-8', valueEncoding: 'json' })
      await bee.ready()
      const rec = { id: device.id, label: device.label, journalKey: journal.key.toString('hex') }
      const existing = await bee.get('device/' + device.id)
      if (!existing || JSON.stringify(existing.value) !== JSON.stringify(rec)) await bee.put('device/' + device.id, rec)
    })()
    return readyP
  }

  async function records () {
    const out = []
    for await (const { value } of bee.createReadStream({ gte: ENTRY, lt: ENTRY_END })) out.push(value)
    return out
  }

  async function getRecord (id) {
    const node = await bee.get(ENTRY + id)
    return node ? node.value : null
  }

  function toRow (rec) {
    return {
      id: rec.id, device: rec.device, started: rec.started, tz: rec.tz, status: rec.status,
      final: rec.final, firstWords: rec.firstWords, stats: rec.stats,
      path: rec.path, log: rec.log || null, presence: rec.presence || []
    }
  }

  async function stamp (path) {
    const st = await stat(path)
    return { size: st.size, mtimeMs: st.mtimeMs }
  }

  /** Append a whole sealed or open file as one range: header, batches of lines, end if present. */
  async function appendFile (text) {
    const lines = text.split('\n')
    if (lines[lines.length - 1] === '') lines.pop()
    const from = journal.length
    if (!lines.length) return { from, to: from }
    await journal.append(Buffer.from(lines[0] + '\n'))
    const body = lines.slice(1)
    for (let i = 0; i < body.length; i += LINES_PER_BLOCK) {
      await journal.append(Buffer.from(body.slice(i, i + LINES_PER_BLOCK).join('\n') + '\n'))
    }
    return { from, to: journal.length }
  }

  function recordFor (path, parsed, root, log, file, prev) {
    const row = rowFromParsed(path, parsed)
    const presence = [...new Set(parsed.events.filter((e) => e.p && e.p.open).map((e) => e.p.open))]
    return {
      id: row.id, device: row.device, started: row.started, tz: row.tz, status: row.status,
      stats: row.stats, firstWords: row.firstWords, final: row.final,
      presence, log, file, path: relative(root, path)
    }
  }

  return {
    ready,

    /** The journal's public key, hex: what a paired device would follow. */
    async journalKey () {
      await ready()
      return journal.key.toString('hex')
    },

    /** Live mirror: an entry begins. The header line becomes the first block of its range. */
    begin (entry, headerLine, root) {
      return serial(async () => {
        await ready()
        const from = journal.length
        await journal.append(Buffer.from(headerLine))
        await bee.put(ENTRY + entry.id, {
          id: entry.id, device: device.id, started: entry.started, tz: entry.tz, status: 'open',
          stats: null, firstWords: '', final: '', presence: [],
          log: { core: journal.key.toString('hex'), from, to: null },
          file: null, path: relative(root, entry.path)
        })
      })
    },

    /** Live mirror: one flushed batch, already encoded as newline-terminated lines. */
    appendBatch (id, text) {
      return serial(async () => {
        await ready()
        const rec = await getRecord(id)
        if (!rec || !rec.log || rec.log.to !== null) return // not an open mirrored entry; reconcile will catch it
        await journal.append(Buffer.from(text))
      })
    },

    /** Live mirror: the entry is sealed on disk; append its end line and close the range. */
    end (id, endLine, fileStore) {
      return serial(async () => {
        await ready()
        const rec = await getRecord(id)
        if (!rec || !rec.log || rec.log.to !== null) return
        await journal.append(Buffer.from(endLine))
        const path = await fileStore.pathOf(id)
        const parsed = await fileStore.readPath(path)
        const next = recordFor(path, parsed, fileStore.root, { ...rec.log, to: journal.length }, await stamp(path))
        await bee.put(ENTRY + id, next)
      })
    },

    /** Bring the index up to date with the files. Only changed files are read; changed entries get a fresh range. */
    reconcile (fileStore) {
      return serial(async () => {
        await ready()
        const byPath = new Map()
        for (const rec of await records()) byPath.set(rec.path, rec)
        const root = fileStore.root
        let indexed = 0
        let appended = 0
        let unchanged = 0
        for (const path of await fileStore.listFiles()) {
          const file = await stamp(path)
          const rel = relative(root, path)
          const prev = byPath.get(rel)
          if (prev && prev.file && prev.file.size === file.size && prev.file.mtimeMs === file.mtimeMs) {
            unchanged++
            continue
          }
          let text
          let parsed
          try {
            text = await readFile(path, 'utf8')
            parsed = parseEntry(text)
          } catch {
            continue // unparsable files are the file store's problem to report
          }
          if (!parsed.header?.id) continue
          const log = parsed.ended
            ? { core: journal.key.toString('hex'), ...(await appendFile(text)) }
            : (prev && prev.log) || null // an open entry is mirrored live; if it was never begun here, it gets a range when it ends
          if (parsed.ended) appended++
          await bee.put(ENTRY + parsed.header.id, recordFor(path, parsed, root, log, file, prev))
          indexed++
        }
        return { indexed, appended, unchanged }
      })
    },

    async list () {
      await ready()
      const rows = (await records()).map(toRow)
      rows.sort((a, b) => Date.parse(b.started) - Date.parse(a.started))
      return rows
    },

    /** The entry's text as the journal holds it, open or sealed. */
    async readText (id) {
      await ready()
      const rec = await getRecord(id)
      if (!rec || !rec.log) return null
      const to = rec.log.to === null ? journal.length : rec.log.to
      const parts = []
      for (let i = rec.log.from; i < to; i++) parts.push(await journal.get(i))
      return Buffer.concat(parts).toString()
    },

    /**
     * Blocks of an entry as they exist and as they arrive, for a live follower.
     * An open entry's range has no end yet, so the stream is live and stops at
     * the end line itself, which is always the range's last block.
     */
    follow (id) {
      return (async function * () {
        await ready()
        const rec = await getRecord(id)
        if (!rec || !rec.log) return
        const live = rec.log.to === null
        const opts = live ? { start: rec.log.from, live: true } : { start: rec.log.from, end: rec.log.to }
        const stream = journal.createReadStream(opts)
        // Read through events rather than `for await`: leaving an async iteration of a
        // live hypercore stream awaits a close that never arrives. This way the stream
        // is destroyed without being waited on.
        const queue = []
        let finished = false
        let failure = null
        let wake = null
        const notify = () => { if (wake) { const w = wake; wake = null; w() } }
        stream.on('data', (block) => { queue.push(block); notify() })
        stream.on('end', () => { finished = true; notify() })
        stream.on('close', () => { finished = true; notify() })
        stream.on('error', (err) => { failure = err; notify() })
        try {
          while (true) {
            if (queue.length) {
              const block = queue.shift()
              yield block
              if (live && block.toString().startsWith('{"end":true')) return
              continue
            }
            if (failure) throw failure
            if (finished) return
            await new Promise((resolve) => { wake = resolve })
          }
        } finally {
          stream.destroy()
        }
      })()
    },

    async device () {
      await ready()
      const rec = await bee.get('device/' + device.id)
      return rec ? rec.value : null
    },

    async close () {
      await chain
      await store.close()
    }
  }
}
