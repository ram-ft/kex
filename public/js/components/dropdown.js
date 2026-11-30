import { h } from '../core/dom.js';

// A button that toggles a menu. Closes on outside click, Escape, or item activation.
// items: Node[] (use menuItem / menuDivider / menuHeader) or a function returning them.
export function dropdown({ button, items, align = 'right', label }) {
  const menu = h('div', { class: 'menu', role: 'menu', 'data-align': align, hidden: true, 'aria-label': label });
  const wrap = h('div', { class: 'dropdown' }, button, menu);
  button.setAttribute('aria-haspopup', 'menu');
  button.setAttribute('aria-expanded', 'false');

  const close = () => {
    if (menu.hidden) return;
    menu.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', onOutside, true);
    document.removeEventListener('keydown', onKey, true);
  };
  const onOutside = (e) => { if (!wrap.contains(e.target)) close(); };
  const focusables = () => [...menu.querySelectorAll('.menu-item')];
  const onKey = (e) => {
    if (e.key === 'Escape') { close(); button.focus(); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const list = focusables();
      const i = list.indexOf(document.activeElement);
      const next = e.key === 'ArrowDown' ? (i + 1) % list.length : (i - 1 + list.length) % list.length;
      list[next]?.focus();
    }
  };
  const open = () => {
    menu.replaceChildren(...(typeof items === 'function' ? items() : items));
    menu.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', onOutside, true);
    document.addEventListener('keydown', onKey, true);
    focusables()[0]?.focus();
  };
  button.addEventListener('click', () => (menu.hidden ? open() : close()));
  menu.addEventListener('click', (e) => { if (e.target.closest('.menu-item')) close(); });
  return wrap;
}

export function menuItem({ label, icon, href, onClick, checked, danger }) {
  const props = {
    class: 'menu-item',
    role: checked === undefined ? 'menuitem' : 'menuitemradio',
    'aria-checked': checked === undefined ? undefined : String(Boolean(checked)),
    style: danger ? { color: 'var(--danger-fg)' } : undefined,
  };
  return href
    ? h('a', { ...props, href }, icon, h('span', { class: 'truncate' }, label))
    : h('button', { ...props, type: 'button', onClick }, icon, h('span', { class: 'truncate' }, label));
}

export const menuDivider = () => h('div', { class: 'menu-divider', role: 'separator' });
export const menuHeader = (...children) => h('div', { class: 'menu-header' }, ...children);
