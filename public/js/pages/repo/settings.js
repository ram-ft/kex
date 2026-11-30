import { particleButton } from '../../components/particleButton.js';
import { h, replace } from '../../core/dom.js';
import { relativeTime } from '../../core/format.js';
import { api, ApiError, path as apiPath } from '../../core/api.js';
import { icon } from '../../components/icons.js';
import { avatar } from '../../components/avatar.js';
import { field, showErrors } from '../../components/form.js';
import { emptyState, withBusy } from '../../components/ui.js';
import { confirmDialog } from '../../components/modal.js';
import { toast } from '../../components/toast.js';
import { loadRepoPage, repoPage, repoTitle, isAdmin, apiBase, repoBase } from '../../components/repo.js';

const SECTIONS = [
  { id: 'general', label: 'General', icon: 'sliders' },
  { id: 'access', label: 'Collaborators', icon: 'people' },
  { id: 'branches', label: 'Branches', icon: 'branch' },
  { id: 'hooks', label: 'Webhooks', icon: 'link' },
];

// Repository settings (admin only). Sections not built yet are not listed.
export default async function repoSettingsPage(ctx) {
  const repo = await loadRepoPage(ctx, 'settings');
  if (!isAdmin(repo)) throw new ApiError(404, 'Page not found');
  const section = SECTIONS.find((s) => s.id === (ctx.params.section || 'general'));
  if (!section) throw new ApiError(404, 'Page not found');
  ctx.title = `${section.label} · ${repo.full_name}`;
  const content = section.id === 'general' ? general(ctx, repo) : section.id === 'branches' ? await branches(ctx, repo) : section.id === 'hooks' ? await hooks(ctx, repo) : await access(ctx, repo);
  return repoPage(repo, repoTitle(repo),
    h('div', { class: 'settings-layout' },
      h('nav', { class: 'settings-nav', 'aria-label': 'Repository settings' },
        SECTIONS.map((s) => h('a', {
          class: 'settings-nav-item', href: s.id === 'general' ? `${repoBase(repo)}/settings` : `${repoBase(repo)}/settings/${s.id}`,
          'aria-current': s.id === section.id ? 'page' : undefined,
        }, icon(s.icon), s.label))),
      h('main', { class: 'settings-main', id: 'main' }, content)));
}

const head = (title, desc) => h('div', { class: 'settings-head' }, h('h2', null, title), desc && h('p', { class: 'muted' }, desc));

