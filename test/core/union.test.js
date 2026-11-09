import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createStore } from '../../src/main/files.js'
import { createHyper } from '../../src/core/hyper.js'
import { encodeEvent, encodeEnd } from '../../src/trace/record.js'

const TZ = 'America/Los_Angeles'
const frame = (t, pos, del, ins, caret) => ({ t, d: [pos, del, ins], s: caret, e: caret, dir: 'none' })
const lines = (events) => events.map(encodeEvent).join('\n') + '\n'

/** Two devices sharing one diary key, replicating over an in-process pipe. */
async function pair () {
  const key = randomBytes(32)
  const mk = async (name) => {
    const root = await mkdtemp(join(tmpdir(), `diary-${name}-`))
    const files = createStore(root)
    const device = { id: randomBytes(32).toString('hex'), label: name }
    const hyper = createHyper(join(root, 'store'), { key, device })
    await hyper.ready()
    return { root, files, device, hyper }
  }
  const a = await mk('laptop')
  const b = await mk('phone')
  const describe = async (x) => ({ id: x.device.id, label: x.device.label, indexKey: await x.hyper.indexKey(), journalKey: await x.hyper.journalKey() })
  await a.hyper.addPeer(await describe(b))
  await b.hyper.addPeer(await describe(a))
  const sa = a.hyper.replicate(true)
  const sb = b.hyper.replicate(false)
  sa.pipe(sb).pipe(sa)
  const close = async () => { sa.destroy(); sb.destroy(); await a.hyper.close(); await b.hyper.close() }
  return { a, b, close }
}

async function finished (x, startedIso, text) {
  const e = await x.files.createEntry({ device: x.device.id, started: new Date(startedIso), tz: TZ })
  await x.files.appendEvents(e.id, [frame(0, 0, 0, text, text.length)])
  await x.files.finishEntry(e.id, 500)
  await x.hyper.reconcile(x.files)
  return e
}

test('peer records are kept and listed', async (t) => {
  const { a, b, close } = await pair()
  t.after(close)
  const peers = await a.hyper.peers()
  assert.equal(peers.length, 1)
  assert.equal(peers[0].id, b.device.id)
  assert.equal(peers[0].label, 'phone')
  assert.match(peers[0].indexKey, /^[0-9a-f]{64}$/)
})

test('listAll is the union of both devices, newest first, each row naming its device', async (t) => {
  const { a, b, close } = await pair()
  t.after(close)
  const ea = await finished(a, '2026-11-06T17:00:00.000Z', 'from the laptop')
  const eb = await finished(b, '2026-11-07T17:00:00.000Z', 'from the phone')
  const fromA = await a.hyper.listAll()
  assert.deepEqual(fromA.map((r) => [r.id, r.device, r.remote]), [[eb.id, b.device.id, true], [ea.id, a.device.id, false]])
  const fromB = await b.hyper.listAll()
  assert.deepEqual(fromB.map((r) => r.id), [eb.id, ea.id])
  assert.equal(fromB.find((r) => r.id === ea.id).firstWords, 'from the laptop')
})

test('a remote finished entry reads back byte for byte', async (t) => {
  const { a, b, close } = await pair()
  t.after(close)
  const ea = await finished(a, '2026-11-06T17:00:00.000Z', 'from the laptop')
  assert.equal(await b.hyper.readText(ea.id), await readFile(ea.path, 'utf8'))
})

test('a remote open entry is followed live until its end line', async (t) => {
  const { a, b, close } = await pair()
  t.after(close)
  const e = await a.files.createEntry({ device: a.device.id, started: new Date('2026-11-10T17:00:00.000Z'), tz: TZ })
  await a.hyper.begin(e, await readFile(e.path, 'utf8'), a.root)

  // B learns of the open entry through A's index, then follows A's journal.
  let seenOpen = false
  for (let i = 0; i < 50 && !seenOpen; i++) {
    const rows = await b.hyper.listAll()
    seenOpen = rows.some((r) => r.id === e.id && r.status === 'open')
    if (!seenOpen) await new Promise((r) => setTimeout(r, 20))
  }
  assert.ok(seenOpen, 'B should see the open entry in A\'s index')

  const seen = []
  const follower = (async () => { for await (const block of b.hyper.follow(e.id)) seen.push(block.toString()) })()
  const b1 = [frame(0, 0, 0, 'li', 2)]
  const b2 = [frame(800, 2, 0, 've', 4)]
  await a.files.appendEvents(e.id, b1); await a.hyper.appendBatch(e.id, lines(b1))
  await a.files.appendEvents(e.id, b2); await a.hyper.appendBatch(e.id, lines(b2))
  await a.files.finishEntry(e.id, 1000)
  await a.hyper.end(e.id, encodeEnd(1000) + '\n', a.files)
  await Promise.race([follower, new Promise((_, rej) => setTimeout(() => rej(new Error('follower did not finish')), 5000))])
  assert.equal(seen.join(''), await readFile(e.path, 'utf8'))
  assert.equal(seen.length, 4)
})
