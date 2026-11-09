import { readFile, writeFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'

/**
 * The store's block-encryption key: 32 random bytes, generated once, kept on
 * disk only wrapped by the OS keychain (Electron's safeStorage). No passphrase.
 */
export async function loadOrCreateKey (dir, safeStorage) {
  if (!safeStorage || !safeStorage.isEncryptionAvailable()) {
    throw new Error('no encryption backend is available for the store key')
  }
  const path = join(dir, 'store.key')
  try {
    const wrapped = await readFile(path)
    const key = Buffer.from(safeStorage.decryptString(wrapped), 'hex')
    if (key.length !== 32) throw new Error('store.key does not hold a 32-byte key')
    return key
  } catch (err) {
    if (err.code !== 'ENOENT') throw err
  }
  const key = randomBytes(32)
  await writeFile(path, safeStorage.encryptString(key.toString('hex')), { flag: 'wx' })
  return key
}
