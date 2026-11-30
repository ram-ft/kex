import { h, replace } from '../core/dom.js';
import { api, path } from '../core/api.js';
import { greeting, relativeTime, compactNumber, plural } from '../core/format.js';
import { icon } from '../components/icons.js';
import { avatar } from '../components/avatar.js';
import { emptyState, withBusy } from '../components/ui.js';
import { toast } from '../components/toast.js';
import { widgetGrid } from '../components/widgetGrid.js';

// Developer dashboard: a grid of live cards (repositories, activity,
// contributions, inbox, people, trending, organizations) the viewer can
// rearrange and resize. Every number and row comes from the API.
export default async function dashboard(ctx) {
  const user = ctx.user;
  ctx.title = 'Dashboard';
  ctx.breadcrumbs = [{ label: 'Dashboard' }];

  const resetBtn = h('button', { class: 'btn btn-sm btn-invisible', type: 'button', hidden: true }, icon('rotate', { size: 14 }), 'Reset layout');
  const grid = widgetGrid({
    storageKey: `kex.dashboard.v1.${user.username.toLowerCase()}`,
    items: widgets(user, () => grid.reload('activity')),
    onChange: () => { resetBtn.hidden = grid.isDefault(); },
  });
  resetBtn.hidden = grid.isDefault();
  resetBtn.addEventListener('click', () => grid.reset());
  ctx.onCleanup(() => grid.destroy());

  const today = new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
  return h('div', { class: 'container dashboard page' },
    h('main', { id: 'main' },
      h('header', { class: 'dash-head' },
        h('div', { class: 'grow' },
          h('p', { class: 'dash-date' }, today),
          h('h1', null, `${greeting()}, ${user.display_name || user.username}`)),
        h('div', { class: 'dash-actions' },
          resetBtn,
          h('a', { class: 'btn btn-sm', href: '/explore' }, icon('search', { size: 14 }), 'Explore'),
          h('a', { class: 'btn btn-sm btn-primary', href: '/new' }, icon('plus', { size: 14 }), 'New repository'))),
      grid.el));
}

function widgets(user, reloadActivity) {
  return [
    { id: 'repos', title: 'Repositories', icon: 'repo', defaultSpan: 2, rows: 2, link: { href: `/${user.username}?tab=repositories`, label: 'All' },
      load: () => api.get('/api/user/repos?per_page=30'), render: reposWidget },
    { id: 'activity', title: 'Activity', icon: 'history', defaultSpan: 4, rows: 2, link: { href: `/${user.username}`, label: 'Profile' },
      load: () => api.get('/api/user/feed'), render: activityWidget },
    { id: 'contrib', title: 'Contributions', icon: 'chart', defaultSpan: 4,
      load: () => api.get(path`/api/users/${user.username}/contributions`), render: contribWidget },
    { id: 'inbox', title: 'Inbox', icon: 'inbox', defaultSpan: 2, link: { href: '/notifications', label: 'Open' },
      load: () => api.get('/api/notifications?filter=unread'), render: inboxWidget },
    { id: 'people', title: 'Developers', icon: 'people', defaultSpan: 2,
      load: () => api.get('/api/explore/developers'), render: (size, devs) => peopleWidget(size, devs, reloadActivity) },
    { id: 'trending', title: 'Trending this week', icon: 'star', defaultSpan: 2, link: { href: '/explore', label: 'Explore' },
      load: () => api.get('/api/explore/trending'), render: trendingWidget },
    { id: 'orgs', title: 'Organizations', icon: 'building', defaultSpan: 2,
      load: () => api.get('/api/user/orgs'), render: orgsWidget },
  ];
}

const muted = (text) => h('p', { class: 'wg-muted' }, text);

function bigValue(value, label, extra) {
  return h('div', { class: 'wg-figure' },
    h('p', { class: 'wg-value' }, value),
    h('p', { class: 'wg-caption' }, extra, label));
}

