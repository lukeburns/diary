/**
 * The Holepunch layer: a journal per device, derived from the files and
 * rebuildable from them; paired devices replicated by union.
 *
 *   journal  Hypercore  one per device; an entry is a contiguous block range:
 *                       [header line] [batch of event lines]… [end line]
 *   index    Hyperbee   entry/<id>  → record (header fields, status, stats, text,
 *                                     presence, log: { core, from, to }, file stamp)
 *                       device/<id> → { id, label, journalKey }
 *                       peer/<id>   → { id, label, indexKey, journalKey }   a paired device
 *
 * Every device's cores are encrypted with the one diary key. A paired device's
 * index and journal are opened here by key, so the Corestore replicates them
 * over any connection it is given, and the entry list is the union of all
 * indexes. The open entry is mirrored into the journal as it is written, one
 * block per flush, so a follower sees the writing as it happens.
 */
import { stat, readFile } from 'fs/promises'
import { relative } from 'path'
import Corestore from 'corestore'
import Hyperbee from 'hyperbee'
import { rowFromParsed } from '../main/files.js'
import { parseEntry } from '../trace/record.js'

const ENTRY = 'entry/'
const ENTRY_END = 'entry0' // '/' + 1
const PEER = 'peer/'
const PEER_END = 'peer0'
const LINES_PER_BLOCK = 50 // when re-appending a whole file; live batches are one flush each

const hex = (buf) => buf.toString('hex')
const unhex = (s) => Buffer.from(s, 'hex')

/**
 * The public keys this device's index and journal will have, known before any
 * encryption key is: a fresh device sends them in a pairing request.
 */
export async function peekKeys (storeDir, device) {
  const store = new Corestore(storeDir)
  await store.ready()
  const index = store.get({ name: 'index' })
  const journal = store.get({ name: 'journal-' + device.id })
  await Promise.all([index.ready(), journal.ready()])
  const keys = { indexKey: hex(index.key), journalKey: hex(journal.key) }
  await store.close()
  return keys
}