function general(ctx, repo) {
  const archived = repo.is_archived;
  const name = field({ name: 'name', label: 'Repository name', value: repo.name, maxlength: 100 });
  const renameBtn = h('button', { class: 'btn', type: 'submit', disabled: archived }, 'Rename');
  const renameBanner = h('div');
  const renameForm = h('form', {
    class: 'settings-form flex gap-2', style: { alignItems: 'flex-end' }, novalidate: true,
    onSubmit: (e) => {
      e.preventDefault();
      withBusy(renameBtn, async () => {
        try {
          const r = await api.patch(apiBase(repo), { name: name.input.value.trim() });
          toast('Repository renamed');
          ctx.navigate(`/${encodeURIComponent(r.owner)}/${encodeURIComponent(r.name)}/settings`, { replace: true });
        } catch (err) { showErrors(err, { name }, renameBanner); }
      });
    },
  }, h('div', { class: 'grow' }, name.group), h('div', { class: 'form-group' }, renameBtn));

  const description = field({ name: 'description', label: 'Description', value: repo.description, maxlength: 350 });
  const website = field({ name: 'website', label: 'Website', value: repo.website, type: 'url', placeholder: 'https://' });
  const topics = field({ name: 'topics', label: 'Topics', value: repo.topics.join(' '), hint: 'Separate with spaces. Lowercase letters, numbers and hyphens.' });
  const aboutBanner = h('div');
  const saveAbout = particleButton({ label: 'Save changes', type: 'submit', disabled: archived });
  const aboutForm = h('form', {
    class: 'settings-form', novalidate: true,
    onSubmit: (e) => {
      e.preventDefault();
      saveAbout.run(async () => {
        try {
          await api.patch(apiBase(repo), {
            description: description.input.value, website: website.input.value,
            topics: topics.input.value.split(/[\s,]+/).map((t) => t.trim().toLowerCase()).filter(Boolean),
          });
          toast('Repository details saved');
          return true;
        } catch (err) { showErrors(err, { description, website, topics }, aboutBanner); return false; }
      });
    },
  }, aboutBanner, description.group, website.group, topics.group, saveAbout.el);

  const branchSelect = h('select', { class: 'form-control', id: 'default-branch', disabled: archived || repo.is_empty });
  const saveBranch = particleButton({ label: 'Update', successLabel: 'Updated', pendingLabel: 'Updating', variant: 'secondary', disabled: archived || repo.is_empty });
  if (!repo.is_empty) {
    api.get(`${apiBase(repo)}/refs`).then((refs) => {
      branchSelect.replaceChildren(...refs.branches.map((b) => h('option', { value: b.name, selected: b.is_default }, b.name)));
    }).catch((err) => toast(err.message, { type: 'error' }));
  } else branchSelect.append(h('option', null, repo.default_branch));
  saveBranch.button.addEventListener('click', () => saveBranch.run(async () => {
    try {
      await api.patch(apiBase(repo), { default_branch: branchSelect.value });
      toast(`Default branch is now ${branchSelect.value}`);
      return true;
    } catch (err) { toast(err.fields?.default_branch || err.message, { type: 'error' }); return false; }
  }));

  const danger = (title, desc, label, onClick) => h('div', { class: 'box-row danger-row' },
    h('div', { class: 'grow' }, h('strong', null, title), h('p', { class: 'muted text-small' }, desc)),
    h('button', { class: 'btn btn-danger btn-sm', type: 'button', onClick }, label));

  const nextVisibility = repo.visibility === 'public' ? 'private' : 'public';
  return h('div', null,
    head('General'),
    renameBanner, renameForm,
    h('h3', { class: 'settings-subhead' }, 'About'),
    aboutForm,
    h('h3', { class: 'settings-subhead' }, 'Features'),
    featureToggles(ctx, repo),
    h('h3', { class: 'settings-subhead' }, 'Default branch'),
    h('p', { class: 'muted text-small mb-2' }, 'The default branch is the base for new files and the branch shown when people visit the repository.'),
    h('div', { class: 'settings-form flex gap-2' }, branchSelect, saveBranch.el),
    h('h3', { class: 'settings-subhead', style: { color: 'var(--danger-fg)' } }, 'Danger Zone'),
    h('div', { class: 'box box-danger' },
      !archived && danger('Change repository visibility', `This repository is currently ${repo.visibility}.`, `Make ${nextVisibility}`, async () => {
        const ok = await confirmDialog({
          title: `Make ${repo.full_name} ${nextVisibility}?`,
          message: nextVisibility === 'private'
            ? 'Only you and collaborators will be able to see it. Stars from people without access stop being visible.'
            : 'Anyone on the internet will be able to see and clone this repository, including its full history.',
          confirmLabel: `Make ${nextVisibility}`, requireText: repo.full_name,
        });
        if (!ok) return;
        try { await api.patch(apiBase(repo), { visibility: nextVisibility }); toast(`Repository is now ${nextVisibility}`); ctx.refresh(); } catch (err) { toast(err.message, { type: 'error' }); }
      }),
      danger(archived ? 'Unarchive this repository' : 'Archive this repository',
        archived ? 'Make this repository writable again.' : 'Mark this repository archived and read-only. Pushes and edits are blocked.',
        archived ? 'Unarchive repository' : 'Archive this repository', async () => {
          const ok = await confirmDialog({
            title: archived ? 'Unarchive repository?' : 'Archive repository?',
            message: archived ? 'People with write access will be able to push again.' : 'The repository becomes read-only for everyone, including you, until it is unarchived.',
            confirmLabel: archived ? 'Unarchive' : 'Archive', requireText: archived ? undefined : repo.full_name,
          });
          if (!ok) return;
          try { await api.patch(apiBase(repo), { is_archived: !archived }); toast(archived ? 'Repository unarchived' : 'Repository archived'); ctx.refresh(); } catch (err) { toast(err.message, { type: 'error' }); }
        }),
      danger('Delete this repository', 'Once you delete a repository, there is no going back. All files and history are removed from this server.', 'Delete this repository', async () => {
        const ok = await confirmDialog({
          title: `Delete ${repo.full_name}`,
          message: 'This permanently deletes the repository, its history, branches, tags and settings. This cannot be undone.',
          confirmLabel: 'I understand, delete this repository', requireText: repo.full_name,
        });
        if (!ok) return;
        try {
          await api.del(apiBase(repo), { confirm: repo.full_name });
          toast(`Deleted ${repo.full_name}`);
          ctx.navigate('/');
        } catch (err) { toast(err.message, { type: 'error' }); }
      })));
}

