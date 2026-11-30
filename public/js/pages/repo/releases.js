import { h, replace } from '../../core/dom.js';
import { api, ApiError } from '../../core/api.js';
import { icon } from '../../components/icons.js';
import { emptyState, withBusy } from '../../components/ui.js';
import { confirmDialog } from '../../components/modal.js';
import { toast } from '../../components/toast.js';
import { field, showErrors } from '../../components/form.js';
import { markdownEditor } from '../../components/collab.js';
import { renderMarkdown } from '../../core/markdown.js';
import { formatDate } from '../../core/format.js';
import { loadRepoPage, repoPage, repoTitle, apiBase, repoBase, canWrite, treeUrl, commitUrl, archiveUrl } from '../../components/repo.js';
import { humanSize } from './common.js';
import { simpleDrop } from '../../components/simpleDrop.js';

// /releases, /releases/tag/<tag>, /releases/new, /releases/edit/<id>
export default async function releasesPage(ctx) {
  const repo = await loadRepoPage(ctx, 'code');
  if (ctx.path.endsWith('/releases/new')) return editor(ctx, repo, null);
  if (ctx.params.id) {
    const list = await api.get(`${apiBase(repo)}/releases`);
    const rel = list.items.find((r) => String(r.id) === ctx.params.id);
    if (!rel) throw new ApiError(404, 'Release not found');
    return editor(ctx, repo, rel);
  }
  if (ctx.params.rest) {
    const rel = await api.get(`${apiBase(repo)}/releases/tags/${encodeURIComponent(ctx.params.rest)}`);
    ctx.title = `Release ${rel.name} · ${repo.full_name}`;
    return repoPage(repo, repoTitle(repo),
      h('nav', { class: 'mb-3 text-small' }, h('a', { href: `${repoBase(repo)}/releases` }, 'Releases'), h('span', { class: 'muted' }, ' / '), rel.tag_name),
      releaseCard(ctx, repo, rel, { latest: false, full: true }));
  }
  ctx.title = `Releases · ${repo.full_name}`;
  const list = await api.get(`${apiBase(repo)}/releases`);
  return repoPage(repo, repoTitle(repo),
    h('div', { class: 'repo-toolbar' },
      h('h1', { class: 'grow', style: { fontSize: '24px', fontWeight: 400 } }, 'Releases'),
      h('a', { class: 'btn btn-sm', href: `${repoBase(repo)}/tags` }, icon('tag'), 'Tags'),
      canWrite(repo) && h('a', { class: 'btn btn-sm btn-primary', href: `${repoBase(repo)}/releases/new` }, 'Draft a new release')),
    list.items.length
      ? list.items.map((r) => releaseCard(ctx, repo, r, { latest: r.id === list.latest_id }))
      : h('div', { class: 'box' }, emptyState({ icon: 'tag', title: 'There aren’t any releases here', message: 'Releases package software with notes and downloadable files.', action: canWrite(repo) && h('a', { class: 'btn btn-primary btn-sm', href: `${repoBase(repo)}/releases/new` }, 'Create a new release') })));
}

