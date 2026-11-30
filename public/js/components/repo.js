import { h, replace } from '../core/dom.js';
import { api, path as apiPath, ApiError } from '../core/api.js';
import { session } from '../core/session.js';
import { navigate, loginUrl } from '../core/router.js';
import { icon } from './icons.js';
import { underlineNav, withBusy, spinner } from './ui.js';
import { dropdown, menuItem, menuDivider, menuHeader } from './dropdown.js';
import { openModal } from './modal.js';
import { field, showErrors } from './form.js';
import { toast } from './toast.js';
import { attachRepoLive } from '../core/live.js';

// ───────────── URLs ─────────────
const enc = (p) => p.split('/').map(encodeURIComponent).join('/');
export const repoBase = (r) => `/${encodeURIComponent(r.owner)}/${encodeURIComponent(r.name)}`;
export const apiBase = (r) => apiPath`/api/repos/${r.owner}/${r.name}`;
export const treeUrl = (r, ref, p = '') => (!p && ref === r.default_branch ? repoBase(r) : `${repoBase(r)}/tree/${enc(ref)}${p ? `/${enc(p)}` : ''}`);
export const blobUrl = (r, ref, p) => `${repoBase(r)}/blob/${enc(ref)}/${enc(p)}`;
export const editUrl = (r, ref, p) => `${repoBase(r)}/edit/${enc(ref)}/${enc(p)}`;
export const newFileUrl = (r, ref, dir = '') => `${repoBase(r)}/new/${enc(ref)}${dir ? `/${enc(dir)}` : ''}`;
export const uploadUrl = (r, ref, dir = '') => `${repoBase(r)}/upload/${enc(ref)}${dir ? `/${enc(dir)}` : ''}`;
export const commitsUrl = (r, ref, p = '') => `${repoBase(r)}/commits/${enc(ref)}${p ? `/${enc(p)}` : ''}`;
export const commitUrl = (r, sha) => `${repoBase(r)}/commit/${sha}`;
export const rawUrl = (r, ref, p, download = false) => `${apiBase(r)}/raw?spec=${encodeURIComponent(`${ref}/${p}`)}${download ? '&download=1' : ''}`;
export const archiveUrl = (r, ref) => `${apiBase(r)}/archive?ref=${encodeURIComponent(ref)}`;

export const issuesUrl = (r) => `${repoBase(r)}/issues`;
export const issueUrl = (r, n) => `${repoBase(r)}/issues/${n}`;
export const canTriage = (r) => ['triage', 'write', 'maintain', 'admin'].includes(r.permission);

export const canWrite = (r) => ['write', 'maintain', 'admin'].includes(r.permission) && !r.is_archived;
export const isAdmin = (r) => r.permission === 'admin';

// ───────────── Layout ─────────────
// Loads the repository, fills the header breadcrumb and repository tabs.
export async function loadRepoPage(ctx, tab = 'code') {
  let repo;
  try {
    repo = await api.get(apiPath`/api/repos/${ctx.params.owner}/${ctx.params.repo}`);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) {
      throw new ApiError(404, session.user
        ? 'This repository doesn’t exist, or you don’t have access to it.'
        : 'This repository doesn’t exist, or it’s private. Sign in if you have access.');
    }
    throw err;
  }
  ctx.title = repo.full_name;
  ctx.breadcrumbs = [
    { label: repo.owner, href: `/${encodeURIComponent(repo.owner)}` },
    { label: repo.name, href: repoBase(repo) },
  ];
  const tabs = [{ label: 'Code', icon: 'code', href: repoBase(repo), current: tab === 'code' }];
  if (repo.has_issues) tabs.push({ label: 'Issues', icon: 'issue', href: issuesUrl(repo), count: repo.open_issues_count, current: tab === 'issues' });
  tabs.push({ label: 'Commits', icon: 'commit', href: `${repoBase(repo)}/commits`, current: tab === 'commits' });
  if (repo.has_wiki) tabs.push({ label: 'Wiki', icon: 'book', href: `${repoBase(repo)}/wiki`, current: tab === 'wiki' });
  tabs.push({ label: 'Insights', icon: 'history', href: `${repoBase(repo)}/insights`, current: tab === 'insights' });
  if (isAdmin(repo)) tabs.push({ label: 'Settings', icon: 'sliders', href: `${repoBase(repo)}/settings`, current: tab === 'settings' });
  ctx.localNav = underlineNav(tabs, { label: 'Repository' });
  ctx.localNav.classList.add('repo-tabs');
  ctx.repoNav = { repo, tabs };
  // Pushes, issues and CI runs show up without reloading.
  attachRepoLive(ctx, repo, tab);
  return repo;
}

