import { h } from '../core/dom.js';
import { icon } from './icons.js';

// Status button for async actions. run(fn): the label crossfades (with a little
// blur) to a spinner, then to a drawn check with a burst of particles in the
// button's own colour, or to a red "Try again" with a shake. The width follows
// every label.
// Behaviour adapted from kokonutui's Particle Button (MIT, kokonut-labs).
//
// const b = particleButton({ label: 'Save changes' });
// b.run(async () => { await save(); return true; });   // return false (or throw) = error

const EASE = 'cubic-bezier(.23, 1, .32, 1)';
const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const PARTICLE_COUNT = 18;
const GRAVITY = 0.0016; // px per ms²
const DRAG = 0.0022;    // fraction of velocity lost per ms
const LIFETIME = 650;
const BLEED = 64;       // room around the button the canvas can draw into
const ZERO_ALPHA = /(,|\/)\s*0\)$/;

function createParticles(originX, width) {
  return Array.from({ length: PARTICLE_COUNT }, (_, i) => {
    // Spread across the top edge, biased toward the press point.
    const spread = (Math.random() - 0.5) * Math.min(width, 120);
    const x = Math.min(Math.max(originX + spread, 4), width - 4);
    const side = x < width / 2 ? -1 : 1;
    const speed = 0.18 + Math.random() * 0.22;
    const angle = -Math.PI / 2 + side * Math.random() * 0.9;
    const chip = i % 3 === 0;
    return { x, y: 0, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed, angle: Math.random() * Math.PI, spin: (Math.random() - 0.5) * 0.02, w: chip ? 5 : 3, h: chip ? 2 : 3 };
  });
}

// Chips take the button's fill; a button without one bursts in its text colour.
function burstColor(button) {
  const cs = getComputedStyle(button);
  const fill = cs.backgroundColor;
  return fill === 'transparent' || ZERO_ALPHA.test(fill) ? cs.color : fill;
}

