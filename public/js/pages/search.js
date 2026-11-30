import { h } from '../core/dom.js';
import { api } from '../core/api.js';
import { icon } from '../components/icons.js';
import { emptyState, counter } from '../components/ui.js';
import { repoListItem, userListItem } from '../components/lists.js';
import { stateIcon } from '../components/collab.js';
import { relativeTime } from '../core/format.js';

const TYPES = [['repositories', 'Repositories', 'repo'], ['issues', 'Issues', 'issue'], ['users', 'Users', 'people']];

export default async function searchPage(ctx) {
  const q = (ctx.query.get('q') || '').trim();
  const type = TYPES.some(([t]) => t === ctx.query.get('type')) ? ctx.query.get('type') : 'repositories';
  ctx.title = q ? `Search · ${q}` : 'Search';
  ctx.breadcrumbs = [{ label: 'Search' }];
  const result = await api.get(`/api/search?type=${type}&q=${encodeURIComponent(q)}`);

  const input = h('input', { class: 'form-control', type: 'search', name: 'q', value: q, placeholder: 'Search repositories and people', 'aria-label': 'Search' });
  const form = h('form', {
    class: 'search-form',
    role: 'search',
    onSubmit: (e) => {
      e.preventDefault();
      ctx.navigate(`/search?q=${encodeURIComponent(input.value.trim())}&type=${type}`);
    },
  }, h('div', { class: 'input-group' }, icon('search'), input), h('button', { class: 'btn', type: 'submit' }, 'Search'));
  if (!q) queueMicrotask(() => input.focus());

  let body;
  if (!q) body = emptyState({ icon: 'search', title: 'Search KEX', message: 'Find repositories by name or description, and people by username or name.' });
  else if (!result.items.length) body = emptyState({ icon: 'search', title: `We couldn’t find any ${type} matching “${q}”` });
  else {
    body = h('div', null,
      h('h2', { class: 'mb-2', style: { fontSize: '16px' } }, `${result.counts[type].toLocaleString('en-US')} results`),
      h('ul', null, result.items.map(type === 'users' ? userListItem : type === 'issues' ? issueResult : repoListItem)));
  }

  return h('div', { class: 'container page' },
    form,
    h('div', { class: 'notif-layout' },
      h('nav', { class: 'settings-nav', 'aria-label': 'Result types' },
        h('div', { class: 'settings-nav-group', style: { borderTop: 0, marginTop: 0 } }, 'Filter by'),
        TYPES.map(([t, label, ic]) => h('a', {
          class: 'settings-nav-item', href: `/search?q=${encodeURIComponent(q)}&type=${t}`, 'aria-current': t === type ? 'page' : undefined,
        }, icon(ic), label, q && counter(result.counts[t])))),
      h('main', { id: 'main' }, body)));
}

function issueResult(i) {
  const url = `/${i.owner}/${i.repo}/issues/${i.number}`;
  return h('li', { class: 'list-item' },
    stateIcon(i),
    h('div', { class: 'grow' },
      h('div', { class: 'muted text-sm' }, `${i.owner}/${i.repo}`),
      h('a', { class: 'bold', href: url, style: { fontSize: '16px' } }, i.title),
      h('div', { class: 'muted text-sm mt-1' }, `#${i.number} opened ${relativeTime(i.created_at)} by ${i.author || 'ghost'}`)));
}
