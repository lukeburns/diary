import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPace, buildTimeline, DEFAULT_PACE } from '../../src/trace/timeline.js'

test('default pace passes gaps at or below the knee through unchanged', () => {
  const pace = createPace()
  assert.equal(DEFAULT_PACE.knee, 400)
  for (const g of [0, 1, 100, 400]) assert.equal(pace(g), g)
})

test('default pace compresses long gaps but keeps their order', () => {
  const pace = createPace()
  const gaps = [1000, 20000, 300000, 1800000]
  const out = gaps.map(pace)
  for (let i = 0; i < gaps.length; i++) assert.ok(out[i] < gaps[i], `gap ${gaps[i]} not compressed`)
  for (let i = 1; i < out.length; i++) assert.ok(out[i] > out[i - 1], 'pace must be strictly increasing')
  assert.ok(out[1] > 1200 && out[1] < 1400, `20s renders near 1.3s, got ${out[1]}`)
  assert.ok(out[2] > 2800 && out[2] < 3000, `5min renders near 2.9s, got ${out[2]}`)
})

test('alpha of 1 is real time', () => {
  const pace = createPace({ knee: 400, alpha: 1 })
  assert.equal(pace(300000), 300000)
})

test('indexAtWatch brackets the timeline', () => {
  const events = [0, 100, 5000, 5100].map((t, i) => ({ t, d: [i, 0, 'x'], s: i + 1, e: i + 1, dir: 'none' }))
  const tl = buildTimeline(events)
  assert.equal(tl.indexAtWatch(-1), -1)
  assert.equal(tl.indexAtWatch(0), 0)
  assert.equal(tl.indexAtWatch(tl.watchTotal), 3)
  assert.equal(tl.indexAtWatch(tl.watchTotal + 1), 3)
  assert.equal(tl.writingTotal, 5100)
  assert.ok(tl.watchTotal < tl.writingTotal, 'the 4.9s pause is compressed')
})
