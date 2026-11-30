import { h, replace } from '../../core/dom.js';
import { api, ApiError } from '../../core/api.js';
import { icon } from '../../components/icons.js';
import { avatar } from '../../components/avatar.js';
import { emptyState, skeletonLines } from '../../components/ui.js';
import { dropdown, menuItem } from '../../components/dropdown.js';
import { languageDot } from '../../components/lists.js';
import { renderMarkdown, joinRepoPath } from '../../core/markdown.js';
import { openFileFinder } from './finder.js';
import {
  loadRepoPage, repoPage, repoTitle, branchSelector, cloneMenu, copyButton, canWrite, apiBase, repoBase,
  treeUrl, blobUrl, editUrl, newFileUrl, uploadUrl, commitsUrl, commitUrl, rawUrl, pathCrumbs,
} from '../../components/repo.js';
import { authorBadge, timeAgo } from './common.js';

// Repository code tab: root and sub-directories (reference: ram-ft_ZerothOS.html).
export default async function codePage(ctx) {
  const repo = await loadRepoPage(ctx, 'code');
  const spec = ctx.params.rest || '';
  if (repo.is_empty) return repoPage(repo, repoTitle(repo), emptyRepo(repo));

  let tree;
  try {
    tree = await api.get(`${apiBase(repo)}/contents?spec=${encodeURIComponent(spec)}`);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) throw new ApiError(404, err.message);
    throw err;
  }
  if (tree.kind === 'blob') {
    ctx.navigate(blobUrl(repo, tree.ref, tree.path), { replace: true });
    return h('div');
  }
  if (tree.path) ctx.title = `${repo.full_name}/${tree.path} at ${tree.ref}`;
  const isRoot = !tree.path;

  const toolbar = h('div', { class: 'repo-toolbar' },
    branchSelector(repo, tree.ref, (name) => treeUrl(repo, name, tree.path)),
    isRoot && h('a', { class: 'btn btn-sm btn-invisible link-muted hide-sm', href: `${repoBase(repo)}/branches` }, icon('branch'), h('strong', null, String(repo.branches_count)), repo.branches_count === 1 ? ' Branch' : ' Branches'),
    isRoot && h('a', { class: 'btn btn-sm btn-invisible link-muted hide-sm', href: `${repoBase(repo)}/tags` }, icon('tag'), h('strong', null, String(repo.tags_count)), repo.tags_count === 1 ? ' Tag' : ' Tags'),
    !isRoot && pathCrumbs(repo, tree.ref, tree.path),
    h('div', { class: 'grow' }),
    h('button', { class: 'btn btn-sm hide-sm', type: 'button', onClick: () => openFileFinder(repo, tree.ref) }, icon('search'), 'Go to file'),
    canWrite(repo) && dropdown({
      button: h('button', { class: 'btn btn-sm', type: 'button' }, icon('plus'), h('span', { class: 'hide-sm' }, 'Add file'), icon('chevronDown', { size: 12 })),
      label: 'Add file',
      items: [
        menuItem({ label: 'Create new file', icon: icon('plus'), href: newFileUrl(repo, tree.ref, tree.path) }),
        menuItem({ label: 'Upload files', icon: icon('upload'), href: uploadUrl(repo, tree.ref, tree.path) }),
      ],
    }),
    isRoot && cloneMenu(repo, tree.ref));

  // Files can be edited in the browser when viewing a branch with write access.
  const editable = canWrite(repo) && tree.ref_type === 'branch';
  const files = h('div', { class: 'box file-box' },
    latestCommitBar(repo, tree),
    h('table', { class: 'file-table' },
      h('caption', { class: 'sr-only' }, 'Folders and files'),
      h('colgroup', null, h('col', { class: 'col-name' }), h('col', { class: 'col-msg' }), h('col', { class: 'col-date' })),
      h('thead', { class: 'sr-only' }, h('tr', null, h('th', null, 'Name'), h('th', null, 'Last commit message'), h('th', null, 'Last commit date'))),
      h('tbody', null,
        !isRoot && h('tr', null, h('td', { colspan: 3 },
          h('a', { class: 'file-name link-plain', href: treeUrl(repo, tree.ref, tree.path.split('/').slice(0, -1).join('/')), 'aria-label': 'Parent directory' }, icon('folder', { className: 'icon-folder' }), '..'))),
        tree.entries.map((e) => h('tr', { 'data-live-key': e.path, 'data-live-sig': e.last_commit?.sha || e.oid || '' },
          h('td', { class: 'file-cell-name' },
            h('a', { class: 'file-name link-plain', href: e.type === 'tree' ? treeUrl(repo, tree.ref, e.path) : e.type === 'blob' ? blobUrl(repo, tree.ref, e.path) : '#' },
              icon(e.type === 'tree' ? 'folder' : e.type === 'submodule' ? 'submodule' : 'file', { className: e.type === 'tree' ? 'icon-folder' : 'muted' }),
              h('span', { class: 'truncate' }, e.name))),
          h('td', { class: 'file-cell-msg hide-sm' }, e.last_commit && h('a', { class: 'link-muted truncate', href: commitUrl(repo, e.last_commit.sha) }, e.last_commit.subject)),
          h('td', { class: 'file-cell-date muted' },
            e.last_commit && h('span', { class: 'file-date' }, timeAgo(e.last_commit.date)),
            editable && e.type === 'blob' && h('a', {
              class: 'file-edit btn btn-sm btn-invisible btn-icon', href: editUrl(repo, tree.ref, e.path),
              'aria-label': `Edit ${e.name}`, title: `Edit ${e.name}`,
            }, icon('edit', { size: 14 }))))))));

  const readme = tree.readme && readmeBox(repo, tree);
  const main = h('div', { class: 'repo-main' }, toolbar, files, readme);

  if (!isRoot) return repoPage(repo, repoTitle(repo), main);
  return repoPage(repo, repoTitle(repo), h('div', { class: 'repo-layout' }, main, sidebar(repo, tree)));
}

