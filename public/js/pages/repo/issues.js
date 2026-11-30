import { h } from '../../core/dom.js';
import { api } from '../../core/api.js';
import { icon } from '../../components/icons.js';
import { avatar } from '../../components/avatar.js';
import { emptyState, pagination } from '../../components/ui.js';
import { dropdown, menuItem, menuHeader } from '../../components/dropdown.js';
import { labelPill, stateIcon } from '../../components/collab.js';
import { loadRepoPage, repoPage, repoTitle, apiBase, repoBase, issueUrl } from '../../components/repo.js';
import { relativeTime } from '../../core/format.js';

// Issue list (/issues) with filters kept in the URL.
export default async function issueListPage(ctx) {
  const repo = await loadRepoPage(ctx, 'issues');
  const kind = 'issues';
  ctx.title = `Issues · ${repo.full_name}`;
  const q = ctx.query;
  const state = ['open', 'closed', 'all'].includes(q.get('state')) ? q.get('state') : 'open';
  const params = new URLSearchParams();
  for (const k of ['state', 'q', 'labels', 'assignee', 'author', 'milestone', 'sort', 'page']) if (q.get(k)) params.set(k, q.get(k));
  const [data, labels, milestones, assignees] = await Promise.all([
    api.get(`${apiBase(repo)}/${kind}?${params}`),
    api.get(`${apiBase(repo)}/labels`),
    api.get(`${apiBase(repo)}/milestones`),
    api.get(`${apiBase(repo)}/assignees`),
  ]);

  const href = (changes) => {
    const next = new URLSearchParams(params);
    next.delete('page');
    for (const [k, v] of Object.entries(changes)) { if (v === null || v === '') next.delete(k); else next.set(k, v); }
    const s = next.toString();
    return `${repoBase(repo)}/${kind}${s ? `?${s}` : ''}`;
  };

  const search = h('input', { class: 'form-control', type: 'search', name: 'q', value: q.get('q') || '', placeholder: 'Search all issues', 'aria-label': 'Search' });
  const toolbar = h('div', { class: 'repo-toolbar issues-toolbar' },
    h('form', { class: 'grow input-group', role: 'search', onSubmit: (e) => { e.preventDefault(); ctx.navigate(href({ q: search.value.trim() })); } }, icon('search'), search),
    h('a', { class: 'btn btn-sm', href: `${repoBase(repo)}/labels` }, icon('tag'), 'Labels', h('span', { class: 'counter' }, String(labels.length))),
    h('a', { class: 'btn btn-sm', href: `${repoBase(repo)}/milestones` }, icon('history'), 'Milestones', h('span', { class: 'counter' }, String(milestones.length))),
    ctx.user && h('a', { class: 'btn btn-sm btn-primary', href: `${repoBase(repo)}/issues/new` }, 'New issue'));

  const filterMenu = (label, items) => dropdown({
    button: h('button', { class: 'btn btn-invisible btn-sm link-muted', type: 'button' }, label, icon('chevronDown', { size: 12 })),
    label,
    items: () => [menuHeader(h('span', { class: 'bold text-sm' }, `Filter by ${label.toLowerCase()}`)), ...items],
  });
  const filters = h('div', { class: 'issue-filters' },
    filterMenu('Label', [
      menuItem({ label: 'Unlabeled', href: href({ labels: null }), checked: !q.get('labels') }),
      ...labels.map((l) => menuItem({ label: l.name, href: href({ labels: l.name }), checked: q.get('labels') === l.name })),
    ]),
    filterMenu('Milestone', [
      menuItem({ label: 'Any milestone', href: href({ milestone: null }), checked: !q.get('milestone') }),
      menuItem({ label: 'No milestone', href: href({ milestone: 'none' }), checked: q.get('milestone') === 'none' }),
      ...milestones.map((m) => menuItem({ label: m.title, href: href({ milestone: m.id }), checked: q.get('milestone') === String(m.id) })),
    ]),
    filterMenu('Assignee', [
      menuItem({ label: 'Anyone', href: href({ assignee: null }), checked: !q.get('assignee') }),
      menuItem({ label: 'Assigned to nobody', href: href({ assignee: 'none' }), checked: q.get('assignee') === 'none' }),
      ...assignees.map((a) => menuItem({ label: a.username, href: href({ assignee: a.username }), checked: q.get('assignee') === a.username })),
    ]),
    filterMenu('Sort', [['newest', 'Newest'], ['oldest', 'Oldest'], ['updated', 'Recently updated'], ['comments', 'Most commented']]
      .map(([v, l]) => menuItem({ label: l, href: href({ sort: v === 'newest' ? null : v }), checked: (q.get('sort') || 'newest') === v }))));

  const active = ['q', 'labels', 'assignee', 'milestone', 'author'].some((k) => q.get(k));
  const list = h('div', { class: 'box issue-box' },
    h('div', { class: 'box-header issue-box-header' },
      h('div', { class: 'issue-states' },
        h('a', { class: ['issue-state-link', state === 'open' && 'active'], href: href({ state: null }) }, icon('issue'), `${data.counts.open} Open`),
        h('a', { class: ['issue-state-link', state === 'closed' && 'active'], href: href({ state: 'closed' }) }, icon('check'), `${data.counts.closed} Closed`)),
      h('div', { class: 'grow' }),
      filters),
    data.items.length ? data.items.map((item) => issueRow(repo, item, href)) : emptyState({
      icon: 'issue',
      title: active ? `No results matched your search.` : `There aren’t any ${state === 'closed' ? 'closed' : 'open'} issues.`,
      message: 'Issues track bugs, ideas and tasks for this repository.',
    }));

  return repoPage(repo, repoTitle(repo),
    toolbar,
    active && h('p', { class: 'mb-3' }, h('a', { class: 'link-muted', href: `${repoBase(repo)}/${kind}` }, icon('x', { size: 14 }), ' Clear current search query, filters, and sorts')),
    list,
    pagination({ page: data.page, hasNext: data.has_next, hrefFor: (n) => { const p = new URLSearchParams(params); p.set('page', n); return `${repoBase(repo)}/${kind}?${p}`; } }));
}