/* ── Repositories ── */
function reposWidget(size, repos) {
  if (!repos.length) {
    return h('div', { class: 'wg-end' }, bigValue('0', 'repositories'),
      h('a', { class: 'btn btn-sm mt-3', href: '/new' }, icon('plus', { size: 14 }), 'Create one'));
  }
  const row = (r) => h('li', null,
    h('a', { class: 'wg-row', href: `/${r.owner}/${r.name}` },
      avatar(r.owner, { size: 18 }),
      h('span', { class: 'truncate grow' }, size === 's' ? r.name : r.full_name),
      r.visibility === 'private' && h('span', { class: 'label' }, 'private'),
      size === 'l' && h('span', { class: 'wg-time' }, relativeTime(r.pushed_at || r.updated_at))));
  if (size === 's') {
    return h('div', { class: 'wg-stack' },
      bigValue(String(repos.length), plural(repos.length, 'repository', 'repositories')),
      h('ul', { class: 'wg-list' }, repos.slice(0, 4).map(row)));
  }
  const filter = h('input', { class: 'form-control form-control-sm', type: 'search', placeholder: 'Find a repository…', 'aria-label': 'Find a repository' });
  const list = h('ul', { class: ['wg-list', size === 'l' && 'wg-list-2'] });
  const draw = () => {
    const q = filter.value.trim().toLowerCase();
    const shown = repos.filter((r) => r.full_name.toLowerCase().includes(q)).slice(0, size === 'l' ? 16 : 10);
    replace(list, shown.length ? shown.map(row) : h('li', { class: 'wg-muted' }, 'No repositories match.'));
  };
  filter.addEventListener('input', draw);
  draw();
  return h('div', { class: 'wg-stack' }, filter, list);
}

/* ── Activity: a timeline ── */
const EVENT_TEXT = {
  push: 'pushed to', create_repo: 'created', star: 'starred', fork: 'forked',
  open_issue: 'opened an issue in', release: 'published a release in',
};
function activityWidget(size, events) {
  if (!events.length) {
    return emptyState({
      compact: true, icon: 'history', title: 'No activity yet',
      message: 'Pushes, issues and releases from you and the people you follow show up here.',
      action: h('button', { class: 'btn btn-sm', type: 'button', onClick: () => document.querySelector('.header-search')?.click() }, icon('search', { size: 14 }), 'Find people'),
    });
  }
  const count = { s: 4, m: 8, l: 12 }[size];
  return h('ol', { class: 'wg-timeline' }, events.slice(0, count).map((e, i) => h('li', null,
    h('span', { class: ['wg-tl-dot', i === 0 && 'is-first'], 'aria-hidden': 'true' }),
    h('span', { class: 'wg-tl-text' },
      h('span', { class: 'wg-tl-line' },
        h('a', { class: 'link-plain wg-strong', href: `/${e.actor}` }, e.actor), ' ',
        EVENT_TEXT[e.kind] || e.kind.replace(/_/g, ' '), ' ',
        e.repo_name && h('a', { class: 'link-plain wg-strong', href: `/${e.repo_owner}/${e.repo_name}` }, size === 's' ? e.repo_name : `${e.repo_owner}/${e.repo_name}`)),
      size === 's' && h('span', { class: 'wg-time' }, relativeTime(e.created_at))),
    size !== 's' && h('span', { class: 'wg-time' }, relativeTime(e.created_at)))));
}

/* ── Contributions: daily bars, today highlighted ── */
const DAY_LETTER = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
function contribWidget(size, data) {
  const days = [];
  const end = new Date();
  for (let i = 13; i >= 0; i--) {
    const d = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate() - i));
    const key = d.toISOString().slice(0, 10);
    days.push({ key, day: d.getUTCDay(), n: Number(data.days[key] || 0) });
  }
  const week = days.slice(7).reduce((a, d) => a + d.n, 0);
  const prev = days.slice(0, 7).reduce((a, d) => a + d.n, 0);
  const change = prev ? Math.round(((week - prev) / prev) * 100) : null;
  const trend = change === null ? null : h('span', { class: 'wg-accent' }, `${change >= 0 ? '+' : ''}${change}% `);
  if (size === 's') {
    return h('div', { class: 'wg-end' }, bigValue(compactNumber(data.total), 'in the last year'),
      h('p', { class: 'wg-caption' }, trend, `${week} this week`));
  }
  const shown = size === 'm' ? days.slice(7) : days;
  const max = Math.max(1, ...shown.map((d) => d.n));
  return h('div', { class: 'wg-split' },
    h('div', { class: 'wg-figure' },
      h('p', { class: 'wg-value' }, String(week)),
      h('p', { class: 'wg-caption' }, trend, trend ? 'vs last week' : 'contributions this week')),
    h('figure', { class: 'wg-bars', 'aria-label': `Contributions over the last ${shown.length} days` },
      h('div', { class: 'wg-bars-plot' }, shown.map((d, i) => h('span', {
        class: ['wg-bar', i === shown.length - 1 && 'is-today'],
        style: { height: `${Math.max(4, Math.round((d.n / max) * 100))}%` },
        title: `${d.key}: ${plural(d.n, 'contribution')}`,
      }))),
      h('figcaption', { class: 'wg-bars-labels' }, shown.map((d) => h('span', null, DAY_LETTER[d.day])))));
}

