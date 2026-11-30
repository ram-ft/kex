import { h } from '../core/dom.js';
import { api } from '../core/api.js';
import { icon } from '../components/icons.js';
import { avatar } from '../components/avatar.js';
import { emptyState, pagination, underlineNav } from '../components/ui.js';
import { languageDot } from '../components/lists.js';
import { compactNumber, relativeTime } from '../core/format.js';

// Explore: trending / popular / recent public repositories, people and topics.
export default async function explorePage(ctx) {
  const tab = ['people', 'topics'].includes(ctx.query.get('tab')) ? ctx.query.get('tab') : 'repositories';
  ctx.title = 'Explore';
  ctx.breadcrumbs = [{ label: 'Explore' }];
  ctx.localNav = underlineNav([
    { label: 'Repositories', icon: 'repo', href: '/explore', current: tab === 'repositories' },
    { label: 'People', icon: 'people', href: '/explore?tab=people', current: tab === 'people' },
    { label: 'Topics', icon: 'tag', href: '/explore?tab=topics', current: tab === 'topics' },
  ], { label: 'Explore' });
  const body = tab === 'people' ? await people(ctx) : tab === 'topics' ? await topics() : await repositories(ctx);
  return h('div', { class: 'container page explore', id: 'main' }, body);
}

async function repositories(ctx) {
  const q = ctx.query;
  const sort = ['stars', 'trending', 'updated', 'newest', 'forks'].includes(q.get('sort')) ? q.get('sort') : 'trending';
  const params = new URLSearchParams({ sort });
  for (const k of ['language', 'topic', 'q', 'page']) if (q.get(k)) params.set(k, q.get(k));
  const [data, languages] = await Promise.all([api.get(`/api/explore/repos?${params}`), api.get('/api/explore/languages')]);
  const href = (changes) => {
    const p = new URLSearchParams(params);
    p.delete('page');
    for (const [k, v] of Object.entries(changes)) { if (v) p.set(k, v); else p.delete(k); }
    return `/explore?${p}`;
  };
  const search = h('input', { class: 'form-control', type: 'search', value: q.get('q') || '', placeholder: 'Filter public repositories', 'aria-label': 'Filter repositories' });
  const sortSel = h('select', { class: 'form-control', 'aria-label': 'Sort', style: { width: 'auto' } },
    [['trending', 'Trending this week'], ['stars', 'Most stars'], ['forks', 'Most forks'], ['updated', 'Recently updated'], ['newest', 'Newest']]
      .map(([v, l]) => h('option', { value: v, selected: v === sort }, l)));
  sortSel.addEventListener('change', () => ctx.navigate(href({ sort: sortSel.value })));
  const langSel = h('select', { class: 'form-control', 'aria-label': 'Language', style: { width: 'auto' } },
    h('option', { value: '' }, 'Any language'), languages.map((l) => h('option', { value: l.name, selected: l.name === q.get('language') }, `${l.name} (${l.repos})`)));
  langSel.addEventListener('change', () => ctx.navigate(href({ language: langSel.value })));

  return h('div', null,
    h('div', { class: 'explore-hero' }, h('h1', null, 'Explore public repositories'),
      h('p', { class: 'muted' }, 'Discover projects people on this server are building and starring.')),
    h('form', { class: 'repo-toolbar', role: 'search', onSubmit: (e) => { e.preventDefault(); ctx.navigate(href({ q: search.value.trim() })); } },
      h('div', { class: 'input-group grow' }, icon('search'), search), langSel, sortSel),
    q.get('topic') && h('p', { class: 'mb-3' }, 'Topic: ', h('span', { class: 'topic' }, q.get('topic')), ' ', h('a', { class: 'link-muted text-small', href: href({ topic: null }) }, 'clear')),
    data.items.length
      ? h('div', { class: 'explore-list' }, data.items.map((r) => h('article', { class: 'box explore-card' },
        h('div', { class: 'flex items-center gap-2' },
          avatar(r.owner, { size: 20 }),
          h('a', { class: 'explore-card-title', href: `/${r.owner}/${r.name}` }, h('span', { class: 'muted' }, `${r.owner} / `), h('strong', null, r.name)),
          h('span', { class: 'grow' }),
          h('span', { class: 'muted text-sm flex items-center gap-1' }, icon('star', { size: 14 }), compactNumber(r.stars_count))),
        r.description && h('p', { class: 'muted mt-2' }, r.description),
        r.topics.length > 0 && h('div', { class: 'topics mt-2' }, r.topics.map((tp) => h('a', { class: 'topic', href: href({ topic: tp }) }, tp))),
        h('div', { class: 'list-item-meta' },
          r.primary_language && h('span', null, languageDot(r.primary_language), r.primary_language),
          r.forks_count > 0 && h('span', null, icon('branch', { size: 12 }), String(r.forks_count)),
          sort === 'trending' && r.recent_stars > 0 && h('span', null, icon('star', { size: 12 }), `${r.recent_stars} stars this week`),
          h('span', null, `Updated ${relativeTime(r.pushed_at || r.updated_at)}`)))))
      : h('div', { class: 'box' }, emptyState({ icon: 'repo', title: 'No public repositories match', message: 'Try another language, topic or search.' })),
    pagination({ page: data.page, hasNext: data.has_next, hrefFor: (n) => { const p = new URLSearchParams(params); p.set('page', n); return `/explore?${p}`; } }));
}

async function people(ctx) {
  const page = Math.max(Number(ctx.query.get('page')) || 1, 1);
  const data = await api.get(`/api/explore/people?page=${page}`);
  return h('div', null,
    h('div', { class: 'explore-hero' }, h('h1', null, 'Popular developers'), h('p', { class: 'muted' }, 'Ranked by followers and stars on their public repositories.')),
    h('div', { class: 'box' }, data.items.map((u, i) => h('div', { class: 'box-row' },
      h('span', { class: 'muted text-sm', style: { width: '24px' } }, String((page - 1) * 20 + i + 1)),
      h('a', { href: `/${u.username}` }, avatar(u.username, { size: 48 })),
      h('div', { class: 'grow' },
        h('a', { class: 'bold link-plain', href: `/${u.username}`, style: { fontSize: '16px' } }, u.display_name || u.username),
        u.display_name && h('a', { class: 'link-muted', href: `/${u.username}`, style: { marginLeft: '6px' } }, u.username),
        u.bio && h('p', { class: 'muted text-small' }, u.bio)),
      h('div', { class: 'muted text-sm explore-stats' },
        h('span', null, icon('people', { size: 12 }), ` ${u.followers}`), h('span', null, icon('star', { size: 12 }), ` ${u.stars}`), h('span', null, icon('repo', { size: 12 }), ` ${u.public_repos}`))))),
    pagination({ page, hasNext: data.has_next, hrefFor: (n) => `/explore?tab=people&page=${n}` }));
}

async function topics() {
  const list = await api.get('/api/explore/topics');
  return h('div', null,
    h('div', { class: 'explore-hero' }, h('h1', null, 'Topics'), h('p', { class: 'muted' }, 'Browse public repositories by the topics their owners added.')),
    list.length
      ? h('div', { class: 'topic-grid' }, list.map((tp) => h('a', { class: 'box topic-card link-plain', href: `/explore?topic=${encodeURIComponent(tp.name)}&sort=stars` },
        h('span', { class: 'topic' }, tp.name), h('span', { class: 'muted text-sm' }, `${tp.repos} repositor${tp.repos === 1 ? 'y' : 'ies'}`))))
      : h('div', { class: 'box' }, emptyState({ icon: 'tag', title: 'No topics yet', message: 'Repository owners can add topics in Settings → General.' })));
}
