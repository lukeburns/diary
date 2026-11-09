/**
 * Pairing by invite, over blind-pairing on the swarm.
 *
 * The inviting device makes a single-use invite bound to its own index key.
 * The candidate presents it with its device record and core keys as user data.
 * The inviter records the candidate as a peer and confirms with its index key
 * and the diary key. The candidate then opens its cores under the diary key and
 * records the inviter as a peer; everything else about the inviter (its id,
 * label, journal key) is read from the inviter's index once they connect.
 */
import BlindPairing from 'blind-pairing'
import z32 from 'z32'

const POLL_MS = 1000

export function createInviter ({ swarm, hyper, key }) {
  const blind = new BlindPairing(swarm, { poll: POLL_MS })
  return {
    /**
     * Returns the invite text to show, and a promise for the peer that used it.
     * The invite admits one device; a second candidate is told it was used.
     */
    async invite ({ ttlMs = 10 * 60 * 1000 } = {}) {
      await hyper.ready()
      const indexKey = Buffer.from(await hyper.indexKey(), 'hex')
      const { invite, publicKey, discoveryKey } = BlindPairing.createInvite(indexKey, { expires: Date.now() + ttlMs })
      let used = false
      let settle
      const paired = new Promise((resolve, reject) => { settle = { resolve, reject } })
      const member = blind.addMember({
        discoveryKey,
        async onadd (candidate) {
          try {
            candidate.open(publicKey)
            if (used) { candidate.deny({ status: 2 }); return }
            const peer = JSON.parse(candidate.userData.toString())
            if (!peer.indexKey) { candidate.deny({ status: 1 }); return }
            used = true
            await hyper.addPeer({ id: peer.id, label: peer.label, indexKey: peer.indexKey, journalKey: peer.journalKey })
            candidate.confirm({ key: indexKey, encryptionKey: key })
            settle.resolve(peer)
          } catch (err) {
            settle.reject(err)
          }
        }
      })
      await member.flushed()
      return {
        text: z32.encode(invite),
        paired,
        close: () => member.close()
      }
    },
    close: () => blind.close()
  }
}

/**
 * Use an invite. `device` is this device's record; `indexKey`/`journalKey` are
 * this device's core keys (hex), known before the diary key is. Resolves with
 * the diary key and the inviter's index key.
 */
export async function acceptInvite ({ swarm, text, device, indexKey, journalKey, timeoutMs = 30000 }) {
  const blind = new BlindPairing(swarm, { poll: POLL_MS })
  const userData = Buffer.from(JSON.stringify({ id: device.id, label: device.label, indexKey, journalKey }))
  const candidate = blind.addCandidate({ invite: z32.decode(text), userData })
  const timer = new Promise((_, reject) => setTimeout(() => reject(new Error('pairing timed out')), timeoutMs))
  try {
    const paired = await Promise.race([candidate.pairing, timer])
    return { diaryKey: Buffer.from(paired.encryptionKey), inviterIndexKey: Buffer.from(paired.key).toString('hex') }
  } finally {
    await blind.close().catch(() => {})
  }
}
