import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadOrCreateKey } from '../../src/main/key.js'

// A stand-in for Electron's safeStorage: reversible, obviously not secret.
function fakeSafeStorage (available = true) {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (s) => Buffer.from('enc:' + Buffer.from(s).toString('base64')),
    decryptString: (b) => Buffer.from(b.toString().slice(4), 'base64').toString()
  }
}

test('first run creates store.key and returns 32 bytes; later runs return the same key', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'diary-key-'))
  const ss = fakeSafeStorage()
  const first = await loadOrCreateKey(dir, ss)
  assert.equal(first.length, 32)
  const onDisk = await readFile(join(dir, 'store.key'))
  assert.ok(onDisk.toString().startsWith('enc:'), 'the file holds the wrapped key, not the key')
  assert.ok(!onDisk.includes(first.toString('hex')))
  const second = await loadOrCreateKey(dir, ss)
  assert.ok(second.equals(first))
})

test('refuses to run without an encryption backend', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'diary-key-'))
  await assert.rejects(loadOrCreateKey(dir, fakeSafeStorage(false)), /encryption/i)
})
