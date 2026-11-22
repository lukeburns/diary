import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createStore } from '../../src/main/files.js'
import { encodeHeader, encodeEvent } from '../../src/trace/record.js'

const TZ = 'America/Los_Angeles'
const fresh = async () => {
  const root = await mkdtemp(join(tmpdir(), 'diary-'))
  return { root, store: createStore(root) }
}
const frame = (t, pos, del, ins, caret) => ({ t, d: [pos, del, ins], s: caret, e: caret, dir: 'none' })

test('createEntry writes a header with the local start time and offset', async () => {
  const { store } = await fresh()
  const e = await store.createEntry({ device: 'dev-1', started: new Date('2026-11-08T19:09:36.000Z'), tz: TZ })
  assert.match(e.id, /^[0-9a-f]{64}$/)
  assert.equal(e.started, '2026-11-08T11:09:36.000-08:00')
  assert.equal(e.tz, TZ)
  assert.match(e.path, /\/entries\/2026\/2026-11-08T11-09-36\.000-08-00_[0-9a-f]{8}\.ndjson$/)
  const text = await readFile(e.path, 'utf8')
  assert.deepEqual(JSON.parse(text.trim()), { v: 1, id: e.id, device: 'dev-1', started: e.started, tz: TZ })
  assert.equal(store.openEntryId, e.id)
})

test('append, finish, list and read round-trip', async () => {
  const { store } = await fresh()
  const e = await store.createEntry({ device: 'dev-1', started: new Date('2026-11-08T19:09:36.000Z'), tz: TZ })
  await store.appendEvents(e.id, [frame(0, 0, 0, 'h', 1), frame(90, 1, 0, 'i', 2)])
  await store.finishEntry(e.id, 400)
  assert.equal(store.openEntryId, null)

  const list = await store.listEntries()
  assert.equal(list.length, 1)
  assert.equal(list[0].id, e.id)
  assert.equal(list[0].status, 'finished')
  assert.equal(list[0].final, 'hi')
  assert.equal(list[0].firstWords, 'hi')
  assert.equal(list[0].stats.keystrokes, 2)
  assert.equal(list[0].started, e.started)

  const read = await store.readEntry(e.id)
  assert.equal(read.events.length, 2)
  assert.equal(read.ended, true)
  assert.equal(read.endT, 400)
})

test('finishing twice writes one end line', async () => {
  const { store } = await fresh()
  const e = await store.createEntry({ device: 'dev-1', tz: TZ })
  await store.appendEvents(e.id, [frame(0, 0, 0, 'x', 1)])
  await store.finishEntry(e.id, 10)
  await store.finishEntry(e.id, 20)
  const text = await readFile(e.path, 'utf8')
  assert.equal(text.split('\n').filter((l) => l.includes('"end":true')).length, 1)
})

test('listEntries is newest first', async () => {
  const { store } = await fresh()
  const a = await store.createEntry({ device: 'd', started: new Date('2026-11-08T19:00:00.000Z'), tz: TZ })
  await store.appendEvents(a.id, [frame(0, 0, 0, 'a', 1)])
  await store.finishEntry(a.id, 1)
  const b = await store.createEntry({ device: 'd', started: new Date('2026-11-09T19:00:00.000Z'), tz: TZ })
  await store.appendEvents(b.id, [frame(0, 0, 0, 'b', 1)])
  await store.finishEntry(b.id, 1)
  const list = await store.listEntries()
  assert.deepEqual(list.map((x) => x.id), [b.id, a.id])
})

test('an entry whose final text is empty lists its dead text, marked', async () => {
  const { store } = await fresh()
  const e = await store.createEntry({ device: 'd', tz: TZ })
  await store.appendEvents(e.id, [frame(0, 0, 0, 'abc', 3), frame(50, 0, 3, '', 0)])
  await store.finishEntry(e.id, 60)
  const [row] = await store.listEntries()
  assert.equal(row.final, '')
  assert.equal(row.firstWords, '…abc')
})

async function rawFile (root, name, lines) {
  await mkdir(join(root, 'entries', '2026'), { recursive: true })
  const path = join(root, 'entries', '2026', name)
  await writeFile(path, lines.join('\n') + '\n')
  return path
}

