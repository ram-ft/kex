import { h, replace } from '../../core/dom.js';
import { api } from '../../core/api.js';
import { icon } from '../../components/icons.js';
import { renderMarkdown, joinRepoPath } from '../../core/markdown.js';
import { toast } from '../../components/toast.js';
import {
  loadRepoPage, repoPage, repoTitle, branchSelector, canWrite, apiBase, blobUrl, treeUrl, editUrl,
  commitsUrl, commitUrl, rawUrl, pathCrumbs, copyButton, commitDialog,
} from '../../components/repo.js';
import { authorBadge, timeAgo, humanSize } from './common.js';

const IMAGE_RE = /\.(png|jpe?g|gif|webp|bmp|ico|svg)$/i;

export default async function blobPage(ctx) {
  const repo = await loadRepoPage(ctx, 'code');
  const file = await api.get(`${apiBase(repo)}/contents?spec=${encodeURIComponent(ctx.params.rest || '')}`);
  if (file.kind === 'tree') {
    ctx.navigate(treeUrl(repo, file.ref, file.path), { replace: true });
    return h('div');
  }
  ctx.title = `${repo.full_name}/${file.path} at ${file.ref}`;
  const isMarkdown = /\.(md|markdown)$/i.test(file.name) && file.content !== null;
  const onBranch = file.ref_type === 'branch';
  let view = isMarkdown ? 'preview' : 'code';
  const body = h('div', { class: 'blob-body' });

  function renderBody() {
    if (file.too_large) {
      return replace(body, h('div', { class: 'blob-message' }, h('p', null, 'This file is too large to display.'), h('a', { class: 'btn btn-sm', href: rawUrl(repo, file.ref, file.path) }, 'View raw')));
    }
    if (IMAGE_RE.test(file.name)) {
      return replace(body, h('div', { class: 'blob-image' }, h('img', { src: rawUrl(repo, file.ref, file.path), alt: file.name })));
    }
    if (file.binary) {
      return replace(body, h('div', { class: 'blob-message' }, h('p', null, 'Binary file not shown.'), h('a', { class: 'btn btn-sm', href: rawUrl(repo, file.ref, file.path, true) }, icon('download'), 'Download')));
    }
    if (view === 'preview' && isMarkdown) {
      const dir = file.path.split('/').slice(0, -1).join('/');
      return replace(body, h('div', { class: 'readme-body' }, renderMarkdown(file.content, {
        resolveLink: (href) => blobUrl(repo, file.ref, joinRepoPath(dir, href)),
        resolveImage: (src) => rawUrl(repo, file.ref, joinRepoPath(dir, src)),
      })));
    }
    replace(body, codeTable(file.content));
    highlightFromHash();
  }

  const toggle = isMarkdown && h('div', { class: 'segmented', role: 'group', 'aria-label': 'View' },
    ['preview', 'code'].map((v) => h('button', {
      type: 'button', 'aria-pressed': String(view === v),
      onClick: (e) => { view = v; toggle.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b === e.currentTarget))); renderBody(); },
    }, v === 'preview' ? 'Preview' : 'Code')));

  const actions = h('div', { class: 'blob-actions' },
    canWrite(repo) && onBranch && file.content !== null && h('a', { class: 'btn btn-sm btn-primary', href: editUrl(repo, file.ref, file.path), title: `Edit ${file.name} on ${file.ref}` }, icon('edit', { size: 14 }), 'Edit'),
    h('a', { class: 'btn btn-sm', href: rawUrl(repo, file.ref, file.path), target: '_blank', rel: 'noopener', 'data-external': '' }, 'Raw'),
    file.content !== null && copyButton(file.content, 'Copy raw file'),
    h('a', { class: 'btn btn-sm btn-icon', href: rawUrl(repo, file.ref, file.path, true), 'aria-label': 'Download raw file', title: 'Download raw file', download: '' }, icon('download')),

    canWrite(repo) && onBranch && h('button', {
      class: 'btn btn-sm btn-icon btn-danger', type: 'button', 'aria-label': 'Delete this file', title: 'Delete this file',
      onClick: () => commitDialog({
        repo, branch: file.ref, title: 'Delete file', defaultMessage: `Delete ${file.path}`,
        submit: async ({ message, new_branch }) => {
          const r = await api.del(`${apiBase(repo)}/contents`, { branch: file.ref, path: file.path, message, new_branch, parent_sha: file.sha });
          toast(`Deleted ${file.name}`);
          ctx.navigate(treeUrl(repo, r.branch, file.path.split('/').slice(0, -1).join('/')));
        },
      }),
    }, icon('trash')));

  renderBody();
  const onHash = () => highlightFromHash();
  window.addEventListener('hashchange', onHash);
  ctx.onCleanup(() => window.removeEventListener('hashchange', onHash));

  const c = file.latest_commit;
  return repoPage(repo, repoTitle(repo),
    h('div', { class: 'repo-toolbar' },
      branchSelector(repo, file.ref, (name) => blobUrl(repo, name, file.path)),
      pathCrumbs(repo, file.ref, file.path),
      h('div', { class: 'grow' }),
      copyButton(file.path, 'Copy path')),
    h('div', { class: 'box mb-3' },
      h('div', { class: 'box-header commit-bar' },
        c && authorBadge(c.author),
        c && h('a', { class: 'link-muted truncate grow', href: commitUrl(repo, c.sha) }, c.subject),
        c && h('span', { class: 'muted text-sm' }, h('a', { class: 'link-muted mono', href: commitUrl(repo, c.sha) }, c.sha.slice(0, 7)), ' · ', timeAgo(c.date)),
        h('a', { class: 'btn btn-sm btn-invisible link-plain', href: commitsUrl(repo, file.ref, file.path) }, icon('history'), 'History'))),
    h('section', { class: 'box blob', 'aria-label': file.name },
      h('div', { class: 'box-header blob-header' },
        toggle,
        h('span', { class: 'muted text-sm grow' },
          file.lines !== null ? `${file.lines} lines · ` : '', humanSize(file.size)),
        actions),
      body));
}

function codeTable(content) {
  const lines = content.split('\n');
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return h('div', { class: 'code-scroll' },
    h('table', { class: 'code-table' },
      h('tbody', null, lines.map((line, i) => h('tr', { id: `L${i + 1}` },
        h('td', { class: 'line-num' }, h('a', { href: `#L${i + 1}`, 'aria-label': `Line ${i + 1}` }, String(i + 1))),
        h('td', { class: 'line-code' }, line || '​'))))));
}

function highlightFromHash() {
  document.querySelectorAll('.code-table tr.highlighted').forEach((r) => r.classList.remove('highlighted'));
  const m = /^#L(\d+)$/.exec(location.hash);
  if (!m) return;
  const row = document.getElementById(`L${m[1]}`);
  if (row) {
    row.classList.add('highlighted');
    row.scrollIntoView({ block: 'center' });
  }
}
