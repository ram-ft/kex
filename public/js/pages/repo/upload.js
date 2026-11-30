import { h } from '../../core/dom.js';
import { api, ApiError } from '../../core/api.js';
import { toast } from '../../components/toast.js';
import { fileUploader } from '../../components/dropzone.js';
import { loadRepoPage, repoPage, repoTitle, canWrite, apiBase, treeUrl, commitDialog, pathCrumbs } from '../../components/repo.js';

// Upload files into a directory as one commit (drag & drop or file picker),
// with per-file progress taken from the real request.
export default async function uploadPage(ctx) {
  const repo = await loadRepoPage(ctx, 'code');
  if (!canWrite(repo)) throw new ApiError(403, 'You need write access to upload files to this repository.');
  let ref = repo.default_branch;
  let dir = '';
  let parentSha = null;
  if (!repo.is_empty) {
    const at = await api.get(`${apiBase(repo)}/contents?spec=${encodeURIComponent(ctx.params.rest || repo.default_branch)}`);
    if (at.kind !== 'tree' || at.ref_type !== 'branch') throw new ApiError(422, 'Choose a folder on a branch to upload into.');
    ref = at.ref;
    dir = at.path;
    parentSha = at.sha;
  }
  ctx.title = `Upload files · ${repo.full_name}`;

  const commitBtn = h('button', { class: 'btn btn-primary', type: 'button', disabled: true }, 'Commit changes…');
  const uploader = fileUploader({
    onChange: () => { if (uploader) commitBtn.disabled = !uploader.size || uploader.busy || uploader.tooLarge; },
  });
  ctx.onCleanup(() => uploader.destroy());

  commitBtn.addEventListener('click', () => {
    commitDialog({
      repo, branch: ref,
      defaultMessage: uploader.size === 1 ? 'Add file via upload' : 'Add files via upload',
      submit: async ({ message, new_branch }) => {
        const n = uploader.size;
        const r = await uploader.commit(`${apiBase(repo)}/upload`, { branch: ref, new_branch, dir, message, parent_sha: parentSha });
        toast(`${n} file${n === 1 ? '' : 's'} committed`);
        ctx.navigate(treeUrl(repo, r.branch, dir));
      },
    });
  });

  return repoPage(repo, repoTitle(repo),
    h('div', { class: 'repo-toolbar' }, repo.is_empty ? h('strong', null, repo.name) : pathCrumbs(repo, ref, dir, { linkLast: true }), h('span', { class: 'muted' }, '/')),
    uploader.el,
    h('div', { class: 'flex items-center gap-3 mt-3' }, commitBtn, h('a', { class: 'btn', href: treeUrl(repo, ref, dir) }, 'Cancel')));
}
