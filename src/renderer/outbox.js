/**
 * What the renderer still owes the disk: frames the recorder has produced but
 * the store has not confirmed, plus presence events. A batch that fails to
 * write goes back in and is retried whole on the next take, so a bad moment
 * for the disk costs latency, never words.
 */
export function createOutbox (allFrames) {
  let sent = 0          // frames confirmed or in flight
  let extra = []        // presence events waiting
  let retry = []        // a failed batch, resent before anything newer

  return {
    queue (event) {
      extra.push(event)
    },

    get pending () {
      return retry.length > 0 || extra.length > 0 || allFrames().length > sent
    },

    /** Everything unsent, oldest first. Marks it in flight. */
    take () {
      const frames = allFrames()
      const fresh = frames.slice(sent)
      sent = frames.length
      const batch = retry.concat(fresh, extra).sort((a, b) => a.t - b.t)
      retry = []
      extra = []
      return batch
    },

    /** The batch did not reach the disk; hold it for the next take. */
    fail (batch) {
      retry = retry.concat(batch)
    }
  }
}
