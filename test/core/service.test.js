import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import createTestnet from 'hyperdht/testnet.js'
import { serveCore } from '../../src/core/service.js'
import { createRpc } from '../../src/core/rpc.js'

const frame = (t, pos, del, ins, caret) => ({ t, d: [pos, del, ins], s: caret, e: caret, dir: 'none' })

/** A service and a client joined by two pipes, as a worklet and its host would be. */
function connect (bootstrap) {
  const toService = new PassThrough()
  const toClient = new PassThrough()
  const service = serveCore({ write: (s) => toClient.write(s), on: (ev, cb) => toService.on(ev, cb) }, { bootstrap })
  const events = []
  const client = createRpc({ write: (s) => toService.write(s), on: (ev, cb) => toClient.on(ev, cb) }, { onEvent: (e, d) => events.push([e, d]) })
  return { service, client, events }
}

test('the service answers hello and runs a diary over RPC: open, write, list, read', async (t) => {
  const net = await createTestnet(3)
  const { service, client } = connect(net.bootstrap)
  t.after(async () => { await service.close(); await net.destroy() })

  const hello = await client.call('hello')
  assert.equal(hello.runtime, 'node')

  const root = await mkdtemp(join(tmpdir(), 'diary-svc-'))
  const device = { id: randomBytes(32).toString('hex'), label: 'phone' }
  const key = randomBytes(32).toString('hex')
  const opened = await client.call('open', { root, device, key })
  assert.match(opened.indexKey, /^[0-9a-f]{64}$/)

  const entry = await client.call('create', { startedMs: Date.parse('2026-11-08T19:09:36.000Z') })
  await client.call('append', { id: entry.id, events: [frame(0, 0, 0, 'hello', 5)] })
  await client.call('finish', { id: entry.id, t: 900 })

  const rows = await client.call('list')
  assert.equal(rows.length, 1)
  assert.equal(rows[0].firstWords, 'hello')
  assert.equal(rows[0].label, 'phone')
  assert.equal(rows[0].status, 'finished')

  const read = await client.call('read', { id: entry.id })
  assert.equal(read.ended, true)
  assert.equal(read.events.length, 1)

  await assert.rejects(client.call('nope'), /unknown method/)

  const fresh = await client.call('randomKey')
  assert.match(fresh, /^[0-9a-f]{64}$/)
  assert.notEqual(fresh, await client.call('randomKey'))

  // reset forgets the store; the entry file stays and is indexed again on the next open.
  await client.call('reset', { root })
  const { stat } = await import('node:fs/promises')
  await assert.rejects(stat(join(root, 'store')), /ENOENT/)
  await client.call('open', { root, device, key })
  assert.equal((await client.call('list')).length, 1)
})

test('two services pair over RPC and each lists the other\'s entry', async (t) => {
  const net = await createTestnet(3)
  const a = connect(net.bootstrap)
  const b = connect(net.bootstrap)
  t.after(async () => { await a.service.close(); await b.service.close(); await net.destroy() })

  const rootA = await mkdtemp(join(tmpdir(), 'diary-svc-a-'))
  const rootB = await mkdtemp(join(tmpdir(), 'diary-svc-b-'))
  const devA = { id: randomBytes(32).toString('hex'), label: 'laptop' }
  const devB = { id: randomBytes(32).toString('hex'), label: 'phone' }
  const keyA = randomBytes(32).toString('hex')
  await a.client.call('open', { root: rootA, device: devA, key: keyA })
  const ea = await a.client.call('create', {})
  await a.client.call('append', { id: ea.id, events: [frame(0, 0, 0, 'from the laptop', 15)] })
  await a.client.call('finish', { id: ea.id, t: 500 })

  const text = await a.client.call('invite')
  const paired = await b.client.call('pair', { text, root: rootB, device: devB })
  assert.equal(paired.diaryKey, keyA, 'the phone adopts the laptop\'s diary key')
  await b.client.call('open', { root: rootB, device: devB, key: paired.diaryKey })
  await b.client.call('addPeer', { indexKey: paired.inviterIndexKey })

  const until = Date.now() + 10000
  let rows = []
  while (Date.now() < until) {
    rows = await b.client.call('list')
    if (rows.some((r) => r.id === ea.id)) break
    await new Promise((r) => setTimeout(r, 100))
  }
  const row = rows.find((r) => r.id === ea.id)
  assert.ok(row, 'the phone lists the laptop\'s entry')
  assert.equal(row.label, 'laptop')
  const read = await b.client.call('read', { id: ea.id })
  assert.equal(read.events.length, 1)
})

test('a suspended service resumes and still lists and reads the other device\'s entry', async (t) => {
  const net = await createTestnet(3)
  const a = connect(net.bootstrap)
  const b = connect(net.bootstrap)
  t.after(async () => { await a.service.close(); await b.service.close(); await net.destroy() })

  const rootA = await mkdtemp(join(tmpdir(), 'diary-susp-a-'))
  const rootB = await mkdtemp(join(tmpdir(), 'diary-susp-b-'))
  const devA = { id: randomBytes(32).toString('hex'), label: 'laptop' }
  const devB = { id: randomBytes(32).toString('hex'), label: 'phone' }
  const keyA = randomBytes(32).toString('hex')
  await a.client.call('open', { root: rootA, device: devA, key: keyA })
  const text = await a.client.call('invite')
  const paired = await b.client.call('pair', { text, root: rootB, device: devB })
  await b.client.call('open', { root: rootB, device: devB, key: paired.diaryKey })
  await b.client.call('addPeer', { indexKey: paired.inviterIndexKey })

  // The phone goes to the background and comes back.
  await b.client.call('suspend')
  await b.client.call('resume')

  // Meanwhile the laptop writes; the phone, resumed, sees and reads it.
  const ea = await a.client.call('create', {})
  await a.client.call('append', { id: ea.id, events: [frame(0, 0, 0, 'after the nap', 13)] })
  await a.client.call('finish', { id: ea.id, t: 500 })
  const until = Date.now() + 15000
  let rows = []
  while (Date.now() < until) {
    rows = await b.client.call('list')
    if (rows.some((r) => r.id === ea.id)) break
    await new Promise((r) => setTimeout(r, 200))
  }
  assert.ok(rows.some((r) => r.id === ea.id), 'the resumed phone lists the new entry')
  const read = await b.client.call('read', { id: ea.id })
  assert.equal(read.events.length, 1)
  assert.ok(b.events.some(([e]) => e === 'changed'), 'resuming announced a change so the page looks again')
})
