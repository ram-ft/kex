import { h } from '../core/dom.js';
import { api, path, ApiError } from '../core/api.js';
import { icon } from '../components/icons.js';
import { emptyState } from '../components/ui.js';
import { confirmDialog } from '../components/modal.js';
import { toast } from '../components/toast.js';
import { relativeTime, compactNumber } from '../core/format.js';
import { copyButton } from '../components/repo.js';
import { humanSize } from './repo/common.js';

// Package list (embedded in profiles) and the package page: /packages/:owner/:name
export function packageList(owner, packages) {
  if (!packages.length) {
    return h('div', { class: 'box' }, emptyState({ icon: 'download', title: `${owner} hasn’t published any packages`, message: 'Publish files with an access token that has the "packages" scope (see Settings → Developer settings and docs/API.md).' }));
  }
  return h('div', { class: 'box' }, packages.map((p) => h('div', { class: 'box-row' },
    icon('download', { className: 'muted' }),
    h('div', { class: 'grow' },
      h('a', { class: 'bold', href: `/packages/${encodeURIComponent(owner)}/${encodeURIComponent(p.name)}`, style: { fontSize: '16px' } }, p.name),
      p.visibility === 'private' && h('span', { class: 'label', style: { marginLeft: '8px' } }, 'Private'),
      p.description && h('p', { class: 'muted text-small' }, p.description),
      h('div', { class: 'muted text-sm' }, p.latest_version ? `Latest ${p.latest_version} · ` : '', `updated ${relativeTime(p.updated_at)}`, p.repo ? ` · ${owner}/${p.repo}` : '')),
    h('span', { class: 'muted text-sm' }, icon('download', { size: 12 }), ` ${compactNumber(p.downloads)}`))));
}

export default async function packagePage(ctx) {
  const { owner, name } = ctx.params;
  const pkg = await api.get(path`/api/packages/${owner}/${name}`).catch((err) => {
    if (err instanceof ApiError && err.status === 404) throw new ApiError(404, `Package ${owner}/${name} doesn’t exist, or it’s private.`);
    throw err;
  });
  ctx.title = `${pkg.name} · ${owner}`;
  ctx.breadcrumbs = [{ label: owner, href: `/${owner}` }, { label: 'Packages', href: `/${owner}?tab=packages` }, { label: pkg.name }];
  const latest = pkg.versions[0];
  const origin = location.origin;
  const install = latest && latest.files[0] && `curl -fLO ${origin}/api/packages/${owner}/${pkg.name}/${latest.version}/${latest.files[0].filename}`;
  return h('div', { class: 'container page', id: 'main' },
    h('div', { class: 'org-header' }, h('span', { class: 'avatar-sq', style: { width: '56px', height: '56px' } }, icon('download', { size: 28 })),
      h('div', { class: 'grow' }, h('h1', { class: 'org-name' }, pkg.name, pkg.visibility === 'private' && h('span', { class: 'label', style: { marginLeft: '8px' } }, 'Private')),
        pkg.description && h('p', { class: 'muted' }, pkg.description),
        h('p', { class: 'muted text-small' }, 'Published by ', h('a', { href: `/${owner}` }, owner), pkg.repo && [' · source ', h('a', { href: `/${owner}/${pkg.repo}` }, `${owner}/${pkg.repo}`)]))),
    install && h('section', { class: 'box box-body mb-4' }, h('div', { class: 'bold mb-2' }, `Download ${latest.version}`),
      h('div', { class: 'setup-cmd' }, h('pre', null, install), copyButton(install, 'Copy command'))),
    h('h2', { class: 'profile-section-title' }, `${pkg.versions.length} version${pkg.versions.length === 1 ? '' : 's'}`),
    pkg.versions.map((v) => h('section', { class: 'box mb-3' },
      h('div', { class: 'box-header' }, h('span', { class: 'box-title grow' }, v.version, v === latest && h('span', { class: 'label label-success', style: { marginLeft: '8px' } }, 'Latest')),
        h('span', { class: 'muted text-sm' }, `${v.publisher || 'ghost'} · ${relativeTime(v.created_at)}`),
        pkg.can_manage && h('button', {
          class: 'btn btn-sm btn-danger', type: 'button',
          onClick: async () => {
            if (!(await confirmDialog({ title: `Delete ${pkg.name}@${v.version}?`, message: 'Its files are deleted permanently. Anything that downloads this version will break.', confirmLabel: 'Delete version', requireText: v.version }))) return;
            try { await api.del(path`/api/packages/${owner}/${pkg.name}/versions/${v.version}`); toast('Version deleted'); ctx.refresh(); } catch (err) { toast(err.message, { type: 'error' }); }
          },
        }, 'Delete')),
      v.files.map((f) => h('div', { class: 'box-row' }, icon('file', { className: 'muted' }),
        h('a', { class: 'grow truncate bold', href: `/api/packages/${encodeURIComponent(owner)}/${encodeURIComponent(pkg.name)}/${encodeURIComponent(v.version)}/${encodeURIComponent(f.filename)}`, 'data-external': '', download: f.filename }, f.filename),
        h('span', { class: 'muted text-sm hide-sm mono', title: 'SHA-256' }, f.sha256.slice(0, 12)),
        h('span', { class: 'muted text-sm' }, humanSize(f.size_bytes)),
        h('span', { class: 'muted text-sm' }, `${f.download_count} ↓`))))));
}