export function repoPage(repo, ...children) {
  return h('div', { class: 'container repo page' },
    repo.is_archived && h('div', { class: 'flash flash-warn mb-4', role: 'status' }, icon('alert'),
      h('div', null, 'This repository has been archived by the owner. It is now read-only.')),
    ...children);
}

// Title row: name, visibility, Watch and Star (reference: ram-ft_ZerothOS.html).
export function repoTitle(repo) {
  return h('div', { class: 'repo-title' },
    h('div', { class: 'repo-title-name' },
      h('span', { class: 'avatar-sq' }, icon('repo', { size: 20 })),
      h('h1', null, h('a', { class: 'link-plain', href: repoBase(repo) }, repo.name)),
      h('span', { class: 'label' }, repo.visibility === 'private' ? 'Private' : 'Public'),
      repo.is_archived && h('span', { class: 'label', style: { color: 'var(--attention-fg)', borderColor: 'currentColor' } }, 'Public archive')),
    h('div', { class: 'repo-title-actions' }, watchButton(repo), forkButton(repo), starButton(repo)),
    repo.parent && h('div', { class: 'repo-forked-from muted text-sm' }, 'forked from ',
      h('a', { class: 'link-muted', href: `/${encodeURIComponent(repo.parent.owner)}/${encodeURIComponent(repo.parent.name)}` }, repo.parent.full_name)));
}

function forkButton(repo) {
  const own = session.user && session.user.username.toLowerCase() === repo.owner.toLowerCase();
  const btn = h('button', {
    class: 'btn btn-sm', type: 'button', disabled: own || repo.is_empty,
    title: own ? 'You can’t fork your own repository' : repo.is_empty ? 'Empty repositories can’t be forked' : 'Fork your own copy of this repository',
  }, icon('branch'), h('span', null, 'Fork'), h('span', { class: 'counter' }, String(repo.forks_count)));
  btn.addEventListener('click', () => {
    if (!session.user) return needLogin();
    withBusy(btn, async () => {
      try {
        const r = await api.post(`${apiBase(repo)}/forks`, {});
        toast(r.existed ? 'You already have a fork of this repository' : `Forked to ${r.owner}/${r.name}`);
        navigate(`/${encodeURIComponent(r.owner)}/${encodeURIComponent(r.name)}`);
      } catch (err) { toast(err.fields ? Object.values(err.fields)[0] : err.message, { type: 'error' }); }
    });
  });
  return btn;
}

function needLogin() {
  navigate(loginUrl());
}

function starButton(repo) {
  const count = h('span', { class: 'counter' }, String(repo.stars_count));
  const label = h('span', null, repo.viewer.starred ? 'Starred' : 'Star');
  const ic = h('span', null, icon('star', { className: repo.viewer.starred ? 'icon-starred' : '' }));
  const btn = h('button', { class: 'btn btn-sm', type: 'button', 'aria-pressed': String(repo.viewer.starred) }, ic, label, count);
  btn.addEventListener('click', () => {
    if (!session.user) return needLogin();
    withBusy(btn, async () => {
      try {
        const r = repo.viewer.starred ? await api.del(`${apiBase(repo)}/star`) : await api.put(`${apiBase(repo)}/star`);
        repo.viewer.starred = r.starred;
        repo.stars_count = r.stars_count;
        label.textContent = r.starred ? 'Starred' : 'Star';
        count.textContent = String(r.stars_count);
        btn.setAttribute('aria-pressed', String(r.starred));
        replace(ic, icon('star', { className: r.starred ? 'icon-starred' : '' }));
      } catch (err) { toast(err.message, { type: 'error' }); }
    });
  });
  return btn;
}

function watchButton(repo) {
  const count = h('span', { class: 'counter' }, String(repo.watchers_count));
  const label = h('span', null, repo.viewer.watching === 'all' ? 'Unwatch' : 'Watch');
  const button = h('button', { class: 'btn btn-sm', type: 'button' }, icon('eye'), label, count, icon('chevronDown', { size: 12 }));
  if (!session.user) {
    button.addEventListener('click', needLogin);
    return button;
  }
  const set = async (level) => {
    try {
      const r = await api.put(`${apiBase(repo)}/subscription`, { level });
      repo.viewer.watching = r.level;
      count.textContent = String(r.watchers_count);
      label.textContent = r.level === 'all' ? 'Unwatch' : 'Watch';
      toast(level === 'all' ? 'Watching all activity' : level === 'ignore' ? 'Ignoring this repository' : 'Participating and @mentions only');
    } catch (err) { toast(err.message, { type: 'error' }); }
  };
  return dropdown({
    button,
    label: 'Notification settings',
    items: () => [
      menuHeader(h('span', { class: 'bold text-sm' }, 'Notifications')),
      menuItem({ label: 'Participating and @mentions', checked: !repo.viewer.watching, onClick: () => set('participating') }),
      menuItem({ label: 'All activity', checked: repo.viewer.watching === 'all', onClick: () => set('all') }),
      menuItem({ label: 'Ignore', checked: repo.viewer.watching === 'ignore', onClick: () => set('ignore') }),
    ],
  });
}