test('sealUnsealed seals files without an end line at their last event, once', async () => {
  const { root, store } = await fresh()
  const header = { id: 'f'.repeat(64), device: 'd', started: '2026-11-08T11:09:36.000-08:00', tz: TZ }
  await rawFile(root, '2026-11-08T11-09-36.000-08-00_ffffffff.ndjson', [
    encodeHeader(header), encodeEvent(frame(0, 0, 0, 'h', 1)), encodeEvent(frame(90, 1, 0, 'i', 2))
  ])
  assert.deepEqual(await store.sealUnsealed(), [header.id])
  const read = await store.readEntry(header.id)
  assert.equal(read.ended, true)
  assert.equal(read.endT, 90)
  assert.deepEqual(await store.sealUnsealed(), [])
  const [row] = await store.listEntries()
  assert.equal(row.status, 'finished')
})

test('appending to a finished entry is refused', async () => {
  const { store } = await fresh()
  const e = await store.createEntry({ device: 'd', tz: TZ })
  await store.appendEvents(e.id, [frame(0, 0, 0, 'a', 1)])
  await store.finishEntry(e.id, 10)
  await assert.rejects(store.appendEvents(e.id, [frame(20, 1, 0, 'b', 2)]), /finished/)
  const read = await store.readEntry(e.id)
  assert.equal(read.events.length, 1)
})

test('appends issued without awaiting land in order', async () => {
  const { store } = await fresh()
  const e = await store.createEntry({ device: 'd', tz: TZ })
  const batches = []
  for (let i = 0; i < 60; i++) batches.push(store.appendEvents(e.id, [frame(i * 10, i, 0, String.fromCharCode(97 + (i % 26)), i + 1)]))
  await Promise.all(batches)
  const read = await store.readEntry(e.id)
  assert.deepEqual(read.events.map((ev) => ev.t), Array.from({ length: 60 }, (_, i) => i * 10))
})

test('finishing writes the final text beside the entry', async () => {
  const { store } = await fresh()
  const e = await store.createEntry({ device: 'd', tz: TZ })
  await store.appendEvents(e.id, [frame(0, 0, 0, 'hi', 2)])
  await store.finishEntry(e.id, 5)
  const txt = await readFile(e.path.replace(/\.ndjson$/, '.txt'), 'utf8')
  assert.equal(txt, 'hi\n')
})

test('an entry with no events is removed at finish instead of sealed', async () => {
  const { store } = await fresh()
  const e = await store.createEntry({ device: 'd', tz: TZ })
  await store.finishEntry(e.id, 3)
  await assert.rejects(readFile(e.path), /ENOENT/)
  assert.deepEqual(await store.listEntries(), [])
})

test('a header-only file is removed by sealUnsealed, not sealed', async () => {
  const { root, store } = await fresh()
  const header = { id: 'c'.repeat(64), device: 'd', started: '2026-11-08T11:09:36.000-08:00', tz: TZ }
  const path = await rawFile(root, '2026-11-08T11-09-36.000-08-00_cccccccc.ndjson', [encodeHeader(header)])
  assert.deepEqual(await store.sealUnsealed(), [])
  await assert.rejects(readFile(path), /ENOENT/)
})

test('one unparsable file is skipped, the rest still list and seal', async () => {
  const { root, store } = await fresh()
  const good = { id: 'a'.repeat(64), device: 'd', started: '2026-11-08T11:09:36.000-08:00', tz: TZ }
  await rawFile(root, '2026-11-08T11-09-36.000-08-00_aaaaaaaa.ndjson', [encodeHeader(good), encodeEvent(frame(0, 0, 0, 'ok', 2))])
  await rawFile(root, '2026-11-08T12-00-00.000-08-00_bbbbbbbb.ndjson', ['{"v":1,"id":"' + 'b'.repeat(64) + '","started":"2026-11-08T12:00:00.000-08:00","tz":"' + TZ + '"}', 'this line is not json', encodeEvent(frame(0, 0, 0, 'x', 1))])
  assert.deepEqual(await store.sealUnsealed(), [good.id])
  const list = await store.listEntries()
  assert.deepEqual(list.map((r) => r.id), [good.id])
  assert.equal(list[0].status, 'finished')
})

