import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openEntry, closeTab, stepEntry } from '../../src/renderer/tabstate.js'

const fresh = () => ({ tabs: [{ kind: 'writing', entryId: null }], active: 0 })
const ids = (state) => state.tabs.map((t) => t.entryId)
const list = [{ id: 'c' }, { id: 'b' }, { id: 'a' }] // newest first, as the drawer has it

test('opening from the writing tab lays out a new tab and goes to it', () => {
  const s = fresh()
  assert.deepEqual(openEntry(s, 'a'), { opened: 'a', closed: null })
  assert.deepEqual(ids(s), [null, 'a'])
  assert.equal(s.active, 1)
  assert.equal(s.tabs[1].mode, 'still')
})

test('an entry already on the desk is gone to, not laid out twice', () => {
  const s = fresh()
  openEntry(s, 'a')
  openEntry(s, 'b', { newTab: true })
  assert.deepEqual(openEntry(s, 'a'), { opened: null, closed: null }, 'nothing opened or closed: no presence to record')
  assert.deepEqual(ids(s), [null, 'a', 'b'])
  assert.equal(s.active, 1)
  s.active = 0
  openEntry(s, 'b', { newTab: true })
  assert.deepEqual(ids(s), [null, 'a', 'b'], 'even when a new tab was asked for')
  assert.equal(s.active, 2)
})

test('opening in a past tab turns its page: the old entry closes, the new one opens', () => {
  const s = fresh()
  openEntry(s, 'a')
  s.tabs[1].mode = 'replay'
  assert.deepEqual(openEntry(s, 'b'), { opened: 'b', closed: 'a' })
  assert.deepEqual(ids(s), [null, 'b'])
  assert.equal(s.tabs[1].mode, 'still')
})

test('closing the tab in hand goes to its right neighbour, or the last tab', () => {
  const s = fresh()
  openEntry(s, 'a'); openEntry(s, 'b', { newTab: true }); openEntry(s, 'c', { newTab: true })
  s.active = 1
  assert.equal(closeTab(s, 1), 'a')
  assert.deepEqual(ids(s), [null, 'b', 'c'])
  assert.equal(s.tabs[s.active].entryId, 'b')
  s.active = 2
  assert.equal(closeTab(s, 2), 'c')
  assert.equal(s.tabs[s.active].entryId, 'b')
})

test('closing a tab left of the one in hand keeps the same page in hand', () => {
  const s = fresh()
  openEntry(s, 'a'); openEntry(s, 'b', { newTab: true }); openEntry(s, 'c', { newTab: true })
  assert.equal(s.tabs[s.active].entryId, 'c')
  closeTab(s, 1)
  assert.equal(s.tabs[s.active].entryId, 'c')
})

test('the writing tab cannot be closed', () => {
  const s = fresh()
  openEntry(s, 'a')
  assert.equal(closeTab(s, 0), null)
  assert.deepEqual(ids(s), [null, 'a'])
})

test('stepping back from the writing tab opens the newest entry once, however often it is pressed', () => {
  const s = fresh()
  assert.deepEqual(stepEntry(s, list, -1), { opened: 'c', closed: null })
  s.active = 0
  assert.deepEqual(stepEntry(s, list, -1), { opened: null, closed: null })
  assert.deepEqual(ids(s), [null, 'c'])
  assert.equal(s.active, 1)
  s.active = 0
  assert.equal(stepEntry(s, list, +1), null, 'nothing newer than today')
})

test('stepping within a past tab turns the page to the older or newer entry', () => {
  const s = fresh()
  openEntry(s, 'b')
  assert.deepEqual(stepEntry(s, list, -1), { opened: 'a', closed: 'b' })
  assert.deepEqual(stepEntry(s, list, +1), { opened: 'b', closed: 'a' })
  assert.deepEqual(stepEntry(s, list, +1), { opened: 'c', closed: 'b' })
  assert.equal(stepEntry(s, list, +1), null, 'the newest has nothing newer')
})
