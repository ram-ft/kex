import { h, replace } from '../core/dom.js';
import { icon } from './icons.js';
import { skeletonLines } from './ui.js';

// A grid of cards the viewer can rearrange and resize.
//   • Drag a card by its handle (or press and hold anywhere on it); neighbours
//     slide out of the way.
//   • Drag the corner handle sideways to change the width (2–6 of 6 columns).
//     Each card draws a small, medium or large layout for its width.
//   • Keyboard: Space on the handle picks a card up, arrows move it, Space drops
//     it, Escape cancels. Arrows on the corner handle resize.
// The layout is a per-browser convenience kept in localStorage.
// Interaction adapted from kokonutui's Widget Grid (MIT, kokonut-labs).
//
// items: [{ id, title, icon, defaultSpan, rows, load: () => Promise, render(size, data, api) }]

const COLUMNS = 6;
const NARROW_COLUMNS = 2;
const MIN_SPAN = 2;
const GAP = 12;
const NARROW_BELOW = 576;
const LONG_PRESS_MS = 350;
const PRESS_SLOP = 8;
const SIZE_LABEL = { s: 'small', m: 'medium', l: 'large' };
const EASE = 'cubic-bezier(.23, 1, .32, 1)';

export function sizeForSpan(span, narrow = false) {
  if (narrow) return span <= MIN_SPAN ? 's' : 'm';
  if (span <= 2) return 's';
  return span <= 4 ? 'm' : 'l';
}
const clampSpan = (n) => Math.min(COLUMNS, Math.max(MIN_SPAN, Math.round(n)));
const narrowSpan = (n) => (n <= MIN_SPAN ? 1 : 2);
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function normalize(saved, items) {
  const known = new Set(items.map((i) => i.id));
  const seen = new Set();
  const out = [];
  for (const e of Array.isArray(saved) ? saved : []) {
    if (e && known.has(e.id) && !seen.has(e.id)) { seen.add(e.id); out.push({ id: e.id, span: clampSpan(Number(e.span) || MIN_SPAN) }); }
  }
  for (const i of items) if (!seen.has(i.id)) out.push({ id: i.id, span: clampSpan(i.defaultSpan ?? MIN_SPAN) });
  return out;
}

function readSaved(key) {
  try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch { return null; }
}
function writeSaved(key, value) {
  try { if (value) localStorage.setItem(key, JSON.stringify(value)); else localStorage.removeItem(key); } catch { /* storage unavailable */ }
}

function moveItem(list, from, to) {
  const next = list.slice();
  const [m] = next.splice(from, 1);
  next.splice(to, 0, m);
  return next;
}
const contains = (r, x, y) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;