function issueRow(repo, item, href) {
  const url = issueUrl(repo, item.number);
  const verb = item.is_pull && item.merged_at ? 'was merged' : item.state === 'closed' ? 'was closed' : 'opened';
  const when = item.state === 'closed' ? item.closed_at || item.updated_at : item.created_at;
  return h('div', { class: 'box-row issue-row', 'data-live-key': String(item.number), 'data-live-sig': `${item.state}|${item.merged_at || ''}|${item.comments_count || 0}|${item.title}` },
    stateIcon(item),
    h('div', { class: 'grow issue-row-main' },
      h('a', { class: 'issue-title link-plain', href: url }, item.title),
      item.labels.map((l) => labelPill(l, { href: href({ labels: l.name }) })),
      h('div', { class: 'muted text-sm mt-1' },
        `#${item.number} `, item.state === 'open' ? `opened ${relativeTime(item.created_at)} by ` : 'by ',
        h('a', { class: 'link-muted', href: `/${item.author}` }, item.author || 'ghost'),
        item.state === 'closed' ? ` · ${verb} ${relativeTime(when)}` : '',
        item.is_draft ? ' · Draft' : '',
        item.milestone && h('a', { class: 'link-muted', href: href({ milestone: item.milestone.id }) }, ' · ', icon('history', { size: 12 }), ` ${item.milestone.title}`))),
    h('div', { class: 'issue-row-side' },
      h('span', { class: 'avatar-stack' }, item.assignees.slice(0, 3).map((a) => h('a', { href: `/${a}`, title: `Assigned to ${a}` }, avatar(a, { size: 20 })))),
      item.comments_count > 0 && h('a', { class: 'link-muted text-sm', href: url, 'aria-label': `${item.comments_count} comments` }, icon('inbox', { size: 14 }), String(item.comments_count))));
}
