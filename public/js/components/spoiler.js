import { h } from '../core/dom.js';

// Inline secret hidden under a field of drifting specks. Click it (or focus it
// and press Enter/Space) and the specks are blown away from that point while
// the text comes into focus. Used for values that should not show on a shared
// screen until the user asks, such as a freshly created access token.
// Interaction adapted from kokonutui's Spoiler Text (MIT, kokonut-labs).

const DENSITY = 1 / 6;      // specks per square pixel
const MAX_SPECKS = 2400;
const DRIFT = 7;            // px per second while shimmering
const WAVE_MS = 520;        // reveal wave crosses the whole spoiler in this long
const FADE_MS = 360;        // a hit speck fades over this long
const THROW = 70;

const easeOut = (t) => 1 - (1 - t) ** 3;

function union(rects) {
  return {
    left: Math.min(...rects.map((r) => r.left)),
    top: Math.min(...rects.map((r) => r.top)),
    right: Math.max(...rects.map((r) => r.right)),
    bottom: Math.max(...rects.map((r) => r.bottom)),
  };
}

// Parks the canvas at 0,0, measures, then moves it onto the text's bounding box;
// returns each line's box relative to the canvas.
function fitCanvas(canvas, ctx, text) {
  const lines = Array.from(text.getClientRects());
  if (!lines.length) return null;
  const b = union(lines);
  canvas.style.left = '0px';
  canvas.style.top = '0px';
  const o = canvas.getBoundingClientRect();
  canvas.style.left = `${b.left - o.left}px`;
  canvas.style.top = `${b.top - o.top}px`;
  const width = b.right - b.left;
  const height = b.bottom - b.top;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const boxes = lines.map((r) => ({ left: r.left - b.left, top: r.top - b.top, right: r.right - b.left, bottom: r.bottom - b.top }));
  return { width, height, boxes };
}

function makeSpecks(boxes) {
  const specks = [];
  const area = boxes.reduce((s, x) => s + (x.right - x.left) * (x.bottom - x.top), 0);
  const scale = Math.min(1, MAX_SPECKS / Math.max(1, area * DENSITY));
  boxes.forEach((box, index) => {
    const w = box.right - box.left;
    const hgt = box.bottom - box.top;
    const count = Math.round(w * hgt * DENSITY * scale);
    for (let i = 0; i < count; i++) {
      const angle = Math.random() * Math.PI * 2;
      const speed = DRIFT * (0.3 + Math.random() * 0.7);
      specks.push({
        x: box.left + Math.random() * w, y: box.top + Math.random() * hgt,
        vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed,
        phase: Math.random(), rate: 0.35 + Math.random() * 0.9,
        size: Math.random() < 0.18 ? 1.5 : 1, box: index, hit: 0,
      });
    }
  });
  return specks;
}

// Moves one speck a frame on; returns its opacity (0 once it has faded).
function step(s, { now, dt, wave, radius, boxes, reduced }) {
  if (wave && !s.hit && Math.hypot(s.x - wave.x, s.y - wave.y) <= radius) {
    s.hit = now;
    const dx = s.x - wave.x;
    const dy = s.y - wave.y;
    const len = Math.hypot(dx, dy) || 1;
    const push = THROW * (0.5 + Math.random());
    s.vx += (dx / len) * push;
    s.vy += (dy / len) * push;
  }
  const fade = s.hit ? 1 - (now - s.hit) / FADE_MS : 1;
  if (fade <= 0) return 0;
  if (!reduced || s.hit) {
    s.x += s.vx * dt;
    s.y += s.vy * dt;
    s.phase = (s.phase + s.rate * dt) % 1;
  }
  // Until it is hit, a speck bounces around inside its own line.
  const box = s.hit ? null : boxes[s.box];
  if (box) {
    if (s.x < box.left || s.x > box.right) { s.vx = -s.vx; s.x = Math.min(box.right, Math.max(box.left, s.x)); }
    if (s.y < box.top || s.y > box.bottom) { s.vy = -s.vy; s.y = Math.min(box.bottom, Math.max(box.top, s.y)); }
  }
  return (0.35 + 0.65 * Math.abs(Math.sin(s.phase * Math.PI))) * fade * 0.9;
}

