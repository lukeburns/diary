import { readFile, writeFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'

/**
 * The store's block-encryption key: 32 random bytes, generated once, kept on
 * disk only wrapped by the OS keychain (Electron's safeStorage). No passphrase.
 * Prefers the async safeStorage calls where the runtime offers them.
 */
/** Replace the stored key (after pairing adopts another device's diary key). */
export async function saveKey (dir, safeStorage, key) {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error('saveKey: key must be 32 bytes')
  const encrypt = (s) => (safeStorage.encryptStringAsync ? safeStorage.encryptStringAsync(s) : safeStorage.encryptString(s))
  await writeFile(join(dir, 'store.key'), await encrypt(key.toString('hex')))
}

export async function loadOrCreateKey (dir, safeStorage) {
  const available = safeStorage && (safeStorage.isAsyncEncryptionAvailable
    ? await safeStorage.isAsyncEncryptionAvailable()
    : safeStorage.isEncryptionAvailable && safeStorage.isEncryptionAvailable())
  if (!available) throw new Error('no encryption backend is available for the store key')

  const encrypt = (s) => (safeStorage.encryptStringAsync ? safeStorage.encryptStringAsync(s) : safeStorage.encryptString(s))
  const decrypt = (b) => (safeStorage.decryptStringAsync ? safeStorage.decryptStringAsync(b) : safeStorage.decryptString(b))

  const path = join(dir, 'store.key')
  try {
    const wrapped = await readFile(path)
    // The async call resolves to { result, shouldReEncrypt }; the sync one to a string.
    const dec = await decrypt(wrapped)
    const hex = typeof dec === 'string' ? dec : dec.result
    const key = Buffer.from(hex, 'hex')
    if (key.length !== 32) throw new Error('store.key does not hold a 32-byte key')
    if (dec && dec.shouldReEncrypt) await writeFile(path, await encrypt(hex))
    return key
  } catch (err) {
    if (err.code !== 'ENOENT') throw err
  }
  const key = randomBytes(32)
  await writeFile(path, await encrypt(key.toString('hex')), { flag: 'wx' })
  return key
}