async function access(ctx, repo) {
  const people = await api.get(`${apiBase(repo)}/collaborators`);
  const username = h('input', { class: 'form-control', placeholder: 'Username', 'aria-label': 'Username to add', autocomplete: 'off' });
  const perm = h('select', { class: 'form-control', 'aria-label': 'Permission', style: { width: 'auto' } },
    [['read', 'Read'], ['triage', 'Triage'], ['write', 'Write'], ['maintain', 'Maintain'], ['admin', 'Admin']].map(([v, l]) => h('option', { value: v, selected: v === 'write' }, l)));
  const add = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Add people');
  const form = h('form', {
    class: 'flex gap-2 mb-4', novalidate: true,
    onSubmit: (e) => {
      e.preventDefault();
      const u = username.value.trim();
      if (!u) return username.focus();
      withBusy(add, async () => {
        try {
          await api.put(apiPath`/api/repos/${repo.owner}/${repo.name}/collaborators/${u}`, { permission: perm.value });
          toast(`${u} now has ${perm.value} access`);
          ctx.refresh();
        } catch (err) { toast(err.message, { type: 'error' }); }
      });
    },
  }, username, perm, add);

  const changePerm = async (p, value) => {
    try {
      await api.put(apiPath`/api/repos/${repo.owner}/${repo.name}/collaborators/${p.username}`, { permission: value });
      toast(`Updated ${p.username}`);
    } catch (err) { toast(err.message, { type: 'error' }); }
  };

  return h('div', null,
    head('Collaborators', 'People with direct access to this repository. Write lets people push; Admin also lets them change settings.'),
    form,
    people.length
      ? h('div', { class: 'box' }, people.map((p) => {
        const sel = h('select', { class: 'form-control form-control-sm', 'aria-label': `Permission for ${p.username}`, style: { width: 'auto' } },
          ['read', 'triage', 'write', 'maintain', 'admin'].map((v) => h('option', { value: v, selected: v === p.permission }, v[0].toUpperCase() + v.slice(1))));
        sel.addEventListener('change', () => changePerm(p, sel.value));
        return h('div', { class: 'box-row' },
          avatar(p.username, { size: 32 }),
          h('div', { class: 'grow' }, h('a', { class: 'bold', href: `/${p.username}` }, p.username), p.display_name && h('span', { class: 'muted' }, ` ${p.display_name}`)),
          sel,
          h('button', {
            class: 'btn btn-sm btn-danger', type: 'button',
            onClick: async () => {
              if (!(await confirmDialog({ title: `Remove ${p.username}?`, message: `${p.username} will lose access to ${repo.full_name}.`, confirmLabel: 'Remove' }))) return;
              try {
                await api.del(apiPath`/api/repos/${repo.owner}/${repo.name}/collaborators/${p.username}`);
                toast(`Removed ${p.username}`);
                ctx.refresh();
              } catch (err) { toast(err.message, { type: 'error' }); }
            },
          }, 'Remove'));
      }))
      : h('div', { class: 'box' }, emptyState({ icon: 'people', title: 'You haven’t invited any collaborators yet' })));
}

