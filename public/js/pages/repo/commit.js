import { h } from '../../core/dom.js';
import { api, path as apiPath } from '../../core/api.js';
import { plural } from '../../core/format.js';
import { diffViewer } from '../../components/diffViewer.js';
import { loadRepoPage, repoPage, repoTitle, commitUrl, treeUrl, blobUrl, copyButton } from '../../components/repo.js';
import { authorBadge, timeAgo } from './common.js';

export default async function commitPage(ctx) {
  const repo = await loadRepoPage(ctx, 'commits');
  const c = await api.get(apiPath`/api/repos/${repo.owner}/${repo.name}/commits/${ctx.params.sha}`);
  ctx.title = `${c.subject} · ${repo.full_name}@${c.sha.slice(0, 7)}`;
  return repoPage(repo, repoTitle(repo),
    h('div', { class: 'box commit-head mb-4' },
      h('div', { class: 'box-header' },
        h('h1', { class: 'commit-title grow' }, c.subject),
        h('a', { class: 'btn btn-sm', href: treeUrl(repo, c.sha) }, 'Browse files')),
      c.body && h('pre', { class: 'commit-body' }, c.body),
      h('div', { class: 'box-row commit-meta' },
        authorBadge(c.author), h('span', { class: 'muted' }, ' committed ', timeAgo(c.committer.date)),
        h('div', { class: 'grow' }),
        h('span', { class: 'muted text-sm' },
          c.parents.length ? [plural(c.parents.length, 'parent'), ' ', c.parents.map((p, i) => [i > 0 && ' + ', h('a', { class: 'mono', href: commitUrl(repo, p) }, p.slice(0, 7))])] : '0 parents',
          ' · commit ', h('span', { class: 'mono bold', style: { color: 'var(--fg)' } }, c.sha.slice(0, 7))),
        copyButton(c.sha, 'Copy full SHA'))),
    h('p', { class: 'diff-summary' },
      `Showing ${plural(c.stats.files, 'changed file')} with `,
      h('strong', { class: 'diff-add-count' }, plural(c.stats.additions, 'addition')), ' and ',
      h('strong', { class: 'diff-del-count' }, plural(c.stats.deletions, 'deletion')), '.'),
    diffViewer(c.files, { fileHref: (p) => blobUrl(repo, c.sha, p) }));
}
