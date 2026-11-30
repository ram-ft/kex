import { h, replace } from '../core/dom.js';
import { icon } from './icons.js';

// A ticket whose stub you tear off to confirm an action. Drag the stub away
// from the ticket (or focus it and press Enter/Space to tear it hole by hole);
// once the last fibre gives, the stub falls away and onConfirm() runs.
// reprint() puts a fresh stub back (e.g. when the action failed).
// Physics and look adapted from kokonutui's Tear Button (MIT, kokonut-labs).

const HEIGHT = 68;
const BODY_WIDTH = 236;
const STUB_WIDTH = 76;
const TEAR_ANGLE = 34;
const HOLES = 7;
const HOLD = 0.55;
const HOLD_SHARE = 0.3;
const SWING_STIFFNESS = 900;
const SWING_DAMPING = 42;
const RETURN_STIFFNESS = 520;
const RETURN_DAMPING = 22;
const GRAVITY = 2600;
const FALL_DISTANCE = 220;
const STEP = 1 / 120;
const FIBRES = [1.6, 0.4, 2.2, 0.9, 1.8, 0.2, 2.4, 1.1, 0.5, 2, 1.4, 0.3, 2.3, 0.8, 1.7, 0.1, 2.1, 1.2, 0.6, 1.9];

const clamp = (v, a, b) => Math.min(Math.max(v, a), b);
// Vibrates only once the user has interacted (browsers block it before that).
const haptic = (ms) => { try { if (navigator.userActivation?.hasBeenActive) navigator.vibrate?.(ms); } catch { /* unsupported */ } };

// Raw pull (0..1) to how far the tear has run, holding at each hole.
function stickSlip(pull) {
  const scaled = clamp(pull, 0, 1) * HOLES;
  const hole = Math.min(Math.floor(scaled), HOLES - 1);
  const f = scaled - hole;
  const given = f < HOLD ? (f / HOLD) * HOLD_SHARE : HOLD_SHARE + ((f - HOLD) / (1 - HOLD)) * (1 - HOLD_SHARE);
  return (hole + given) / HOLES;
}

// One side of the tear as a clip-path: ragged down to `tip`, straight below.
function tornEdge(tip, width, side) {
  const pts = [];
  const edge = side === 1 ? width : 0;
  const far = side === 1 ? 0 : width;
  pts.push(`${far}px 0px`);
  const rows = Math.ceil((tip / HEIGHT) * FIBRES.length);
  for (let k = 0; k <= rows; k++) {
    const y = Math.min((k / FIBRES.length) * HEIGHT, tip);
    const x = edge - side * FIBRES[k % FIBRES.length];
    pts.push(`${x.toFixed(1)}px ${y.toFixed(1)}px`);
  }
  pts.push(`${edge}px ${tip.toFixed(1)}px`, `${edge}px ${HEIGHT}px`, `${far}px ${HEIGHT}px`);
  return `polygon(${pts.join(',')})`;
}

const tearIcon = () => h('svg', { viewBox: '0 0 24 24', width: 16, height: 16, class: 'icon', 'aria-hidden': 'true' },
  h('path', { d: 'M6 6c6 0 12 3 12 11M14 14l4 4 4-4' }));

