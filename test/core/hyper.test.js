import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, appendFile, rm } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createStore } from '../../src/main/files.js'
import { createHyper } from '../../src/core/hyper.js'
import { encodeHeader, encodeEvent } from '../../src/trace/record.js'

const TZ = 'America/Los_Angeles'
const frame = (t, pos, del, ins, caret) => ({ t, d: [pos, del, ins], s: caret, e: caret, dir: 'none' })
const device = { id: 'a'.repeat(64), label: 'test-mac' }
const lines = (events) => events.map(encodeEvent).join('\n') + '\n'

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

test('reconcile indexes every entry and appends the sealed ones to the journal; list mirrors the files', async (t) => {
  const { files, hyper, a, b, c } = await seeded()
  t.after(() => hyper.close())
  const r = await hyper.reconcile(files)
  assert.equal(r.indexed, 3)
  assert.equal(r.appended, 2)
  const rows = await hyper.list()
  assert.deepEqual(rows.map((x) => x.id), [c.id, b.id, a.id])
  assert.deepEqual(rows.map((x) => x.status), ['open', 'finished', 'finished'])
  assert.equal(rows[0].log.to, null, 'the open entry has a live range, after the sealed ones')
  assert.ok(rows[0].log.from >= rows[1].log.to)
  assert.ok(rows[1].log.to > rows[1].log.from)
  assert.equal(rows[2].firstWords, 'first')
  assert.equal(rows[2].stats.keystrokes, 1)
})

test('the journal range is the sealed file, byte for byte', async (t) => {
  const { files, hyper, a } = await seeded()
  t.after(() => hyper.close())
  await hyper.reconcile(files)
  assert.equal(await hyper.readText(a.id), await readFile(a.path, 'utf8'))
})

test('a second reconcile does nothing; finishing the open entry appends it', async (t) => {
  const { files, hyper, c } = await seeded()
  t.after(() => hyper.close())
  await hyper.reconcile(files)
  assert.deepEqual(await hyper.reconcile(files), { indexed: 0, appended: 0, unchanged: 3 })
  await files.finishEntry(c.id, 200)
  const r = await hyper.reconcile(files)
  assert.equal(r.indexed, 1)
  assert.equal(r.appended, 1)
  const row = (await hyper.list()).find((x) => x.id === c.id)
  assert.equal(row.status, 'finished')
  assert.ok(row.log)
})

test('a finished file changed on disk gets a fresh range', async (t) => {
  const { files, hyper, a } = await seeded()
  t.after(() => hyper.close())
  await hyper.reconcile(files)
  const before = (await hyper.list()).find((x) => x.id === a.id).log
  await appendFile(a.path, encodeEvent({ t: 50, d: [5, 0, '!'], s: 6, e: 6, dir: 'none' }) + '\n')
  const r = await hyper.reconcile(files)
  assert.equal(r.indexed, 1)
  const after = (await hyper.list()).find((x) => x.id === a.id).log
  assert.ok(after.from >= before.to, 'the new range comes after the old one; nothing is rewritten')
  assert.equal(await hyper.readText(a.id), await readFile(a.path, 'utf8'))
})

test('a long file is split across blocks and still reads back whole', async (t) => {
  const { root, files, hyper } = await seeded()
  t.after(() => hyper.close())
  const e = await files.createEntry({ device: device.id, started: new Date('2026-11-09T17:00:00.000Z'), tz: TZ })
  const many = Array.from({ length: 230 }, (_, i) => frame(i * 100, i, 0, 'x', i + 1))
  await files.appendEvents(e.id, many)
  await files.finishEntry(e.id, 99999)
  await hyper.reconcile(files)
  const row = (await hyper.list()).find((x) => x.id === e.id)
  assert.ok(row.log.to - row.log.from >= 5, `expected several blocks, got ${row.log.to - row.log.from}`)
  assert.equal(await hyper.readText(e.id), await readFile(e.path, 'utf8'))
  void root
})

test('live mirror: begin, batches and end reproduce the file, and a follower sees blocks as they land', async (t) => {
  const { root, files, hyper } = await seeded()
  t.after(() => hyper.close())
  await hyper.reconcile(files)
  const e = await files.createEntry({ device: device.id, started: new Date('2026-11-10T17:00:00.000Z'), tz: TZ })
  const header = (await readFile(e.path, 'utf8'))
  await hyper.begin(e, header, root)

  const seen = []
  const follower = (async () => { for await (const block of hyper.follow(e.id)) seen.push(block.toString()) })()

  const b1 = [frame(0, 0, 0, 'li', 2)]
  const b2 = [frame(900, 2, 0, 've', 4), { t: 950, p: { open: 'other' } }]
  await files.appendEvents(e.id, b1)
  await hyper.appendBatch(e.id, lines(b1))
  await files.appendEvents(e.id, b2)
  await hyper.appendBatch(e.id, lines(b2))
  assert.equal(await hyper.readText(e.id), await readFile(e.path, 'utf8'), 'open entry mirrors the file so far')

  await files.finishEntry(e.id, 1000)
  await hyper.end(e.id, files)
  await follower
  assert.equal(seen.join(''), await readFile(e.path, 'utf8'))
  assert.equal(seen.length, 4, 'header, two batches, end')

  const row = (await hyper.list()).find((x) => x.id === e.id)
  assert.equal(row.status, 'finished')
  assert.equal(row.final, 'live')
  assert.deepEqual(row.presence, ['other'])
  assert.deepEqual(await hyper.reconcile(files), { indexed: 0, appended: 0, unchanged: 4 })
})

