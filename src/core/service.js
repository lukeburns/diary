/**
 * The diary core as a service: everything the page's `window.diary` needs,
 * reachable over an RPC stream. Runs unchanged under Node (desktop sidecar,
 * tests) and Bare (a worklet on the phone).
 *
 * Methods: hello, peekKeys, open, list, read, create, append, finish, device,
 * peers, invite, pair, close.  Event: changed.
 */
import { join } from 'path'
import { rm } from 'fs/promises'
import { randomBytes } from 'crypto'
import Hyperswarm from 'hyperswarm'
import { createStore } from '../main/files.js'
import { createHyper, peekKeys } from './hyper.js'
import { createSync } from './sync.js'
import { createInviter, acceptInvite } from './pairing.js'
import { createRpc } from './rpc.js'
import { encodeHeader, encodeEvent, encodeEnd, parseEntry } from '../trace/record.js'

export function serveCore (stream, { bootstrap } = {}) {
  let root = null
  let device = null
  let key = null
  let files = null
  let hyper = null
  let sync = null
  let inviter = null
  let open = null
  let settling = Promise.resolve()

  async function closeAll () {
    if (inviter) await inviter.close().catch(() => {})
    if (sync) await sync.stop().catch(() => {})
    if (hyper) await hyper.close().catch(() => {})
    inviter = sync = hyper = null
  }

  /** The app leaves the foreground: networking and storage pause but nothing is forgotten. */
  async function suspend () {
    if (sync) await sync.suspend().catch(() => {})
    if (hyper) await hyper.suspend().catch(() => {})
  }

  /** Back in the foreground: reopen storage, reconnect, and have the page look again. */
  async function resume () {
    if (hyper) await hyper.resume().catch(() => {})
    if (sync) await sync.resume().catch(() => {})
    reconcile()
    rpc.emit('changed')
  }

  function reconcile () {
    if (!hyper) return Promise.resolve()
    settling = hyper.reconcile(files).catch(() => {})
    return settling
  }

  async function openDiary (params) {
    await closeAll()
    root = params.root
    device = params.device
    key = Buffer.from(params.key, 'hex')
    files = createStore(root)
    await files.sealUnsealed().catch(() => {})
    hyper = createHyper(join(root, 'store'), { key, device })
    await hyper.ready()
    hyper.onChange(() => rpc.emit('changed'))
    sync = createSync({ hyper, key, bootstrap: params.bootstrap || bootstrap })
    await sync.start()
    inviter = createInviter({ swarm: sync.swarm, hyper, key })
    await reconcile()
    return { indexKey: await hyper.indexKey(), journalKey: await hyper.journalKey() }
  }

  const rpc = createRpc(stream, {
    handlers: {
      hello: () => ({ runtime: typeof Bare !== 'undefined' ? 'bare' : 'node', version: 1 }),

      /** A fresh diary key, from the runtime's real randomness. */
      randomKey: () => randomBytes(32).toString('hex'),

      /** A fresh device's core keys, before it has the diary key. */
      peekKeys: ({ root, device }) => peekKeys(join(root, 'store'), device),

      open: openDiary,

      async list () {
        if (!hyper) throw new Error('the diary is not open')
        await settling
        const labels = new Map([[device.id, device.label]])
        for (const p of await hyper.peers()) if (p.id) labels.set(p.id, p.label || 'another device')
        return (await hyper.listAll()).map((r) => ({ ...r, label: labels.get(r.device) || r.origin || 'another device' }))
      },

      async read ({ id }) {
        try {
          return await files.readEntry(id)
        } catch (err) {
          if (!hyper) throw new Error('the diary is not open')
          let text = null
          try { text = await hyper.readText(id) } catch (e) { throw new Error('this entry has not arrived from the other device yet') }
          if (text === null) {
            const known = (await hyper.listAll()).some((r) => r.id === id)
            throw known ? new Error('this entry has not arrived from the other device yet') : err
          }
          return parseEntry(text)
        }
      },

      async create ({ startedMs } = {}) {
        const started = Number.isFinite(startedMs) ? new Date(startedMs) : new Date()
        const entry = await files.createEntry({ device: device.id, started })
        open = { id: entry.id, startedMs: Date.parse(entry.started) }
        hyper.begin(entry, encodeHeader({ id: entry.id, device: device.id, started: entry.started, tz: entry.tz }) + '\n', files.root).catch(() => {})
        return entry
      },

      async append ({ id, events }) {
        await files.appendEvents(id, events)
        if (events.length) hyper.appendBatch(id, events.map(encodeEvent).join('\n') + '\n').catch(() => {})
      },

      async finish ({ id, t }) {
        if (open && open.id === id) open = null
        await files.finishEntry(id, t)
        await hyper.end(id, encodeEnd(t) + '\n', files).catch(() => {})
        await reconcile()
      },

      device: () => device,
      peers: () => (hyper ? hyper.peers() : []),

      async invite () {
        const { text } = await inviter.invite()
        return text
      },

      /**
       * Join another diary with its invite. For a device with no diary yet:
       * returns the diary key and the inviter's index key; the caller then
       * calls `open` with that key and `addPeer`.
       */
      async pair ({ text, root, device: dev }) {
        const keys = await peekKeys(join(root, 'store'), dev)
        const swarm = new Hyperswarm(bootstrap ? { bootstrap } : {})
        try {
          const result = await acceptInvite({ swarm, text: text.trim(), device: dev, indexKey: keys.indexKey, journalKey: keys.journalKey })
          return { diaryKey: result.diaryKey.toString('hex'), inviterIndexKey: result.inviterIndexKey }
        } finally {
          await swarm.destroy().catch(() => {})
        }
      },

      async addPeer ({ indexKey }) {
        await hyper.addPeer({ indexKey })
        await reconcile()
      },

      /**
       * Forget this device's store so it can be recreated under another key
       * (before `pair` on a device that already had a diary of its own). Entry
       * files stay and are indexed again by the next `open`.
       */
      async reset ({ root: r }) {
        await closeAll()
        await rm(join(r, 'store'), { recursive: true, force: true })
      },

      suspend: () => suspend(),
      resume: () => resume(),

      async close () {
        if (open) { await files.finishEntry(open.id, Date.now() - open.startedMs).catch(() => {}); open = null }
        await closeAll()
      }
    }
  })

  return { rpc, close: closeAll, suspend, resume }
}
