import { test } from 'node:test'
import assert from 'node:assert/strict'

// The recorder samples once per animation frame. Node has no frames, so give it a
// setTimeout-backed one before the module loads.
globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(performance.now()), 0)
globalThis.cancelAnimationFrame = (id) => clearTimeout(id)

const { createRecorder } = await import('../../src/trace/recorder.js')

const tick = () => new Promise((r) => setTimeout(r, 8))

function fakeSurface () {
  const state = { v: '', s: 0, e: 0, dir: 'none', top: 0, left: 0 }
  return { state, read: () => ({ ...state }) }
}

test('event time follows the injected clock across a three hour sleep', async () => {
  let clock = 1_000_000
  const surface = fakeSurface()
  const rec = createRecorder({ surface, now: () => clock })
  rec.start()

  surface.state.v = 'a'; surface.state.s = surface.state.e = 1; clock += 100
  await tick()
  surface.state.v = 'ab'; surface.state.s = surface.state.e = 2; clock += 3 * 60 * 60 * 1000
  await tick()
  rec.stop()

  const { events } = rec.session()
  assert.equal(events.length, 2)
  assert.deepEqual(events[0].d, [0, 0, 'a'])
  assert.deepEqual(events[1].d, [1, 0, 'b'])
  assert.ok(events[1].t >= 10_800_000, `t should include the sleep, got ${events[1].t}`)
})

test('nothing on screen moves, nothing is recorded', async () => {
  const surface = fakeSurface()
  const rec = createRecorder({ surface, now: () => 5 })
  rec.start()
  await tick()
  rec.stop()
  assert.equal(rec.length, 0)
})

test('a recorder taken up again counts time from the entry\'s start, not from now', async () => {
  let clock = 2_000_000
  const surface = fakeSurface()
  surface.state.v = 'what was written before'; surface.state.s = surface.state.e = 23
  const rec = createRecorder({ surface, now: () => clock })
  rec.start({ since: clock - 90_000 }) // the entry began a minute and a half ago
  await tick()
  assert.equal(rec.length, 0, 'what is already on screen is frame zero, not an edit')
  surface.state.v = 'what was written before.'; surface.state.s = surface.state.e = 24; clock += 100
  await tick()
  rec.stop()
  const { events } = rec.session()
  assert.equal(events.length, 1)
  assert.deepEqual(events[0].d, [23, 0, '.'])
  assert.ok(events[0].t >= 90_100, `t should run from the entry's start, got ${events[0].t}`)
})
