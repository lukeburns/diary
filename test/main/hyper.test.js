import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, appendFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createStore } from '../../src/main/files.js'
import { createHyper } from '../../src/main/hyper.js'
import { encodeEvent } from '../../src/trace/record.js'

const TZ = 'America/Los_Angeles'
const frame = (t, pos, del, ins, caret) => ({ t, d: [pos, del, ins], s: caret, e: caret, dir: 'none' })
const device = { id: 'a'.repeat(64), label: 'test-mac' }

async function seeded () {
  const root = await mkdtemp(join(tmpdir(), 'diary-hyper-'))
  const files = createStore(root)
  const a = await files.createEntry({ device: device.id, started: new Date('2026-11-06T17:00:00.000Z'), tz: TZ })
  await files.appendEvents(a.id, [frame(0, 0, 0, 'first', 5)])
  await files.finishEntry(a.id, 100)
  const b = await files.createEntry({ device: device.id, started: new Date('2026-11-07T17:00:00.000Z'), tz: TZ })
  await files.appendEvents(b.id, [frame(0, 0, 0, 'second', 6)])
  await files.finishEntry(b.id, 100)
  const c = await files.createEntry({ device: device.id, started: new Date('2026-11-08T17:00:00.000Z'), tz: TZ })
  await files.appendEvents(c.id, [frame(0, 0, 0, 'open', 4)])
  const key = randomBytes(32)
  const hyper = createHyper(join(root, 'store'), { key, device })
  await hyper.ready()
  return { root, files, hyper, key, a, b, c }
}

test('reconcile indexes every entry and blobs the finished ones; list mirrors the files', async (t) => {
  const { files, hyper, a, b, c } = await seeded()
  t.after(() => hyper.close())
  const r = await hyper.reconcile(files)
  assert.equal(r.indexed, 3)
  assert.equal(r.blobbed, 2)
  const rows = await hyper.list()
  assert.deepEqual(rows.map((x) => x.id), [c.id, b.id, a.id])
  assert.deepEqual(rows.map((x) => x.status), ['open', 'finished', 'finished'])
  assert.equal(rows[0].blob, null)
  assert.equal(rows[1].blob.device, device.id)
  assert.equal(rows[2].firstWords, 'first')
  assert.equal(rows[2].stats.keystrokes, 1)
})

test('a blob is the sealed file, byte for byte', async (t) => {
  const { files, hyper, a } = await seeded()
  t.after(() => hyper.close())
  await hyper.reconcile(files)
  const onDisk = await readFile(a.path)
  const blob = await hyper.readBlob(a.id)
  assert.ok(blob.equals(onDisk))
})

test('a second reconcile does nothing; finishing the open entry blobs it', async (t) => {
  const { files, hyper, c } = await seeded()
  t.after(() => hyper.close())
  await hyper.reconcile(files)
  assert.deepEqual(await hyper.reconcile(files), { indexed: 0, blobbed: 0, unchanged: 3 })
  await files.finishEntry(c.id, 200)
  const r = await hyper.reconcile(files)
  assert.equal(r.indexed, 1)
  assert.equal(r.blobbed, 1)
  const row = (await hyper.list()).find((x) => x.id === c.id)
  assert.equal(row.status, 'finished')
  assert.ok(row.blob)
})

test('a finished file changed on disk is re-indexed and re-blobbed', async (t) => {
  const { files, hyper, a } = await seeded()
  t.after(() => hyper.close())
  await hyper.reconcile(files)
  const before = (await hyper.list()).find((x) => x.id === a.id).blob
  // Someone edits the file by hand: the record must follow the file.
  await appendFile(a.path, encodeEvent({ t: 50, d: [5, 0, '!'], s: 6, e: 6, dir: 'none' }) + '\n')
  const r = await hyper.reconcile(files)
  assert.equal(r.indexed, 1)
  assert.equal(r.blobbed, 1)
  const after = (await hyper.list()).find((x) => x.id === a.id)
  assert.notDeepEqual(after.blob, before)
  assert.ok((await hyper.readBlob(a.id)).equals(await readFile(a.path)))
})

test('the device record carries the blobs core key', async (t) => {
  const { hyper } = await seeded()
  t.after(() => hyper.close())
  const dev = await hyper.device()
  assert.equal(dev.id, device.id)
  assert.equal(dev.label, 'test-mac')
  assert.match(dev.blobsKey, /^[0-9a-f]{64}$/)
})

test('a different key cannot read the index', async (t) => {
  const { root, files, hyper } = await seeded()
  await hyper.reconcile(files)
  await hyper.close()
  const other = createHyper(join(root, 'store'), { key: randomBytes(32), device })
  t.after(() => other.close().catch(() => {}))
  let readable = false
  try {
    await other.ready()
    const rows = await other.list()
    readable = rows.length > 0
  } catch {
    readable = false
  }
  assert.equal(readable, false)
})

test('deleting the store and reconciling again rebuilds the same list', async (t) => {
  const { root, files, hyper, key } = await seeded()
  await hyper.reconcile(files)
  const first = await hyper.list()
  await hyper.close()
  const { rm } = await import('node:fs/promises')
  await rm(join(root, 'store'), { recursive: true, force: true })
  const again = createHyper(join(root, 'store'), { key, device })
  t.after(() => again.close())
  await again.ready()
  await again.reconcile(files)
  const second = await again.list()
  assert.deepEqual(second.map((x) => [x.id, x.status, x.firstWords]), first.map((x) => [x.id, x.status, x.firstWords]))
})