function releaseCard(ctx, repo, r, { latest, full }) {
  const badges = [
    latest && h('span', { class: 'label label-success' }, 'Latest'),
    r.is_prerelease && h('span', { class: 'label', style: { color: 'var(--attention-fg)', borderColor: 'currentColor' } }, 'Pre-release'),
    r.is_draft && h('span', { class: 'label' }, 'Draft'),
  ];
  const tagHref = `${repoBase(repo)}/releases/tag/${encodeURIComponent(r.tag_name)}`;
  return h('article', { class: 'release' },
    h('aside', { class: 'release-side muted text-small' },
      h('div', null, h('time', { datetime: r.published_at || r.created_at }, formatDate(r.published_at || r.created_at))),
      h('div', null, icon('person', { size: 12 }), ' ', r.author || 'ghost'),
      h('a', { class: 'link-muted', href: treeUrl(repo, r.tag_name) }, icon('tag', { size: 12 }), ` ${r.tag_name}`),
      r.commit && h('a', { class: 'link-muted mono', href: commitUrl(repo, r.commit.sha) }, icon('commit', { size: 12 }), ` ${r.commit.sha.slice(0, 7)}`)),
    h('div', { class: 'box release-main' },
      h('div', { class: 'box-body' },
        h('div', { class: 'flex items-center gap-2 mb-3', style: { flexWrap: 'wrap' } },
          h('h2', { class: 'release-title' }, full ? r.name : h('a', { class: 'link-plain', href: tagHref }, r.name)), badges,
          h('span', { class: 'grow' }),
          canWrite(repo) && h('a', { class: 'btn btn-sm', href: `${repoBase(repo)}/releases/edit/${r.id}` }, 'Edit'),
          canWrite(repo) && h('button', {
            class: 'btn btn-sm btn-danger', type: 'button',
            onClick: async () => {
              if (!(await confirmDialog({ title: `Delete release ${r.name}?`, message: 'The release and its uploaded files are deleted. The git tag is kept.', confirmLabel: 'Delete release' }))) return;
              try { await api.del(`${apiBase(repo)}/releases/${r.id}`); toast('Release deleted'); ctx.navigate(`${repoBase(repo)}/releases`); } catch (err) { toast(err.message, { type: 'error' }); }
            },
          }, 'Delete')),
        r.body.trim() ? renderMarkdown(r.body) : h('p', { class: 'muted fst-italic' }, 'No release notes.')),
      h('div', { class: 'release-assets' },
        h('div', { class: 'box-header' }, h('span', { class: 'box-title' }, 'Assets'), h('span', { class: 'counter' }, String(r.assets.length + 1))),
        r.assets.map((a) => h('div', { class: 'box-row' },
          icon('file', { className: 'muted' }),
          h('a', { class: 'bold grow truncate', href: `${apiBase(repo)}/releases/${r.id}/assets/${a.id}`, 'data-external': '', download: a.name }, a.name),
          h('span', { class: 'muted text-sm' }, humanSize(a.size_bytes)),
          h('span', { class: 'muted text-sm hide-sm' }, `${a.download_count} download${a.download_count === 1 ? '' : 's'}`))),
        h('div', { class: 'box-row' }, icon('download', { className: 'muted' }),
          h('a', { class: 'bold grow', href: archiveUrl(repo, r.tag_name), 'data-external': '' }, 'Source code (zip)')))));
}

