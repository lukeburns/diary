import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sittingOver, ROLLOVER_IDLE_MS } from '../../src/trace/sitting.js'

const TZ = 'America/Los_Angeles'
const H = 60 * 60 * 1000

test('a sitting is not over while it is still the same local day', () => {
  const started = Date.parse('2026-11-21T09:00:00.000-08:00')
  assert.equal(sittingOver({ started, lastEventAt: started + 1000, now: started + 5 * H, tz: TZ }), false)
})

test('a new local day alone does not end it; the writer may still be typing', () => {
  const started = Date.parse('2026-11-21T23:50:00.000-08:00')
  const now = Date.parse('2026-11-22T00:20:00.000-08:00')
  assert.equal(sittingOver({ started, lastEventAt: now - 10 * 60 * 1000, now, tz: TZ }), false)
})

test('a new local day plus an hour of silence ends it', () => {
  const started = Date.parse('2026-11-21T23:50:00.000-08:00')
  const now = Date.parse('2026-11-22T01:00:00.000-08:00')
  assert.equal(sittingOver({ started, lastEventAt: now - ROLLOVER_IDLE_MS, now, tz: TZ }), true)
})

test('the day is the entry\'s local day, not UTC\'s', () => {
  // 15:00 in Los Angeles is 23:00 UTC; three hours later UTC has turned a day and Los Angeles has not.
  const started = Date.parse('2026-11-21T15:00:00.000-08:00')
  const now = started + 3 * H
  assert.equal(sittingOver({ started, lastEventAt: started, now, tz: TZ }), false)
  assert.equal(sittingOver({ started, lastEventAt: started, now, tz: 'UTC' }), true)
})

test('started may be an ISO string', () => {
  assert.equal(sittingOver({ started: '2026-11-21T09:00:00.000-08:00', lastEventAt: Date.parse('2026-11-21T09:00:00.000-08:00'), now: Date.parse('2026-11-23T09:00:00.000-08:00'), tz: TZ }), true)
})