export function tearButton({
  icon: iconName = 'key',
  label = 'Confirm',
  description = 'Tear off the stub to confirm',
  stubLabel = 'Tear',
  confirmedLabel = 'Done',
  confirmedDescription = '',
  onConfirm,
  resetAfter = 0,
} = {}) {
  let phase = 'idle'; // idle | tearing | flying | torn
  const s = { angle: 0, speed: 0, target: 0, held: false, grabAngle: 0, hole: 0, raf: 0, last: 0, carry: 0, x: 0, y: 0, vx: 0, vy: 0, spin: 0, px: 0, py: 0, pt: 0, pvx: 0, pvy: 0, auto: 0, flying: false };
  const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const chip = h('span', { class: 'tear-chip', 'aria-hidden': 'true' }, icon(iconName, { size: 16 }));
  const ask = h('span', { class: 'tear-line is-on' }, h('span', { class: 'tear-title' }, label), h('span', { class: 'tear-sub' }, description));
  const done = h('span', { class: 'tear-line', 'aria-hidden': 'true' }, h('span', { class: 'tear-title' }, confirmedLabel), h('span', { class: 'tear-sub' }, confirmedDescription));
  const body = h('div', { class: 'tear-body' }, chip, h('span', { class: 'tear-text' }, ask, done));
  const live = h('span', { class: 'sr-only', 'aria-live': 'polite' });
  const root = h('div', { class: 'tear', tabindex: '-1' }, body, live);
  let stub = null;

  function setDone(on) {
    root.classList.toggle('is-done', on);
    ask.classList.toggle('is-on', !on);
    done.classList.toggle('is-on', on);
    ask.setAttribute('aria-hidden', String(on));
    done.setAttribute('aria-hidden', String(!on));
    replace(chip, icon(on ? 'check' : iconName, { size: 16 }));
    live.textContent = on ? confirmedLabel : '';
  }

  const hinge = () => {
    const r = root.getBoundingClientRect();
    return { x: r.left + BODY_WIDTH, y: r.top + HEIGHT };
  };

  function drawTear() {
    const tip = clamp(s.angle / TEAR_ANGLE, 0, 1) * HEIGHT;
    body.style.clipPath = tip > 0.5 ? tornEdge(tip, BODY_WIDTH, 1) : '';
    if (stub) {
      stub.style.clipPath = tip > 0.5 ? tornEdge(tip, STUB_WIDTH, -1) : '';
      stub.style.transform = `rotate(${s.angle.toFixed(2)}deg)`;
    }
  }

  function drawFlight() {
    if (!stub) return;
    const fade = clamp(1 - (s.y - FALL_DISTANCE * 0.5) / (FALL_DISTANCE * 0.5), 0, 1);
    stub.style.transform = `translate(${s.x.toFixed(1)}px, ${s.y.toFixed(1)}px) rotate(${s.angle.toFixed(1)}deg)`;
    stub.style.opacity = fade.toFixed(3);
  }

  function stepSwing() {
    const hard = s.held || s.auto;
    const force = (s.target - s.angle) * (hard ? SWING_STIFFNESS : RETURN_STIFFNESS) - s.speed * (hard ? SWING_DAMPING : RETURN_DAMPING);
    s.speed += force * STEP;
    s.angle += s.speed * STEP;
    const hole = Math.floor(clamp(s.angle / TEAR_ANGLE, 0, 1) * HOLES);
    if (hole > s.hole) haptic(3);
    s.hole = hole;
    return s.angle >= TEAR_ANGLE * 0.995;
  }

  function stepFlight() {
    s.vy += GRAVITY * STEP;
    s.x += s.vx * STEP;
    s.y += s.vy * STEP;
    s.angle += s.spin * STEP;
    return s.y > FALL_DISTANCE;
  }

  function advance(elapsed) {
    s.carry += elapsed;
    let finished = false;
    while (s.carry >= STEP && !finished) {
      s.carry -= STEP;
      if (s.flying) finished = stepFlight();
      else if (s.auto) { s.target = Math.min(s.target + STEP * 60, TEAR_ANGLE * 1.05); finished = stepSwing(); } else finished = stepSwing() && s.held;
    }
    return finished;
  }

  function detach() {
    s.held = false;
    haptic(14);
    const rad = (s.angle * Math.PI) / 180;
    const tangential = ((s.speed * Math.PI) / 180) * HEIGHT;
    s.x = 0;
    s.y = 0;
    s.vx = Math.cos(rad) * tangential + clamp(s.pvx, -900, 900) * 0.6 + 90;
    s.vy = Math.sin(rad) * tangential + clamp(s.pvy, -900, 900) * 0.6 - 120;
    s.spin = s.speed * 0.6 + 140;
    s.flying = true;
    const hadFocus = document.activeElement === stub;
    phase = 'flying';
    setDone(true);
    if (hadFocus) root.focus({ preventScroll: true });
    if (reduceMotion()) {
      cancelAnimationFrame(s.raf);
      s.raf = 0;
      stub.style.transition = 'opacity 180ms';
      stub.style.opacity = '0';
      setTimeout(finishTorn, 180);
    }
    onConfirm?.();
  }

  function finishTorn() {
    phase = 'torn';
    stub?.remove();
    stub = null;
    if (resetAfter) setTimeout(reprint, resetAfter);
  }

  function tick(now) {
    s.raf = 0;
    const elapsed = s.last ? Math.min((now - s.last) / 1000, 0.05) : STEP;
    s.last = now;
    const { flying } = s;
    const finished = advance(elapsed);
    if (flying) {
      drawFlight();
      if (finished) { s.last = 0; finishTorn(); return; }
      s.raf = requestAnimationFrame(tick);
      return;
    }
    drawTear();
    if (finished) {
      s.auto = 0;
      detach();
      if (phase === 'flying' && !reduceMotion()) s.raf = requestAnimationFrame(tick);
      return;
    }
    const resting = !(s.held || s.auto) && Math.abs(s.angle) < 0.02 && Math.abs(s.speed) < 0.05;
    if (!resting) { s.raf = requestAnimationFrame(tick); return; }
    s.angle = 0;
    s.speed = 0;
    s.last = 0;
    drawTear();
    phase = 'idle';
    stub?.classList.remove('is-grabbing');
  }

  const wake = () => { if (!s.raf) s.raf = requestAnimationFrame(tick); };

  function makeStub() {
    const el = h('button', {
      class: 'tear-stub', type: 'button', 'aria-label': `${label}: ${description}`,
    }, h('span', { class: 'tear-perforation', 'aria-hidden': 'true' }), tearIcon(), h('span', { class: 'tear-stub-label' }, stubLabel));
    el.addEventListener('pointerdown', (e) => {
      if (phase === 'flying' || phase === 'torn') return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      const hg = hinge();
      s.grabAngle = (Math.atan2(e.clientY - hg.y, e.clientX - hg.x) * 180) / Math.PI - s.angle;
      s.held = true;
      s.px = e.clientX; s.py = e.clientY; s.pt = e.timeStamp; s.pvx = 0; s.pvy = 0;
      phase = 'tearing';
      el.classList.add('is-grabbing');
      wake();
    });
    el.addEventListener('pointermove', (e) => {
      if (!s.held) return;
      const dt = e.timeStamp - s.pt;
      if (dt > 0) {
        s.pvx = s.pvx * 0.5 + ((e.clientX - s.px) / dt) * 500;
        s.pvy = s.pvy * 0.5 + ((e.clientY - s.py) / dt) * 500;
      }
      s.px = e.clientX; s.py = e.clientY; s.pt = e.timeStamp;
      const hg = hinge();
      const raw = (Math.atan2(e.clientY - hg.y, e.clientX - hg.x) * 180) / Math.PI - s.grabAngle;
      const pull = raw < 0 ? raw * 0.15 : raw;
      s.target = pull >= TEAR_ANGLE ? TEAR_ANGLE * 1.05 : stickSlip(Math.max(pull, 0) / TEAR_ANGLE) * TEAR_ANGLE + Math.min(pull, 0);
      wake();
    });
    const release = () => {
      if (!s.held) return;
      s.held = false;
      s.target = 0; // not torn through: the stub swings back
      wake();
    };
    el.addEventListener('pointerup', release);
    el.addEventListener('pointercancel', release);
    el.addEventListener('lostpointercapture', release);
    el.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      if (phase !== 'idle' || e.repeat) return;
      // From the keyboard the stub tears itself, hole by hole.
      s.auto = 1;
      s.target = 0;
      phase = 'tearing';
      wake();
    });
    return el;
  }

  // Puts a fresh stub back on the ticket.
  function reprint() {
    cancelAnimationFrame(s.raf);
    Object.assign(s, { angle: 0, speed: 0, target: 0, hole: 0, flying: false, held: false, auto: 0, raf: 0, last: 0, carry: 0 });
    const refocus = document.activeElement === root;
    stub?.remove();
    body.style.clipPath = '';
    stub = makeStub();
    root.insertBefore(stub, live);
    phase = 'idle';
    setDone(false);
    if (refocus) stub.focus({ preventScroll: true });
  }

  stub = makeStub();
  root.insertBefore(stub, live);
  return { el: root, reprint, focus: () => stub?.focus() };
}