function editor(ctx, repo, rel) {
  if (!canWrite(repo)) throw new ApiError(403, 'You need write access to manage releases.');
  ctx.title = `${rel ? 'Edit release' : 'New release'} · ${repo.full_name}`;
  const tag = field({ name: 'tag_name', label: 'Tag', value: rel?.tag_name || '', placeholder: 'v1.0.0', hint: rel ? 'The tag of an existing release can’t be changed.' : 'Choose an existing tag, or type a new one to create it.' });
  if (rel) tag.input.disabled = true;
  const target = field({ name: 'target', label: 'Target (for new tags)', value: repo.default_branch, hint: 'Branch or commit the new tag will point to.' });
  const title = field({ name: 'name', label: 'Release title', value: rel?.name || '' });
  const notes = markdownEditor({ value: rel?.body || '', placeholder: 'Describe this release', rows: 10, label: 'Release notes' });
  const pre = h('input', { type: 'checkbox', checked: rel?.is_prerelease });
  const banner = h('div', { class: 'mb-3' });
  const queue = [];
  const queued = h('ul', { class: 'box mt-2', hidden: true });
  const drawQueue = () => {
    queued.hidden = !queue.length;
    const bytes = queue.reduce((sum, f) => sum + f.size, 0);
    drop.setNote(queue.length ? `${queue.length} ${queue.length === 1 ? 'file' : 'files'} ready · ${humanSize(bytes)}` : ASSET_HINT);
    replace(queued, queue.map((f, i) => h('li', { class: 'box-row' }, icon('file'), h('span', { class: 'grow truncate' }, f.name), h('span', { class: 'muted text-sm' }, humanSize(f.size)),
      h('button', { class: 'btn btn-sm btn-invisible btn-icon', type: 'button', 'aria-label': `Remove ${f.name}`, onClick: () => { queue.splice(i, 1); drawQueue(); } }, icon('x')))));
  };
  // Asset picker and upload progress: the minimal drop area.
  const ASSET_HINT = 'Attach binaries · up to 100 MB each';
  const drop = simpleDrop({
    onFiles: (files) => {
      for (const f of files) {
        if (f.size > 100 * 1024 * 1024) toast(`${f.name} is larger than 100 MB`, { type: 'error' }); else queue.push(f);
      }
      drawQueue();
    },
  });
  drop.setNote(ASSET_HINT);
  ctx.onCleanup(() => drop.destroy());
  const existing = rel && rel.assets.length > 0 && h('div', { class: 'box mb-2' }, rel.assets.map((a) => h('div', { class: 'box-row' },
    icon('file'), h('span', { class: 'grow' }, a.name), h('span', { class: 'muted text-sm' }, humanSize(a.size_bytes)),
    h('button', {
      class: 'btn btn-sm btn-invisible', type: 'button', style: { color: 'var(--danger-fg)' },
      onClick: async (e) => {
        try { await api.del(`${apiBase(repo)}/releases/${rel.id}/assets/${a.id}`); e.target.closest('.box-row').remove(); } catch (err) { toast(err.message, { type: 'error' }); }
      },
    }, 'Delete'))));

  // Uploads the queued assets one after another; the pour follows the real bytes sent.
  async function uploadAll(id) {
    const totalBytes = Math.max(1, queue.reduce((sum, f) => sum + f.size, 0));
    drop.start(queue.length === 1
      ? { name: queue[0].name, size: humanSize(totalBytes) }
      : { name: `${queue.length} files`, size: humanSize(totalBytes), ext: String(queue.length) });
    let sent = 0;
    try {
      for (const f of queue) {
        try {
          await api.upload(`${apiBase(repo)}/releases/${id}/assets?name=${encodeURIComponent(f.name)}`, f, {
            contentType: f.type || 'application/octet-stream',
            onProgress: (loaded) => drop.progress(((sent + Math.min(loaded, f.size)) / totalBytes) * 0.97),
          });
        } catch (err) {
          throw new Error(`${f.name}: ${err.fields && Object.keys(err.fields).length ? Object.values(err.fields)[0] : err.message}`);
        }
        sent += f.size;
        drop.progress((sent / totalBytes) * 0.97);
      }
      await drop.finish();
    } catch (err) {
      drop.reset();
      drawQueue();
      throw err;
    }
  }

  const status = h('span', { class: 'muted text-small flex items-center gap-1' });
  const submit = (draft) => async (e) => {
    const btn = e.currentTarget;
    withBusy(btn, async () => {
      try {
        let id = rel?.id;
        if (rel) await api.patch(`${apiBase(repo)}/releases/${rel.id}`, { name: title.input.value, body: notes.value, prerelease: pre.checked, draft });
        else id = (await api.post(`${apiBase(repo)}/releases`, { tag_name: tag.input.value.trim(), target: target.input.value.trim(), name: title.input.value, body: notes.value, prerelease: pre.checked, draft })).id;
        if (queue.length) await uploadAll(id);
        toast(draft ? 'Draft saved' : 'Release published');
        ctx.navigate(`${repoBase(repo)}/releases/tag/${encodeURIComponent(rel?.tag_name || tag.input.value.trim())}`);
      } catch (err) {
        replace(status);
        if (err instanceof ApiError) showErrors(err, { tag_name: tag, target, name: title }, banner);
        else toast(err.message, { type: 'error' });
      }
    });
  };

  return repoPage(repo, repoTitle(repo),
    h('div', { class: 'page-head' }, h('h1', null, rel ? `Edit release ${rel.tag_name}` : 'Draft a new release')),
    h('div', { class: 'release-editor' },
      banner, tag.group, !rel && target.group, title.group,
      h('span', { class: 'form-label' }, 'Release notes'), notes.el,
      h('div', { class: 'mt-3' }, existing, drop.el, queued),
      h('label', { class: 'checkbox mt-3' }, pre, h('span', null, h('strong', null, 'Set as a pre-release'), h('span', { class: 'muted text-small', style: { display: 'block' } }, 'Marks the release as not production-ready.'))),
      h('div', { class: 'form-actions mt-4' },
        h('button', { class: 'btn btn-primary', type: 'button', onClick: submit(false) }, rel?.is_draft === false ? 'Update release' : 'Publish release'),
        (!rel || rel.is_draft) && h('button', { class: 'btn', type: 'button', onClick: submit(true) }, 'Save draft'),
        status)));
}

