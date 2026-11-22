/**
 * The diary core as a service: everything the page's `window.diary` needs,
 * reachable over an RPC stream. Runs unchanged under Node (desktop sidecar,
 * tests) and Bare (a worklet on the phone).
 *
 * Methods: hello, peekKeys, open, list, read, create, append, finish, device,
 * peers, invite, pair, addPeer, reset, suspend, resume, close.
 * Events: changed (look at the list again), finish (the sitting is over; the page should finish).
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
import { encodeHeader, encodeEvent, parseEntry } from '../trace/record.js'
import { sittingOver } from '../trace/sitting.js'

const ROLLOVER_CHECK_MS = 60 * 1000
const PAGE_FINISH_WAIT_MS = 1500

export function serveCore (stream, { bootstrap } = {}) {
  let root = null
  let device = null
  let key = null
  let files = null
  let hyper = null
  let sync = null
  let inviter = null
  let open = null // this device's open entry: { id, startedMs, tz, lastEventAt }
  let rollover = null
  let settling = Promise.resolve()

  async function closeAll () {
    if (rollover) { clearInterval(rollover); rollover = null }
    open = null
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

  /** Back in the foreground: reopen storage, reconnect, have the page look again, and see whether the day has turned. */
  async function resume () {
    if (hyper) await hyper.resume().catch(() => {})
    if (sync) await sync.resume().catch(() => {})
    await reconcile()
    rpc.emit('changed')
    finishIfOver().catch(() => {})
  }

  const sittingOf = (parsed) => {
    const startedMs = Date.parse(parsed.header.started)
    const last = parsed.events[parsed.events.length - 1]
    return { started: startedMs, lastEventAt: startedMs + (last && typeof last.t === 'number' ? last.t : 0), tz: parsed.header.tz }
  }

  /**
   * The day has turned and nothing has been typed for an hour: the sitting is
   * over. The page owns the recorder, so it is asked to finish first; if it is
   * not there to answer, the entry is sealed here at its last event.
   */
  async function finishIfOver () {
    if (!open || !sittingOver({ ...open, now: Date.now() })) return
    const { id } = open
    rpc.emit('finish')
    const until = Date.now() + PAGE_FINISH_WAIT_MS
    while (open && open.id === id && Date.now() < until) await new Promise((r) => setTimeout(r, 50))
    if (!open || open.id !== id) return
    open = null
    await files.finishEntry(id).catch(() => {})
    await hyper.end(id, files).catch(() => {})
    await reconcile()
  }

  /**
   * Startup housekeeping for files left without an end line. A sitting from an
   * earlier day is over and is sealed at its last event. Today's goes on where
   * it was: leaving the app, or the system ending it, is not finishing.
   */
  async function takeUpOrSeal () {
    await files.sealUnsealed({ keep: (parsed) => parsed.header.device === device.id && !sittingOver({ ...sittingOf(parsed), now: Date.now() }) }).catch(() => {})
    const kept = (await files.listEntries()).filter((r) => r.status === 'open' && r.device === device.id)
    for (const extra of kept.slice(1)) await files.finishEntry(extra.id).catch(() => {}) // only one sitting at a time; the newest is it
    if (!kept.length) return
    const parsed = await files.readEntry(kept[0].id)
    open = { id: kept[0].id, ...sittingOf(parsed) }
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
    await takeUpOrSeal().catch(() => {})
    hyper = createHyper(join(root, 'store'), { key, device })
    await hyper.ready()
    hyper.onChange(() => rpc.emit('changed'))
    sync = createSync({ hyper, key, bootstrap: params.bootstrap || bootstrap })
    await sync.start()
    inviter = createInviter({ swarm: sync.swarm, hyper, key })
    await reconcile() // gives a taken-up entry its live range
    rollover = setInterval(() => { finishIfOver().catch(() => {}) }, ROLLOVER_CHECK_MS)
    if (rollover.unref) rollover.unref()
    return { indexKey: await hyper.indexKey(), journalKey: await hyper.journalKey(), openEntryId: open ? open.id : null }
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
        open = { id: entry.id, started: Date.parse(entry.started), tz: entry.tz, lastEventAt: Date.now() }
        hyper.begin(entry, encodeHeader({ id: entry.id, device: device.id, started: entry.started, tz: entry.tz }) + '\n', files.root).catch(() => {})
        return entry
      },

      async append ({ id, events }) {
        await files.appendEvents(id, events)
        if (open && open.id === id) open.lastEventAt = Date.now()
        if (events.length) hyper.appendBatch(id, events.map(encodeEvent).join('\n') + '\n').catch(() => {})
      },

      async finish ({ id, t }) {
        if (open && open.id === id) open = null
        await files.finishEntry(id, t)
        await hyper.end(id, files).catch(() => {})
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

      /** Closing is not finishing: an entry left open is taken up again by the next `open`. */
      close: () => closeAll()
    }
  })

  return { rpc, close: closeAll, suspend, resume }
}
