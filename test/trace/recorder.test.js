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
