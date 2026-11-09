import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadOrCreateKey, saveKey } from '../../src/main/key.js'
import { randomBytes } from 'node:crypto'

test('saveKey replaces the stored key and loadOrCreateKey returns the new one', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'diary-key-'))
  const ss = fakeSafeStorage()
  const original = await loadOrCreateKey(dir, ss)
  const adopted = randomBytes(32)
  await saveKey(dir, ss, adopted)
  const loaded = await loadOrCreateKey(dir, ss)
  assert.ok(loaded.equals(adopted))
  assert.ok(!loaded.equals(original))
})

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

test('uses the async safeStorage calls when the runtime offers them', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'diary-key-'))
  const calls = []
  let reEncrypt = false
  const ss = {
    isAsyncEncryptionAvailable: async () => { calls.push('avail'); return true },
    encryptStringAsync: async (s) => { calls.push('enc'); return Buffer.from('a:' + Buffer.from(s).toString('base64')) },
    // Electron's async decrypt resolves to an object, not a string.
    decryptStringAsync: async (b) => { calls.push('dec'); return { shouldReEncrypt: reEncrypt, result: Buffer.from(b.toString().slice(2), 'base64').toString() } },
    isEncryptionAvailable: () => { throw new Error('sync call used') },
    encryptString: () => { throw new Error('sync call used') },
    decryptString: () => { throw new Error('sync call used') }
  }
  const first = await loadOrCreateKey(dir, ss)
  const second = await loadOrCreateKey(dir, ss)
  assert.ok(second.equals(first))
  assert.deepEqual(calls, ['avail', 'enc', 'avail', 'dec'])
  reEncrypt = true
  const third = await loadOrCreateKey(dir, ss)
  assert.ok(third.equals(first))
  assert.deepEqual(calls.slice(4), ['avail', 'dec', 'enc'], 'a key the OS wants re-wrapped is rewritten once')
})

test('refuses to run without an encryption backend', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'diary-key-'))
  await assert.rejects(loadOrCreateKey(dir, fakeSafeStorage(false)), /encryption/i)
})
