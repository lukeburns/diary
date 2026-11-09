import { test } from 'node:test'
import assert from 'node:assert/strict'
import { formatDate, formatClock, dayKey, yearOf, formatShort, formatDay } from '../../src/renderer/dates.js'

test('formatShort and formatDay are the tab and title forms', () => {
  assert.equal(formatShort('2026-11-08T11:09:36.000-08:00', 'America/Los_Angeles'), 'Sun 8 Nov')
  assert.equal(formatDay('2026-11-08T11:09:36.000-08:00', 'America/Los_Angeles'), 'Sunday 8 November 2026')
})

test('formatDate renders weekday, day, month, year and start time in the entry zone', () => {
  assert.equal(formatDate('2026-11-08T11:09:36.000-08:00', 'America/Los_Angeles'), 'Sunday 8 November 2026, 11:09')
  assert.equal(formatDate('2024-06-24T00:06:00.000-07:00', 'America/Los_Angeles'), 'Monday 24 June 2024, 00:06')
})

test('formatDate follows the stored zone even when it differs from the offset of the machine', () => {
  // 11:09 Los Angeles is 20:09 in Berlin; the entry was written in Los Angeles.
  assert.equal(formatDate('2026-11-08T11:09:36.000-08:00', 'Europe/Berlin'), 'Sunday 8 November 2026, 20:09')
})

test('formatClock gives hh:mm for a time offset from the start', () => {
  assert.equal(formatClock('2026-11-08T11:09:36.000-08:00', 'America/Los_Angeles', 6 * 60 * 1000 + 19000), '11:15')
  assert.equal(formatClock('2026-11-08T23:58:00.000-08:00', 'America/Los_Angeles', 5 * 60 * 1000), '00:03')
})

test('dayKey and yearOf group entries', () => {
  assert.equal(dayKey('2026-11-08T11:09:36.000-08:00', 'America/Los_Angeles'), '2026-11-08')
  assert.equal(yearOf('2026-11-08T11:09:36.000-08:00', 'America/Los_Angeles'), '2026')
})
