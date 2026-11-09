import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getDeviceId } from '../../src/main/device.js'

test('first run creates device.json with a 32-byte id and a label; later runs return the same id', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'diary-dev-'))
  const first = await getDeviceId(dir)
  assert.match(first.id, /^[0-9a-f]{64}$/)
  assert.ok(first.label.length > 0)
  const onDisk = JSON.parse(await readFile(join(dir, 'device.json'), 'utf8'))
  assert.deepEqual(onDisk, first)
  const second = await getDeviceId(dir)
  assert.equal(second.id, first.id)
})
