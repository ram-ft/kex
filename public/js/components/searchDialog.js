import { h, replace } from '../core/dom.js';
import { api } from '../core/api.js';
import { navigate } from '../core/router.js';
import { icon } from './icons.js';
import { avatar } from './avatar.js';
import { spinner } from './ui.js';

// Quick search: live suggestions for repositories and users; Enter opens full results.
export function openSearchDialog(initial = '') {
  if (document.querySelector('dialog.search-dialog')) return;
  let timer;
  let seq = 0;
  let items = [];
  let active = -1;

  const input = h('input', {
    type: 'search', placeholder: 'Search repositories and people', value: initial,
    'aria-label': 'Search', role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'search-results', autocomplete: 'off',
  });
  const results = h('div', { class: 'search-results', id: 'search-results', role: 'listbox' });
  const dialog = h('dialog', { class: 'search-dialog', 'aria-label': 'Search' },
    h('form', {
      class: 'search-dialog-input',
      onSubmit: (e) => {
        e.preventDefault();
        if (active >= 0 && items[active]) return go(items[active].href);
        const q = input.value.trim();
        go(q ? `/search?q=${encodeURIComponent(q)}` : '/search');
      },
    }, icon('search'), input,
    h('button', { class: 'btn btn-invisible btn-icon btn-sm', type: 'button', 'aria-label': 'Close search', onClick: () => close() }, icon('x'))),
    results);

  function close() { clearTimeout(timer); dialog.close(); dialog.remove(); }
  function go(href) { close(); navigate(href); }

  function hint(text) { replace(results, h('div', { class: 'menu-header muted' }, text)); }

  function renderItems(repos, users) {
    items = [
      ...repos.map((r) => ({ href: `/${r.owner}/${r.name}`, node: [icon('repo'), h('span', { class: 'truncate' }, r.full_name)] })),
      ...users.map((u) => ({ href: `/${u.username}`, node: [avatar(u.username, { size: 16 }), h('span', { class: 'truncate' }, u.username), u.display_name && h('span', { class: 'muted truncate' }, u.display_name)] })),
    ];
    active = -1;
    if (!items.length) return hint('No matches. Press Enter to see full results.');
    const mk = (it, i) => h('a', { class: 'menu-item', href: it.href, role: 'option', id: `sr-${i}`, onClick: (e) => { e.preventDefault(); go(it.href); } }, it.node);
    replace(results,
      repos.length > 0 && h('div', { class: 'group-title' }, 'Repositories'),
      items.slice(0, repos.length).map(mk),
      users.length > 0 && h('div', { class: 'group-title' }, 'People'),
      items.slice(repos.length).map((it, i) => mk(it, i + repos.length)));
  }

  async function search() {
    const q = input.value.trim();
    const mine = ++seq;
    if (!q) return hint('Type to search repositories and people.');
    replace(results, h('div', { class: 'menu-header muted flex items-center gap-2' }, spinner(14), 'Searching…'));
    try {
      const [repos, users] = await Promise.all([
        api.get(`/api/search?type=repositories&q=${encodeURIComponent(q)}`),
        api.get(`/api/search?type=users&q=${encodeURIComponent(q)}`),
      ]);
      if (mine === seq) renderItems(repos.items.slice(0, 5), users.items.slice(0, 5));
    } catch (err) {
      if (mine === seq) hint(err.message);
    }
  }

  function move(delta) {
    if (!items.length) return;
    active = (active + delta + items.length) % items.length;
    results.querySelectorAll('[role=option]').forEach((el, i) => el.setAttribute('aria-selected', String(i === active)));
    input.setAttribute('aria-activedescendant', `sr-${active}`);
    document.getElementById(`sr-${active}`)?.scrollIntoView({ block: 'nearest' });
  }

  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(search, 250); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
    if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
  });
  dialog.addEventListener('click', (e) => { if (e.target === dialog) close(); });
  dialog.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  document.body.appendChild(dialog);
  dialog.showModal();
  input.focus();
  if (initial) search(); else hint('Type to search repositories and people.');
}
