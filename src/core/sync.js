/**
 * Replication by union over a swarm.
 *
 * One topic per diary, derived from the diary key. Every device joins it as
 * both server and client; every connection is handed to the Corestore, which
 * replicates this device's cores and every paired device's cores that hyper.js
 * has opened by key. No server of ours; later a blind peer joins the same topic
 * and mirrors blocks it cannot read.
 */
import { createHash } from 'crypto'
import Hyperswarm from 'hyperswarm'

export function topicFor (key) {
  return createHash('sha256').update('diary/sync/v1/').update(key).digest()
}

export function createSync ({ hyper, key, bootstrap, swarm } = {}) {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error('sync: key must be 32 bytes')
  const own = !swarm
  swarm = swarm || new Hyperswarm(bootstrap ? { bootstrap } : {})
  const topic = topicFor(key)
  let discovery = null
  let connections = 0
  const attached = new WeakSet()

  // A connection may already exist when sync starts (pairing used the same swarm);
  // hyperswarm reuses it rather than emitting it again, so attach to those too.
  function attach (socket) {
    if (attached.has(socket)) return
    attached.add(socket)
    connections++
    socket.on('close', () => { connections-- })
    hyper.replicate(socket)
  }

  swarm.on('connection', attach)

  return {
    swarm,
    topic,
    get connections () { return connections },

    /** Join and return at once; discovery proceeds in the background. */
    async start () {
      await hyper.ready()
      for (const socket of swarm.connections) attach(socket)
      discovery = swarm.join(topic, { server: true, client: true })
    },

    /** Wait until the join has been announced and looked up; for tests and pairing. */
    async announced () {
      if (discovery) await discovery.flushed()
    },

    /** Wait for pending discovery and connections; heavy, for tests and pairing. */
    flush () {
      return swarm.flush()
    },

    /** Background: stop networking without forgetting the topic; `resume` reconnects. */
    async suspend () { if (own) await swarm.suspend() },
    async resume () { if (own) await swarm.resume() },

    async stop () {
      if (discovery) await discovery.destroy().catch(() => {})
      discovery = null
      if (own) await swarm.destroy()
    }
  }
}
