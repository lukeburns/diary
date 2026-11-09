/**
 * The reader's instrument. A thin track under the date line while an entry
 * replays: the played portion in the present's colour, a mark at the head.
 * Drag or click to seek; arrows step. It exists only in replay, so the writer
 * never sees it on the page they write.
 */
export const STEP_MS = 5000

export function fracFromPointer (clientX, rect) {
  if (!rect.width) return 0
  const f = (clientX - rect.left) / rect.width
  return Math.min(1, Math.max(0, f))
}

export function stepWatch (watch, deltaMs, watchTotal) {
  return Math.min(watchTotal, Math.max(0, watch + deltaMs))
}

export function createScrubber (container, { onSeek }) {
  const el = document.createElement('div')
  el.className = 'scrub'
  el.setAttribute('role', 'slider')
  el.setAttribute('aria-label', 'replay position')
  const played = document.createElement('div')
  played.className = 'scrub-played'
  const head = document.createElement('div')
  head.className = 'scrub-head'
  el.append(played, head)
  container.append(el)

  let dragging = false
  const seekTo = (ev) => onSeek(fracFromPointer(ev.clientX, el.getBoundingClientRect()))
  el.addEventListener('pointerdown', (ev) => {
    dragging = true
    el.setPointerCapture(ev.pointerId)
    seekTo(ev)
  })
  el.addEventListener('pointermove', (ev) => { if (dragging) seekTo(ev) })
  const stop = (ev) => { if (dragging) { dragging = false; el.releasePointerCapture(ev.pointerId) } }
  el.addEventListener('pointerup', stop)
  el.addEventListener('pointercancel', stop)

  return {
    el,
    update (frac) {
      const pct = `${(Math.min(1, Math.max(0, frac)) * 100).toFixed(3)}%`
      played.style.width = pct
      head.style.left = pct
      el.setAttribute('aria-valuenow', String(Math.round(frac * 100)))
    },
    get dragging () { return dragging }
  }
}
