// Writes two finished entries into <userData>/entries so the app has something to
// open during screenshot checks. Usage: node test/fixtures/make-fixtures.mjs <userData>
import { createStore } from '../../src/main/files.js'

const root = process.argv[2]
if (!root) throw new Error('usage: make-fixtures.mjs <userData>')
const TZ = 'America/Los_Angeles'
const store = createStore(root)

/** Turn a script of { type | del | pause } beats into lab frames with realistic gaps. */
function frames (script) {
  const events = []
  let v = ''
  let t = 0
  let seed = 11
  const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
  for (const beat of script) {
    if (beat.pause) t += beat.pause
    if (beat.type) {
      for (const ch of beat.type) {
        t += ch === ' ' ? 80 + Math.round(rand() * 160) : 50 + Math.round(rand() * 120)
        events.push({ t, d: [v.length, 0, ch], s: v.length + 1, e: v.length + 1, dir: 'none' })
        v += ch
      }
    }
    if (beat.del) {
      for (let i = 0; i < beat.del && v.length; i++) {
        t += 45 + Math.round(rand() * 60)
        v = v.slice(0, -1)
        events.push({ t, d: [v.length, 1, ''], s: v.length, e: v.length, dir: 'none' })
      }
    }
  }
  return { events, end: t + 1200 }
}

async function write (startedIso, script, presence = []) {
  const e = await store.createEntry({ device: 'fixture', started: new Date(startedIso), tz: TZ })
  const { events, end } = frames(script)
  await store.appendEvents(e.id, events.concat(presence).sort((a, b) => a.t - b.t))
  await store.finishEntry(e.id, end)
  return e
}

const a = await write('2026-11-07T17:12:04.000Z', [
  { type: 'love listens' },
  { pause: 9000 },
  { type: ', or tries to. what i meant was' },
  { pause: 4000 },
  { del: 31 },
  { pause: 2600 },
  { type: '.' }
])

await write('2026-11-08T19:09:36.000Z', [
  { type: 'what draws me back to here this project?' },
  { pause: 6000 },
  { del: 40 },
  { type: 'something is drawing me back to this project. i remember something i ' },
  { type: 'am missing ' },
  { pause: 1500 },
  { del: 11 },
  { type: 'have forgotten in my writing practice. what is it?' },
  { pause: 12000 },
  { del: 50 },
  { type: ': how complete' },
  { type: 'ly tolerating ' },
  { pause: 2000 },
  { del: 14 },
  { type: ' affection for the incomplete seeds growth in life.\nin how traces are preserved, i recall the quality of attention through which the seed grows.' }
], [{ t: 30000, p: { open: a.id } }])

console.log('fixtures written to', root)
