import { h } from '../../core/dom.js';
import { api } from '../../core/api.js';
import { icon } from '../../components/icons.js';
import { emptyState, withBusy } from '../../components/ui.js';
import { confirmDialog, openModal } from '../../components/modal.js';
import { field, showErrors } from '../../components/form.js';
import { toast } from '../../components/toast.js';
import { loadRepoPage, repoPage, repoTitle, canWrite, apiBase, treeUrl, repoBase, archiveUrl, commitUrl } from '../../components/repo.js';
import { timeAgo } from './common.js';

// Branches (/branches) and tags (/tags) of a repository.
export default async function refsPage(ctx) {
  const repo = await loadRepoPage(ctx, 'code');
  const showTags = ctx.path.endsWith('/tags');
  const refs = repo.is_empty ? { branches: [], tags: [] } : await api.get(`${apiBase(repo)}/refs`);
  ctx.title = `${showTags ? 'Tags' : 'Branches'} · ${repo.full_name}`;
  const q = (ctx.query.get('q') || '').toLowerCase();

  const filter = h('input', { class: 'form-control', type: 'search', placeholder: showTags ? 'Find a tag…' : 'Search branches…', value: ctx.query.get('q') || '', 'aria-label': 'Filter' });
  filter.addEventListener('change', () => ctx.navigate(`${location.pathname}?q=${encodeURIComponent(filter.value.trim())}`, { replace: true }));

  const nav = h('nav', { class: 'segmented', 'aria-label': 'Branches or tags' },
    h('a', { class: 'btn btn-sm btn-invisible', href: `${repoBase(repo)}/branches`, 'aria-current': showTags ? undefined : 'page' }, icon('branch'), 'Branches'),
    h('a', { class: 'btn btn-sm btn-invisible', href: `${repoBase(repo)}/tags`, 'aria-current': showTags ? 'page' : undefined }, icon('tag'), 'Tags'));

  let list;
  if (showTags) {
    const tags = refs.tags.filter((t) => t.name.toLowerCase().includes(q));
    list = tags.length
      ? h('div', { class: 'box' }, tags.map((t) => h('div', { class: 'box-row' },
        icon('tag'),
        h('div', { class: 'grow' },
          h('a', { class: 'bold', href: treeUrl(repo, t.name) }, t.name),
          h('div', { class: 'muted text-sm' }, t.date && timeAgo(t.date), ' · ', h('a', { class: 'link-muted mono', href: commitUrl(repo, t.sha) }, t.sha.slice(0, 7)))),
        h('a', { class: 'btn btn-sm', href: archiveUrl(repo, t.name) }, icon('download'), 'zip'))))
      : h('div', { class: 'box' }, emptyState({ icon: 'tag', title: q ? 'No tags match' : 'There aren’t any tags yet', message: 'Tags mark specific points in history. Push one with git tag v1.0 && git push --tags.' }));
  } else {
    const branches = refs.branches.filter((b) => b.name.toLowerCase().includes(q));
    list = branches.length
      ? h('div', { class: 'box' }, h('div', { class: 'box-header' }, h('span', { class: 'box-title' }, 'Branches')),
        branches.map((b) => h('div', { class: 'box-row' },
          icon('branch'),
          h('div', { class: 'grow' },
            h('a', { class: 'bold branch-name-link', href: treeUrl(repo, b.name) }, b.name),
            b.is_default && h('span', { class: 'label', style: { marginLeft: '8px' } }, 'default'),
            h('div', { class: 'muted text-sm' }, 'Updated ', b.date ? timeAgo(b.date) : 'unknown', ' · ', b.subject)),
          canWrite(repo) && !b.is_default && h('button', {
            class: 'btn btn-sm btn-icon btn-danger', type: 'button', 'aria-label': `Delete branch ${b.name}`, title: 'Delete branch',
            onClick: async () => {
              const ok = await confirmDialog({ title: `Delete branch ${b.name}?`, message: `The branch will be deleted. Its last commit was ${b.sha.slice(0, 7)}; note it down if you may need to restore it.`, confirmLabel: 'Delete branch' });
              if (!ok) return;
              try {
                await api.del(`${apiBase(repo)}/branches?name=${encodeURIComponent(b.name)}`);
                toast(`Deleted branch ${b.name}`);
                ctx.refresh();
              } catch (err) { toast(err.message, { type: 'error' }); }
            },
          }, icon('trash')))))
      : h('div', { class: 'box' }, emptyState({ icon: 'branch', title: q ? 'No branches match' : 'No branches yet' }));
  }

  const newBranch = !showTags && canWrite(repo) && !repo.is_empty && h('button', { class: 'btn btn-primary btn-sm', type: 'button', onClick: () => newBranchDialog(ctx, repo, refs.branches) }, 'New branch');

  return repoPage(repo, repoTitle(repo),
    h('div', { class: 'repo-toolbar' }, nav, h('div', { class: 'grow' }), filter, newBranch),
    list);
}

function newBranchDialog(ctx, repo, branches) {
  const name = field({ name: 'name', label: 'New branch name', placeholder: 'feature/my-change' });
  const from = h('select', { class: 'form-control', id: 'branch-from' }, branches.map((b) => h('option', { value: b.name, selected: b.is_default }, b.name)));
  const banner = h('div');
  const save = h('button', { class: 'btn btn-primary', type: 'button' }, 'Create new branch');
  const m = openModal({
    title: 'Create a branch',
    body: h('div', null, banner, name.group, h('div', { class: 'form-group' }, h('label', { for: 'branch-from' }, 'Source'), from)),
    footer: [h('button', { class: 'btn', type: 'button', onClick: () => m.close() }, 'Cancel'), save],
  });
  name.input.focus();
  save.addEventListener('click', () => withBusy(save, async () => {
    try {
      await api.post(`${apiBase(repo)}/branches`, { name: name.input.value.trim(), from: from.value });
      m.close();
      toast('Branch created');
      ctx.refresh();
    } catch (err) { showErrors(err, { name }, banner); }
  }));
}