test('the device record carries the journal key', async (t) => {
  const { hyper } = await seeded()
  t.after(() => hyper.close())
  const dev = await hyper.device()
  assert.equal(dev.id, device.id)
  assert.equal(dev.label, 'test-mac')
  assert.match(dev.journalKey, /^[0-9a-f]{64}$/)
  assert.equal(dev.journalKey, await hyper.journalKey())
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
    readable = (await other.list()).length > 0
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
  await rm(join(root, 'store'), { recursive: true, force: true })
  const again = createHyper(join(root, 'store'), { key, device })
  t.after(() => again.close())
  await again.ready()
  await again.reconcile(files)
  const second = await again.list()
  assert.deepEqual(second.map((x) => [x.id, x.status, x.firstWords]), first.map((x) => [x.id, x.status, x.firstWords]))
})

void encodeHeader

test('reconcile imports a sealed entry whose record predates the journal, though its file is unchanged', async (t) => {
  const { root, files, hyper, key, a } = await seeded()
  await hyper.reconcile(files)
  const before = (await hyper.list()).find((r) => r.id === a.id)
  assert.ok(before.log, 'the fresh import has a range')
  await hyper.close()

  // An index written before journals existed: the same record, without a range.
  const { default: Corestore } = await import('corestore')
  const { default: Hyperbee } = await import('hyperbee')
  const store = new Corestore(join(root, 'store'))
  const bee = new Hyperbee(store.get({ name: 'index', encryption: { key } }), { keyEncoding: 'utf-8', valueEncoding: 'json' })
  await bee.ready()
  const node = await bee.get('entry/' + a.id)
  const old = { ...node.value }
  delete old.log
  await bee.put('entry/' + a.id, old)
  await store.close()

  const again = createHyper(join(root, 'store'), { key, device })
  await again.ready()
  t.after(() => again.close())
  assert.equal((await again.list()).find((r) => r.id === a.id).log, null, 'the old record has no range')
  await again.reconcile(files)
  const after = (await again.list()).find((r) => r.id === a.id)
  assert.ok(after.log, 'reconcile gave the old record a range')
  assert.equal(await again.readText(a.id), await readFile(files.pathOf ? await files.pathOf(a.id) : after.path, 'utf8'))
})

test('reconcile gives this device\'s open entry a live range, so batches follow and a follower sees them', async (t) => {
  const { files, hyper, c } = await seeded()
  t.after(() => hyper.close())
  await hyper.reconcile(files)
  const row = (await hyper.list()).find((x) => x.id === c.id)
  assert.ok(row.log, 'the open entry has a range')
  assert.equal(row.log.to, null, 'and it is live')
  assert.equal(await hyper.readText(c.id), await readFile(c.path, 'utf8'), 'the range holds the file so far')

  const seen = []
  const follower = (async () => { for await (const block of hyper.follow(c.id)) seen.push(block.toString()) })()
  const more = [frame(3000, 4, 0, ' again', 10)]
  await files.appendEvents(c.id, more)
  await hyper.appendBatch(c.id, lines(more))
  await files.finishEntry(c.id, 4000)
  await hyper.end(c.id, files)
  await follower
  assert.equal(seen.join(''), await readFile(c.path, 'utf8'))
  assert.equal((await hyper.list()).find((x) => x.id === c.id).final, 'open again')
})

test('end heals a live range the journal missed a batch of', async (t) => {
  const { root, files, hyper } = await seeded()
  t.after(() => hyper.close())
  await hyper.reconcile(files)
  const e = await files.createEntry({ device: device.id, started: new Date('2026-11-10T17:00:00.000Z'), tz: TZ })
  await hyper.begin(e, await readFile(e.path, 'utf8'), root)
  const b1 = [frame(0, 0, 0, 'one', 3)]
  const b2 = [frame(500, 3, 0, ' two', 7)]
  await files.appendEvents(e.id, b1)
  await hyper.appendBatch(e.id, lines(b1))
  await files.appendEvents(e.id, b2) // this batch never reaches the journal
  await files.finishEntry(e.id, 1000)
  await hyper.end(e.id, files)
  assert.equal(await hyper.readText(e.id), await readFile(e.path, 'utf8'), 'the journal holds the whole file')
  const row = (await hyper.list()).find((x) => x.id === e.id)
  assert.equal(row.status, 'finished')
  assert.equal(row.final, 'one two')
})

test('reconcile closes a live range whose file was sealed behind it', async (t) => {
  const { files, hyper, c } = await seeded()
  t.after(() => hyper.close())
  await hyper.reconcile(files)
  const live = (await hyper.list()).find((x) => x.id === c.id).log
  await files.finishEntry(c.id, 200) // sealed by startup housekeeping; nobody called end
  const r = await hyper.reconcile(files)
  assert.equal(r.indexed, 1)
  const row = (await hyper.list()).find((x) => x.id === c.id)
  assert.equal(row.status, 'finished')
  assert.equal(row.log.from, live.from, 'the live range is completed, not copied again')
  assert.equal(row.log.to, live.from + 3, 'header, batch, end')
  assert.equal(await hyper.readText(c.id), await readFile(c.path, 'utf8'))
})
