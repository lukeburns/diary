// Pair a throwaway Node device with a running instance's invite and read its newest entry.
// Usage: node tools/pair-probe.mjs <invite-file> '<bootstrap-json>'
import { mkdtemp, readFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Hyperswarm from 'hyperswarm'
import { createHyper, peekKeys } from '../src/core/hyper.js'
import { createSync } from '../src/core/sync.js'
import { acceptInvite } from '../src/core/pairing.js'

const [,, inviteFile, bootstrapJson] = process.argv
const bootstrap = bootstrapJson ? JSON.parse(bootstrapJson) : undefined
const text = (await readFile(inviteFile, 'utf8')).trim()
const root = await mkdtemp(join(tmpdir(), 'diary-probe-'))
const device = { id: randomBytes(32).toString('hex'), label: 'probe' }
const keys = await peekKeys(join(root, 'store'), device)
const swarm = new Hyperswarm(bootstrap ? { bootstrap } : {})
const t0 = Date.now()
const result = await acceptInvite({ swarm, text, device, indexKey: keys.indexKey, journalKey: keys.journalKey })
console.log('paired in', Date.now() - t0, 'ms')
const hyper = createHyper(join(root, 'store'), { key: result.diaryKey, device })
await hyper.ready()
await hyper.addPeer({ indexKey: result.inviterIndexKey })
const sync = createSync({ hyper, key: result.diaryKey, bootstrap, swarm })
await sync.start()
console.log('peers:', (await hyper.peers()).map((p) => [p.label, (p.journalKey || '').slice(0, 8)]))
let rows = []
const until = Date.now() + 15000
while (Date.now() < until) {
  rows = await hyper.listAll()
  if (rows.some((r) => r.remote)) break
  await new Promise((r) => setTimeout(r, 100))
}
console.log('listed', rows.length, 'rows,', rows.filter((r) => r.remote).length, 'remote, after', Date.now() - t0, 'ms')
console.log('peers after list:', (await hyper.peers()).map((p) => [p.label, (p.journalKey || '').slice(0, 8)]))
await new Promise((r) => setTimeout(r, 300))
const remote = rows.find((r) => r.remote && r.status === 'finished')
if (remote) {
  const t1 = Date.now()
  const txt = await Promise.race([hyper.readText(remote.id), new Promise((_, rej) => setTimeout(() => rej(new Error('readText hung 10s')), 10000))])
  console.log('readText', txt ? txt.length + ' chars' : 'null', 'in', Date.now() - t1, 'ms')
}
await sync.stop(); await hyper.close(); process.exit(0)
