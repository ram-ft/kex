import { h, replace } from '../core/dom.js';
import { api } from '../core/api.js';
import { session } from '../core/session.js';
import { icon } from './icons.js';
import { avatar } from './avatar.js';
import { openSearchDialog } from './searchDialog.js';

// Always-visible left sidebar (no toggle). Full labels on wide screens; on
// tablets and phones it narrows to an icon rail with the same links.
// Sections: main navigation, the user's repositories (the one you're in opens to show
// all of its tabs, including Settings for admins), and account links. Signed-out
// visitors and the narrow icon rail get the current repository as its own group.
export function createSidebar(root) {
  let ctx = null;
  let unread = 0;
  let lastCount = 0;
  let repos = null;
  let reposFor = null;

  async function refreshCount(force = false) {
    if (!session.user || (!force && Date.now() - lastCount < 30_000)) return;
    lastCount = Date.now();
    try {
      const r = await api.get('/api/notifications/count');
      if (r.unread !== unread) { unread = r.unread; render(); }
    } catch { /* non-critical */ }
  }

  async function loadRepos() {
    const user = session.user;
    if (!user || reposFor === user.username) return;
    reposFor = user.username;
    try {
      repos = await api.get('/api/user/repos?per_page=6');
      render();
    } catch { repos = []; }
  }

  const here = () => location.pathname;

  // Fold state per group, remembered in this browser.
  const STORE = 'kex.sidebar.closed';
  const closed = new Set((() => { try { return JSON.parse(localStorage.getItem(STORE) || '[]'); } catch { return []; } })());
  const saveClosed = () => { try { localStorage.setItem(STORE, JSON.stringify([...closed])); } catch { /* storage unavailable */ } };

  // Geometry of the branch lines (px); must match .sb-item height and .sb-rows padding in CSS.
  const ROW = 34;
  const TRUNK = 14;
  const INDENT = 34;
  const RADIUS = 9;

  // Nested rows (the open repository's tabs under its entry) sit SUB px further right.
  const SUB = 26;
  const SUB_TRUNK = INDENT + 15; // under the parent row's avatar

  function row({ label, href, ic, current, count, iconNode, onClick, kbd, depth = 0 }) {
    const inner = [
      iconNode || (ic && icon(ic, { size: 15 })),
      h('span', { class: 'sb-label' }, label),
      count ? h('span', { class: 'sb-count' }, count > 99 ? '99+' : String(count)) : null,
      kbd ? h('kbd', { class: 'sb-kbd' }, kbd) : null,
    ];
    const cls = ['sb-item', depth && 'sb-sub'];
    return onClick
      ? h('button', { class: cls, type: 'button', title: label, onClick }, inner)
      : h('a', { class: cls, href, title: label, 'aria-current': current ? 'page' : undefined }, inner);
  }

  // One branch per child: down the trunk, round the corner, into the row.
  // Nested rows branch off a second trunk that drops from their parent row.
  // The branch to the current page is traced from the top in the accent colour.
  function branches(items) {
    const height = items.length * ROW;
    const nested = items.some((it) => it.depth);
    const width = nested ? INDENT + SUB : INDENT;
    const svg = h('svg', { class: 'sb-lines', width, height, viewBox: `0 0 ${width} ${height}`, 'aria-hidden': 'true' });
    const bend = (x, y, to, r = RADIUS) => `V${y - r} Q${x} ${y} ${x + r} ${y} H${to}`;
    // Nested branches: a tighter corner so they end just before the indented row.
    const subBend = (y) => bend(SUB_TRUNK, y, INDENT + SUB - 2, 5);
    const mid = (i) => i * ROW + ROW / 2;
    const top = items.reduce((acc, it, i) => (it.depth ? acc : i), 0); // last top-level row
    svg.appendChild(h('path', { class: 'sb-trunk', d: `M${TRUNK} 0 V${mid(top) - RADIUS}`, pathLength: 1 }));
    let parent = -1;
    items.forEach((it, i) => {
      const y = mid(i);
      let d;
      if (it.depth) {
        // The first child starts just below the parent's avatar; later ones continue the line down.
        const from = i === parent + 1 ? mid(parent) + 9 : mid(i - 1) - 5;
        d = `M${SUB_TRUNK} ${from} ${subBend(y)}`;
      } else {
        parent = i;
        d = `M${TRUNK} ${Math.max(0, y - RADIUS - 2)} ${bend(TRUNK, y, INDENT - 6)}`;
      }
      const branch = h('path', { class: 'sb-branch', d, pathLength: 1 });
      branch.style.animationDelay = `${120 + i * 45}ms`;
      svg.appendChild(branch);
    });
    const active = items.findIndex((it) => it.current);
    if (active >= 0) {
      const y = mid(active);
      if (items[active].depth) {
        let p = active;
        while (p > 0 && items[p].depth) p--;
        svg.appendChild(h('path', { class: 'sb-branch sb-path', d: `M${TRUNK} 0 ${bend(TRUNK, mid(p), INDENT - 6)}`, pathLength: 1 }));
        svg.appendChild(h('path', { class: 'sb-branch sb-path', d: `M${SUB_TRUNK} ${mid(p) + 9} ${subBend(y)}`, pathLength: 1 }));
      } else {
        svg.appendChild(h('path', { class: 'sb-branch sb-path', d: `M${TRUNK} 0 ${bend(TRUNK, y, INDENT - 6)}`, pathLength: 1 }));
      }
    }
    return svg;
  }

  // fixed: always expanded, no heading and no fold toggle.
  // collapsed: always starts folded on every page; opening it isn't remembered.
  // fixedOpen: open on this page regardless of the remembered fold state (it holds the current repo's tabs).
  function group({ key, label, heading, items, extra, fixed = false, collapsed = false, fixedOpen = false }) {
    if (!items.length) return null;
    const open = fixed || fixedOpen || (!collapsed && !closed.has(key));
    const bodyId = `sb-group-${key}`;
    const el = h('section', { class: ['sb-group', open && 'is-open'], 'data-key': key });
    const toggle = h('button', {
      class: 'sb-group-head', type: 'button', 'aria-expanded': String(open), 'aria-controls': bodyId, title: label,
      onClick: () => {
        const now = !el.classList.contains('is-open');
        el.classList.toggle('is-open', now);
        toggle.setAttribute('aria-expanded', String(now));
        if (now) {
          // Replay the line drawing for the group that just opened.
          el.classList.remove('is-drawing');
          void el.offsetWidth;
          el.classList.add('is-drawing');
        }
        if (collapsed) return; // this group's open state isn't remembered
        if (now) closed.delete(key); else closed.add(key);
        saveClosed();
      },
    },
    icon('chevronRight', { size: 14, className: 'sb-chevron' }),
    heading || h('span', { class: 'sb-group-label' }, label));
    // A fixed group has no visible heading; its name stays available to screen readers.
    if (!fixed) el.append(h('div', { class: 'sb-group-top' }, toggle, extra));
    el.append(
      h('div', { class: 'sb-group-body', id: bodyId, role: 'group', 'aria-label': label },
        h('div', { class: 'sb-group-inner' },
          branches(items),
          h('div', { class: 'sb-rows' }, items.map(row)))));
    return el;
  }

  function render() {
    if (!ctx || ctx.bare) {
      document.body.classList.remove('has-sidebar');
      replace(root);
      return;
    }
    document.body.classList.add('has-sidebar');
    const user = session.user;
    const p = here();

    const workspace = user
      ? [
        { label: 'Home', ic: 'home', href: '/', current: p === '/' },
        { label: 'Notifications', ic: 'inbox', href: '/notifications', current: p.startsWith('/notifications'), count: unread },
        { label: 'Explore', ic: 'repo', href: '/explore', current: p.startsWith('/explore') },
        { label: 'Search', ic: 'search', onClick: () => openSearchDialog(), kbd: '/' },
        { label: 'New repository', ic: 'plus', href: '/new', current: p === '/new' },
      ]
      : [
        { label: 'Explore', ic: 'repo', href: '/explore', current: p.startsWith('/explore') },
        { label: 'Search', ic: 'search', onClick: () => openSearchDialog() },
        { label: 'Sign in', ic: 'person', href: '/login', current: p === '/login' },
        { label: 'Sign up', ic: 'plus', href: '/signup', current: p === '/signup' },
      ];

    const rn = ctx.repoNav;
    const ICONS = { Code: 'code', Issues: 'issue', Commits: 'commit', Actions: 'play', Projects: 'chart', Wiki: 'book', Insights: 'history', Settings: 'sliders' };
    const repoItems = rn ? rn.tabs.map((t) => ({ label: t.label, href: t.href, current: t.current, count: t.count, ic: ICONS[t.label] || t.icon })) : [];

    // Your repositories. The one you're in opens up to show its tabs underneath it,
    // so it isn't listed twice (on wide screens; the icon rail keeps the "repo" group).
    const listed = user && repos ? [...repos] : [];
    if (rn && user && !listed.some((r) => r.full_name === rn.repo.full_name)) listed.unshift(rn.repo);
    const repoList = [];
    for (const r of listed) {
      const open = rn && r.full_name === rn.repo.full_name;
      repoList.push({ label: r.full_name, href: `/${r.owner}/${r.name}`, iconNode: avatar(r.owner, { size: 15 }) });
      if (open) for (const t of repoItems) repoList.push({ ...t, depth: 1 });
    }

    const account = user ? [
      { label: 'Your profile', ic: 'person', href: `/${user.username}`, current: p === `/${user.username}` },
      { label: 'Settings', ic: 'sliders', href: '/settings/profile', current: p.startsWith('/settings') },
    ] : [];

    replace(root, h('aside', { class: 'sidebar', 'aria-label': 'Sidebar' },
      // has-merged: the current repo's tabs are nested in Repositories, so the separate repo
      // group is only shown on the icon rail (see layout.css).
      h('nav', { class: ['sb-tree', rn && user && 'has-merged'], 'aria-label': 'Main' },
        group({ key: 'workspace', label: 'Navigation', items: workspace, fixed: true }),
        rn && group({
          key: 'repo', label: rn.repo.full_name, items: repoItems,
          heading: h('span', { class: 'sb-group-label sb-repo-name' }, avatar(rn.repo.owner, { size: 15 }),
            h('span', { class: 'truncate' }, rn.repo.owner, h('span', { class: 'sb-slash' }, ' / '), h('strong', null, rn.repo.name))),
        }),
        group({
          key: 'repos', label: 'Repositories', items: repoList, fixedOpen: Boolean(rn && user),
          extra: user && h('a', { class: 'sb-group-link', href: `/${user.username}?tab=repositories` }, 'All'),
        })),
      h('div', { class: 'sb-spacer' }),
      user && h('nav', { class: 'sb-tree sb-foot', 'aria-label': 'Account' },
        group({ key: 'account', label: 'Account', items: account, collapsed: true }))));
  }

  session.subscribe(() => { unread = 0; lastCount = 0; repos = null; reposFor = null; render(); refreshCount(); loadRepos(); });
  window.addEventListener('kex:notifications-changed', () => refreshCount(true));

  return {
    update(next) {
      ctx = next;
      render();
      refreshCount();
      loadRepos();
    },
  };
}