export function widgetGrid({ items, storageKey, rowHeight = 168, onChange }) {
  const byId = new Map(items.map((i) => [i.id, i]));
  const defaults = normalize(null, items);
  let layout = normalize(storageKey ? readSaved(storageKey) : null, items);
  let narrow = false;
  let drag = null;      // { id, mode: 'pointer'|'keyboard', pointerId, grabX, grabY, lastX, lastY, lastT, vx, tilt, skipId, snapshot }
  let press = null;     // pending long press
  let resize = null;    // { id, x, span }
  let reordering = false;
  const cells = new Map();
  const state = new Map(); // id -> { status, data, error, size }

  const instructionsId = `wg-help-${Math.random().toString(36).slice(2, 8)}`;
  const live = h('p', { class: 'sr-only', 'aria-live': 'assertive' });
  const slots = h('div', { class: 'wg-slots', 'aria-hidden': 'true' });
  const grid = h('div', { class: 'wg-grid', style: { gap: `${GAP}px` } }, slots);
  grid.style.setProperty('--wg-row', `${rowHeight}px`);
  const wrap = h('div', { class: 'wg' }, grid,
    h('p', { class: 'sr-only', id: instructionsId },
      'Press Space to pick up. Use the arrow keys to move, Space to drop and Escape to cancel. With a pointer, drag the handle or press and hold a card.'),
    live);

  const announce = (text) => { live.textContent = live.textContent === text ? `${text} ` : text; };
  const titleOf = (id) => byId.get(id)?.title ?? id;
  const positionText = (id) => `position ${layout.findIndex((c) => c.id === id) + 1} of ${layout.length}`;
  const spanOf = (id) => layout.find((c) => c.id === id)?.span ?? MIN_SPAN;
  const spanText = (span) => `${narrow ? narrowSpan(span) : span} of ${narrow ? NARROW_COLUMNS : COLUMNS} columns, ${SIZE_LABEL[sizeForSpan(span, narrow)]}`;

  /* ── cells ── */
  for (const entry of layout) {
    const item = byId.get(entry.id);
    const body = h('div', { class: 'wg-body' });
    const grip = h('button', {
      class: 'wg-grip', type: 'button', 'data-no-press': '', 'aria-describedby': instructionsId, 'aria-pressed': 'false',
    }, icon('grip'));
    const resizer = h('button', { class: 'wg-resize', type: 'button', 'data-no-press': '' },
      h('svg', { viewBox: '0 0 10 10', width: 10, height: 10, 'aria-hidden': 'true' },
        h('circle', { cx: 8.5, cy: 3.5, r: 1.1, fill: 'currentColor' }),
        h('circle', { cx: 6, cy: 6, r: 1.1, fill: 'currentColor' }),
        h('circle', { cx: 3.5, cy: 8.5, r: 1.1, fill: 'currentColor' })));
    const head = h('div', { class: 'wg-head' },
      item.icon && h('span', { class: 'wg-icon', 'aria-hidden': 'true' }, icon(item.icon, { size: 14 })),
      h('h2', { class: 'wg-title' }, item.title),
      item.link && h('a', { class: 'wg-link', href: item.link.href, 'data-no-press': '' }, item.link.label),
      grip);
    const el = h('section', { class: 'wg-cell', 'data-id': entry.id, 'aria-label': item.title },
    h('div', { class: 'wg-surface' }, h('div', { class: 'wg-shadow' })),
    h('div', { class: 'wg-inner' }, head, body),
    resizer);
    el.style.setProperty('--rows', item.rows || 1);
    cells.set(entry.id, { el, body, grip, resizer });
    state.set(entry.id, { status: 'loading', data: null, error: null, size: null });

    el.addEventListener('pointerdown', (e) => startPress(e, entry.id));
    el.addEventListener('contextmenu', (e) => { if (drag || e.pointerType === 'touch') e.preventDefault(); });
    grip.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      cancelPress();
      liftPointer(entry.id, e.pointerId, e.clientX, e.clientY);
    });
    grip.addEventListener('keydown', (e) => onGripKey(e, entry.id));
    grip.addEventListener('blur', () => {
      if (drag?.mode === 'keyboard' && drag.id === entry.id && !reordering) endDrag(false);
    });
    resizer.addEventListener('pointerdown', (e) => startResize(e, entry.id));
    resizer.addEventListener('keydown', (e) => onResizeKey(e, entry.id));
  }

  function load(id) {
    const item = byId.get(id);
    const st = state.get(id);
    st.status = 'loading';
    renderBody(id, true);
    Promise.resolve(item.load ? item.load() : null)
      .then((data) => { st.status = 'ok'; st.data = data; })
      .catch((err) => { st.status = 'error'; st.error = err; })
      .finally(() => renderBody(id, true));
  }

  function renderBody(id, force = false) {
    const st = state.get(id);
    const c = cells.get(id);
    const size = sizeForSpan(spanOf(id), narrow);
    if (!force && st.size === size) return;
    st.size = size;
    const item = byId.get(id);
    let content;
    if (st.status === 'loading') content = skeletonLines(['70%', '45%', '58%']);
    else if (st.status === 'error') content = h('p', { class: 'wg-muted' }, st.error?.message || 'Couldn’t load this.');
    else content = item.render(size, st.data, { reload: () => load(id), size });
    const inner = h('div', { class: 'wg-content', 'data-size': size }, content);
    replace(c.body, inner);
    if (!reducedMotion()) inner.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220, easing: EASE });
  }

  function applyStyles() {
    for (const e of layout) {
      const c = cells.get(e.id);
      c.el.style.setProperty('--span', e.span);
      c.el.style.setProperty('--span-n', narrowSpan(e.span));
      const size = sizeForSpan(e.span, narrow);
      c.grip.setAttribute('aria-label', `Move ${titleOf(e.id)} (${SIZE_LABEL[size]})`);
      c.resizer.setAttribute('aria-label', `Resize ${titleOf(e.id)}, ${spanText(e.span)}`);
    }
  }

  /* ── measuring and FLIP ── */
  function measure() {
    const m = new Map();
    for (const [id, c] of cells) m.set(id, { x: c.el.offsetLeft, y: c.el.offsetTop, w: c.el.offsetWidth, h: c.el.offsetHeight });
    return m;
  }
  let rects = new Map();

  function commit(next, movedId) {
    const prev = measure();
    const focused = document.activeElement;
    reordering = true;
    layout = next;
    applyStyles();
    for (const e of layout) grid.appendChild(cells.get(e.id).el);
    for (const e of layout) renderBody(e.id);
    rects = measure();
    if (focused && focused !== document.activeElement && wrap.contains(focused)) focused.focus({ preventScroll: true });
    reordering = false;
    flip(prev, rects, movedId);
    placeDragged();
    if (storageKey) writeSaved(storageKey, isDefault() ? null : layout);
    onChange?.(layout);
  }

  function flip(prev, next, movedId) {
    if (reducedMotion()) return;
    const origin = next.get(movedId);
    const cx = origin ? origin.x + origin.w / 2 : 0;
    const cy = origin ? origin.y + origin.h / 2 : 0;
    for (const [id, n] of next) {
      const p = prev.get(id);
      if (!p || (drag?.mode === 'pointer' && drag.id === id)) continue;
      const dx = p.x - n.x;
      const dy = p.y - n.y;
      const moved = Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5;
      const c = cells.get(id);
      // Nearer neighbours leave first, so the shuffle ripples outward.
      const delay = moved && id !== movedId ? Math.min(100, Math.hypot(n.x + n.w / 2 - cx, n.y + n.h / 2 - cy) * 0.16) : 0;
      if (moved) {
        c.el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }],
          { duration: 420, easing: 'cubic-bezier(.3, 1.25, .4, 1)', delay, fill: 'backwards' });
      }
      if (p.w !== n.w || p.h !== n.h) {
        c.el.firstElementChild.animate([{ transform: `scale(${p.w / n.w}, ${p.h / n.h})` }, { transform: 'none' }],
          { duration: 380, easing: 'cubic-bezier(.3, 1.2, .4, 1)', delay, fill: 'backwards' });
      }
    }
  }

  function isDefault() {
    return layout.length === defaults.length && layout.every((e, i) => e.id === defaults[i].id && e.span === defaults[i].span);
  }

  /* ── pointer drag ── */
  const toGrid = (x, y) => { const b = grid.getBoundingClientRect(); return { x: x - b.left, y: y - b.top }; };

  function placeDragged() {
    if (!drag || drag.mode !== 'pointer') return;
    const r = rects.get(drag.id);
    if (!r) return;
    const p = toGrid(drag.lastX, drag.lastY);
    const ox = p.x - drag.grabX - r.x;
    const oy = p.y - drag.grabY - r.y;
    cells.get(drag.id).el.style.transform = `translate3d(${ox.toFixed(1)}px, ${oy.toFixed(1)}px, 0) rotate(${drag.tilt.toFixed(2)}deg) scale(1.02)`;
  }

  function liftPointer(id, pointerId, clientX, clientY) {
    if (drag || resize) return;
    rects = measure();
    const r = rects.get(id);
    const p = toGrid(clientX, clientY);
    drag = { id, mode: 'pointer', pointerId, grabX: p.x - r.x, grabY: p.y - r.y, lastX: clientX, lastY: clientY, lastT: performance.now(), vx: 0, tilt: 0, skipId: null, snapshot: layout };
    setLifted(id, true);
    announce(`${titleOf(id)} lifted, ${positionText(id)}.`);
    if (navigator.userActivation?.hasBeenActive) navigator.vibrate?.(8);
    window.addEventListener('pointermove', onDragMove);
    window.addEventListener('pointerup', onDragUp);
    window.addEventListener('pointercancel', onDragUp);
    window.addEventListener('keydown', onDragKey);
  }

  function onDragMove(e) {
    if (!drag || drag.mode !== 'pointer' || e.pointerId !== drag.pointerId) return;
    const now = performance.now();
    const dt = Math.max(1, now - drag.lastT);
    drag.vx += ((e.clientX - drag.lastX) / dt - drag.vx) * 0.35;
    // Lean into the direction of travel, a few degrees at most.
    drag.tilt = Math.max(-3, Math.min(3, drag.vx * 2.2));
    drag.lastX = e.clientX;
    drag.lastY = e.clientY;
    drag.lastT = now;
    placeDragged();
    const p = toGrid(e.clientX, e.clientY);
    hitTest(p.x, p.y);
  }

  function hitTest(x, y) {
    // Ignore the card just swapped with until the pointer leaves it, so cards
    // of different widths don't flip back and forth.
    if (drag.skipId) {
      const sr = rects.get(drag.skipId);
      if (sr && contains(sr, x, y)) return;
      drag.skipId = null;
    }
    const from = layout.findIndex((c) => c.id === drag.id);
    const to = layout.findIndex((c) => c.id !== drag.id && rects.get(c.id) && contains(rects.get(c.id), x, y));
    if (to < 0) return;
    drag.skipId = layout[to].id;
    commit(moveItem(layout, from, to), drag.id);
    announce(`${titleOf(drag.id)} moved to position ${to + 1} of ${layout.length}.`);
  }

  function onDragUp(e) { if (e.pointerId === drag?.pointerId) endDrag(false); }
  function onDragKey(e) { if (e.key === 'Escape') { e.preventDefault(); endDrag(true); } }

  function endDrag(cancel) {
    if (!drag) return;
    const d = drag;
    window.removeEventListener('pointermove', onDragMove);
    window.removeEventListener('pointerup', onDragUp);
    window.removeEventListener('pointercancel', onDragUp);
    window.removeEventListener('keydown', onDragKey);
    const el = cells.get(d.id).el;
    const from = el.style.transform;
    drag = null;
    if (cancel) commit(d.snapshot, d.id);
    el.style.transform = '';
    if (from && !reducedMotion()) {
      el.animate([{ transform: from }, { transform: 'none' }], { duration: 460, easing: 'cubic-bezier(.3, 1.3, .4, 1)' });
    }
    setLifted(d.id, false);
    if (cancel) {
      const i = d.snapshot.findIndex((c) => c.id === d.id);
      announce(`Move cancelled. ${titleOf(d.id)} returned to position ${i + 1} of ${d.snapshot.length}.`);
    } else {
      announce(`${titleOf(d.id)} dropped at ${positionText(d.id)}.`);
    }
  }

  function setLifted(id, on) {
    const c = cells.get(id);
    c.el.classList.toggle('is-lifted', on);
    c.grip.setAttribute('aria-pressed', String(on));
    grid.classList.toggle('is-arranging', on || Boolean(resize));
    drawSlots(on || Boolean(resize));
  }

  /* ── long press anywhere on a card ── */
  function startPress(e, id) {
    if (drag || resize || e.button !== 0) return;
    if (e.target.closest('[data-no-press], a, button, input, select, textarea, label')) return;
    cancelPress();
    press = {
      id, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, x: e.clientX, y: e.clientY,
      timer: setTimeout(() => {
        const p = press;
        cancelPress();
        if (p) liftPointer(p.id, p.pointerId, p.x, p.y);
      }, LONG_PRESS_MS),
    };
    window.addEventListener('pointermove', onPressMove);
    window.addEventListener('pointerup', cancelPress);
    window.addEventListener('pointercancel', cancelPress);
  }
  function onPressMove(e) {
    if (!press || e.pointerId !== press.pointerId) return;
    press.x = e.clientX;
    press.y = e.clientY;
    // Moving first means scrolling or selecting, not lifting.
    if (Math.hypot(e.clientX - press.startX, e.clientY - press.startY) > PRESS_SLOP) cancelPress();
  }
  function cancelPress() {
    if (press) clearTimeout(press.timer);
    press = null;
    window.removeEventListener('pointermove', onPressMove);
    window.removeEventListener('pointerup', cancelPress);
    window.removeEventListener('pointercancel', cancelPress);
  }

  // Stop the page scrolling under a finger that is holding a card.
  grid.addEventListener('touchmove', (e) => { if (drag?.mode === 'pointer' || resize) e.preventDefault(); }, { passive: false });

  /* ── resize ── */
  function applySpan(id, span) {
    const entry = layout.find((c) => c.id === id);
    if (!entry || entry.span === span) return;
    commit(layout.map((c) => (c.id === id ? { ...c, span } : c)), id);
    announce(`${titleOf(id)} resized to ${spanText(span)}.`);
  }

  function spanFromPointer(clientX) {
    const cols = narrow ? NARROW_COLUMNS : COLUMNS;
    const colW = (grid.clientWidth + GAP) / cols;
    const steps = Math.round((clientX - resize.x) / colW);
    if (!narrow) return clampSpan(resize.span + steps);
    const n = Math.max(1, Math.min(2, narrowSpan(resize.span) + steps));
    return n === 1 ? MIN_SPAN : Math.max(3, resize.span);
  }

  function startResize(e, id) {
    if (drag || e.button !== 0) return;
    e.preventDefault();
    cancelPress();
    resize = { id, x: e.clientX, span: spanOf(id) };
    cells.get(id).el.classList.add('is-resizing');
    grid.classList.add('is-arranging');
    drawSlots(true);
    window.addEventListener('pointermove', onResizeMove);
    window.addEventListener('pointerup', onResizeUp);
    window.addEventListener('pointercancel', onResizeUp);
  }
  function onResizeMove(e) { if (resize) applySpan(resize.id, spanFromPointer(e.clientX)); }
  function onResizeUp() {
    if (resize) cells.get(resize.id).el.classList.remove('is-resizing');
    resize = null;
    grid.classList.remove('is-arranging');
    drawSlots(false);
    window.removeEventListener('pointermove', onResizeMove);
    window.removeEventListener('pointerup', onResizeUp);
    window.removeEventListener('pointercancel', onResizeUp);
  }

  function onResizeKey(e, id) {
    const delta = ['ArrowRight', 'ArrowUp'].includes(e.key) ? 1 : ['ArrowLeft', 'ArrowDown'].includes(e.key) ? -1 : 0;
    if (!delta) return;
    e.preventDefault();
    const span = spanOf(id);
    applySpan(id, narrow ? (delta > 0 ? Math.max(3, span) : MIN_SPAN) : clampSpan(span + delta));
  }

  /* ── keyboard move ── */
  function verticalNeighbor(id, up) {
    const cur = rects.get(id);
    let best = -1;
    let bestDy = Infinity;
    let bestDx = Infinity;
    if (!cur) return best;
    const cx = cur.x + cur.w / 2;
    layout.forEach((c, i) => {
      const r = rects.get(c.id);
      const inRow = r && (up ? r.y + r.h <= cur.y + 1 : r.y >= cur.y + cur.h - 1);
      if (!inRow) return;
      const dy = Math.abs(r.y - cur.y);
      const dx = Math.abs(r.x + r.w / 2 - cx);
      if (dy < bestDy - 1 || (Math.abs(dy - bestDy) <= 1 && dx < bestDx)) { best = i; bestDy = dy; bestDx = dx; }
    });
    return best;
  }

  function onGripKey(e, id) {
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      if (drag?.id === id) endDrag(false);
      else if (!drag) {
        rects = measure();
        drag = { id, mode: 'keyboard', snapshot: layout };
        setLifted(id, true);
        announce(`${titleOf(id)} lifted, ${positionText(id)}. Arrow keys move it, Space drops it, Escape cancels.`);
      }
      return;
    }
    if (drag?.id !== id || drag.mode !== 'keyboard') return;
    if (e.key === 'Escape') { e.preventDefault(); endDrag(true); return; }
    const index = layout.findIndex((c) => c.id === id);
    let to = null;
    if (e.key === 'ArrowLeft') to = Math.max(0, index - 1);
    else if (e.key === 'ArrowRight') to = Math.min(layout.length - 1, index + 1);
    else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { const f = verticalNeighbor(id, e.key === 'ArrowUp'); to = f < 0 ? index : f; }
    if (to === null) return;
    e.preventDefault();
    if (to === index) { announce(`${titleOf(id)} is at ${positionText(id)}.`); return; }
    commit(moveItem(layout, index, to), id);
    announce(`${titleOf(id)} moved to position ${to + 1} of ${layout.length}.`);
  }

  /* ── slot dots: shown while arranging, one at every gutter crossing ── */
  function drawSlots(on) {
    replace(slots);
    if (!on) return;
    const cols = narrow ? NARROW_COLUMNS : COLUMNS;
    const rows = Math.max(1, Math.round((grid.offsetHeight + GAP) / (rowHeight + GAP)));
    const svg = h('svg', { width: '100%', height: '100%' });
    for (let c = 0; c <= cols; c++) {
      for (let r = 0; r <= rows; r++) svg.appendChild(h('circle', { cx: `${(c / cols) * 100}%`, cy: `${(r / rows) * 100}%`, r: 1.5, fill: 'currentColor' }));
    }
    slots.appendChild(svg);
  }

  /* ── container width decides 2 or 6 columns ── */
  const ro = new ResizeObserver(() => {
    const isNarrow = wrap.clientWidth < NARROW_BELOW;
    if (isNarrow !== narrow) {
      narrow = isNarrow;
      grid.classList.toggle('is-narrow', narrow);
      applyStyles();
      for (const e of layout) renderBody(e.id);
    }
    rects = measure();
    placeDragged();
  });

  applyStyles();
  for (const e of layout) grid.appendChild(cells.get(e.id).el);
  for (const e of layout) load(e.id);
  ro.observe(wrap);

  return {
    el: wrap,
    isDefault,
    reset() { commit(defaults.map((e) => ({ ...e })), defaults[0]?.id); announce('Layout reset.'); },
    reload(id) { if (cells.has(id)) load(id); },
    destroy() {
      ro.disconnect();
      cancelPress();
      endDrag(false);
      onResizeUp();
    },
  };
}
