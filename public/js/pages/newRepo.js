import { h } from '../core/dom.js';
import { api } from '../core/api.js';
import { icon } from '../components/icons.js';
import { avatar } from '../components/avatar.js';
import { field, showErrors } from '../components/form.js';
import { withBusy } from '../components/ui.js';
import { toast } from '../components/toast.js';
import { fileUploader } from '../components/dropzone.js';

export default async function newRepoPage(ctx) {
  const user = ctx.user;
  ctx.title = 'New repository';
  ctx.breadcrumbs = [{ label: 'New repository' }];
  const orgs = (await api.get('/api/user/orgs')).filter((o) => o.role === 'owner' || o.members_can_create_repos);
  const wanted = ctx.query.get('owner');
  const ownerSel = h('select', { class: 'form-control', 'aria-label': 'Owner', id: 'repo-owner' },
    h('option', { value: user.username }, user.username),
    orgs.map((o) => h('option', { value: o.login, selected: o.login === wanted }, o.login)));
  const name = field({ name: 'name', label: 'Repository name', required: true, maxlength: 100, autocomplete: 'off', hint: 'Great repository names are short and memorable.' });
  const description = field({ name: 'description', label: 'Description (optional)', maxlength: 350 });
  const banner = h('div', { class: 'mb-3' });
  const preview = h('span', { class: 'bold' });
  const updatePreview = () => { preview.textContent = name.input.value.trim().replace(/[^A-Za-z0-9._-]+/g, '-') || 'repository-name'; };
  name.input.addEventListener('input', updatePreview);
  const ownerLabel = h('span', null, ownerSel.value);
  ownerSel.addEventListener('change', () => { ownerLabel.textContent = ownerSel.value; });
  updatePreview();

  const radio = (value, title, desc, ic, checked) => h('label', { class: 'visibility-option' },
    h('input', { type: 'radio', name: 'visibility', value, checked }),
    icon(ic, { size: 24 }),
    h('span', null, h('strong', null, title), h('span', { class: 'muted text-small', style: { display: 'block' } }, desc)));
  const visibility = h('fieldset', { class: 'form-group visibility' },
    h('legend', { class: 'form-label' }, 'Visibility'),
    radio('public', 'Public', 'Anyone on the internet can see this repository. You choose who can commit.', 'repo', true),
    radio('private', 'Private', 'You choose who can see and commit to this repository.', 'lock', false));
  const readme = h('input', { type: 'checkbox', name: 'auto_init' });
  const create = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Create repository');

  // Optional first files, committed right after the repository is created.
  const uploader = fileUploader({
    onChange: () => {
      const n = uploader?.size || 0;
      create.textContent = n ? `Create repository and upload ${n} file${n === 1 ? '' : 's'}` : 'Create repository';
    },
  });
  ctx.onCleanup(() => uploader.destroy());

  const form = h('form', {
    class: 'new-repo',
    novalidate: true,
    onSubmit: (e) => {
      e.preventDefault();
      if (uploader.tooLarge) {
        banner.replaceChildren(h('div', { class: 'flash flash-error' }, icon('alert'), h('div', null, 'The files add up to more than 25 MB. Remove some, or push them with git after creating the repository.')));
        return;
      }
      withBusy(create, async () => {
        let repo;
        try {
          repo = await api.post('/api/repos', {
            name: name.input.value.trim(),
            description: description.input.value,
            visibility: form.querySelector('input[name=visibility]:checked').value,
            auto_init: readme.checked,
            owner: ownerSel.value,
          });
        } catch (err) {
          showErrors(err, { name, description, owner: { setError: (m) => m && banner.replaceChildren(h('div', { class: 'flash flash-error' }, m)), input: ownerSel } }, banner);
          return;
        }
        const base = `/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`;
        if (uploader.size) {
          try {
            // With a README the branch already has a commit; the upload must build on it.
            const parent = readme.checked ? (await api.get(`/api/repos${base}/contents?spec=${encodeURIComponent(repo.default_branch)}`)).sha : null;
            const n = uploader.size;
            await uploader.commit(`/api/repos${base}/upload`, {
              branch: repo.default_branch, dir: '', message: n === 1 ? undefined : 'Add files via upload', parent_sha: parent,
            });
            toast(`Created ${repo.full_name} with ${n} file${n === 1 ? '' : 's'}`);
          } catch (err) {
            toast(`Created ${repo.full_name}, but the files weren’t uploaded: ${err.message}`, { type: 'error' });
            ctx.navigate(`${base}/upload`);
            return;
          }
        } else {
          toast(`Created ${repo.full_name}`);
        }
        ctx.navigate(base);
      });
    },
  },
  h('div', { class: 'page-head', style: { display: 'block' } },
    h('h1', null, 'Create a new repository'),
    h('p', { class: 'muted mt-2' }, 'A repository contains all project files, including the revision history.')),
  banner,
  h('div', { class: 'owner-name' },
    h('div', { class: 'form-group' }, h('label', { class: 'form-label', for: 'repo-owner' }, 'Owner'),
      orgs.length ? ownerSel : h('div', { class: 'owner-chip' }, avatar(user.username, { size: 20 }), user.username)),
    h('span', { class: 'owner-slash', 'aria-hidden': 'true' }, '/'),
    h('div', { class: 'grow' }, name.group)),
  h('p', { class: 'muted text-small mb-4' }, 'Your repository will be at ', h('code', null, ownerLabel, '/', preview), '.'),
  description.group,
  h('hr', { class: 'divider' }),
  visibility,
  h('hr', { class: 'divider' }),
  h('div', { class: 'form-group' },
    h('span', { class: 'form-label' }, 'Initialize this repository with:'),
    h('label', { class: 'checkbox' }, readme, h('span', null, h('strong', null, 'Add a README file'),
      h('span', { class: 'muted text-small', style: { display: 'block' } }, 'This is where you can write a long description for your project.')))),
  h('hr', { class: 'divider' }),
  h('section', { class: 'form-group', 'aria-labelledby': 'new-repo-files' },
    h('span', { class: 'form-label', id: 'new-repo-files' }, 'Add files (optional)'),
    h('p', { class: 'muted text-small mb-3' }, 'They’re committed to the default branch as the first commit (after the README, if you add one).'),
    uploader.el),
  h('hr', { class: 'divider' }),
  h('div', { class: 'flex', style: { justifyContent: 'flex-end' } }, create));

  queueMicrotask(() => name.input.focus());
  return h('div', { class: 'container container-md page', id: 'main' }, form);
}
