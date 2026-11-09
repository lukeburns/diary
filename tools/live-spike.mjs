// Does a live read stream on a hypercore deliver blocks appended after it opened? With and without encryption.
import { mkdtemp } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Corestore from 'corestore'

async function probe (encryption) {
  const store = new Corestore(await mkdtemp(join(tmpdir(), 'live-')))
  await store.ready()
  const core = store.get({ name: 'j', ...(encryption ? { encryption: { key: randomBytes(32) } } : {}) })
  await core.ready()
  await core.append(Buffer.from('header\n'))
  const seen = []
  const stream = core.createReadStream({ start: 0, live: true })
  const reader = (async () => { for await (const b of stream) { seen.push(b.toString().trim()); if (seen.length === 3) return } })()
  await new Promise((r) => setTimeout(r, 20))
  await core.append(Buffer.from('one\n'))
  await core.append(Buffer.from('two\n'))
  const result = await Promise.race([reader.then(() => 'delivered'), new Promise((r) => setTimeout(() => r('timeout'), 1500))])
  stream.destroy()
  await store.close()
  return { encryption, result, seen }
}

console.log(JSON.stringify(await probe(false)))
console.log(JSON.stringify(await probe(true)))