export function spoiler(content, { label = 'Hidden text. Activate to reveal.', onReveal } = {}) {
  const text = h('span', { class: 'spoiler-text', 'aria-hidden': 'true' }, content);
  const canvas = h('canvas', { 'aria-hidden': 'true' });
  const root = h('span', { class: 'spoiler', role: 'button', tabindex: '0', 'aria-label': label }, text, canvas);
  const ctx = canvas.getContext('2d');
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let boxes = [];
  let specks = [];
  let width = 0;
  let height = 0;
  let color = 'currentColor';
  let frame = 0;
  let last = 0;
  let visible = true;
  let wave = null;
  let revealed = false;

  const layout = () => {
    const fitted = fitCanvas(canvas, ctx, text);
    if (!fitted) return;
    ({ width, height, boxes } = fitted);
    specks = makeSpecks(boxes);
    color = getComputedStyle(root).color;
  };

  const draw = (now) => {
    const dt = last ? Math.min(0.05, (now - last) / 1000) : 0;
    last = now;
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = color;
    const radius = wave ? Math.max(
      Math.hypot(wave.x, wave.y), Math.hypot(width - wave.x, wave.y),
      Math.hypot(wave.x, height - wave.y), Math.hypot(width - wave.x, height - wave.y),
    ) * easeOut(Math.min(1, (now - wave.start) / WAVE_MS)) : -1;
    let alive = 0;
    for (const s of specks) {
      const a = step(s, { now, dt, wave, radius, boxes, reduced });
      if (a > 0) { alive++; ctx.globalAlpha = a; ctx.fillRect(s.x, s.y, s.size, s.size); }
    }
    ctx.globalAlpha = 1;
    if (wave && alive === 0) { stop(); canvas.remove(); return; }
    if ((!reduced || wave) && visible) frame = requestAnimationFrame(draw);
  };
  const restart = () => { cancelAnimationFrame(frame); last = 0; frame = requestAnimationFrame(draw); };

  // Off screen the shimmer stops; when the text rewraps the specks are laid out again.
  const seen = new IntersectionObserver(([e]) => {
    visible = e?.isIntersecting ?? true;
    if (visible) restart(); else cancelAnimationFrame(frame);
  });
  const ro = new ResizeObserver(() => { if (!wave) { layout(); restart(); } });
  function stop() { cancelAnimationFrame(frame); seen.disconnect(); ro.disconnect(); }

  // Start once the element is in the document and has a size.
  requestAnimationFrame(function wait() {
    if (revealed) return;
    if (!root.isConnected) { requestAnimationFrame(wait); return; }
    layout();
    restart();
    seen.observe(root);
    ro.observe(root.parentElement || root);
  });

  function reveal(clientX, clientY) {
    if (revealed) return;
    revealed = true;
    const rect = canvas.getBoundingClientRect();
    const first = text.getClientRects()[0];
    const x = clientX ?? (first ? first.left + 4 : rect.left);
    const y = clientY ?? (first ? first.top + first.height / 2 : rect.top);
    wave = { x: x - rect.left, y: y - rect.top, start: performance.now() };
    restart();
    root.removeAttribute('role');
    root.removeAttribute('aria-label');
    root.setAttribute('tabindex', '-1');
    text.removeAttribute('aria-hidden');
    onReveal?.();
  }
  root.addEventListener('click', (e) => (e.detail === 0 ? reveal() : reveal(e.clientX, e.clientY)));
  root.addEventListener('keydown', (e) => {
    if (!revealed && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); reveal(); }
  });
  return root;
}
