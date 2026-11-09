import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import createTestnet from 'hyperdht/testnet.js'
import Hyperswarm from 'hyperswarm'
import { createStore } from '../../src/main/files.js'
import { createHyper, peekKeys } from '../../src/core/hyper.js'
import { createSync } from '../../src/core/sync.js'
import { createInviter, acceptInvite } from '../../src/core/pairing.js'

const TZ = 'America/Los_Angeles'
const frame = (t, pos, del, ins, caret) => ({ t, d: [pos, del, ins], s: caret, e: caret, dir: 'none' })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until (fn, ms = 10000) {
  const end = Date.now() + ms
  while (Date.now() < end) { if (await fn()) return true; await sleep(50) }
  return false
}

test('a fresh device pairs by invite and both sides end up as each other\'s peers under one key', async (t) => {
  const net = await createTestnet(3)
  const key = randomBytes(32)

  // The laptop: an existing diary with one entry, syncing.
  const rootA = await mkdtemp(join(tmpdir(), 'diary-laptop-'))
  const filesA = createStore(rootA)
  const devA = { id: randomBytes(32).toString('hex'), label: 'laptop' }
  const hyperA = createHyper(join(rootA, 'store'), { key, device: devA })
  await hyperA.ready()
  const e = await filesA.createEntry({ device: devA.id, started: new Date('2026-11-06T17:00:00.000Z'), tz: TZ })
  await filesA.appendEvents(e.id, [frame(0, 0, 0, 'hello phone', 11)])
  await filesA.finishEntry(e.id, 500)
  await hyperA.reconcile(filesA)
  const syncA = createSync({ hyper: hyperA, key, bootstrap: net.bootstrap })
  await syncA.start()
  const inviter = createInviter({ swarm: syncA.swarm, hyper: hyperA, key })

  // The phone: nothing yet but a device id and the keys its cores will have.
  const rootB = await mkdtemp(join(tmpdir(), 'diary-phone-'))
  const devB = { id: randomBytes(32).toString('hex'), label: 'phone' }
  const keysB = await peekKeys(join(rootB, 'store'), devB)
  const swarmB = new Hyperswarm({ bootstrap: net.bootstrap })

  t.after(async () => {
    await inviter.close().catch(() => {})
    await syncA.stop().catch(() => {})
    await swarmB.destroy().catch(() => {})
    await hyperA.close()
    await net.destroy()
  })

  const { text, paired } = await inviter.invite()
  assert.match(text, /^[a-z0-9]+$/, 'z32 text')

  const result = await acceptInvite({ swarm: swarmB, text, device: devB, indexKey: keysB.indexKey, journalKey: keysB.journalKey })
  assert.ok(result.diaryKey.equals(key), 'the phone receives the diary key')
  assert.equal(result.inviterIndexKey, await hyperA.indexKey())

  const peerSeenByA = await paired
  assert.equal(peerSeenByA.id, devB.id)
  assert.deepEqual((await hyperA.peers()).map((p) => [p.id, p.label, p.indexKey, p.journalKey]), [[devB.id, 'phone', keysB.indexKey, keysB.journalKey]])

  // The phone opens its cores under the diary key, records the laptop, and syncs.
  const hyperB = createHyper(join(rootB, 'store'), { key: result.diaryKey, device: devB })
  await hyperB.ready()
  assert.equal(await hyperB.indexKey(), keysB.indexKey, 'keys peeked before pairing are the keys the cores have')
  await hyperB.addPeer({ indexKey: result.inviterIndexKey })
  const syncB = createSync({ hyper: hyperB, key: result.diaryKey, bootstrap: net.bootstrap, swarm: swarmB })
  await syncB.start()
  t.after(async () => { await syncB.stop().catch(() => {}); await hyperB.close() })

  assert.ok(await until(async () => (await hyperB.listAll()).some((r) => r.id === e.id)), 'the phone lists the laptop\'s entry')
  assert.equal(await hyperB.readText(e.id), await readFile(e.path, 'utf8'))
  const [laptop] = await hyperB.peers()
  assert.equal(laptop.id, devA.id)
  assert.equal(laptop.label, 'laptop')
  assert.equal(laptop.journalKey, await hyperA.journalKey())

  // And the other way: the phone writes, the laptop sees it.
  const filesB = createStore(rootB)
  const eb = await filesB.createEntry({ device: devB.id, started: new Date('2026-11-09T17:00:00.000Z'), tz: TZ })
  await filesB.appendEvents(eb.id, [frame(0, 0, 0, 'hello laptop', 12)])
  await filesB.finishEntry(eb.id, 500)
  await hyperB.reconcile(filesB)
  assert.ok(await until(async () => (await hyperA.listAll()).some((r) => r.id === eb.id)), 'the laptop lists the phone\'s entry')
  assert.equal(await hyperA.readText(eb.id), await readFile(eb.path, 'utf8'))
})

test('an invite admits one device; a second use is refused', async (t) => {
  const net = await createTestnet(3)
  const key = randomBytes(32)
  const rootA = await mkdtemp(join(tmpdir(), 'diary-laptop-'))
  const devA = { id: randomBytes(32).toString('hex'), label: 'laptop' }
  const hyperA = createHyper(join(rootA, 'store'), { key, device: devA })
  await hyperA.ready()
  const syncA = createSync({ hyper: hyperA, key, bootstrap: net.bootstrap })
  await syncA.start()
  const inviter = createInviter({ swarm: syncA.swarm, hyper: hyperA, key })
  const swarm1 = new Hyperswarm({ bootstrap: net.bootstrap })
  const swarm2 = new Hyperswarm({ bootstrap: net.bootstrap })
  t.after(async () => {
    await inviter.close().catch(() => {})
    await syncA.stop().catch(() => {})
    await swarm1.destroy().catch(() => {})
    await swarm2.destroy().catch(() => {})
    await hyperA.close()
    await net.destroy()
  })

  const { text } = await inviter.invite()
  const dev1 = { id: randomBytes(32).toString('hex'), label: 'first' }
  const dev2 = { id: randomBytes(32).toString('hex'), label: 'second' }
  const k1 = { indexKey: randomBytes(32).toString('hex'), journalKey: randomBytes(32).toString('hex') }
  const k2 = { indexKey: randomBytes(32).toString('hex'), journalKey: randomBytes(32).toString('hex') }
  const first = await acceptInvite({ swarm: swarm1, text, device: dev1, ...k1 })
  assert.ok(first.diaryKey.equals(key))
  await assert.rejects(acceptInvite({ swarm: swarm2, text, device: dev2, ...k2, timeoutMs: 8000 }))
  assert.deepEqual((await hyperA.peers()).map((p) => p.id), [dev1.id])
})
