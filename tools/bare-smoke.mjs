// Does the diary core run under Bare? Opens a store in a temp dir, writes an entry,
// reconciles it into the journal, lists, reads it back, and starts a swarm.
// Run: ./node_modules/.bin/bare tools/bare-smoke.mjs
import { mkdtemp } from 'fs/promises'
import { randomBytes } from 'crypto'
import { tmpdir } from 'os'
import { join } from 'path'
import { createStore } from '../src/main/files.js'
import { createHyper } from '../src/core/hyper.js'
import { createSync } from '../src/core/sync.js'

const runtime = typeof Bare !== 'undefined' ? `bare ${Bare.version || ''}`.trim() : `node ${process.versions.node}`
const t0 = Date.now()
const root = await mkdtemp(join(tmpdir(), 'diary-bare-'))
const files = createStore(root)
const device = { id: randomBytes(32).toString('hex'), label: 'bare-smoke' }
const e = await files.createEntry({ device: device.id, started: new Date(), tz: 'America/Los_Angeles' })
await files.appendEvents(e.id, [{ t: 0, d: [0, 0, 'hello from bare'], s: 15, e: 15, dir: 'none' }])
await files.finishEntry(e.id, 400)
const key = randomBytes(32)
const hyper = createHyper(join(root, 'store'), { key, device })
await hyper.ready()
const r = await hyper.reconcile(files)
const rows = await hyper.listAll()
const text = await hyper.readText(e.id)
const sync = createSync({ hyper, key })
await sync.start()
const out = { runtime, reconcile: r, rows: rows.length, firstWords: rows[0] && rows[0].firstWords, textChars: text && text.length, swarmTopic: sync.topic.toString('hex').slice(0, 8), ms: Date.now() - t0 }
await sync.stop()
await hyper.close()
console.log('BARE_SMOKE ' + JSON.stringify(out))
if (typeof Bare !== 'undefined') Bare.exit(0); else process.exit(0)
