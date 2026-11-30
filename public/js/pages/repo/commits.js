import { h } from '../../core/dom.js';
import { api } from '../../core/api.js';
import { icon } from '../../components/icons.js';
import { emptyState, pagination } from '../../components/ui.js';
import { formatDate } from '../../core/format.js';
import { loadRepoPage, repoPage, repoTitle, branchSelector, apiBase, commitsUrl, commitUrl, treeUrl, copyButton } from '../../components/repo.js';
import { authorBadge, timeAgo } from './common.js';

// Commit history for a branch/tag, optionally limited to a path.
export default async function commitsPage(ctx) {
  const repo = await loadRepoPage(ctx, 'commits');
  if (repo.is_empty) {
    return repoPage(repo, repoTitle(repo), h('div', { class: 'box' }, emptyState({ icon: 'history', title: 'No commits yet' })));
  }
  const page = Math.max(Number(ctx.query.get('page')) || 1, 1);
  const data = await api.get(`${apiBase(repo)}/commits?spec=${encodeURIComponent(ctx.params.rest || repo.default_branch)}&page=${page}`);
  ctx.title = `Commits · ${repo.full_name}`;

  // Group by calendar day, newest first.
  const groups = [];
  for (const c of data.commits) {
    const day = formatDate(c.committer.date, { month: 'short', day: 'numeric', year: 'numeric' });
    if (!groups.length || groups.at(-1).day !== day) groups.push({ day, commits: [] });
    groups.at(-1).commits.push(c);
  }

  return repoPage(repo, repoTitle(repo),
    h('div', { class: 'page-head' }, h('h1', null, 'Commits'),
      data.path && h('span', { class: 'muted' }, ' for ', h('code', null, data.path))),
    h('div', { class: 'repo-toolbar' },
      branchSelector(repo, data.ref, (name) => commitsUrl(repo, name, data.path), { allowCreate: false })),
    groups.map((g) => h('section', { class: 'commit-group' },
      h('h2', { class: 'commit-group-title' }, icon('commit'), `Commits on ${g.day}`),
      h('ol', { class: 'box' }, g.commits.map((c) => h('li', { class: 'box-row commit-row', 'data-live-key': c.sha },
        h('div', { class: 'grow' },
          h('a', { class: 'bold link-plain commit-subject', href: commitUrl(repo, c.sha) }, c.subject),
          h('div', { class: 'muted text-sm flex items-center gap-1 mt-2', style: { flexWrap: 'wrap' } },
            authorBadge(c.author, 16), ' committed ', timeAgo(c.committer.date))),
        h('div', { class: 'commit-row-actions' },
          h('a', { class: 'btn btn-sm mono', href: commitUrl(repo, c.sha) }, c.sha.slice(0, 7)),
          copyButton(c.sha, 'Copy full SHA'),
          h('a', { class: 'btn btn-sm btn-icon hide-sm', href: treeUrl(repo, c.sha), 'aria-label': 'Browse the repository at this point', title: 'Browse files' }, icon('code')))))))),
    pagination({ page, hasNext: data.has_next, hrefFor: (n) => `${location.pathname}?page=${n}` }));
}
