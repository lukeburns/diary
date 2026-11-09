import { test } from 'node:test'
import assert from 'node:assert/strict'
import { diff, applySplice, step, blankState, buildKeyframes, stateAt } from '../../src/trace/state.js'

test('diff then applySplice round-trips every kind of single edit', () => {
  const cases = [
    ['', 'a'],                       // first insert
    ['hello', 'hello world'],        // append
    ['hello world', 'hello'],        // delete at end
    ['the cat sat', 'the dog sat'],  // replace a word
    ['abc', 'abc' + 'x'.repeat(5000)], // paste
    ['smile', 'smile 😀'],            // emoji is two UTF-16 units
    ['a😀b', 'ab']                    // delete the emoji
  ]
  for (const [o, n] of cases) {
    const d = diff(o, n)
    assert.equal(applySplice(o, d), n, `round trip failed for ${JSON.stringify([o, n])}`)
  }
  assert.equal(diff('same', 'same'), null)
})

test('diff on an emoji counts UTF-16 code units', () => {
  const d = diff('smile', 'smile 😀')
  assert.deepEqual(d, [5, 0, ' 😀'])
  assert.equal(d[2].length, 3)
})

function syntheticSession (n) {
  // Type letters, delete one every seventh event, so the document both grows and shrinks.
  const events = []
  let v = ''
  for (let i = 0; i < n; i++) {
    if (i % 7 === 6 && v.length) {
      v = v.slice(0, -1)
      events.push({ t: i * 100, d: [v.length, 1, ''], s: v.length, e: v.length, dir: 'none' })
    } else {
      const ch = String.fromCharCode(97 + (i % 26))
      events.push({ t: i * 100, d: [v.length, 0, ch], s: v.length + 1, e: v.length + 1, dir: 'none' })
      v += ch
    }
  }
  return events
}

function naive (events, n) {
  const st = blankState()
  for (let i = 0; i <= n; i++) step(st, events[i])
  return st
}

test('stateAt from keyframes equals a naive replay at and around keyframe boundaries', () => {
  const events = syntheticSession(450)
  const kf = buildKeyframes(events)
  assert.equal(kf.length, 3) // before 0, before 200, before 400
  for (const n of [-1, 0, 1, 199, 200, 201, 399, 400, 449]) {
    assert.deepEqual(stateAt(events, kf, n), naive(events, n), `mismatch at n=${n}`)
  }
})