// Branch protection rules.
async function branches(ctx, repo) {
  const rules = await api.get(`${apiBase(repo)}/branch-protections`);
  const box = h('div');

  function ruleForm(rule) {
    const pattern = field({ name: 'pattern', label: 'Branch name pattern', value: rule?.pattern || repo.default_branch, hint: 'Use * to match within a path segment (release/*) and ** to match across segments.' });
    const check = (key, label, desc, def) => {
      const input = h('input', { type: 'checkbox', checked: rule ? rule[key] : def });
      return { input, node: h('label', { class: 'checkbox mb-3' }, input, h('span', null, h('strong', null, label), h('span', { class: 'muted text-small', style: { display: 'block' } }, desc))) };
    };
    const force = check('block_force_push', 'Block force pushes', 'Pushes that rewrite history are rejected.', true);
    const deletion = check('block_deletion', 'Block deletions', 'Matching branches cannot be deleted.', true);
    const banner = h('div');
    const save = h('button', { class: 'btn btn-primary', type: 'submit' }, rule ? 'Save changes' : 'Create rule');
    return h('form', {
      class: 'box box-body mb-4', novalidate: true,
      onSubmit: (e) => {
        e.preventDefault();
        withBusy(save, async () => {
          const body = { pattern: pattern.input.value.trim(), block_force_push: force.input.checked, block_deletion: deletion.input.checked };
          try {
            if (rule) await api.put(`${apiBase(repo)}/branch-protections/${rule.id}`, body);
            else await api.post(`${apiBase(repo)}/branch-protections`, body);
            toast('Branch protection saved');
            ctx.refresh();
          } catch (err) { showErrors(err, { pattern }, banner); }
        });
      },
    }, banner, pattern.group, force.node, deletion.node,
    h('div', { class: 'form-actions' }, save, h('button', { class: 'btn', type: 'button', onClick: () => ctx.refresh() }, 'Cancel')));
  }

  return h('div', null,
    head('Branch protection rules', 'Protect important branches from force pushes and deletion. Rules apply to everyone, including admins.'),
    box,
    h('div', { class: 'flex mb-3' }, h('button', { class: 'btn btn-sm', type: 'button', onClick: () => box.replaceChildren(ruleForm(null)) }, 'Add rule')),
    rules.length
      ? h('div', { class: 'box' }, rules.map((r) => h('div', { class: 'box-row' },
        icon('shield'),
        h('div', { class: 'grow' },
          h('code', { class: 'branch-name' }, r.pattern),
          h('div', { class: 'muted text-sm mt-1' }, [
            r.block_force_push && 'no force pushes',
            r.block_deletion && 'no deletion',
          ].filter(Boolean).join(' · '))),
        h('button', { class: 'btn btn-sm', type: 'button', onClick: () => box.replaceChildren(ruleForm(r)) }, 'Edit'),
        h('button', {
          class: 'btn btn-sm btn-danger', type: 'button',
          onClick: async () => {
            if (!(await confirmDialog({ title: `Delete rule for ${r.pattern}?`, message: 'Matching branches will no longer be protected.', confirmLabel: 'Delete rule' }))) return;
            try { await api.del(`${apiBase(repo)}/branch-protections/${r.id}`); toast('Rule deleted'); ctx.refresh(); } catch (err) { toast(err.message, { type: 'error' }); }
          },
        }, 'Delete'))))
      : h('div', { class: 'box' }, emptyState({ icon: 'shield', title: 'No branch protection rules', message: 'Add a rule to protect your default branch.' })));
}

