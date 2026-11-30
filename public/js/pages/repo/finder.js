import { h, replace } from '../../core/dom.js';
import { api } from '../../core/api.js';
import { navigate } from '../../core/router.js';
import { icon } from '../../components/icons.js';
import { spinner } from '../../components/ui.js';
import { apiBase, blobUrl } from '../../components/repo.js';

// "Go to file": fuzzy finder over every file path at a ref.
export function openFileFinder(repo, ref) {
  let files = null;
  let active = 0;
  let shown = [];
  const input = h('input', { type: 'search', placeholder: 'Go to file', 'aria-label': 'Go to file', autocomplete: 'off', role: 'combobox', 'aria-controls': 'finder-results', 'aria-expanded': 'true' });
  const results = h('div', { class: 'search-results', id: 'finder-results', role: 'listbox' });
  const dialog = h('dialog', { class: 'search-dialog', 'aria-label': 'Go to file' },
    h('form', { class: 'search-dialog-input', onSubmit: (e) => { e.preventDefault(); if (shown[active]) go(shown[active]); } },
      icon('search'), input,
      h('span', { class: 'label hide-sm' }, icon('branch', { size: 12 }), ref),
      h('button', { class: 'btn btn-invisible btn-icon btn-sm', type: 'button', 'aria-label': 'Close', onClick: () => close() }, icon('x'))),
    results);

  function close() { dialog.close(); dialog.remove(); }
  function go(p) { close(); navigate(blobUrl(repo, ref, p)); }

  // Subsequence match, scored so contiguous matches and file-name matches rank first.
  function score(p, q) {
    const lp = p.toLowerCase();
    let i = 0;
    let s = 0;
    let last = -2;
    for (const ch of q) {
      const j = lp.indexOf(ch, i);
      if (j < 0) return -1;
      s += j === last + 1 ? 3 : 1;
      if (j >= lp.lastIndexOf('/')) s += 1;
      last = j;
      i = j + 1;
    }
    return s - p.length * 0.01;
  }

  function draw() {
    if (!files) return replace(results, h('div', { class: 'menu-header muted flex items-center gap-2' }, spinner(14), 'Loading files…'));
    const q = input.value.trim().toLowerCase();
    shown = q
      ? files.map((f) => [f, score(f, q)]).filter(([, s]) => s >= 0).sort((a, b) => b[1] - a[1]).slice(0, 50).map(([f]) => f)
      : files.slice(0, 50);
    active = Math.min(active, Math.max(shown.length - 1, 0));
    if (!shown.length) return replace(results, h('div', { class: 'menu-header muted' }, 'No matching files'));
    replace(results, shown.map((f, i) => h('a', {
      class: 'menu-item', href: blobUrl(repo, ref, f), role: 'option', 'aria-selected': String(i === active),
      onClick: (e) => { e.preventDefault(); go(f); },
    }, icon('file'), h('span', { class: 'truncate mono' }, f))));
  }

  input.addEventListener('input', () => { active = 0; draw(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % Math.max(shown.length, 1);
      draw();
      results.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
    }
  });
  dialog.addEventListener('click', (e) => { if (e.target === dialog) close(); });
  dialog.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  document.body.appendChild(dialog);
  dialog.showModal();
  input.focus();
  draw();
  api.get(`${apiBase(repo)}/files?ref=${encodeURIComponent(ref)}`)
    .then((r) => { files = r.files; draw(); })
    .catch((err) => replace(results, h('div', { class: 'menu-header muted' }, err.message)));
}
