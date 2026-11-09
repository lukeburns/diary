import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createOutbox } from '../../src/renderer/outbox.js'

const f = (t) => ({ t, d: [0, 0, 'x'], s: 1, e: 1, dir: 'none' })

test('take returns new frames and queued extras in time order, once', () => {
  const frames = [f(10), f(20)]
  const box = createOutbox(() => frames)
  box.queue({ t: 15, p: { open: 'a' } })
  assert.deepEqual(box.take().map((e) => e.t), [10, 15, 20])
  assert.deepEqual(box.take(), [])
  frames.push(f(30))
  assert.deepEqual(box.take().map((e) => e.t), [30])
})

test('a failed batch is retried in full on the next take', () => {
  const frames = [f(10), f(20)]
  const box = createOutbox(() => frames)
  box.queue({ t: 15, p: { open: 'a' } })
  const batch = box.take()
  box.fail(batch)
  frames.push(f(30))
  assert.deepEqual(box.take().map((e) => e.t), [10, 15, 20, 30])
})

test('pending reports whether anything is unsent', () => {
  const frames = []
  const box = createOutbox(() => frames)
  assert.equal(box.pending, false)
  frames.push(f(1))
  assert.equal(box.pending, true)
  box.take()
  assert.equal(box.pending, false)
})
