/**
 * Replay: the lab player on a read-only surface. Deletion vanishes, as the writer
 * saw it. The date line carries the clock: the start time stays, and the time at
 * the current writing position advances in pink. Under it, the scrubber, which
 * belongs to the reader.
 */
import { createSurface } from '../../trace/surface.js'
import { createPlayer } from '../../trace/player.js'
import { createPace } from '../../trace/timeline.js'
import { frames } from '../../trace/record.js'
import { formatDate, formatClock } from '../dates.js'
import { createScrubber, stepWatch, STEP_MS } from '../scrubber.js'

export function mountReplay (container, entry, { ordinal, startFrac = 0, autoplay = true }) {
  const header = entry.header || {}
  container.replaceChildren()

  const col = document.createElement('div')
  col.className = 'col replaying'

  const dateline = document.createElement('div')
  dateline.className = 'dateline'
  const left = document.createElement('span')
  const dateEl = document.createElement('span')
  dateEl.textContent = header.started ? formatDate(header.started, header.tz) : ''
  const clock = document.createElement('span')
  clock.className = 'clock'
  left.append(dateEl, clock)
  const ordinalEl = document.createElement('span')
  ordinalEl.className = 'ordinal'
  ordinalEl.textContent = ordinal ? String(ordinal) : ''
  dateline.append(left, ordinalEl)
  col.append(dateline)

  let player = null
  const scrubber = createScrubber(col, {
    onSeek: (frac) => { if (player) player.seek(frac * player.timeline.watchTotal) },
    onToggle: () => { if (player) player.toggle() }
  })

  const host = document.createElement('div')
  host.className = 'writing-host'
  col.append(host)
  container.append(col)

  const surface = createSurface(host)
  surface.setEditable(false)

  let watch = 0
  player = createPlayer({
    session: { events: frames(entry.events) },
    surface,
    pace: createPace(),
    onFrame: (f) => {
      watch = f.watch
      if (header.started) clock.textContent = formatClock(header.started, header.tz, f.writing)
      scrubber.update(f.watchTotal ? f.watch / f.watchTotal : 0)
      scrubber.setPlaying(f.playing)
    }
  })
  if (startFrac > 0) player.seek(startFrac * player.timeline.watchTotal)
  if (autoplay) player.play()

  return {
    toggle: () => player.toggle(),
    step: (dir) => player.seek(stepWatch(watch, dir * STEP_MS, player.timeline.watchTotal)),
    destroy: () => player.destroy()
  }
}