// ───────────── Branch / tag selector ─────────────
// hrefFor(refName) builds the link for a choice. Lists load lazily on open.
export function branchSelector(repo, current, hrefFor, { allowCreate = true } = {}) {
  const button = h('button', { class: 'btn btn-sm branch-btn', type: 'button', 'aria-label': `Switch branches or tags, current: ${current}` },
    icon('branch', { size: 14 }), h('span', { class: 'truncate' }, current), icon('chevronDown', { size: 12 }));
  const panel = h('div', { class: 'menu ref-menu', role: 'dialog', 'aria-label': 'Switch branches or tags', hidden: true, 'data-align': 'left' });
  const wrap = h('div', { class: 'dropdown' }, button, panel);
  let refs = null;
  let mode = 'branches';
  const input = h('input', { class: 'form-control form-control-sm', type: 'search', placeholder: 'Find or create a branch…', 'aria-label': 'Filter branches and tags' });
  const list = h('div', { class: 'ref-list', role: 'listbox' });
  const tabs = h('div', { class: 'ref-tabs' });

  function draw() {
    const q = input.value.trim();
    input.placeholder = mode === 'branches' ? (canWrite(repo) && allowCreate ? 'Find or create a branch…' : 'Find a branch…') : 'Find a tag…';
    replace(tabs, ...['branches', 'tags'].map((m) => h('button', {
      type: 'button', class: 'ref-tab', 'aria-selected': String(mode === m), onClick: () => { mode = m; draw(); },
    }, m === 'branches' ? 'Branches' : 'Tags')));
    if (!refs) return replace(list, h('div', { class: 'menu-header muted flex items-center gap-2' }, spinner(14), 'Loading…'));
    const items = (mode === 'branches' ? refs.branches : refs.tags).filter((r) => r.name.toLowerCase().includes(q.toLowerCase()));
    const rows = items.slice(0, 50).map((r) => h('a', { class: 'menu-item', href: hrefFor(r.name), role: 'option', 'aria-checked': String(r.name === current) },
      h('span', { class: 'ref-check' }, r.name === current ? icon('check', { size: 14 }) : null),
      h('span', { class: 'truncate grow' }, r.name),
      r.is_default && h('span', { class: 'label' }, 'default')));
    const exact = items.some((r) => r.name === q);
    const create = mode === 'branches' && q && !exact && canWrite(repo) && allowCreate
      ? h('button', { class: 'menu-item', type: 'button', onClick: () => createBranch(q) }, icon('branch', { size: 14 }),
        h('span', { class: 'truncate' }, 'Create branch ', h('strong', null, q), ` from ${current}`))
      : null;
    replace(list, rows.length ? rows : h('div', { class: 'menu-header muted' }, `Nothing to show`), create);
  }

  async function createBranch(name) {
    try {
      await api.post(`${apiBase(repo)}/branches`, { name, from: current });
      close();
      toast(`Branch ${name} created`);
      navigate(hrefFor(name));
    } catch (err) {
      toast(err.fields?.name || err.message, { type: 'error' });
    }
  }

  const onOutside = (e) => { if (!wrap.contains(e.target)) close(); };
  const onKey = (e) => { if (e.key === 'Escape') { close(); button.focus(); } };
  function close() {
    panel.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', onOutside, true);
    document.removeEventListener('keydown', onKey, true);
  }
  async function open() {
    panel.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', onOutside, true);
    document.addEventListener('keydown', onKey, true);
    draw();
    input.focus();
    if (!refs) {
      try { refs = await api.get(`${apiBase(repo)}/refs`); } catch (err) { refs = { branches: [], tags: [] }; toast(err.message, { type: 'error' }); }
      draw();
    }
  }
  replace(panel,
    h('div', { class: 'ref-menu-head' }, h('span', { class: 'bold' }, 'Switch branches/tags'),
      h('button', { class: 'btn btn-invisible btn-icon btn-sm', type: 'button', 'aria-label': 'Close', onClick: close }, icon('x'))),
    h('div', { class: 'ref-menu-filter' }, input), tabs, list);
  input.addEventListener('input', draw);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); list.querySelector('.menu-item')?.click(); }
  });
  button.addEventListener('click', () => (panel.hidden ? open() : close()));
  button.setAttribute('aria-haspopup', 'dialog');
  button.setAttribute('aria-expanded', 'false');
  return wrap;
}

