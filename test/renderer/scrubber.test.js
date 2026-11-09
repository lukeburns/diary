import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fracFromPointer, stepWatch } from '../../src/renderer/scrubber.js'

test('fracFromPointer maps a pointer x within the track to 0..1 and clamps outside it', () => {
  const rect = { left: 100, width: 400 }
  assert.equal(fracFromPointer(100, rect), 0)
  assert.equal(fracFromPointer(300, rect), 0.5)
  assert.equal(fracFromPointer(500, rect), 1)
  assert.equal(fracFromPointer(50, rect), 0)
  assert.equal(fracFromPointer(900, rect), 1)
  assert.equal(fracFromPointer(300, { left: 100, width: 0 }), 0)
})

test('stepWatch moves by a fixed watch-time step and clamps to the timeline', () => {
  assert.equal(stepWatch(10000, 5000, 60000), 15000)
  assert.equal(stepWatch(10000, -5000, 60000), 5000)
  assert.equal(stepWatch(2000, -5000, 60000), 0)
  assert.equal(stepWatch(58000, 5000, 60000), 60000)
})
