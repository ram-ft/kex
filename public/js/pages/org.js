import { h } from '../core/dom.js';
import { api, path } from '../core/api.js';
import { icon } from '../components/icons.js';
import { avatar } from '../components/avatar.js';
import { emptyState, underlineNav, withBusy } from '../components/ui.js';
import { repoListItem } from '../components/lists.js';
import { confirmDialog, openModal } from '../components/modal.js';
import { field, showErrors } from '../components/form.js';
import { toast } from '../components/toast.js';

// Organization profile: /<org>?tab=repositories|people|teams
export default async function orgPage(ctx, login) {
  const org = await api.get(path`/api/orgs/${login}`);
  const role = org.viewer.role;
  const tab = ['repositories', 'packages', 'people', 'teams'].includes(ctx.query.get('tab')) ? ctx.query.get('tab') : 'overview';
  ctx.title = org.display_name ? `${org.display_name} (${org.login})` : org.login;
  ctx.breadcrumbs = [{ label: org.login, href: `/${org.login}` }];
  const base = `/${encodeURIComponent(org.login)}`;
  const tabs = [
    { label: 'Overview', icon: 'home', href: base, current: tab === 'overview' },
    { label: 'Repositories', icon: 'repo', href: `${base}?tab=repositories`, count: org.repos_count, current: tab === 'repositories' },
    { label: 'Packages', icon: 'download', href: `${base}?tab=packages`, current: tab === 'packages' },
  ];
  if (role) {
    tabs.push({ label: 'People', icon: 'people', href: `${base}?tab=people`, count: org.members_count, current: tab === 'people' });
    tabs.push({ label: 'Teams', icon: 'people', href: `${base}?tab=teams`, count: org.teams_count, current: tab === 'teams' });
  }
  if (role === 'owner') tabs.push({ label: 'Settings', icon: 'sliders', href: `/organizations/${encodeURIComponent(org.login)}/settings` });
  ctx.localNav = underlineNav(tabs, { label: 'Organization' });

  const header = h('div', { class: 'org-header' },
    avatar(org.login, { size: 96, className: 'org-avatar' }),
    h('div', { class: 'grow' },
      h('h1', { class: 'org-name' }, org.display_name || org.login),
      org.description && h('p', { class: 'muted' }, org.description),
      h('ul', { class: 'org-meta muted text-small' },
        org.location && h('li', null, icon('location', { size: 14 }), ` ${org.location}`),
        org.website && h('li', null, icon('link', { size: 14 }), ' ', h('a', { class: 'link-muted', href: org.website, rel: 'nofollow noopener', target: '_blank' }, org.website.replace(/^https?:\/\//, ''))),
        org.email && h('li', null, icon('mail', { size: 14 }), ` ${org.email}`),
        h('li', null, icon('people', { size: 14 }), ` ${org.members_count} member${org.members_count === 1 ? '' : 's'}`))),
    role && h('a', { class: 'btn btn-primary btn-sm', href: `/new?owner=${encodeURIComponent(org.login)}` }, icon('repo', { size: 14 }), 'New repository'));

  let body;
  if (tab === 'packages') body = (await import('./packages.js')).packageList(org.login, await api.get(path`/api/packages/${org.login}`));
  else if (tab === 'people') body = await peopleTab(ctx, org);
  else if (tab === 'teams') body = await teamsTab(ctx, org);
  else body = await reposTab(ctx, org, tab === 'overview');
  return h('div', { class: 'container page', id: 'main' }, header, body);
}

async function reposTab(ctx, org, overview) {
  const repos = await api.get(path`/api/orgs/${org.login}/repos` + (overview ? '' : `?sort=${ctx.query.get('sort') || 'updated'}`));
  const list = repos.length
    ? h('ul', null, repos.slice(0, overview ? 10 : 100).map(repoListItem))
    : h('div', { class: 'box' }, emptyState({ icon: 'repo', title: 'This organization has no public repositories yet' }));
  if (!overview) return list;
  return h('div', { class: 'org-overview' },
    h('section', { class: 'grow' }, h('h2', { class: 'profile-section-title' }, 'Repositories'), list,
      repos.length > 10 && h('a', { class: 'btn btn-sm mt-3', href: `/${org.login}?tab=repositories` }, 'View all repositories')),
    h('aside', { class: 'org-aside' },
      h('div', { class: 'box box-body' }, h('h3', { class: 'text-small bold mb-2' }, 'People'),
        h('p', { class: 'muted text-small' }, `${org.members_count} member${org.members_count === 1 ? '' : 's'}`),
        org.viewer.role && h('a', { class: 'text-small', href: `/${org.login}?tab=people` }, 'View all people'))));
}

async function peopleTab(ctx, org) {
  const members = await api.get(path`/api/orgs/${org.login}/members`);
  const owner = org.viewer.role === 'owner';
  const me = ctx.user?.username;
  const addForm = owner && (() => {
    const username = h('input', { class: 'form-control', placeholder: 'Username', 'aria-label': 'Username to add', autocomplete: 'off' });
    const role = h('select', { class: 'form-control', 'aria-label': 'Role', style: { width: 'auto' } }, h('option', { value: 'member' }, 'Member'), h('option', { value: 'owner' }, 'Owner'));
    const add = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Add member');
    return h('form', {
      class: 'flex gap-2 mb-3',
      onSubmit: (e) => {
        e.preventDefault();
        if (!username.value.trim()) return username.focus();
        withBusy(add, async () => {
          try {
            await api.put(path`/api/orgs/${org.login}/members/${username.value.trim()}`, { role: role.value });
            toast(`${username.value.trim()} added`);
            ctx.refresh();
          } catch (err) { toast(err.message, { type: 'error' }); }
        });
      },
    }, username, role, add);
  })();
  return h('div', null, addForm,
    h('div', { class: 'box' }, h('div', { class: 'box-header' }, h('span', { class: 'box-title' }, `${members.length} member${members.length === 1 ? '' : 's'}`)),
      members.map((m) => {
        const roleSel = owner && h('select', { class: 'form-control form-control-sm', 'aria-label': `Role for ${m.username}`, style: { width: 'auto' } },
          ['member', 'owner'].map((r) => h('option', { value: r, selected: r === m.role }, r[0].toUpperCase() + r.slice(1))));
        roleSel?.addEventListener('change', async () => {
          try { await api.put(path`/api/orgs/${org.login}/members/${m.username}`, { role: roleSel.value }); toast('Role updated'); } catch (err) { toast(err.message, { type: 'error' }); ctx.refresh(); }
        });
        const removable = owner || m.username === me;
        return h('div', { class: 'box-row' },
          avatar(m.username, { size: 32 }),
          h('div', { class: 'grow' }, h('a', { class: 'bold', href: `/${m.username}` }, m.username), m.display_name && h('span', { class: 'muted' }, ` ${m.display_name}`)),
          roleSel || h('span', { class: 'label' }, m.role === 'owner' ? 'Owner' : 'Member'),
          removable && h('button', {
            class: 'btn btn-sm btn-danger', type: 'button',
            onClick: async () => {
              const leaving = m.username === me;
              if (!(await confirmDialog({ title: leaving ? `Leave ${org.login}?` : `Remove ${m.username}?`, message: leaving ? 'You will lose access to the organization’s private repositories.' : `${m.username} will lose access to ${org.login}’s private repositories and teams.`, confirmLabel: leaving ? 'Leave' : 'Remove' }))) return;
              try {
                await api.del(path`/api/orgs/${org.login}/members/${m.username}`);
                toast(leaving ? `You left ${org.login}` : `Removed ${m.username}`);
                if (leaving) ctx.navigate(`/${org.login}`); else ctx.refresh();
              } catch (err) { toast(err.message, { type: 'error' }); }
            },
          }, m.username === me ? 'Leave' : 'Remove'));
      })));
}

async function teamsTab(ctx, org) {
  const teams = await api.get(path`/api/orgs/${org.login}/teams`);
  const owner = org.viewer.role === 'owner';
  const create = owner && h('button', {
    class: 'btn btn-primary btn-sm', type: 'button',
    onClick: () => {
      const name = field({ name: 'name', label: 'Team name', maxlength: 100 });
      const desc = field({ name: 'description', label: 'Description', maxlength: 300 });
      const privacy = h('select', { class: 'form-control', id: 'team-privacy' }, h('option', { value: 'visible' }, 'Visible — every member can see this team'), h('option', { value: 'secret' }, 'Secret — only owners and team members'));
      const banner = h('div');
      const save = h('button', { class: 'btn btn-primary', type: 'button' }, 'Create team');
      const m = openModal({
        title: 'Create a team',
        body: h('div', null, banner, name.group, desc.group, h('div', { class: 'form-group' }, h('label', { for: 'team-privacy' }, 'Visibility'), privacy)),
        footer: [h('button', { class: 'btn', type: 'button', onClick: () => m.close() }, 'Cancel'), save],
      });
      name.input.focus();
      save.addEventListener('click', () => withBusy(save, async () => {
        try {
          const t = await api.post(path`/api/orgs/${org.login}/teams`, { name: name.input.value, description: desc.input.value, privacy: privacy.value });
          m.close();
          ctx.navigate(`/orgs/${org.login}/teams/${t.slug}`);
        } catch (err) { showErrors(err, { name, description: desc }, banner); }
      }));
    },
  }, 'New team');
  return h('div', null,
    h('div', { class: 'flex mb-3', style: { justifyContent: 'flex-end' } }, create),
    teams.length
      ? h('div', { class: 'box' }, teams.map((t) => h('div', { class: 'box-row' },
        icon('people'),
        h('div', { class: 'grow' },
          h('a', { class: 'bold', href: `/orgs/${org.login}/teams/${t.slug}` }, t.name),
          t.privacy === 'secret' && h('span', { class: 'label', style: { marginLeft: '8px' } }, 'Secret'),
          t.description && h('p', { class: 'muted text-small' }, t.description)),
        h('span', { class: 'muted text-sm' }, `${t.members_count} member${t.members_count === 1 ? '' : 's'} · ${t.repos_count} repositor${t.repos_count === 1 ? 'y' : 'ies'}`))))
      : h('div', { class: 'box' }, emptyState({ icon: 'people', title: 'No teams yet', message: 'Teams group members and grant them access to repositories.' })));
}
