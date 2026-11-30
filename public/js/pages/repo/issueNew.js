import { h } from '../../core/dom.js';
import { api, ApiError } from '../../core/api.js';
import { avatar } from '../../components/avatar.js';
import { withBusy } from '../../components/ui.js';
import { field, showErrors } from '../../components/form.js';
import { markdownEditor, labelPill } from '../../components/collab.js';
import { loadRepoPage, repoPage, repoTitle, apiBase, issueUrl, canTriage } from '../../components/repo.js';

export default async function newIssuePage(ctx) {
  const repo = await loadRepoPage(ctx, 'issues');
  if (repo.is_archived) throw new ApiError(403, 'This repository is archived. New issues can’t be opened.');
  ctx.title = `New issue · ${repo.full_name}`;
  const triage = canTriage(repo);
  const [labels, milestones] = triage ? await Promise.all([api.get(`${apiBase(repo)}/labels`), api.get(`${apiBase(repo)}/milestones`)]) : [[], []];
  const title = field({ name: 'title', label: 'Add a title', placeholder: 'Title', maxlength: 256, value: ctx.query.get('title') || '' });
  const editor = markdownEditor({ placeholder: 'Describe the problem or idea. Markdown is supported.', rows: 12, label: 'Description' });
  const banner = h('div', { class: 'mb-3' });
  const chosen = new Set();
  const labelBox = triage && h('div', { class: 'sidebar-labels' }, labels.map((l) => {
    const pill = labelPill(l);
    const btn = h('button', { type: 'button', class: 'label-toggle', 'aria-pressed': 'false', title: l.description || l.name }, pill);
    btn.addEventListener('click', () => {
      if (chosen.has(l.name)) chosen.delete(l.name); else chosen.add(l.name);
      btn.setAttribute('aria-pressed', String(chosen.has(l.name)));
    });
    return btn;
  }));
  const milestone = triage && h('select', { class: 'form-control form-control-sm', 'aria-label': 'Milestone' },
    h('option', { value: '' }, 'No milestone'), milestones.map((m) => h('option', { value: m.id }, m.title)));
  const submit = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Submit new issue');
  const form = h('form', {
    novalidate: true,
    onSubmit: (e) => {
      e.preventDefault();
      withBusy(submit, async () => {
        try {
          const body = { title: title.input.value, body: editor.value };
          if (triage) {
            body.labels = [...chosen];
            if (milestone.value) body.milestone_id = Number(milestone.value);
          }
          const issue = await api.post(`${apiBase(repo)}/issues`, body);
          ctx.navigate(issueUrl(repo, issue.number));
        } catch (err) { showErrors(err, { title }, banner); }
      });
    },
  },
  h('div', { class: 'issue-layout' },
    h('div', { class: 'new-issue-main' },
      h('div', { class: 'timeline-item' },
        h('span', { class: 'timeline-avatar' }, avatar(ctx.user.username, { size: 40 })),
        h('div', { class: 'grow' }, banner, title.group, h('span', { class: 'form-label' }, 'Add a description'), editor.el,
          h('div', { class: 'form-actions mt-3', style: { justifyContent: 'flex-end' } }, submit)))),
    triage && h('aside', { class: 'issue-sidebar' },
      h('section', { class: 'sidebar-picker' }, h('div', { class: 'sidebar-picker-head' }, h('h3', null, 'Labels')), labelBox),
      h('section', { class: 'sidebar-picker' }, h('div', { class: 'sidebar-picker-head' }, h('h3', null, 'Milestone')), milestone))));
  queueMicrotask(() => title.input.focus());
  return repoPage(repo, repoTitle(repo), h('h2', { class: 'mb-3', style: { fontSize: '20px', fontWeight: 400 } }, 'Create new issue'), form);
}
