/**
 * A text surface: the only file here that knows the DOM exists.
 *
 * A plain <textarea> does the editing, because nothing else has its native
 * IME, mobile, spellcheck and accessibility behaviour for free. Under it sits
 * an invisible mirror laid out identically, used to measure caret and
 * selection geometry — so both can be drawn during replay, when the textarea
 * isn't focused and the browser would otherwise show nothing at all.
 *
 * Recorder and player talk to this through read() and write(state). Any other
 * surface implementing those two could be swapped in.
 */

const ZWSP = '​';
const STYLE_ID = 'session-surface-styles';

const CSS = `
.session-surface { position: relative; overflow: hidden; }
.session-surface > .mirror,
.session-surface > .input {
  position: absolute; inset: 0; margin: 0; border: 0;
  padding: var(--surface-padding, 14px);
  box-sizing: border-box;
  font: inherit; line-height: inherit;
  white-space: pre-wrap; overflow-wrap: break-word;
  overflow-y: scroll; overflow-x: hidden;
}
.session-surface > .mirror { opacity: 0; pointer-events: none; }
.session-surface > .input { outline: 0; resize: none; background: none; color: inherit; }
.session-surface.replaying > .input { caret-color: transparent; }
.session-surface > .caret {
  position: absolute; width: 2px; display: none; pointer-events: none;
  background: var(--surface-caret, currentColor);
  animation: session-blink 1.06s step-end infinite;
}
.session-surface .sel {
  position: absolute; pointer-events: none;
  background: var(--surface-selection, rgba(40, 110, 240, 0.28));
}
@keyframes session-blink { 0%, 49% { opacity: 1 } 50%, 100% { opacity: 0 } }
`;

function injectStyles() {
  if (document.getElementById(STYLE_ID)) return;
  const el = document.createElement('style');
  el.id = STYLE_ID;
  el.textContent = CSS;
  document.head.appendChild(el);
}

export function createSurface(host, { placeholder = '' } = {}) {
  injectStyles();
  host.classList.add('session-surface');

  const mirror = document.createElement('div');
  mirror.className = 'mirror';
  mirror.setAttribute('aria-hidden', 'true');

  const selbox = document.createElement('div');
  selbox.setAttribute('aria-hidden', 'true');

  const caret = document.createElement('div');
  caret.className = 'caret';

  const input = document.createElement('textarea');
  input.className = 'input';
  input.spellcheck = false;
  input.placeholder = placeholder;

  host.append(mirror, selbox, caret, input);

  // Re-reading .value copies the whole document, and read() runs every frame —
  // so only do it when an input event says the text actually changed.
  let cachedValue = '';
  let dirty = false;
  let mirrorValue = null;
  let lineHeight = 21;

  input.addEventListener('input', () => {
    dirty = true;
  });

  function read() {
    if (dirty) {
      dirty = false;
      cachedValue = input.value;
    }
    return {
      v: cachedValue,
      s: input.selectionStart,
      e: input.selectionEnd,
      dir: input.selectionDirection,
      top: input.scrollTop,
      left: input.scrollLeft
    };
  }

  function syncMirror(v) {
    if (v === mirrorValue) return;
    mirror.textContent = v + ZWSP;
    mirrorValue = v;
    lineHeight = parseFloat(getComputedStyle(mirror).lineHeight) || lineHeight;
  }

  function rectsFor(a, b) {
    const node = mirror.firstChild;
    if (!node) return [];
    const range = document.createRange();
    range.setStart(node, Math.min(a, node.length));
    range.setEnd(node, Math.min(b, node.length));
    return [...range.getClientRects()];
  }

  function write(state) {
    syncMirror(state.v);
    if (input.value !== state.v) {
      input.value = state.v;
      cachedValue = state.v;
    }
    // Keep the native selection collapsed — the highlight is drawn below, and a
    // native one underneath would double up.
    try {
      input.setSelectionRange(state.s, state.s);
    } catch {
      /* selection out of range mid-rebuild; the next write fixes it */
    }
    input.scrollTop = state.top;
    input.scrollLeft = state.left;
    mirror.scrollTop = state.top;
    mirror.scrollLeft = state.left;

    const box = mirror.getBoundingClientRect();
    const a = Math.min(state.s, state.e);
    const b = Math.max(state.s, state.e);

    selbox.textContent = '';
    if (b > a) {
      let drawn = 0;
      for (const r of rectsFor(a, b)) {
        if (r.bottom < box.top || r.top > box.bottom || r.width <= 0) continue;
        if (++drawn > 300) break;
        const d = document.createElement('div');
        d.className = 'sel';
        d.style.left = `${r.left - box.left}px`;
        d.style.top = `${r.top - box.top}px`;
        d.style.width = `${r.width}px`;
        d.style.height = `${r.height}px`;
        selbox.appendChild(d);
      }
    }

    // The caret sits at the focus end, which is the left end of a backward
    // selection.
    const at = state.dir === 'backward' ? a : b;
    const [r] = rectsFor(at, at + 1);
    if (!r) {
      caret.style.display = 'none';
      return;
    }
    const top = r.top - box.top;
    if (top < -lineHeight || top > box.height) {
      caret.style.display = 'none';
      return;
    }
    caret.style.display = 'block';
    caret.style.left = `${r.left - box.left}px`;
    caret.style.top = `${top}px`;
    caret.style.height = `${r.height || lineHeight}px`;
  }

  function setEditable(editable) {
    input.readOnly = !editable;
    host.classList.toggle('replaying', !editable);
    if (editable) {
      caret.style.display = 'none';
      selbox.textContent = '';
    }
  }

  function clear() {
    input.value = '';
    cachedValue = '';
    dirty = false;
    mirrorValue = null;
    mirror.textContent = '';
    selbox.textContent = '';
    caret.style.display = 'none';
  }

  return {
    read,
    write,
    setEditable,
    clear,
    focus: () => input.focus(),
    repaint: (state) => write(state),
    get element() {
      return input;
    }
  };
}