/* ── Inbox ── */
function inboxWidget(size, items) {
  if (size === 's' || !items.length) {
    return h('div', { class: 'wg-end' },
      bigValue(String(items.length), items.length === 1 ? 'unread notification' : 'unread notifications'),
      items.length === 0 && h('p', { class: 'wg-caption' }, 'You’re all caught up.'));
  }
  return h('ul', { class: 'wg-list' }, items.slice(0, size === 'l' ? 4 : 3).map((n) => h('li', null,
    h('a', { class: 'wg-row', href: n.url || '/notifications' },
      icon(n.subject_type === 'pull' ? 'pull' : n.subject_type === 'release' ? 'tag' : 'issue', { size: 14 }),
      h('span', { class: 'truncate grow' }, n.title),
      size === 'l' && n.repo_name && h('span', { class: 'wg-time truncate' }, `${n.repo_owner}/${n.repo_name}`)))));
}

/* ── People ── */
function peopleWidget(size, devs, reloadActivity) {
  if (!devs.length) return muted('You’re the first developer here.');
  return h('ul', { class: 'wg-list' }, devs.slice(0, size === 's' ? 3 : 4).map((d) => {
    const btn = h('button', { class: 'btn btn-sm', type: 'button' }, 'Follow');
    btn.addEventListener('click', () => withBusy(btn, async () => {
      try {
        await api.put(path`/api/users/${d.username}/follow`);
        btn.replaceWith(h('span', { class: 'wg-time' }, 'Following'));
        reloadActivity();
      } catch (err) { toast(err.message, { type: 'error' }); }
    }));
    return h('li', { class: 'wg-person' },
      h('a', { href: `/${d.username}`, 'aria-hidden': 'true', tabindex: '-1' }, avatar(d.username, { size: 24 })),
      h('a', { class: 'link-plain truncate grow wg-strong', href: `/${d.username}` }, d.display_name || d.username),
      size !== 's' && h('span', { class: 'wg-time' }, `${compactNumber(d.followers_count)} followers`),
      btn);
  }));
}

/* ── Trending ── */
function trendingWidget(size, repos) {
  if (!repos.length) return muted('No repositories have been starred this week.');
  return h('ul', { class: 'wg-list' }, repos.slice(0, size === 's' ? 3 : 4).map((r) => h('li', null,
    h('a', { class: 'wg-row', href: `/${r.owner}/${r.name}` },
      avatar(r.owner, { size: 18 }),
      h('span', { class: 'truncate grow' }, size === 's' ? r.name : r.full_name),
      h('span', { class: 'wg-time' }, icon('star', { size: 12 }), ` ${r.recent_stars}`)))));
}

/* ── Organizations ── */
function orgsWidget(size, orgs) {
  if (!orgs.length) {
    return h('div', { class: 'wg-end' }, muted('You aren’t in any organizations.'),
      h('a', { class: 'btn btn-sm mt-3', href: '/organizations/new' }, icon('plus', { size: 14 }), 'New organization'));
  }
  return h('ul', { class: ['wg-list', size === 'l' && 'wg-list-2'] }, orgs.slice(0, size === 's' ? 3 : 6).map((o) => h('li', null,
    h('a', { class: 'wg-row', href: `/${o.login}` }, avatar(o.login, { size: 18 }), h('span', { class: 'truncate grow' }, o.login),
      o.role && size !== 's' && h('span', { class: 'label' }, o.role)))));
}
