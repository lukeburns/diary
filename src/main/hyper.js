/**
 * The Holepunch layer: derived from the files, rebuildable from them.
 *
 *   index   Hyperbee   entry/<id>  → record (header fields, status, stats, text, presence, blob, file stamp)
 *                      device/<id> → { id, label, blobsKey }
 *   blobs   Hyperblobs one core per device; each sealed entry's NDJSON appended once
 *
 * Both cores are block-encrypted with one key. Nothing here replicates yet; the
 * shapes are the ones a paired device would read later.
 */
import { stat, readFile } from 'node:fs/promises'
import { relative } from 'node:path'
import Corestore from 'corestore'
import Hyperbee from 'hyperbee'
import Hyperblobs from 'hyperblobs'
import { rowFromParsed } from './files.js'

const ENTRY = 'entry/'
const ENTRY_END = 'entry0' // '/' + 1

export function createHyper (storeDir, { key, device }) {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error('hyper: key must be 32 bytes')
  const store = new Corestore(storeDir)
  let bee = null
  let blobs = null
  let blobsCore = null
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
      blobsCore = store.get({ name: 'blobs-' + device.id, encryption: { key } })
      await Promise.all([indexCore.ready(), blobsCore.ready()])
      bee = new Hyperbee(indexCore, { keyEncoding: 'utf-8', valueEncoding: 'json' })
      await bee.ready()
      blobs = new Hyperblobs(blobsCore)
      const rec = { id: device.id, label: device.label, blobsKey: blobsCore.key.toString('hex') }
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

  function toRow (rec, root) {
    return {
      id: rec.id, device: rec.device, started: rec.started, tz: rec.tz, status: rec.status,
      final: rec.final, firstWords: rec.firstWords, stats: rec.stats,
      path: rec.path, blob: rec.blob || null, presence: rec.presence || []
    }
  }

  return {
    ready,

    /** Bring the index up to date with the files. Only changed files are read. */
    reconcile (fileStore) {
      return serial(async () => {
        await ready()
        const byPath = new Map()
        for (const rec of await records()) byPath.set(rec.path, rec)
        const root = fileStore.root
        let indexed = 0
        let blobbed = 0
        let unchanged = 0
        for (const path of await fileStore.listFiles()) {
          const st = await stat(path)
          const file = { size: st.size, mtimeMs: st.mtimeMs }
          const rel = relative(root, path)
          const prev = byPath.get(rel)
          if (prev && prev.file && prev.file.size === file.size && prev.file.mtimeMs === file.mtimeMs) {
            unchanged++
            continue
          }
          let parsed
          try {
            parsed = await fileStore.readPath(path)
          } catch {
            continue // unparsable files are the file store's problem to report
          }
          if (!parsed.header?.id) continue
          const row = rowFromParsed(path, parsed)
          let blob = null
          if (parsed.ended) {
            const id = await blobs.put(await readFile(path))
            blob = { device: device.id, id }
            blobbed++
          }
          const presence = [...new Set(parsed.events.filter((e) => e.p && e.p.open).map((e) => e.p.open))]
          await bee.put(ENTRY + row.id, {
            id: row.id, device: row.device, started: row.started, tz: row.tz, status: row.status,
            stats: row.stats, firstWords: row.firstWords, final: row.final,
            presence, blob, file, path: rel
          })
          indexed++
        }
        return { indexed, blobbed, unchanged }
      })
    },

    async list () {
      await ready()
      const rows = (await records()).map(toRow)
      rows.sort((a, b) => Date.parse(b.started) - Date.parse(a.started))
      return rows
    },

    async readBlob (id) {
      await ready()
      const rec = await bee.get(ENTRY + id)
      if (!rec || !rec.value.blob) return null
      return blobs.get(rec.value.blob.id)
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