function latestCommitBar(repo, tree) {
  const c = tree.latest_commit;
  // CI status for the commit (filled in when known).
  const ci = h('span', { class: 'commit-ci' });
  if (c) {
    api.get(`${apiBase(repo)}/commits/${c.sha}/status`).then(async (s) => {
      if (s.state === 'none') return;
      const { runStatusIcon } = await import('./actions.js');
      const latest = s.runs[0];
      const state = s.state === 'pending' ? { status: 'in_progress' } : { status: 'completed', conclusion: s.state };
      replace(ci, h('a', { href: `${repoBase(repo)}/actions/runs/${latest.number}`, title: `Checks: ${s.state}` }, runStatusIcon(state, 14)));
    }).catch(() => {});
  }
  return h('div', { class: 'box-header commit-bar' },
    c && authorBadge(c.author),
    c && h('a', { class: 'link-muted truncate grow commit-bar-msg', href: commitUrl(repo, c.sha) }, c.subject),
    ci,
    h('span', { class: 'muted text-sm commit-bar-meta' },
      c && h('a', { class: 'link-muted mono hide-sm', href: commitUrl(repo, c.sha) }, c.sha.slice(0, 7)),
      c && ' · ', c && timeAgo(c.date)),
    h('a', { class: 'btn btn-sm btn-invisible link-plain', href: commitsUrl(repo, tree.ref, tree.path) },
      icon('history'), h('strong', null, String(tree.commit_count)), h('span', { class: 'hide-sm' }, tree.commit_count === 1 ? ' Commit' : ' Commits')));
}

function readmeBox(repo, tree) {
  const r = tree.readme;
  const dir = r.path.split('/').slice(0, -1).join('/');
  const isMd = /\.(md|markdown)$/i.test(r.name) || !/\./.test(r.name);
  let body;
  if (r.content === null) body = h('p', { class: 'muted' }, 'This README is too large to display.');
  else if (isMd) {
    body = renderMarkdown(r.content, {
      resolveLink: (href) => {
        const target = joinRepoPath(dir, href);
        const hash = href.includes('#') ? `#user-content-${href.split('#')[1]}` : '';
        return target ? `${blobUrl(repo, tree.ref, target)}${hash}` : treeUrl(repo, tree.ref);
      },
      resolveImage: (src) => rawUrl(repo, tree.ref, joinRepoPath(dir, src)),
    });
  } else body = h('pre', { class: 'readme-plain' }, r.content);
  return h('section', { class: 'box readme mt-4', 'aria-labelledby': 'readme-title' },
    h('div', { class: 'box-header readme-header' },
      icon('book'), h('h2', { class: 'box-title grow', id: 'readme-title' }, r.name),
      canWrite(repo) && h('a', { class: 'btn btn-sm btn-invisible btn-icon', href: editUrl(repo, tree.ref, r.path), 'aria-label': 'Edit README' }, icon('edit'))),
    h('div', { class: 'readme-body' }, body));
}