// ───────────── Clone / download ─────────────
export function copyButton(text, label = 'Copy to clipboard') {
  const btn = h('button', { class: 'btn btn-sm btn-icon', type: 'button', 'aria-label': label, title: label }, icon('copy'));
  btn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(text);
      replace(btn, icon('check'));
      setTimeout(() => replace(btn, icon('copy')), 1500);
    } catch {
      toast('Copy failed. Select the text and copy it manually.', { type: 'error' });
    }
  });
  return btn;
}

export function cloneMenu(repo, ref) {
  const button = h('button', { class: 'btn btn-sm btn-primary', type: 'button' }, icon('code', { size: 14 }), 'Code', icon('chevronDown', { size: 12 }));
  return dropdown({
    button,
    label: 'Clone and download',
    items: () => [
      h('div', { class: 'clone-panel' },
        h('div', { class: 'bold mb-2 flex items-center gap-2' }, icon('code'), 'Clone'),
        h('div', { class: 'text-sm bold mb-2' }, 'HTTPS'),
        h('div', { class: 'clone-url' },
          h('input', { class: 'form-control form-control-sm mono', readonly: true, value: repo.clone_url, 'aria-label': 'Clone URL', onFocus: (e) => e.target.select() }),
          copyButton(repo.clone_url, 'Copy clone URL')),
        h('p', { class: 'muted text-sm mt-2' }, 'Clone using the web URL. Sign in with your KEX username and password when Git asks.')),
      menuDivider(),
      menuItem({ label: 'Download ZIP', icon: icon('download'), href: archiveUrl(repo, ref) }),
    ],
  });
}

// ───────────── Commit dialog ─────────────
// Asks for a commit message and target branch, then calls submit({message, new_branch}).
export function commitDialog({ repo, branch, defaultMessage, title = 'Commit changes', submit }) {
  const msg = field({ name: 'message', label: 'Commit message', value: defaultMessage });
  const desc = field({ name: 'description', label: 'Extended description', multiline: true, rows: 3, placeholder: 'Add an optional extended description…' });
  const newBranchName = field({ name: 'new_branch', label: 'New branch name', value: `${session.user?.username || 'patch'}-patch-1` });
  newBranchName.group.hidden = true;
  const radios = h('fieldset', { class: 'commit-target' },
    h('legend', { class: 'form-label' }, 'Where to commit'),
    h('label', { class: 'checkbox' }, h('input', { type: 'radio', name: 'target', value: 'direct', checked: true }),
      h('span', null, 'Commit directly to the ', h('code', { class: 'branch-name' }, branch), ' branch')),
    h('label', { class: 'checkbox mt-2' }, h('input', { type: 'radio', name: 'target', value: 'new' }),
      h('span', null, 'Create a ', h('strong', null, 'new branch'), ' for this commit')));
  radios.addEventListener('change', () => {
    newBranchName.group.hidden = radios.querySelector('input:checked').value !== 'new';
  });
  const banner = h('div');
  const save = h('button', { class: 'btn btn-primary', type: 'button' }, 'Commit changes');
  const m = openModal({
    title,
    body: h('div', null, banner, msg.group, desc.group, radios, newBranchName.group),
    footer: [h('button', { class: 'btn', type: 'button', onClick: () => m.close() }, 'Cancel'), save],
  });
  m.dialog.style.width = 'min(560px, calc(100vw - 32px))';
  save.addEventListener('click', () => withBusy(save, async () => {
    const subject = msg.input.value.trim() || defaultMessage;
    const body = desc.input.value.trim();
    const useNew = radios.querySelector('input:checked').value === 'new';
    try {
      await submit({ message: body ? `${subject}\n\n${body}` : subject, new_branch: useNew ? newBranchName.input.value.trim() : null });
      m.close();
    } catch (err) {
      showErrors(err, { message: msg, new_branch: newBranchName }, banner);
    }
  }));
  msg.input.focus();
  msg.input.select();
  void repo;
}

// Breadcrumb of a path inside the repository: repo / dir / sub / file
export function pathCrumbs(repo, ref, p, { linkLast = false } = {}) {
  const parts = p ? p.split('/') : [];
  return h('nav', { class: 'path-crumbs', 'aria-label': 'File path' },
    h('a', { class: 'bold', href: treeUrl(repo, ref) }, repo.name),
    parts.map((part, i) => {
      const sub = parts.slice(0, i + 1).join('/');
      const last = i === parts.length - 1;
      return [h('span', { class: 'sep' }, '/'), last && !linkLast ? h('strong', null, part) : h('a', { href: treeUrl(repo, ref, sub) }, part)];
    }));
}