test('finishEntry on a truncated file repairs by truncation and seals cleanly', async () => {
  const { root, store } = await fresh()
  const header = { id: 'd'.repeat(64), device: 'd', started: '2026-11-08T11:09:36.000-08:00', tz: TZ }
  const path = await rawFile(root, '2026-11-08T11-09-36.000-08-00_dddddddd.ndjson', [encodeHeader(header), encodeEvent(frame(0, 0, 0, 'hé', 2))])
  await writeFile(path, '{"t":500,"d":[2,0', { flag: 'a' })
  await store.finishEntry(header.id, 600)
  const read = await store.readEntry(header.id)
  assert.equal(read.truncated, false)
  assert.equal(read.ended, true)
  assert.equal(read.endT, 600)
  assert.equal(read.events.length, 1)
})

test('a truncated last line is sealed at the last complete event', async () => {
  const { root, store } = await fresh()
  const header = { id: 'e'.repeat(64), device: 'd', started: '2026-11-08T11:09:36.000-08:00', tz: TZ }
  const path = await rawFile(root, '2026-11-08T11-09-36.000-08-00_eeeeeeee.ndjson', [
    encodeHeader(header), encodeEvent(frame(0, 0, 0, 'h', 1))
  ])
  await writeFile(path, '{"t":500,"d":[1,0', { flag: 'a' })
  assert.deepEqual(await store.sealUnsealed(), [header.id])
  const read = await store.readEntry(header.id)
  assert.equal(read.events.length, 1)
  assert.equal(read.endT, 0)
  assert.equal(read.truncated, false, 'the sealed file must parse cleanly')
})

test('an entry can be created with a given id and an origin, which its header and row carry', async () => {
  const { mkdtemp } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { readFile } = await import('node:fs/promises')
  const root = await mkdtemp(join(tmpdir(), 'diary-origin-'))
  const store = createStore(root)
  const id = 'f'.repeat(64)
  const e = await store.createEntry({ device: 'd'.repeat(64), started: new Date('2024-06-24T02:13:21.000Z'), tz: 'America/Los_Angeles', id, origin: 'the earlier app' })
  assert.equal(e.id, id)
  assert.ok(e.path.endsWith('_ffffffff.ndjson'))
  const header = JSON.parse((await readFile(e.path, 'utf8')).split('\n')[0])
  assert.equal(header.origin, 'the earlier app')
  await store.appendEvents(id, [{ t: 0, d: [0, 0, 'hi'], s: 2, e: 2, dir: 'none' }])
  await store.finishEntry(id, 10)
  const row = (await store.listEntries()).find((r) => r.id === id)
  assert.equal(row.origin, 'the earlier app')
  // the same id again is refused rather than duplicated
  await assert.rejects(store.createEntry({ device: 'd'.repeat(64), started: new Date('2024-06-24T02:13:21.000Z'), tz: 'America/Los_Angeles', id, origin: 'the earlier app' }), /EEXIST/)
})

test('sealUnsealed leaves a file open when asked to keep it, and remembers it as the open entry', async () => {
  const { root, store } = await fresh()
  const keep = { id: 'e'.repeat(64), device: 'd', started: '2026-11-08T11:09:36.000-08:00', tz: TZ }
  const seal = { id: 'f'.repeat(64), device: 'd', started: '2026-11-07T11:09:36.000-08:00', tz: TZ }
  await rawFile(root, '2026-11-08T11-09-36.000-08-00_eeeeeeee.ndjson', [encodeHeader(keep), encodeEvent(frame(0, 0, 0, 'still going', 11))])
  await rawFile(root, '2026-11-07T11-09-36.000-08-00_ffffffff.ndjson', [encodeHeader(seal), encodeEvent(frame(0, 0, 0, 'yesterday', 9))])
  const sealed = await store.sealUnsealed({ keep: (parsed) => parsed.header.id === keep.id })
  assert.deepEqual(sealed, [seal.id])
  assert.equal(store.openEntryId, keep.id)
  const rows = await store.listEntries()
  assert.equal(rows.find((r) => r.id === keep.id).status, 'open')
  assert.equal(rows.find((r) => r.id === seal.id).status, 'finished')
  // The kept entry goes on taking events.
  await store.appendEvents(keep.id, [frame(5000, 11, 0, ' on', 14)])
  assert.equal((await store.readEntry(keep.id)).events.length, 2)
})
