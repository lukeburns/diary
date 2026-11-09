import { test } from 'node:test'
import assert from 'node:assert/strict'
import { encodeHeader, encodeEvent, encodeEnd, parseEntry, frames, finalText, stats, firstWords } from '../../src/trace/record.js'

const header = { id: 'a1b2', device: 'dev-1', started: '2026-11-08T11:09:36.000-08:00', tz: 'America/Los_Angeles' }
const events = [
  { t: 0, d: [0, 0, 'h'], s: 1, e: 1, dir: 'none' },
  { t: 90, d: [1, 0, 'i'], s: 2, e: 2, dir: 'none' },
  { t: 95, p: { open: 'other-entry' } },
  { t: 300, d: [2, 0, '!'], s: 3, e: 3, dir: 'none' }
]
const body = [encodeHeader(header), ...events.map(encodeEvent)].join('\n') + '\n'

test('header round-trips with a version field', () => {
  const { header: h } = parseEntry(encodeHeader(header) + '\n')
  assert.deepEqual(h, { v: 1, ...header })
})

test('a sealed entry parses to header, events, and end time', () => {
  const parsed = parseEntry(body + encodeEnd(400) + '\n')
  assert.deepEqual(parsed.header, { v: 1, ...header })
  assert.equal(parsed.events.length, 4)
  assert.equal(parsed.ended, true)
  assert.equal(parsed.endT, 400)
  assert.equal(parsed.truncated, false)
})

test('an unsealed entry parses with ended false', () => {
  const parsed = parseEntry(body)
  assert.equal(parsed.ended, false)
  assert.equal(parsed.endT, null)
  assert.equal(parsed.events.length, 4)
})

test('a truncated last line is dropped and flagged', () => {
  const parsed = parseEntry(body + '{"t":500,"d":[3,0')
  assert.equal(parsed.truncated, true)
  assert.equal(parsed.events.length, 4)
  assert.equal(parsed.ended, false)
})

test('frames excludes presence events', () => {
  const fr = frames(events)
  assert.equal(fr.length, 3)
  assert.ok(fr.every((e) => !e.p))
})

test('finalText replays splices; insert then delete-all is empty', () => {
  assert.equal(finalText(events), 'hi!')
  const gone = [
    { t: 0, d: [0, 0, 'abc'], s: 3, e: 3, dir: 'none' },
    { t: 10, d: [0, 3, ''], s: 0, e: 0, dir: 'none' }
  ]
  assert.equal(finalText(gone), '')
})

test('stats counts keystrokes, typed and deleted characters, and duration', () => {
  const paste = [{ t: 0, d: [0, 0, 'x'.repeat(5000)], s: 5000, e: 5000, dir: 'none' }]
  assert.deepEqual(stats(paste), { durationMs: 0, keystrokes: 1, typed: 5000, deleted: 0 })
  const mixed = [
    { t: 0, d: [0, 0, 'abc'], s: 3, e: 3, dir: 'none' },
    { t: 1000, d: [1, 2, ''], s: 1, e: 1, dir: 'none' },
    { t: 1500, p: { open: 'x' } }
  ]
  assert.deepEqual(stats(mixed), { durationMs: 1500, keystrokes: 2, typed: 3, deleted: 2 })
})

test('firstWords takes the first n words with whitespace collapsed', () => {
  assert.equal(firstWords('i am drawn back to this project in remembering'), 'i am drawn back to this')
  assert.equal(firstWords('  love\nlistens\n\n', 6), 'love listens')
  assert.equal(firstWords('', 6), '')
})
