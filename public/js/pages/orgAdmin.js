import { h } from '../core/dom.js';
import { api, path, ApiError } from '../core/api.js';
import { icon } from '../components/icons.js';
import { avatar, avatarUploader } from '../components/avatar.js';
import { emptyState, withBusy } from '../components/ui.js';
import { confirmDialog } from '../components/modal.js';
import { field, showErrors } from '../components/form.js';
import { toast } from '../components/toast.js';

// /organizations/new, /organizations/:org/settings and /orgs/:org/teams/:team
export default async function orgAdminPage(ctx) {
  if (ctx.path === '/organizations/new') return newOrg(ctx);
  if (ctx.params.team) return teamPage(ctx);
  return settings(ctx);
}

function newOrg(ctx) {
  ctx.title = 'New organization';
  ctx.breadcrumbs = [{ label: 'New organization' }];
  const login = field({ name: 'login', label: 'Organization name', maxlength: 39, hint: 'This will be the organization’s address, e.g. /acme. Letters, numbers and single hyphens.' });
  const display = field({ name: 'display_name', label: 'Display name (optional)', maxlength: 255 });
  const email = field({ name: 'email', label: 'Contact email (optional)', type: 'email' });
  const banner = h('div', { class: 'mb-3' });
  const save = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Create organization');
  queueMicrotask(() => login.input.focus());
  return h('div', { class: 'container container-md page', id: 'main' },
    h('div', { class: 'page-head', style: { display: 'block' } }, h('h1', null, 'Set up your organization'),
      h('p', { class: 'muted mt-2' }, 'Organizations share repositories, members and teams. You will be its first owner.')),
    h('form', {
      novalidate: true,
      onSubmit: (e) => {
        e.preventDefault();
        withBusy(save, async () => {
          try {
            const r = await api.post('/api/orgs', { login: login.input.value.trim(), display_name: display.input.value, email: email.input.value.trim() || undefined });
            toast(`Created ${r.login}`);
            ctx.navigate(`/${r.login}`);
          } catch (err) { showErrors(err, { login, display_name: display, email }, banner); }
        });
      },
    }, banner, login.group, display.group, email.group, save));
}

async function settings(ctx) {
  const org = await api.get(path`/api/orgs/${ctx.params.org}`);
  if (org.viewer.role !== 'owner') throw new ApiError(404, 'Page not found');
  ctx.title = `Settings · ${org.login}`;
  ctx.breadcrumbs = [{ label: org.login, href: `/${org.login}` }, { label: 'Settings' }];
  const f = {
    display_name: field({ name: 'display_name', label: 'Display name', value: org.display_name, maxlength: 255 }),
    email: field({ name: 'email', label: 'Public email', value: org.email, type: 'email' }),
    description: field({ name: 'description', label: 'Description', value: org.description, maxlength: 160 }),
    website: field({ name: 'website', label: 'URL', value: org.website, type: 'url', placeholder: 'https://' }),
    location: field({ name: 'location', label: 'Location', value: org.location, maxlength: 255 }),
  };
  const perm = h('select', { class: 'form-control', id: 'org-default-perm' },
    [['none', 'No permission — members only see repositories they are given'], ['read', 'Read'], ['write', 'Write'], ['admin', 'Admin']]
      .map(([v, l]) => h('option', { value: v, selected: v === org.default_repo_permission }, l)));
  const canCreate = h('input', { type: 'checkbox', checked: org.members_can_create_repos });
  const banner = h('div', { class: 'mb-3' });
  const save = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Update organization');
  const form = h('form', {
    class: 'settings-form', novalidate: true,
    onSubmit: (e) => {
      e.preventDefault();
      withBusy(save, async () => {
        try {
          await api.patch(path`/api/orgs/${org.login}`, {
            display_name: f.display_name.input.value, email: f.email.input.value.trim(), description: f.description.input.value,
            website: f.website.input.value, location: f.location.input.value,
            default_repo_permission: perm.value, members_can_create_repos: canCreate.checked,
          });
          toast('Organization updated');
        } catch (err) { showErrors(err, f, banner); }
      });
    },
  }, banner, f.display_name.group, f.email.group, f.description.group, f.website.group, f.location.group,
  h('h3', { class: 'settings-subhead' }, 'Member privileges'),
  h('div', { class: 'form-group' }, h('label', { for: 'org-default-perm' }, 'Base permission on repositories'), perm,
    h('div', { class: 'form-note' }, 'Applies to every member on every repository of the organization. Teams and collaborators can add more.')),
  h('label', { class: 'checkbox mb-4' }, canCreate, h('span', null, 'Members can create repositories')),
  save);

  const del = h('button', { class: 'btn btn-danger btn-sm', type: 'button' }, 'Delete this organization');
  del.addEventListener('click', async () => {
    if (!(await confirmDialog({ title: `Delete ${org.login}?`, message: 'The organization, its teams and memberships are deleted. Repositories must be deleted first.', confirmLabel: 'Delete organization', requireText: org.login }))) return;
    try {
      await api.del(path`/api/orgs/${org.login}`, { confirm: org.login });
      toast(`Deleted ${org.login}`);
      ctx.navigate('/');
    } catch (err) { toast(err.message, { type: 'error' }); }
  });

  return h('div', { class: 'container page', id: 'main' },
    h('div', { class: 'settings-identity' }, avatar(org.login, { size: 48 }),
      h('div', null, h('div', { class: 'settings-identity-name' }, org.display_name || org.login), h('div', { class: 'muted text-small' }, 'Organization account')),
      h('a', { class: 'btn btn-sm ml-auto', href: `/${org.login}` }, 'Go to organization profile')),
    h('div', { class: 'settings-head' }, h('h2', null, 'General')),
    h('div', { class: 'profile-settings-grid' }, form,
      h('aside', null, h('span', { class: 'form-label' }, 'Organization picture'),
        avatarUploader({ name: org.login, uploadUrl: `/api/orgs/${encodeURIComponent(org.login)}/avatar` }))),
    h('h3', { class: 'settings-subhead', style: { color: 'var(--danger-fg)' } }, 'Danger Zone'),
    h('div', { class: 'box box-danger' }, h('div', { class: 'box-row danger-row' },
      h('div', { class: 'grow' }, h('strong', null, 'Delete this organization'), h('p', { class: 'muted text-small' }, 'Once deleted, the name becomes available again. This cannot be undone.')), del)));
}