export function createHyper (storeDir, { key, device }) {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error('hyper: key must be 32 bytes')
  const store = new Corestore(storeDir)
  let bee = null
  let journal = null
  let readyP = null
  let chain = Promise.resolve()
  const cores = new Map()     // journal key hex → Hypercore session (own and peers')
  const peerBees = new Map()  // peer index key hex → Hyperbee over that peer's index
  const peerRows = new Map()  // peer index key hex → last complete read of its entries
  const changeListeners = new Set()
  const announce = () => { for (const cb of changeListeners) { try { cb() } catch {} } }

  function serial (fn) {
    const run = chain.then(fn, fn)
    chain = run.catch(() => {})
    return run
  }

  /**
   * A paired device's cores are mirrored whole, not fetched block by block on
   * demand: the diary should be entirely here when the other device is away.
   * An open-ended download also keeps the core's length current, which is what
   * raises 'append' when the other device writes.
   */
  function mirror (core) {
    core.ready().then(() => core.download({ start: 0, end: -1 })).catch(() => {})
  }

  function coreFor (keyHex) {
    let core = cores.get(keyHex)
    if (!core) {
      core = store.get({ key: unhex(keyHex), encryption: { key } })
      cores.set(keyHex, core)
      mirror(core)
    }
    return core
  }

  async function openPeer (peer) {
    if (peerBees.has(peer.indexKey)) return
    const indexCore = store.get({ key: unhex(peer.indexKey), encryption: { key } })
    await indexCore.ready()
    const peerBee = new Hyperbee(indexCore, { keyEncoding: 'utf-8', valueEncoding: 'json' })
    await peerBee.ready()
    peerBees.set(peer.indexKey, peerBee)
    indexCore.on('append', announce) // a paired device wrote something: whoever is listening should look again
    mirror(indexCore)
    if (peer.journalKey) await coreFor(peer.journalKey).ready()
  }

  /** A peer added with only its index key learns its id, label and journal key from its own index. */
  async function resolvePeer (peer) {
    if (peer.id && peer.label && peer.journalKey) return peer
    const peerBee = peerBees.get(peer.indexKey)
    if (!peerBee) return peer
    await refresh(peerBee.core)
    let devices = []
    try { devices = await readRange(peerBee, 'device/', 'device0', { timeoutMs: PEER_READ_MS }) } catch {}
    if (!devices.length) return peer
    const d = devices[0]
    const full = { id: d.id, label: d.label, indexKey: peer.indexKey, journalKey: d.journalKey }
    await bee.put(PEER + peer.indexKey, full)
    await coreFor(full.journalKey).ready()
    return full
  }

  function ready () {
    if (readyP) return readyP
    readyP = (async () => {
      await store.ready()
      const indexCore = store.get({ name: 'index', encryption: { key } })
      journal = store.get({ name: 'journal-' + device.id, encryption: { key } })
      await Promise.all([indexCore.ready(), journal.ready()])
      cores.set(hex(journal.key), journal)
      bee = new Hyperbee(indexCore, { keyEncoding: 'utf-8', valueEncoding: 'json' })
      await bee.ready()
      const rec = { id: device.id, label: device.label, journalKey: hex(journal.key) }
      const existing = await bee.get('device/' + device.id)
      if (!existing || JSON.stringify(existing.value) !== JSON.stringify(rec)) await bee.put('device/' + device.id, rec)
      for (const peer of await readPeers()) await openPeer(peer)
    })()
    return readyP
  }

  /**
   * Read a key range. For a peer's index the blocks may still be on their way, so
   * a read is given a bounded time and returns what it has; the mirror keeps
   * fetching, and 'append' will say when there is more.
   */
  function readRange (db, gte, lt, { timeoutMs = 0 } = {}) {
    const stream = db.createReadStream({ gte, lt })
    const out = []
    return new Promise((resolve, reject) => {
      let done = false
      const finish = (err) => {
        if (done) return
        done = true
        clearTimeout(timer)
        if (err) reject(err); else resolve(out)
      }
      const timer = timeoutMs ? setTimeout(() => { debug('readRange timed out after', timeoutMs, 'ms with', out.length, 'records, core length', db.core.length); stream.destroy(); finish() }, timeoutMs) : null
      stream.on('data', ({ value }) => out.push(value))
      stream.on('end', () => finish())
      stream.on('close', () => finish())
      stream.on('error', (err) => finish(err))
    })
  }
  const PEER_READ_MS = 1500
  const BLOCK_WAIT_MS = 15000

  /** Like readRange, but says whether the read ran to the end or was cut short. */
  function readRangeComplete (db, gte, lt, { timeoutMs }) {
    const stream = db.createReadStream({ gte, lt })
    const rows = []
    return new Promise((resolve, reject) => {
      let done = false
      const finish = (err, complete) => {
        if (done) return
        done = true
        clearTimeout(timer)
        if (err) reject(err); else resolve({ rows, complete })
      }
      const timer = setTimeout(() => { stream.destroy(); finish(null, false) }, timeoutMs)
      stream.on('data', ({ value }) => rows.push(value))
      stream.on('end', () => finish(null, true))
      stream.on('close', () => finish(null, false))
      stream.on('error', (err) => finish(err))
    })
  }
  const records = () => readRange(bee, ENTRY, ENTRY_END)
  const readPeers = () => readRange(bee, PEER, PEER_END)

  /**
   * A replicated core only learns a peer's new length when asked. When a peer is
   * connected, ask and wait briefly for the answer; when none is, there is nothing
   * to learn and nothing to wait for.
   */
  const env = (typeof process !== 'undefined' && process.env) || (typeof Bare !== 'undefined' && Bare.env) || {}
  const debug = (...a) => { if (env.DIARY_DEBUG) console.log('[hyper]', ...a) }

  async function refresh (core) {
    if (!core.peers || core.peers.length === 0) { debug('refresh: no peers on', hex(core.key).slice(0, 8), 'length', core.length); return }
    const t0 = Date.now()
    try {
      const r = await Promise.race([core.update({ wait: true }).then(() => 'updated'), new Promise((r) => setTimeout(() => r('timeout'), 750))])
      debug('refresh', hex(core.key).slice(0, 8), r, 'peers', core.peers.length, 'length', core.length, 'in', Date.now() - t0, 'ms')
    } catch (err) { debug('refresh failed', err.message) }
  }

  async function getRecord (id) {
    const own = await bee.get(ENTRY + id)
    if (own) return { rec: own.value, remote: false }
    for (const peerBee of peerBees.values()) {
      await refresh(peerBee.core)
      try {
        const node = await peerBee.get(ENTRY + id, { timeout: PEER_READ_MS })
        if (node) return { rec: node.value, remote: true }
      } catch {}
    }
    return { rec: null, remote: false }
  }

  function toRow (rec, remote) {
    return {
      id: rec.id, device: rec.device, started: rec.started, tz: rec.tz, status: rec.status,
      final: rec.final, firstWords: rec.firstWords, stats: rec.stats, origin: rec.origin || null,
      path: rec.path, log: rec.log || null, presence: rec.presence || [], remote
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

  /** The blocks of a range, as text. */
  async function rangeText (from, to) {
    const parts = []
    for (let i = from; i < to; i++) parts.push(await journal.get(i))
    return Buffer.concat(parts).toString()
  }

  /**
   * The file behind a live range has been sealed: close the range. When the
   * range holds the file up to its end line, the end line completes it. When it
   * does not (a batch whose write failed, or landed after a reconcile appended
   * another file behind it), the whole file is appended again as a fresh range.
   * Either way, what the journal carries for a sealed entry is the file.
   */
  async function closeRange (from, text) {
    const cut = text.lastIndexOf('\n', text.length - 2) + 1
    const body = text.slice(0, cut)
    const endLine = text.slice(cut)
    if (endLine.startsWith('{"end":true') && await rangeText(from, journal.length) === body) {
      await journal.append(Buffer.from(endLine))
      return { core: hex(journal.key), from, to: journal.length }
    }
    return { core: hex(journal.key), ...(await appendFile(text)) }
  }

  function recordFor (path, parsed, root, log, file) {
    const row = rowFromParsed(path, parsed)
    const presence = [...new Set(parsed.events.filter((e) => e.p && e.p.open).map((e) => e.p.open))]
    return {
      id: row.id, device: row.device, started: row.started, tz: row.tz, status: row.status,
      stats: row.stats, firstWords: row.firstWords, final: row.final, origin: row.origin || null,
      presence, log, file, path: relative(root, path)
    }
  }

  const byNewest = (a, b) => Date.parse(b.started) - Date.parse(a.started)

  return {
    ready,

    /** The phone goes to the background: let the store release its files; `resume` reopens them. */
    async suspend () { await ready(); await store.suspend() },
    async resume () { await ready(); await store.resume() },

    /** What a paired device needs to follow this one. */
    async indexKey () { await ready(); return hex(bee.core.key) },
    async journalKey () { await ready(); return hex(journal.key) },

    /** A Corestore replication stream; pipe it to a peer's. */
    replicate (isInitiatorOrStream, opts) {
      return store.replicate(isInitiatorOrStream, opts)
    },

    /** Remember a paired device and open its cores so they replicate. */
    addPeer (peer) {
      return serial(async () => {
        await ready()
        if (!peer.indexKey) throw new Error('a peer needs at least an index key')
        await bee.put(PEER + peer.indexKey, { id: peer.id || null, label: peer.label || null, indexKey: peer.indexKey, journalKey: peer.journalKey || null })
        await openPeer(peer)
      })
    },

    /** Paired devices, filled in from their own indexes where we can reach them. */
    async peers () {
      await ready()
      const out = []
      for (const peer of await readPeers()) out.push(await resolvePeer(peer))
      return out
    },

    /** Called whenever a paired device's index grows. Returns an unsubscribe. */
    onChange (cb) {
      changeListeners.add(cb)
      return () => changeListeners.delete(cb)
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
          log: { core: hex(journal.key), from, to: null },
          file: null, path: relative(root, entry.path)
        })
      })
    },

    /** Live mirror: one flushed batch, already encoded as newline-terminated lines. */
    appendBatch (id, text) {
      return serial(async () => {
        await ready()
        const node = await bee.get(ENTRY + id)
        const rec = node && node.value
        if (!rec || !rec.log || rec.log.to !== null) return // not an open mirrored entry; reconcile will catch it
        await journal.append(Buffer.from(text))
      })
    },

    /** Live mirror: the entry is sealed on disk; close its range with the file's end line. */
    end (id, fileStore) {
      return serial(async () => {
        await ready()
        const node = await bee.get(ENTRY + id)
        const rec = node && node.value
        if (!rec || !rec.log || rec.log.to !== null) return
        const path = await fileStore.pathOf(id)
        const text = await readFile(path, 'utf8')
        const parsed = parseEntry(text)
        if (!parsed.ended) return
        const log = await closeRange(rec.log.from, text)
        await bee.put(ENTRY + id, recordFor(path, parsed, fileStore.root, log, await stamp(path)))
      })
    },

    /**
     * Bring the index up to date with the files. Only changed files are read; a
     * changed sealed entry gets a fresh range, a live range whose file was sealed
     * is closed, and this device's open entry, if the journal does not carry it
     * yet, is given a live range from the file so far (after everything sealed,
     * so that a live range is always the journal's tail).
     */
    reconcile (fileStore) {
      return serial(async () => {
        await ready()
        const byPath = new Map()
        for (const rec of await records()) byPath.set(rec.path, rec)
        const root = fileStore.root
        let indexed = 0
        let appended = 0
        let unchanged = 0
        let openOwn = null
        for (const path of await fileStore.listFiles()) {
          const file = await stamp(path)
          const rel = relative(root, path)
          const prev = byPath.get(rel)
          // Unchanged on disk and already carried by the journal (an open entry has no range yet;
          // a record from before journals existed has none either, and must be imported now).
          const carried = prev && (prev.log || prev.status !== 'finished')
          if (carried && prev.file && prev.file.size === file.size && prev.file.mtimeMs === file.mtimeMs) {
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
          let log
          if (parsed.ended) {
            log = prev && prev.log && prev.log.to === null
              ? await closeRange(prev.log.from, text)
              : { core: hex(journal.key), ...(await appendFile(text)) }
            appended++
          } else {
            log = (prev && prev.log) || null
            if (!log && parsed.header.device === device.id) openOwn = { id: parsed.header.id, path, text, parsed, file }
          }
          await bee.put(ENTRY + parsed.header.id, recordFor(path, parsed, root, log, file))
          indexed++
        }
        if (openOwn) {
          const log = { core: hex(journal.key), ...(await appendFile(openOwn.text)), to: null }
          await bee.put(ENTRY + openOwn.id, recordFor(openOwn.path, openOwn.parsed, root, log, openOwn.file))
        }
        return { indexed, appended, unchanged }
      })
    },

    /** This device's entries. */
    async list () {
      await ready()
      return (await records()).map((r) => toRow(r, false)).sort(byNewest)
    },

    /** Every device's entries, newest first. Remote rows carry `remote: true`. */
    async listAll () {
      await ready()
      const rows = (await records()).map((r) => toRow(r, false))
      for (const [indexKey, peerBee] of peerBees) {
        // A peer nobody is connected to cannot have changed since we last read it;
        // reuse that read rather than wait on blocks that cannot arrive.
        const connected = peerBee.core.peers && peerBee.core.peers.length > 0
        if (!connected && peerRows.has(indexKey)) {
          for (const rec of peerRows.get(indexKey)) rows.push(toRow(rec, true))
          continue
        }
        await refresh(peerBee.core)
        try {
          const recs = await readRangeComplete(peerBee, ENTRY, ENTRY_END, { timeoutMs: connected ? PEER_READ_MS : 250 })
          if (recs.complete) peerRows.set(indexKey, recs.rows)
          for (const rec of recs.rows) rows.push(toRow(rec, true))
        } catch {}
      }
      return rows.sort(byNewest)
    },

    /** The entry's text as its journal holds it, open or sealed, local or remote. */
    async readText (id) {
      await ready()
      const { rec } = await getRecord(id)
      if (!rec || !rec.log) return null
      const core = coreFor(rec.log.core)
      await core.ready()
      await refresh(core)
      const to = rec.log.to === null ? core.length : rec.log.to
      debug('readText', id.slice(0, 8), 'core', rec.log.core.slice(0, 8), 'peers', core.peers.length, 'length', core.length, 'range', rec.log.from, to)
      const parts = []
      for (let i = rec.log.from; i < to; i++) {
        const t0 = Date.now()
        parts.push(await core.get(i, { timeout: BLOCK_WAIT_MS })) // fail, rather than hang, when the other device is away
        if (Date.now() - t0 > 500) debug('readText block', i, 'took', Date.now() - t0, 'ms')
      }
      return Buffer.concat(parts).toString()
    },

    /**
     * Blocks of an entry as they exist and as they arrive, for a follower, local or
     * remote. An open entry's range has no end yet, so the stream is live and stops
     * at the end line itself, which is always the range's last block.
     */
    follow (id) {
      return (async function * () {
        await ready()
        const { rec } = await getRecord(id)
        if (!rec || !rec.log) return
        const core = coreFor(rec.log.core)
        await core.ready()
        await refresh(core)
        const live = rec.log.to === null
        const opts = live ? { start: rec.log.from, live: true } : { start: rec.log.from, end: rec.log.to }
        const stream = core.createReadStream(opts)
        // Read through events rather than `for await`: leaving an async iteration of a
        // live hypercore stream awaits a close that never arrives.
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