function burst(button, originX) {
  const holder = h('span', { class: 'pb-burst', 'aria-hidden': 'true' });
  const canvas = h('canvas');
  holder.appendChild(canvas);
  button.appendChild(holder);
  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const width = button.offsetWidth;
  const cssW = width + BLEED * 2;
  const cssH = button.offsetHeight + BLEED * 2;
  canvas.width = cssW * dpr;
  canvas.height = cssH * dpr;
  ctx.scale(dpr, dpr);
  const color = burstColor(button);
  const particles = createParticles(originX, width);
  const start = performance.now();
  let last = start;
  const tick = (now) => {
    const dt = Math.min(now - last, 32);
    last = now;
    const t = (now - start) / LIFETIME;
    ctx.clearRect(0, 0, cssW, cssH);
    if (t >= 1) { holder.remove(); return; }
    ctx.fillStyle = color;
    ctx.globalAlpha = 1 - t * t;
    for (const p of particles) {
      p.vx *= 1 - DRAG * dt;
      p.vy = p.vy * (1 - DRAG * dt) + GRAVITY * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.angle += p.spin * dt;
      ctx.save();
      ctx.translate(p.x + BLEED, p.y + BLEED);
      ctx.rotate(p.angle);
      ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      ctx.restore();
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  // Never leave a canvas behind if frames are paused (background tab).
  setTimeout(() => holder.remove(), LIFETIME + 400);
}

const spinner = () => h('svg', { class: 'pb-spinner', viewBox: '0 0 16 16', width: 16, height: 16, 'aria-hidden': 'true' },
  h('circle', { cx: 8, cy: 8, r: 6, opacity: '0.25' }),
  h('path', { d: 'M14 8a6 6 0 0 0-6-6' }));
const check = () => h('svg', { class: 'pb-check', viewBox: '0 0 16 16', width: 16, height: 16, 'aria-hidden': 'true' },
  h('path', { d: 'M3.5 8.5 6.5 11.5 12.5 4.5', pathLength: 1 }));

export function particleButton({
  label = 'Save changes',
  pendingLabel = 'Saving',
  successLabel = 'Saved',
  errorLabel = 'Try again',
  variant = 'primary',
  type = 'button',
  disabled = false,
  successDuration = 1600,
  errorDuration = 3200,
  particles = true,
} = {}) {
  const content = h('span', { class: 'pb-content' });
  const el = h('button', { class: ['btn', 'pb', variant === 'primary' && 'btn-primary'], type, disabled, 'data-status': 'idle' }, content);
  const live = h('span', { class: 'sr-only', 'aria-live': 'polite' });
  const wrap = h('span', { class: 'pb-wrap' }, live, el);

  let status = null;
  let resetTimer = 0;
  let runId = 0;
  let pressX = null;

  el.addEventListener('pointerdown', (e) => { pressX = e.clientX - el.getBoundingClientRect().left; });
  el.addEventListener('keydown', () => { pressX = null; }); // keyboard: burst from the centre

  function view(s) {
    if (s === 'pending') return [spinner(), pendingLabel];
    if (s === 'success') return [check(), successLabel];
    if (s === 'error') return [icon('alert', { size: 15 }), errorLabel];
    return [label];
  }

  // The entering label keeps its place (and sets the width); the leaving one floats out on top.
  function setStatus(next) {
    if (next === status) return;
    const prevStatus = status;
    status = next;
    el.dataset.status = next;
    el.setAttribute('aria-busy', String(next === 'pending'));
    live.textContent = next === 'pending' ? pendingLabel : next === 'success' ? successLabel : next === 'error' ? errorLabel : '';
    const old = content.querySelector('.pb-label:not(.is-leaving)');
    const fresh = h('span', { class: 'pb-label', 'data-label': next }, view(next));
    content.appendChild(fresh);
    const animate = prevStatus !== null && !reduced();
    if (old) {
      if (animate) {
        old.classList.add('is-leaving');
        old.animate([{ opacity: 1, transform: 'translateY(0)', filter: 'blur(0)' }, { opacity: 0, transform: 'translateY(-8px)', filter: 'blur(2px)' }],
          { duration: 200, easing: EASE, fill: 'forwards' });
        setTimeout(() => old.remove(), 220);
      } else old.remove();
    }
    if (animate) {
      fresh.animate([{ opacity: 0, transform: 'translateY(8px)', filter: 'blur(2px)' }, { opacity: 1, transform: 'translateY(0)', filter: 'blur(0)' }],
        { duration: 200, easing: EASE });
    }
    fitWidth(animate);
    if (next === 'success' && particles && !reduced() && el.isConnected) burst(el, pressX ?? el.offsetWidth / 2);
    if (next === 'error' && !reduced()) {
      content.animate([{ transform: 'translateX(0)' }, { transform: 'translateX(-5px)' }, { transform: 'translateX(5px)' }, { transform: 'translateX(-3px)' }, { transform: 'translateX(3px)' }, { transform: 'translateX(0)' }],
        { duration: 320, easing: 'ease-out' });
    }
  }

  // Width follows the entering label, springing to it so it never jumps.
  function fitWidth(animate) {
    if (!el.isConnected) return;
    const fresh = content.querySelector('.pb-label:not(.is-leaving)');
    if (!fresh) return;
    const cs = getComputedStyle(el);
    const chrome = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth);
    const target = Math.ceil(fresh.scrollWidth + chrome);
    const from = el.getBoundingClientRect().width;
    el.style.width = `${target}px`;
    if (animate && from && Math.abs(from - target) > 0.5) {
      el.animate([{ width: `${from}px` }, { width: `${target}px` }], { duration: 350, easing: 'cubic-bezier(.3, 1.15, .4, 1)' });
    }
  }

  function settle(next) {
    setStatus(next);
    resetTimer = setTimeout(() => setStatus('idle'), next === 'success' ? successDuration : errorDuration);
  }

  setStatus('idle');
  // Size once the button is on the page.
  (function waitForPage() { if (el.isConnected) fitWidth(false); else requestAnimationFrame(waitForPage); }());

  return {
    el: wrap,
    button: el,
    // Runs the action: pending, then success (true/undefined) or error (false or a throw).
    async run(fn) {
      if (status === 'pending') return;
      clearTimeout(resetTimer);
      const id = ++runId;
      setStatus('pending');
      let ok = false;
      try { ok = (await fn()) !== false; } catch { ok = false; }
      if (id !== runId) return;
      settle(ok ? 'success' : 'error');
    },
  };
}
