import { h, replace } from '../core/dom.js';
import { icon } from './icons.js';

// Custom select: a trigger showing the current value and a floating list of
// options with a check on the selected one. It wraps a native <select>, which
// stays in the DOM (hidden) as the source of truth, so forms, `.value` reads
// and writes, and 'change' listeners in page code keep working unchanged.
//
// Keyboard: Enter/Space/ArrowDown open; arrows, Home/End and typing a letter
// move; Enter/Space choose; Escape or Tab close.

const VALUE = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
const INDEX = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'selectedIndex');
let uid = 0;
let openInstance = null;

export function enhanceSelect(native) {
  if (native.dataset.enhanced || native.multiple || native.dataset.native !== undefined) return;
  native.dataset.enhanced = '1';
  const id = `sel-${++uid}`;
  const small = native.classList.contains('form-control-sm');
  const inline = native.style.width === 'auto';

  const valueEl = h('span', { class: 'select-value' });
  const trigger = h('button', {
    type: 'button',
    class: ['select-trigger', small && 'select-trigger-sm'],
    role: 'combobox',
    'aria-haspopup': 'listbox',
    'aria-expanded': 'false',
    'aria-controls': `${id}-list`,
  }, valueEl, icon('chevronDown', { size: 14, className: 'select-chevron' }));
  const list = h('div', { class: 'select-content', role: 'listbox', id: `${id}-list`, tabindex: '-1', hidden: true });
  const wrap = h('span', { class: ['select', inline && 'select-inline'] });

  // Labels and names move to the visible trigger.
  if (native.id) { trigger.id = native.id; native.removeAttribute('id'); }
  const label = native.getAttribute('aria-label');
  if (label) { trigger.setAttribute('aria-label', label); native.removeAttribute('aria-label'); }
  native.tabIndex = -1;
  native.setAttribute('aria-hidden', 'true');
  native.classList.add('select-native');
  native.replaceWith(wrap);
  wrap.append(native, trigger, list);

  let active = -1;
  const options = () => Array.from(native.options);

  function sync() {
    const opt = native.options[INDEX.get.call(native)];
    replace(valueEl, opt ? opt.textContent : '');
    valueEl.classList.toggle('is-placeholder', !opt || opt.value === '' && opt.disabled);
    trigger.disabled = native.disabled;
    if (!list.hidden) drawList();
  }

  // Keep the trigger in step when page code sets .value / .selectedIndex.
  Object.defineProperty(native, 'value', {
    configurable: true,
    get() { return VALUE.get.call(this); },
    set(v) { VALUE.set.call(this, v); sync(); },
  });
  Object.defineProperty(native, 'selectedIndex', {
    configurable: true,
    get() { return INDEX.get.call(this); },
    set(v) { INDEX.set.call(this, v); sync(); },
  });
  native.addEventListener('change', sync);
  new MutationObserver(sync).observe(native, { attributes: true, attributeFilter: ['disabled'], childList: true, subtree: true });

  function drawList() {
    const current = INDEX.get.call(native);
    replace(list, options().map((o, i) => h('div', {
      class: ['select-item', i === active && 'is-active'],
      role: 'option',
      id: `${id}-opt-${i}`,
      'aria-selected': String(i === current),
      'aria-disabled': o.disabled ? 'true' : undefined,
      onPointerMove: () => { if (!o.disabled && active !== i) setActive(i); },
      onClick: (e) => { e.preventDefault(); if (!o.disabled) choose(i); },
    }, h('span', { class: 'select-item-text' }, o.textContent), i === current && icon('check', { size: 14, className: 'select-check' }))));
    if (active >= 0) trigger.setAttribute('aria-activedescendant', `${id}-opt-${active}`);
    else trigger.removeAttribute('aria-activedescendant');
  }

  function setActive(i) {
    active = i;
    list.querySelectorAll('.select-item').forEach((el, k) => el.classList.toggle('is-active', k === i));
    trigger.setAttribute('aria-activedescendant', `${id}-opt-${i}`);
    list.children[i]?.scrollIntoView({ block: 'nearest' });
  }

  function place() {
    const r = trigger.getBoundingClientRect();
    const below = window.innerHeight - r.bottom;
    const height = Math.min(list.scrollHeight, 300);
    const up = below < height + 12 && r.top > below;
    list.style.minWidth = `${r.width}px`;
    list.style.left = `${Math.min(r.left, window.innerWidth - Math.max(r.width, list.offsetWidth) - 8)}px`;
    list.style.top = up ? `${r.top - height - 6}px` : `${r.bottom + 6}px`;
    list.dataset.side = up ? 'top' : 'bottom';
  }

  function open() {
    if (trigger.disabled || !list.hidden) return;
    openInstance?.close();
    openInstance = api;
    active = INDEX.get.call(native);
    drawList();
    list.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    place();
    list.children[active]?.scrollIntoView({ block: 'nearest' });
    document.addEventListener('pointerdown', onOutside, true);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', onScroll, true);
  }

  function close() {
    if (list.hidden) return;
    list.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    trigger.removeAttribute('aria-activedescendant');
    if (openInstance === api) openInstance = null;
    document.removeEventListener('pointerdown', onOutside, true);
    window.removeEventListener('resize', close);
    window.removeEventListener('scroll', onScroll, true);
  }

  function choose(i) {
    const changed = INDEX.get.call(native) !== i;
    INDEX.set.call(native, i);
    close();
    trigger.focus();
    sync();
    if (changed) {
      native.dispatchEvent(new Event('input', { bubbles: true }));
      native.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }

  function onOutside(e) { if (!wrap.contains(e.target)) close(); }
  function onScroll(e) { if (!list.contains(e.target)) close(); }

  function step(from, dir) {
    const opts = options();
    for (let i = from + dir; i >= 0 && i < opts.length; i += dir) if (!opts[i].disabled) return i;
    return from;
  }

  let typed = '';
  let typedAt = 0;
  trigger.addEventListener('click', () => (list.hidden ? open() : close()));
  trigger.addEventListener('keydown', (e) => {
    const opts = options();
    if (list.hidden) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) { e.preventDefault(); open(); }
      return;
    }
    if (e.key === 'Escape') { e.preventDefault(); close(); return; }
    if (e.key === 'Tab') { close(); return; }
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive(step(active, 1)); return; }
    if (e.key === 'ArrowUp') { e.preventDefault(); setActive(step(active, -1)); return; }
    if (e.key === 'Home') { e.preventDefault(); setActive(step(-1, 1)); return; }
    if (e.key === 'End') { e.preventDefault(); setActive(step(opts.length, -1)); return; }
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (active >= 0) choose(active); return; }
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const now = Date.now();
      typed = now - typedAt > 600 ? e.key.toLowerCase() : typed + e.key.toLowerCase();
      typedAt = now;
      const hit = opts.findIndex((o) => !o.disabled && o.textContent.trim().toLowerCase().startsWith(typed));
      if (hit >= 0) setActive(hit);
    }
  });

  const api = { close };
  sync();
  return api;
}

// Enhances every select already on the page and any added later.
export function autoEnhanceSelects(root = document.body) {
  const run = (node) => {
    if (node.nodeType !== 1) return;
    if (node.matches('select.form-control')) enhanceSelect(node);
    node.querySelectorAll?.('select.form-control').forEach(enhanceSelect);
  };
  run(root);
  new MutationObserver((records) => {
    for (const r of records) r.addedNodes.forEach(run);
  }).observe(root, { childList: true, subtree: true });
}