async function teamPage(ctx) {
  const { org, team: slug } = ctx.params;
  const team = await api.get(path`/api/orgs/${org}/teams/${slug}`);
  ctx.title = `${team.name} · ${org}`;
  ctx.breadcrumbs = [{ label: org, href: `/${org}` }, { label: 'Teams', href: `/${org}?tab=teams` }, { label: team.name }];
  const manage = team.viewer.can_manage;
  const owner = team.viewer.org_role === 'owner';
  const call = (fn, msg) => async () => {
    try { await fn(); if (msg) toast(msg); ctx.refresh(); } catch (err) { toast(err.message, { type: 'error' }); }
  };

  const memberInput = h('input', { class: 'form-control', placeholder: 'Organization member', 'aria-label': 'Member to add' });
  const repoInput = h('input', { class: 'form-control', placeholder: 'Repository name', 'aria-label': 'Repository to add' });
  const repoPerm = h('select', { class: 'form-control', 'aria-label': 'Permission', style: { width: 'auto' } },
    ['read', 'triage', 'write', 'maintain', 'admin'].map((p) => h('option', { value: p, selected: p === 'write' }, p[0].toUpperCase() + p.slice(1))));

  return h('div', { class: 'container page', id: 'main' },
    h('div', { class: 'org-header' }, h('span', { class: 'avatar-sq', style: { width: '64px', height: '64px' } }, icon('people', { size: 32 })),
      h('div', { class: 'grow' }, h('h1', { class: 'org-name' }, team.name, team.privacy === 'secret' && h('span', { class: 'label', style: { marginLeft: '8px' } }, 'Secret')),
        team.description && h('p', { class: 'muted' }, team.description)),
      owner && h('button', {
        class: 'btn btn-danger btn-sm', type: 'button',
        onClick: async () => {
          if (!(await confirmDialog({ title: `Delete team ${team.name}?`, message: 'Members keep their organization membership but lose the access this team granted.', confirmLabel: 'Delete team' }))) return;
          try { await api.del(path`/api/orgs/${org}/teams/${slug}`); ctx.navigate(`/${org}?tab=teams`); } catch (err) { toast(err.message, { type: 'error' }); }
        },
      }, 'Delete team')),
    h('div', { class: 'team-grid' },
      h('section', null,
        h('h2', { class: 'profile-section-title' }, `Members (${team.members.length})`),
        manage && h('form', { class: 'flex gap-2 mb-3', onSubmit: (e) => { e.preventDefault(); call(() => api.put(path`/api/orgs/${org}/teams/${slug}/members/${memberInput.value.trim()}`, { role: 'member' }), 'Member added')(); } },
          memberInput, h('button', { class: 'btn', type: 'submit' }, 'Add')),
        h('div', { class: 'box' }, team.members.length ? team.members.map((m) => h('div', { class: 'box-row' },
          avatar(m.username, { size: 24 }), h('a', { class: 'bold grow', href: `/${m.username}` }, m.username),
          h('span', { class: 'label' }, m.role === 'maintainer' ? 'Maintainer' : 'Member'),
          manage && h('button', { class: 'btn btn-sm btn-invisible', type: 'button', style: { color: 'var(--danger-fg)' }, onClick: call(() => api.del(path`/api/orgs/${org}/teams/${slug}/members/${m.username}`), 'Removed') }, 'Remove')))
          : emptyState({ compact: true, title: 'No members' }))),
      h('section', null,
        h('h2', { class: 'profile-section-title' }, `Repositories (${team.repos.length})`),
        owner && h('form', { class: 'flex gap-2 mb-3', onSubmit: (e) => { e.preventDefault(); call(() => api.put(path`/api/orgs/${org}/teams/${slug}/repos/${repoInput.value.trim()}`, { permission: repoPerm.value }), 'Access granted')(); } },
          repoInput, repoPerm, h('button', { class: 'btn', type: 'submit' }, 'Add')),
        h('div', { class: 'box' }, team.repos.length ? team.repos.map((r) => h('div', { class: 'box-row' },
          icon('repo'), h('a', { class: 'bold grow', href: `/${org}/${r.name}` }, r.name), h('span', { class: 'label' }, r.permission),
          owner && h('button', { class: 'btn btn-sm btn-invisible', type: 'button', style: { color: 'var(--danger-fg)' }, onClick: call(() => api.del(path`/api/orgs/${org}/teams/${slug}/repos/${r.name}`), 'Access removed') }, 'Remove')))
          : emptyState({ compact: true, title: 'No repositories', message: owner ? 'Grant this team access to an organization repository.' : undefined })))));
}
