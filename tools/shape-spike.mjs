// Which shape suits a diary of many entries that must stream linearly while being written?
//   A: one hypercore per entry (named cores in a corestore)
//   B: one journal hypercore per device, entries as block ranges
// Measures, for N entries of ~40 batches each: write time, cold open + list time, disk size,
// and whether a live reader sees blocks as they are appended.
import { mkdtemp, readdir, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Corestore from 'corestore'
import Hyperbee from 'hyperbee'

const N = Number(process.argv[2] || 1000)
const BATCHES = 40
const batch = (i) => Buffer.from(JSON.stringify({ t: i * 1000, d: [i, 0, 'x'.repeat(40)], s: i + 1, e: i + 1, dir: 'none' }) + '\n')

async function dirSize (dir) {
  let total = 0
  for (const name of await readdir(dir, { recursive: true })) {
    try { const s = await stat(join(dir, name)); if (s.isFile()) total += s.size } catch {}
  }
  return total
}

async function shapeA () {
  const dir = await mkdtemp(join(tmpdir(), 'shape-a-'))
  const store = new Corestore(dir)
  await store.ready()
  const bee = new Hyperbee(store.get({ name: 'index' }), { keyEncoding: 'utf-8', valueEncoding: 'json' })
  await bee.ready()
  let t = Date.now()
  for (let i = 0; i < N; i++) {
    const core = store.get({ name: `entry-${i}` })
    await core.ready()
    for (let b = 0; b < BATCHES; b++) await core.append(batch(b))
    await bee.put(`entry/${i}`, { key: core.key.toString('hex'), length: core.length })
    await core.close()
  }
  const writeMs = Date.now() - t
  await store.close()

  t = Date.now()
  const store2 = new Corestore(dir)
  await store2.ready()
  const bee2 = new Hyperbee(store2.get({ name: 'index' }), { keyEncoding: 'utf-8', valueEncoding: 'json' })
  await bee2.ready()
  let n = 0
  for await (const _ of bee2.createReadStream({ gte: 'entry/', lt: 'entry0' })) n++
  const listMs = Date.now() - t
  // Read one entry fully
  t = Date.now()
  const rec = (await bee2.get('entry/500')).value
  const core = store2.get(Buffer.from(rec.key, 'hex'))
  await core.ready()
  let bytes = 0
  for (let i = 0; i < core.length; i++) bytes += (await core.get(i)).length
  const readOneMs = Date.now() - t
  await store2.close()
  return { shape: 'A one core per entry', writeMs, listMs, n, readOneMs, bytes, disk: await dirSize(dir) }
}

async function shapeB () {
  const dir = await mkdtemp(join(tmpdir(), 'shape-b-'))
  const store = new Corestore(dir)
  await store.ready()
  const journal = store.get({ name: 'journal' })
  const bee = new Hyperbee(store.get({ name: 'index' }), { keyEncoding: 'utf-8', valueEncoding: 'json' })
  await Promise.all([journal.ready(), bee.ready()])
  let t = Date.now()
  for (let i = 0; i < N; i++) {
    const from = journal.length
    for (let b = 0; b < BATCHES; b++) await journal.append(batch(b))
    await bee.put(`entry/${i}`, { from, to: journal.length })
  }
  const writeMs = Date.now() - t
  await store.close()

  t = Date.now()
  const store2 = new Corestore(dir)
  await store2.ready()
  const bee2 = new Hyperbee(store2.get({ name: 'index' }), { keyEncoding: 'utf-8', valueEncoding: 'json' })
  await bee2.ready()
  let n = 0
  for await (const _ of bee2.createReadStream({ gte: 'entry/', lt: 'entry0' })) n++
  const listMs = Date.now() - t
  t = Date.now()
  const rec = (await bee2.get('entry/500')).value
  const journal2 = store2.get({ name: 'journal' })
  await journal2.ready()
  let bytes = 0
  for (let i = rec.from; i < rec.to; i++) bytes += (await journal2.get(i)).length
  const readOneMs = Date.now() - t

  // Live: a reader stream opened at the tail sees appends as they happen.
  const seen = []
  const live = journal2.createReadStream({ start: journal2.length, live: true })
  const reading = (async () => { for await (const block of live) { seen.push(block.length); if (seen.length === 3) break } })()
  for (let b = 0; b < 3; b++) { await journal2.append(batch(100 + b)); await new Promise((r) => setTimeout(r, 5)) }
  await Promise.race([reading, new Promise((r) => setTimeout(r, 2000))])
  live.destroy()
  await store2.close()
  return { shape: 'B one journal per device', writeMs, listMs, n, readOneMs, bytes, liveBlocksSeen: seen.length, disk: await dirSize(dir) }
}

console.log(JSON.stringify(await shapeA()))
console.log(JSON.stringify(await shapeB()))