function sidebar(repo, tree) {
  const contributors = h('div', null, skeletonLines(['60%']));
  loadContributors(repo, contributors);
  const total = repo.languages.reduce((s, l) => s + l.percent, 0) || 1;
  return h('aside', { class: 'repo-sidebar', 'aria-label': 'About this repository' },
    h('section', { class: 'sidebar-section' },
      h('h2', null, 'About'),
      repo.description ? h('p', { class: 'repo-about' }, repo.description) : h('p', { class: 'muted fst-italic' }, 'No description, website, or topics provided.'),
      repo.website && h('a', { class: 'sidebar-link bold', href: repo.website, rel: 'nofollow noopener', target: '_blank' }, icon('link'), repo.website.replace(/^https?:\/\//, '')),
      repo.topics.length > 0 && h('div', { class: 'topics' }, repo.topics.map((tp) => h('span', { class: 'topic' }, tp))),
      h('ul', { class: 'sidebar-stats' },
        tree.readme && h('li', null, h('a', { class: 'link-muted', href: '#readme-title' }, icon('book'), 'Readme')),
        h('li', null, h('span', { class: 'muted' }, icon('star'), h('strong', null, String(repo.stars_count)), ' stars')),
        h('li', null, h('span', { class: 'muted' }, icon('eye'), h('strong', null, String(repo.watchers_count)), ' watching')),
        h('li', null, h('span', { class: 'muted' }, icon('branch'), h('strong', null, String(repo.forks_count)), ' forks')))),
    releasesSection(repo),
    h('section', { class: 'sidebar-section' }, h('h2', null, 'Contributors'), contributors),
    repo.languages.length > 0 && h('section', { class: 'sidebar-section' },
      h('h2', null, 'Languages'),
      h('div', { class: 'lang-bar', role: 'img', 'aria-label': repo.languages.map((l) => `${l.name} ${l.percent}%`).join(', ') },
        repo.languages.map((l) => h('span', { class: 'lang-bar-seg', style: { width: `${(l.percent / total) * 100}%` }, title: `${l.name}: ${l.percent}%` }, languageDot(l.name)))),
      h('ul', { class: 'lang-list' }, repo.languages.slice(0, 8).map((l) => h('li', null, languageDot(l.name), h('strong', null, l.name), h('span', { class: 'muted' }, ` ${l.percent}%`))))));
}

function releasesSection(repo) {
  const box = h('div', null, h('p', { class: 'muted text-small' }, 'Loading…'));
  api.get(`${apiBase(repo)}/releases`).then((list) => {
    const latest = list.items.find((r) => r.id === list.latest_id);
    replace(box,
      latest
        ? h('a', { class: 'release-latest link-plain', href: `${repoBase(repo)}/releases/tag/${encodeURIComponent(latest.tag_name)}` },
          icon('tag', { className: 'state-open-fg' }),
          h('span', null, h('strong', null, latest.name), ' ', h('span', { class: 'label label-success' }, 'Latest'),
            h('span', { class: 'muted text-sm', style: { display: 'block' } }, new Date(latest.published_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }))))
        : h('p', { class: 'muted text-small' }, 'No releases published'),
      canWrite(repo) && !latest && h('a', { class: 'text-small', href: `${repoBase(repo)}/releases/new` }, 'Create a new release'),
      list.items.length > 1 && h('a', { class: 'text-small', href: `${repoBase(repo)}/releases`, style: { display: 'block', marginTop: '6px' } }, `+ ${list.items.length - 1} releases`));
  }).catch(() => replace(box));
  return h('section', { class: 'sidebar-section' },
    h('h2', null, h('a', { class: 'link-plain', href: `${repoBase(repo)}/releases` }, 'Releases')), box);
}

async function loadContributors(repo, box) {
  try {
    const list = await api.get(`${apiBase(repo)}/contributors`);
    if (!list.length) return replace(box, h('p', { class: 'muted text-small' }, 'No contributors'));
    replace(box, h('ul', { class: 'contributors' }, list.slice(0, 14).map((c) => h('li', null,
      c.username
        ? h('a', { href: `/${c.username}`, title: `${c.username} · ${c.commits} commits` }, avatar(c.username, { size: 32 }))
        : h('span', { title: `${c.name} · ${c.commits} commits` }, avatar(c.name, { size: 32 }))))));
  } catch (err) {
    replace(box, h('p', { class: 'muted text-small' }, err.message));
  }
}

// Quick setup for repositories without commits.
function emptyRepo(repo) {
  const cmd = (lines) => h('div', { class: 'setup-cmd' }, h('pre', null, lines.join('\n')), copyButton(lines.join('\n'), 'Copy commands'));
  return h('div', { class: 'empty-repo' },
    h('div', { class: 'box setup-box' },
      h('div', { class: 'box-header' }, h('h2', { class: 'box-title' }, 'Quick setup — if you’ve done this kind of thing before')),
      h('div', { class: 'box-body' },
        h('div', { class: 'clone-url mb-3' },
          h('span', { class: 'label' }, 'HTTPS'),
          h('input', { class: 'form-control form-control-sm mono', readonly: true, value: repo.clone_url, 'aria-label': 'Clone URL', onFocus: (e) => e.target.select() }),
          copyButton(repo.clone_url, 'Copy clone URL')),
        canWrite(repo) && h('p', { class: 'muted' }, 'Get started by ',
          h('a', { href: newFileUrl(repo, repo.default_branch) }, 'creating a new file'), ' or ',
          h('a', { href: uploadUrl(repo, repo.default_branch) }, 'uploading an existing file'), '.'))),
    h('h3', { class: 'setup-title' }, '…or push this folder with the kex command'),
    cmd([`kex login ${location.origin}`, `kex connect ${repo.clone_url}`, 'kex push']),
    h('h3', { class: 'setup-title' }, '…or create a new repository on the command line'),
    cmd([`echo "# ${repo.name}" >> README.md`, 'git init', 'git add README.md', 'git commit -m "first commit"', `git branch -M ${repo.default_branch}`, `git remote add origin ${repo.clone_url}`, `git push -u origin ${repo.default_branch}`]),
    h('h3', { class: 'setup-title' }, '…or push an existing repository from the command line'),
    cmd([`git remote add origin ${repo.clone_url}`, `git branch -M ${repo.default_branch}`, `git push -u origin ${repo.default_branch}`]),
    !canWrite(repo) && emptyState({ icon: 'repo', title: 'This repository is empty', compact: true }));
}
