import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildStill } from '../../src/trace/still.js'

// Build frames by typing against a running document, so positions are always right.
function session (ops) {
  const events = []
  let v = ''
  let t = 0
  for (const op of ops) {
    t += 100
    if (op.type) {
      for (const ch of op.type) {
        const pos = op.at ?? v.length
        v = v.slice(0, pos) + ch + v.slice(pos)
        events.push({ t, d: [pos, 0, ch], s: pos + 1, e: pos + 1, dir: 'none' })
        if (op.at !== undefined) op.at++
      }
    } else if (op.del) {
      const end = op.at ?? v.length
      const start = end - op.del
      v = v.slice(0, start) + v.slice(end)
      events.push({ t, d: [start, op.del, ''], s: start, e: start, dir: 'none' })
    } else if (op.replace) {
      const [from, to, text] = op.replace
      v = v.slice(0, from) + text + v.slice(to)
      events.push({ t, d: [from, to - from, text], s: from + text.length, e: from + text.length, dir: 'none' })
    } else if (op.paste) {
      const pos = v.length
      v += op.paste
      events.push({ t, d: [pos, 0, op.paste], s: v.length, e: v.length, dir: 'none' })
    }
  }
  return events
}

test('a retyped word follows the dead one it replaced', () => {
  const runs = buildStill(session([{ type: 'teh ' }, { del: 4 }, { type: 'the ' }]))
  assert.deepEqual(runs, [{ text: 'teh ', alive: false }, { text: 'the ', alive: true }])
})

test('typing over a selection puts the cut text before its replacement', () => {
  const runs = buildStill(session([{ type: 'a cat sat' }, { replace: [2, 5, 'dog'] }]))
  assert.deepEqual(runs, [
    { text: 'a ', alive: true },
    { text: 'cat', alive: false },
    { text: 'dog sat', alive: true }
  ])
})

test('inserting inside a live word keeps everything alive in order', () => {
  const runs = buildStill(session([{ type: 'wrd' }, { type: 'o', at: 1 }]))
  assert.deepEqual(runs, [{ text: 'word', alive: true }])
})

test('deleting everything leaves only dead runs and an empty final', () => {
  const runs = buildStill(session([{ type: 'to annihilation' }, { del: 15 }]))
  assert.deepEqual(runs, [{ text: 'to annihilation', alive: false }])
  assert.equal(runs.filter((r) => r.alive).map((r) => r.text).join(''), '')
})

test('a large paste is a single alive run', () => {
  const big = 'x'.repeat(5000)
  const runs = buildStill(session([{ paste: big }]))
  assert.deepEqual(runs, [{ text: big, alive: true }])
})

test('newlines stay inside runs', () => {
  const runs = buildStill(session([{ type: 'one\ntwo' }, { del: 3 }, { type: 'three' }]))
  assert.deepEqual(runs, [
    { text: 'one\n', alive: true },
    { text: 'two', alive: false },
    { text: 'three', alive: true }
  ])
})

test('positions count UTF-16 units, so deleting an emoji kills only the emoji', () => {
  const runs = buildStill(session([{ type: 'a' }, { paste: '😀' }, { type: 'b' }, { replace: [1, 3, ''] }]))
  assert.deepEqual(runs, [
    { text: 'a', alive: true },
    { text: '😀', alive: false },
    { text: 'b', alive: true }
  ])
})

test('an empty trace is an empty still', () => {
  assert.deepEqual(buildStill([]), [])
})

test('presence events are ignored', () => {
  const events = [...session([{ type: 'hi' }]), { t: 999, p: { open: 'x' } }]
  assert.deepEqual(buildStill(events), [{ text: 'hi', alive: true }])
})
