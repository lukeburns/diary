import { formatShort, yearOf } from './dates.js'

/**
 * Every entry, newest first, grouped by year: date and first words, and the
 * device's name when the entry lives on another one. At the foot, the two
 * quiet acts of pairing: invite a device, or join another diary.
 */
export function renderDrawer (el, state, { currentId, writingEntry, onOpen, onInvite, onPair }) {
  el.replaceChildren()
  const rows = []
  if (writingEntry) {
    rows.push({ id: writingEntry.id, started: writingEntry.started, tz: writingEntry.tz, firstWords: '', open: true })
  }
  for (const e of state.entries) if (e.status === 'finished' || e.remote) rows.push(e)

  const list = document.createElement('div')
  list.className = 'drawer-list'

  if (!rows.length) {
    const p = document.createElement('div')
    p.className = 'empty'
    p.textContent = 'Nothing yet. Type on the page.'
    list.append(p)
  }

  let year = null
  for (const r of rows) {
    const y = yearOf(r.started, r.tz)
    if (y !== year) {
      year = y
      const h = document.createElement('div')
      h.className = 'year'
      h.textContent = y
      list.append(h)
    }
    const row = document.createElement('div')
    row.className = 'row' + (r.id === currentId ? ' current' : '') + (r.open ? ' open' : '') + (r.remote ? ' remote' : '') + (r.origin ? ' origin' : '')
    const d = document.createElement('span')
    d.className = 'd'
    d.textContent = formatShort(r.started, r.tz)
    const w = document.createElement('span')
    w.className = 'w'
    if (r.open) w.textContent = 'writing'
    else if (r.remote && r.status === 'open') w.textContent = `writing on ${r.label || 'another device'}`
    else w.textContent = r.firstWords
    row.append(d, w)
    if ((r.remote || r.origin) && r.status !== 'open') {
      const who = document.createElement('span')
      who.className = 'who'
      who.textContent = r.label || r.origin || 'another device'
      row.append(who)
    }
    if (!r.open) row.addEventListener('click', (ev) => onOpen(r.id, { newTab: ev.metaKey }))
    list.append(row)
  }
  el.append(list)

  const foot = document.createElement('div')
  foot.className = 'drawer-foot'
  const status = document.createElement('div')
  status.className = 'pair-status'
  if (state.pairing.invite) {
    status.append('invite, for one device, good for ten minutes:')
    const code = document.createElement('code')
    code.className = 'invite'
    code.textContent = state.pairing.invite
    status.append(code)
  } else if (state.pairing.message) {
    status.textContent = state.pairing.message
  }
  const acts = document.createElement('div')
  acts.className = 'pair-acts'
  const inviteBtn = document.createElement('button')
  inviteBtn.type = 'button'
  inviteBtn.className = 'quiet'
  inviteBtn.textContent = 'invite a device'
  inviteBtn.addEventListener('click', onInvite)
  const joinBtn = document.createElement('button')
  joinBtn.type = 'button'
  joinBtn.className = 'quiet'
  joinBtn.textContent = 'join another diary'
  joinBtn.addEventListener('click', () => {
    state.pairing.joining = !state.pairing.joining
    renderDrawer(el, state, { currentId, writingEntry, onOpen, onInvite, onPair })
  })
  acts.append(inviteBtn, joinBtn)
  foot.append(status, acts)
  if (state.pairing.joining) {
    const form = document.createElement('form')
    form.className = 'pair-form'
    const input = document.createElement('input')
    input.type = 'text'
    input.placeholder = 'paste the invite'
    input.autocomplete = 'off'
    input.spellcheck = false
    const go = document.createElement('button')
    go.type = 'submit'
    go.className = 'quiet'
    go.textContent = 'join'
    form.append(input, go)
    form.addEventListener('submit', (ev) => { ev.preventDefault(); if (input.value.trim()) onPair(input.value.trim()) })
    foot.append(form)
    setTimeout(() => input.focus(), 0)
  }
  el.append(foot)
}
