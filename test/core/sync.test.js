import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import createTestnet from 'hyperdht/testnet.js'
import { createStore } from '../../src/main/files.js'
import { createHyper } from '../../src/core/hyper.js'
import { createSync, topicFor } from '../../src/core/sync.js'
import { encodeEvent, encodeEnd } from '../../src/trace/record.js'

const TZ = 'America/Los_Angeles'
const frame = (t, pos, del, ins, caret) => ({ t, d: [pos, del, ins], s: caret, e: caret, dir: 'none' })
const lines = (events) => events.map(encodeEvent).join('\n') + '\n'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function device (name, key, bootstrap) {
  const root = await mkdtemp(join(tmpdir(), `diary-${name}-`))
  const files = createStore(root)
  const dev = { id: randomBytes(32).toString('hex'), label: name }
  const hyper = createHyper(join(root, 'store'), { key, device: dev })
  await hyper.ready()
  const sync = createSync({ hyper, key, bootstrap })
  const describe = async () => ({ id: dev.id, label: name, indexKey: await hyper.indexKey(), journalKey: await hyper.journalKey() })
  return { root, files, device: dev, hyper, sync, describe }
}

async function finished (x, startedIso, text) {
  const e = await x.files.createEntry({ device: x.device.id, started: new Date(startedIso), tz: TZ })
  await x.files.appendEvents(e.id, [frame(0, 0, 0, text, text.length)])
  await x.files.finishEntry(e.id, 500)
  await x.hyper.reconcile(x.files)
  return e
}

async function until (fn, ms = 8000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await fn()) return true
    await sleep(50)
  }
  return false
}

test('the topic is derived from the key and stable', () => {
  const key = randomBytes(32)
  assert.ok(topicFor(key).equals(topicFor(key)))
  assert.equal(topicFor(key).length, 32)
  assert.ok(!topicFor(key).equals(topicFor(randomBytes(32))))
})

test('two devices on a swarm see each other\'s entries and follow a live one', async (t) => {
  const net = await createTestnet(3)
  const key = randomBytes(32)
  const a = await device('laptop', key, net.bootstrap)
  const b = await device('phone', key, net.bootstrap)
  t.after(async () => { await a.sync.stop(); await b.sync.stop(); await a.hyper.close(); await b.hyper.close(); await net.destroy() })

  await a.hyper.addPeer(await b.describe())
  await b.hyper.addPeer(await a.describe())
  const ea = await finished(a, '2026-11-06T17:00:00.000Z', 'from the laptop')

  await a.sync.start()
  await b.sync.start()
  assert.ok(await until(() => a.sync.connections > 0 && b.sync.connections > 0), 'devices should connect')

  assert.ok(await until(async () => (await b.hyper.listAll()).some((r) => r.id === ea.id)), 'B should list A\'s entry')
  assert.equal(await b.hyper.readText(ea.id), await readFile(ea.path, 'utf8'))

  // A writes; B follows live.
  const e = await a.files.createEntry({ device: a.device.id, started: new Date('2026-11-10T17:00:00.000Z'), tz: TZ })
  await a.hyper.begin(e, await readFile(e.path, 'utf8'), a.root)
  assert.ok(await until(async () => (await b.hyper.listAll()).some((r) => r.id === e.id && r.status === 'open')), 'B should see the open entry')
  const seen = []
  const follower = (async () => { for await (const block of b.hyper.follow(e.id)) seen.push(block.toString()) })()
  const b1 = [frame(0, 0, 0, 'li', 2)]
  const b2 = [frame(800, 2, 0, 've', 4)]
  await a.files.appendEvents(e.id, b1); await a.hyper.appendBatch(e.id, lines(b1))
  await a.files.appendEvents(e.id, b2); await a.hyper.appendBatch(e.id, lines(b2))
  await a.files.finishEntry(e.id, 1000)
  await a.hyper.end(e.id, encodeEnd(1000) + '\n', a.files)
  await Promise.race([follower, sleep(8000).then(() => { throw new Error('follower did not finish') })])
  assert.equal(seen.join(''), await readFile(e.path, 'utf8'))

  // Both writing at once: the union shows both open entries, each on its device.
  const oa = await a.files.createEntry({ device: a.device.id, started: new Date('2026-11-11T17:00:00.000Z'), tz: TZ })
  await a.hyper.begin(oa, await readFile(oa.path, 'utf8'), a.root)
  const ob = await b.files.createEntry({ device: b.device.id, started: new Date('2026-11-11T17:00:01.000Z'), tz: TZ })
  await b.hyper.begin(ob, await readFile(ob.path, 'utf8'), b.root)
  assert.ok(await until(async () => {
    const rows = await a.hyper.listAll()
    return rows.some((r) => r.id === oa.id && r.status === 'open' && !r.remote) && rows.some((r) => r.id === ob.id && r.status === 'open' && r.remote)
  }), 'A should see both open entries')
})

test('a device that leaves and returns catches up', async (t) => {
  const net = await createTestnet(3)
  const key = randomBytes(32)
  const a = await device('laptop', key, net.bootstrap)
  const b = await device('phone', key, net.bootstrap)
  t.after(async () => { await a.sync.stop().catch(() => {}); await b.sync.stop().catch(() => {}); await a.hyper.close(); await b.hyper.close(); await net.destroy() })
  await a.hyper.addPeer(await b.describe())
  await b.hyper.addPeer(await a.describe())
  await a.sync.start()
  await b.sync.start()
  assert.ok(await until(() => a.sync.connections > 0))

  await b.sync.stop()
  const late = await finished(a, '2026-11-12T17:00:00.000Z', 'written while the phone was away')
  await sleep(200)

  b.sync = createSync({ hyper: b.hyper, key, bootstrap: net.bootstrap })
  await b.sync.start()
  assert.ok(await until(async () => (await b.hyper.listAll()).some((r) => r.id === late.id)), 'B should catch up after returning')
  assert.equal(await b.hyper.readText(late.id), await readFile(late.path, 'utf8'))
})
