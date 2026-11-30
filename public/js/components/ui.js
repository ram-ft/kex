import { h } from '../core/dom.js';
import { icon } from './icons.js';

// Small presentational building blocks shared across pages.

export function emptyState({ icon: iconName, title, message, action, compact = false }) {
  return h('div', { class: ['empty-state', compact && 'empty-state-compact'] },
    iconName && icon(iconName, { size: 24, className: 'empty-icon' }),
    title && h('h3', null, title),
    message && h('p', null, message),
    action);
}

export function counter(n) {
  return h('span', { class: 'counter' }, n > 999 ? `${Math.floor(n / 1000)}k` : String(n));
}

// Tab navigation. tabs: [{ label, href, icon, count, current }]
// variant 'pill' (default): a rounded track. variant 'underline': a row on a
// bottom border with an indicator that slides to the current tab.
const lastIndicator = new Map(); // nav label -> { left, width } from the previous page
export function underlineNav(tabs, { label = 'Sections', boxed = false, variant = 'pill' } = {}) {
  const underline = variant === 'underline';
  const nav = h('nav', { class: ['underline-nav', boxed && 'underline-nav-boxed', underline && 'tabs-underline'], 'aria-label': label },
    tabs.map((t) => h('a', { href: t.href, 'aria-current': t.current ? 'page' : undefined },
      h('span', { class: 'tab-inner' },
        t.icon && icon(t.icon),
        t.label,
        t.count !== undefined && t.count !== null && counter(t.count)))));
  if (!underline) return nav;

  const indicator = h('span', { class: 'tabs-indicator', 'aria-hidden': 'true' });
  nav.appendChild(indicator);
  const place = (animate) => {
    const cur = nav.querySelector('a[aria-current="page"]');
    if (!cur) { indicator.style.opacity = '0'; return; }
    const box = { left: cur.offsetLeft, width: cur.offsetWidth };
    indicator.style.transition = animate ? '' : 'none';
    indicator.style.opacity = '1';
    indicator.style.transform = `translateX(${box.left}px)`;
    indicator.style.width = `${box.width}px`;
    lastIndicator.set(label, box);
  };
  // Once in the page: start where the indicator was on the previous page, then slide.
  const start = () => {
    if (!nav.isConnected) { requestAnimationFrame(start); return; }
    const prev = lastIndicator.get(label);
    if (prev) {
      indicator.style.transition = 'none';
      indicator.style.transform = `translateX(${prev.left}px)`;
      indicator.style.width = `${prev.width}px`;
      void indicator.offsetWidth;
      place(true);
    } else {
      place(false);
    }
    new ResizeObserver(() => place(false)).observe(nav);
  };
  requestAnimationFrame(start);
  return nav;
}

export function skeletonLines(widths = ['60%', '90%', '75%']) {
  return h('div', { 'aria-busy': 'true' },
    h('span', { class: 'sr-only' }, 'Loading'),
    widths.map((w) => h('span', { class: 'skeleton skeleton-line', style: { width: w } })));
}

// Previous / Next pagination (works with any page-based endpoint).
export function pagination({ page, hasNext, hrefFor }) {
  if (page <= 1 && !hasNext) return null;
  return h('nav', { class: 'pagination', 'aria-label': 'Pagination' },
    page > 1
      ? h('a', { class: 'btn btn-sm', href: hrefFor(page - 1) }, icon('chevronLeft'), 'Previous')
      : h('button', { class: 'btn btn-sm', disabled: true }, icon('chevronLeft'), 'Previous'),
    hasNext
      ? h('a', { class: 'btn btn-sm', href: hrefFor(page + 1) }, 'Next', icon('chevronRight'))
      : h('button', { class: 'btn btn-sm', disabled: true }, 'Next', icon('chevronRight')));
}

export function flash(message, type = 'info') {
  return h('div', { class: ['flash', type !== 'info' && `flash-${type}`], role: type === 'error' ? 'alert' : 'status' },
    icon(type === 'error' ? 'alert' : type === 'success' ? 'checkCircle' : 'dot'),
    h('div', null, message));
}

export function spinner(size = 16) {
  return icon('spinner', { size, className: 'spinner' });
}

// Adds a busy state to a button while an async action runs.
export async function withBusy(button, fn) {
  const sp = spinner(14);
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  button.prepend(sp);
  try {
    return await fn();
  } finally {
    sp.remove();
    button.disabled = false;
    button.removeAttribute('aria-busy');
  }
}
