import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createRpc } from '../../src/core/rpc.js'

/** Two ends joined by emitters; `shape` decides what the wire hands the reader. */
function pipe (shape) {
  const a = new EventEmitter()
  const b = new EventEmitter()
  const end = (out, inn) => ({ write: (s) => out.emit('data', shape(s)), on: (ev, cb) => inn.on(ev, cb) })
  return [end(a, b), end(b, a)]
}

const within = (p, ms) => Promise.race([p, new Promise((_, r) => setTimeout(() => r(new Error('no answer')), ms))])

test('a call is answered when the wire carries plain Uint8Array bytes, as a Bare worker IPC does', async () => {
  const [toServer, toClient] = pipe((s) => new Uint8Array(Buffer.from(typeof s === 'string' ? s : s)))
  createRpc(toClient, { handlers: { hello: () => ({ runtime: 'test' }) } })
  const client = createRpc(toServer)
  assert.deepEqual(await within(client.call('hello'), 500), { runtime: 'test' })
})

test('a call is answered when the wire carries strings', async () => {
  const [toServer, toClient] = pipe((s) => (typeof s === 'string' ? s : s.toString('utf8')))
  createRpc(toClient, { handlers: { echo: ({ x }) => x } })
  const client = createRpc(toServer)
  assert.equal(await within(client.call('echo', { x: 'héllo' }), 500), 'héllo')
})

test('one UTF-8 line split across two byte chunks is reassembled', async () => {
  const a = new EventEmitter()
  const b = new EventEmitter()
  const toClient = { write: (s) => a.emit('data', s), on: (ev, cb) => b.on(ev, cb) }
  const toServer = {
    write: (s) => {
      const bytes = new Uint8Array(Buffer.from(s))
      const cut = Math.floor(bytes.length / 2)
      b.emit('data', bytes.subarray(0, cut))
      b.emit('data', bytes.subarray(cut))
    },
    on: (ev, cb) => a.on(ev, cb)
  }
  createRpc(toClient, { handlers: { echo: ({ x }) => x } })
  const client = createRpc(toServer)
  assert.equal(await within(client.call('echo', { x: 'split me' }), 500), 'split me')
})
