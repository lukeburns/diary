import { randomBytes } from 'node:crypto'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { hostname } from 'node:os'
import { join } from 'node:path'

/** A stable identity for this installation: random 32 bytes and a human label. */
export async function getDeviceId (dir) {
  const path = join(dir, 'device.json')
  try {
    const dev = JSON.parse(await readFile(path, 'utf8'))
    if (typeof dev.id === 'string' && dev.id.length === 64) return dev
  } catch {}
  const dev = { id: randomBytes(32).toString('hex'), label: hostname() }
  await mkdir(dir, { recursive: true })
  await writeFile(path, JSON.stringify(dev, null, 2) + '\n')
  return dev
}
