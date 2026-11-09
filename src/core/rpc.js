/**
 * Newline-delimited JSON over any duplex stream. The same framing serves the
 * Bare worklet on a phone, a sidecar on the desktop, and a pipe in a test.
 *
 *   request   {"id": 1, "method": "list", "params": {...}}
 *   response  {"id": 1, "result": ...}  |  {"id": 1, "error": "message"}
 *   event     {"event": "changed", "data": ...}
 */

export function createRpc (stream, { handlers = {}, onEvent = () => {} } = {}) {
  let buffer = ''
  let nextId = 1
  const pending = new Map()

  function send (obj) {
    const line = JSON.stringify(obj) + '\n'
    stream.write(typeof Buffer !== 'undefined' ? Buffer.from(line) : line)
  }

  async function handle (msg) {
    if (msg.event !== undefined) { onEvent(msg.event, msg.data); return }
    if (msg.method !== undefined) {
      const fn = handlers[msg.method]
      if (!fn) { send({ id: msg.id, error: `unknown method ${msg.method}` }); return }
      try {
        const result = await fn(msg.params || {})
        send({ id: msg.id, result: result === undefined ? null : result })
      } catch (err) {
        send({ id: msg.id, error: (err && err.message) || String(err) })
      }
      return
    }
    if (msg.id !== undefined && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error !== undefined) reject(new Error(msg.error))
      else resolve(msg.result)
    }
  }

  // Chunks may be strings, Node Buffers, or bare Uint8Arrays; all become UTF-8 text here.
  const decode = (chunk) => {
    if (typeof chunk === 'string') return chunk
    if (typeof Buffer !== 'undefined' && Buffer.isBuffer(chunk)) return chunk.toString('utf8')
    if (typeof TextDecoder !== 'undefined') return new TextDecoder().decode(chunk)
    let s = ''
    for (const b of chunk) s += String.fromCharCode(b)
    return decodeURIComponent(escape(s))
  }

  stream.on('data', (chunk) => {
    buffer += decode(chunk)
    let nl
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl)
      buffer = buffer.slice(nl + 1)
      if (!line.trim()) continue
      let msg
      try { msg = JSON.parse(line) } catch { continue }
      handle(msg).catch(() => {})
    }
  })

  return {
    call (method, params) {
      const id = nextId++
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject })
        send({ id, method, params })
      })
    },
    emit (event, data) {
      send({ event, data })
    }
  }
}
