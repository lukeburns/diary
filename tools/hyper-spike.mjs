// Can the hypercore stack open, write, read and close inside this runtime?
// Run with node from the diary repo (bare specifiers resolve to its node_modules),
// and from Electron's main process via the dev hook, to compare.
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Corestore from 'corestore'
import Hyperbee from 'hyperbee'
import Hyperblobs from 'hyperblobs'

export async function spike () {
  const dir = await mkdtemp(join(tmpdir(), 'diary-hyper-'))
  const t0 = Date.now()
  const store = new Corestore(dir)
  await store.ready()
  const indexCore = store.get({ name: 'index' })
  const blobsCore = store.get({ name: 'blobs' })
  await Promise.all([indexCore.ready(), blobsCore.ready()])
  const bee = new Hyperbee(indexCore, { keyEncoding: 'utf-8', valueEncoding: 'json' })
  const blobs = new Hyperblobs(blobsCore)
  const id = await blobs.put(Buffer.from('{"v":1}\n{"t":0,"d":[0,0,"h"]}\n'))
  await bee.put('entry/abc', { started: '2026-11-08T11:09:36.000-08:00', blob: id })
  const got = await bee.get('entry/abc')
  const back = await blobs.get(got.value.blob)
  await store.close()
  return {
    runtime: process.versions.electron ? `electron ${process.versions.electron}` : `node ${process.versions.node}`,
    indexKey: indexCore.key.toString('hex').slice(0, 8),
    roundTrip: back.toString() === '{"v":1}\n{"t":0,"d":[0,0,"h"]}\n',
    ms: Date.now() - t0,
    dir
  }
}

if (process.argv[1] && process.argv[1].endsWith('hyper-spike.mjs')) {
  spike().then((r) => { console.log(JSON.stringify(r)); process.exit(0) }, (e) => { console.error(e); process.exit(1) })
}
