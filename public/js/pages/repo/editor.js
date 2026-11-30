import { h, replace } from '../../core/dom.js';
import { api, ApiError } from '../../core/api.js';
import { icon } from '../../components/icons.js';
import { renderMarkdown } from '../../core/markdown.js';
import { toast } from '../../components/toast.js';
import { loadRepoPage, repoPage, repoTitle, canWrite, apiBase, blobUrl, treeUrl, commitDialog } from '../../components/repo.js';

// Web editor for creating (/new/<ref>/<dir>) and editing (/edit/<ref>/<path>) files.
export default async function editorPage(ctx) {
  const repo = await loadRepoPage(ctx, 'code');
  if (!canWrite(repo)) throw new ApiError(403, repo.is_archived ? 'This repository is archived and read-only.' : 'You need write access to edit files in this repository.');
  const isEdit = ctx.path.includes('/edit/');
  const spec = ctx.params.rest || repo.default_branch;

  let ref;
  let dir = '';
  let original = null; // { path, content, sha }
  let parentSha = null;
  if (repo.is_empty) {
    if (isEdit) throw new ApiError(404, 'This repository is empty.');
    ref = repo.default_branch;
  } else {
    const at = await api.get(`${apiBase(repo)}/contents?spec=${encodeURIComponent(spec)}`);
    if (at.ref_type !== 'branch') throw new ApiError(422, 'Files can only be edited on a branch.');
    ref = at.ref;
    parentSha = at.sha;
    if (isEdit) {
      if (at.kind !== 'blob' || at.content === null) throw new ApiError(422, 'This file can’t be edited in the browser.');
      original = { path: at.path, content: at.content };
      dir = at.path.split('/').slice(0, -1).join('/');
    } else {
      if (at.kind !== 'tree') throw new ApiError(404, 'Choose a directory to create the file in.');
      dir = at.path;
    }
  }
  ctx.title = isEdit ? `Editing ${repo.name}/${original.path} at ${ref}` : `New file at ${repo.name}/${dir || ''}`;

  const nameInput = h('input', {
    class: 'form-control form-control-sm mono', 'aria-label': 'File name', placeholder: 'Name your file…', spellcheck: 'false',
    value: isEdit ? original.path.split('/').pop() : ctx.query.get('filename') || '',
  });
  const editor = h('textarea', { class: 'code-editor', spellcheck: 'false', 'aria-label': 'File contents', wrap: 'off' });
  editor.value = original?.content ?? '';
  // Tab inserts two spaces instead of moving focus (Esc then Tab to leave).
  let escaped = false;
  editor.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { escaped = true; return; }
    if (e.key === 'Tab' && !e.shiftKey && !escaped) {
      e.preventDefault();
      const { selectionStart: s, selectionEnd: en } = editor;
      editor.setRangeText('  ', s, en, 'end');
    }
    if (e.key !== 'Tab') escaped = false;
  });

  const preview = h('div', { class: 'readme-body editor-preview', hidden: true });
  let mode = 'edit';
  const tabs = h('div', { class: 'segmented', role: 'group', 'aria-label': 'Editor mode' },
    ['edit', 'preview'].map((m) => h('button', {
      type: 'button', 'aria-pressed': String(m === 'edit'),
      onClick: () => {
        mode = m;
        tabs.querySelectorAll('button').forEach((b, i) => b.setAttribute('aria-pressed', String(['edit', 'preview'][i] === m)));
        editor.hidden = m !== 'edit';
        preview.hidden = m === 'edit';
        if (m === 'preview') {
          replace(preview, /\.(md|markdown)$/i.test(nameInput.value) ? renderMarkdown(editor.value) : h('pre', { class: 'readme-plain' }, editor.value));
        }
      },
    }, m === 'edit' ? 'Edit' : 'Preview')));

  const fullPath = () => {
    const name = nameInput.value.trim().replace(/^\/+/, '');
    return dir ? `${dir}/${name}` : name;
  };

  let dirty = false;
  editor.addEventListener('input', () => { dirty = true; });
  nameInput.addEventListener('input', () => { dirty = true; });
  const beforeUnload = (e) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } };
  window.addEventListener('beforeunload', beforeUnload);
  ctx.onCleanup(() => window.removeEventListener('beforeunload', beforeUnload));

  const commitBtn = h('button', { class: 'btn btn-primary btn-sm', type: 'button' }, 'Commit changes…');
  commitBtn.addEventListener('click', () => {
    const p = fullPath();
    if (!nameInput.value.trim()) { toast('Give the file a name first.', { type: 'error' }); nameInput.focus(); return; }
    const verb = !isEdit ? 'Create' : p !== original.path ? 'Rename' : 'Update';
    commitDialog({
      repo, branch: ref,
      defaultMessage: verb === 'Rename' ? `Rename ${original.path} to ${p}` : `${verb} ${p}`,
      submit: async ({ message, new_branch }) => {
        const r = await api.post(`${apiBase(repo)}/contents`, {
          branch: ref, new_branch, path: p, old_path: isEdit ? original.path : undefined,
          content: editor.value, message, parent_sha: parentSha,
        });
        dirty = false;
        toast(new_branch ? `Committed to new branch ${r.branch}` : 'Changes committed');
        ctx.navigate(blobUrl(repo, r.branch, r.path));
      },
    });
  });

  const cancelHref = isEdit ? blobUrl(repo, ref, original.path) : treeUrl(repo, ref, dir);
  return repoPage(repo, repoTitle(repo),
    h('div', { class: 'editor-head' },
      h('nav', { class: 'path-crumbs grow', 'aria-label': 'File path' },
        h('a', { class: 'bold', href: treeUrl(repo, ref) }, repo.name),
        (dir ? dir.split('/') : []).map((part, i, all) => [h('span', { class: 'sep' }, '/'), h('a', { href: treeUrl(repo, ref, all.slice(0, i + 1).join('/')) }, part)]),
        h('span', { class: 'sep' }, '/'), nameInput,
        h('span', { class: 'muted text-sm hide-sm' }, ' in ', h('code', { class: 'branch-name' }, ref))),
      h('a', { class: 'btn btn-sm', href: cancelHref }, 'Cancel changes'),
      commitBtn),
    h('div', { class: 'box editor-box' },
      h('div', { class: 'box-header' }, tabs, h('span', { class: 'muted text-sm grow' }, 'Spaces · 2 · Tab inserts spaces (Esc, then Tab to move focus)')),
      editor, preview),
    h('p', { class: 'muted text-sm mt-2' }, icon('dot', { size: 8 }), ' Tip: type a path such as ', h('code', null, 'docs/guide.md'), ' in the name box to create folders.'));
}