function featureToggles(ctx, repo) {
  const row = (key, label, desc) => {
    const input = h('input', { type: 'checkbox', checked: repo[key], disabled: repo.is_archived });
    input.addEventListener('change', async () => {
      try {
        await api.patch(apiBase(repo), { [key]: input.checked });
        toast(`${label} ${input.checked ? 'enabled' : 'disabled'}`);
        ctx.refresh();
      } catch (err) { input.checked = !input.checked; toast(err.message, { type: 'error' }); }
    });
    return h('label', { class: 'checkbox mb-3' }, input, h('span', null, h('strong', null, label), h('span', { class: 'muted text-small', style: { display: 'block' } }, desc)));
  };
  return h('div', null,
    row('has_issues', 'Issues', 'Track bugs, tasks and ideas.'),
    row('has_wiki', 'Wikis', 'Host documentation pages in a git-backed wiki.'),
    row('has_projects', 'Projects', 'Plan work on kanban-style boards.'));
}

// Webhooks: create, edit, deliveries (request/response), redeliver, ping.
async function hooks(ctx, repo) {
  const data = await api.get(`${apiBase(repo)}/hooks`);
  const box = h('div');

  function hookForm(hook) {
    const url = field({ name: 'url', label: 'Payload URL', value: hook?.url || '', type: 'url', placeholder: 'https://example.com/kex-hook' });
    const secret = field({ name: 'secret', label: 'Secret', type: 'password', autocomplete: 'off', hint: hook?.has_secret ? 'Leave empty to keep the current secret.' : 'Deliveries are signed with HMAC-SHA256 in the X-KEX-Signature-256 header.' });
    const events = data.events.map((ev) => {
      const input = h('input', { type: 'checkbox', value: ev, checked: hook ? hook.events.includes(ev) : ev === 'push' });
      return { input, node: h('label', { class: 'checkbox' }, input, h('code', null, ev)) };
    });
    const active = h('input', { type: 'checkbox', checked: hook ? hook.is_active : true });
    const banner = h('div');
    const save = h('button', { class: 'btn btn-primary', type: 'submit' }, hook ? 'Update webhook' : 'Add webhook');
    return h('form', {
      class: 'box box-body mb-4', novalidate: true,
      onSubmit: (e) => {
        e.preventDefault();
        withBusy(save, async () => {
          const body = { url: url.input.value.trim(), events: events.filter((x) => x.input.checked).map((x) => x.input.value), active: active.checked };
          if (secret.input.value || !hook) body.secret = secret.input.value;
          try {
            if (hook) await api.patch(`${apiBase(repo)}/hooks/${hook.id}`, body); else await api.post(`${apiBase(repo)}/hooks`, body);
            toast(hook ? 'Webhook updated' : 'Webhook added — a ping was sent');
            ctx.refresh();
          } catch (err) { showErrors(err, { url, secret }, banner); }
        });
      },
    }, banner, url.group, secret.group,
    h('fieldset', { class: 'form-group', style: { border: 0, padding: 0 } }, h('legend', { class: 'form-label' }, 'Events'),
      h('div', { class: 'hook-events' }, events.map((x) => x.node))),
    h('label', { class: 'checkbox mb-3' }, active, h('span', null, 'Active')),
    h('div', { class: 'form-actions' }, save, h('button', { class: 'btn', type: 'button', onClick: () => ctx.refresh() }, 'Cancel')));
  }

  async function showDeliveries(hook, holder) {
    const list = await api.get(`${apiBase(repo)}/hooks/${hook.id}/deliveries`);
    replace(holder, list.length ? h('div', { class: 'box mt-2' }, list.map((d) => {
      const ok = d.status_code >= 200 && d.status_code < 300;
      const details = h('details', { class: 'delivery' },
        h('summary', null, h('span', { class: `ci-icon ${ok ? 'ci-success' : 'ci-failure'}` }, icon(ok ? 'check' : 'x', { size: 14 })),
          h('code', { class: 'muted' }, d.guid.slice(0, 8)), ' ', h('strong', null, d.event), ' ',
          h('span', { class: 'muted text-sm' }, `${d.status_code ?? 'no response'} · ${d.duration_ms ?? 0} ms · ${relativeTime(d.delivered_at)}`)),
        h('div', { class: 'delivery-body' },
          d.error && h('p', { class: 'text-small', style: { color: 'var(--danger-fg)' } }, d.error),
          h('div', { class: 'text-sm bold mt-2' }, 'Request headers'), h('pre', null, JSON.stringify(d.request_headers, null, 2)),
          h('div', { class: 'text-sm bold mt-2' }, 'Payload'), h('pre', null, prettyJson(d.request_body)),
          h('div', { class: 'text-sm bold mt-2' }, 'Response'), h('pre', null, d.response_body || '(empty)'),
          h('button', {
            class: 'btn btn-sm mt-2', type: 'button',
            onClick: async () => { try { await api.post(`${apiBase(repo)}/hooks/${hook.id}/deliveries/${d.id}/redeliver`); toast('Redelivery queued'); } catch (err) { toast(err.message, { type: 'error' }); } },
          }, 'Redeliver')));
      return h('div', { class: 'box-row', style: { display: 'block' } }, details);
    })) : h('p', { class: 'muted text-small mt-2' }, 'No deliveries yet.'));
  }

  return h('div', null,
    head('Webhooks', 'Webhooks send a signed POST request to an external server when events happen in this repository. Private and local network addresses are refused unless the server administrator allows them.'),
    box,
    h('div', { class: 'flex mb-3' }, h('button', { class: 'btn btn-sm', type: 'button', onClick: () => box.replaceChildren(hookForm(null)) }, 'Add webhook')),
    data.hooks.length ? data.hooks.map((hk) => {
      const holder = h('div');
      const ok = hk.last_status >= 200 && hk.last_status < 300;
      return h('div', { class: 'box mb-3' },
        h('div', { class: 'box-row' },
          hk.last_status == null ? icon('dot', { className: 'muted' }) : h('span', { class: `ci-icon ${ok ? 'ci-success' : 'ci-failure'}` }, icon(ok ? 'check' : 'x', { size: 14 })),
          h('div', { class: 'grow' }, h('strong', { class: 'mono' }, hk.url), !hk.is_active && h('span', { class: 'label', style: { marginLeft: '8px' } }, 'Inactive'),
            h('div', { class: 'muted text-sm' }, hk.events.join(', '), hk.last_delivery_at ? ` · last delivery ${relativeTime(hk.last_delivery_at)}` : '')),
          h('button', { class: 'btn btn-sm', type: 'button', onClick: () => showDeliveries(hk, holder) }, 'Recent deliveries'),
          h('button', { class: 'btn btn-sm', type: 'button', onClick: async () => { try { await api.post(`${apiBase(repo)}/hooks/${hk.id}/pings`); toast('Ping queued'); } catch (err) { toast(err.message, { type: 'error' }); } } }, 'Ping'),
          h('button', { class: 'btn btn-sm', type: 'button', onClick: () => box.replaceChildren(hookForm(hk)) }, 'Edit'),
          h('button', {
            class: 'btn btn-sm btn-danger', type: 'button',
            onClick: async () => {
              if (!(await confirmDialog({ title: 'Delete webhook?', message: `Deliveries to ${hk.url} stop immediately.`, confirmLabel: 'Delete webhook' }))) return;
              try { await api.del(`${apiBase(repo)}/hooks/${hk.id}`); toast('Webhook deleted'); ctx.refresh(); } catch (err) { toast(err.message, { type: 'error' }); }
            },
          }, 'Delete')),
        h('div', { style: { padding: '0 16px' } }, holder));
    }) : h('div', { class: 'box' }, emptyState({ icon: 'link', title: 'No webhooks', compact: true })));
}

function prettyJson(text) {
  try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text; }
}
