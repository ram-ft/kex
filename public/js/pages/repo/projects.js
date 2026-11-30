import { h } from '../../core/dom.js';
import { api, ApiError } from '../../core/api.js';
import { icon } from '../../components/icons.js';
import { avatar } from '../../components/avatar.js';
import { emptyState, withBusy } from '../../components/ui.js';
import { confirmDialog, openModal } from '../../components/modal.js';
import { toast } from '../../components/toast.js';
import { field, showErrors } from '../../components/form.js';
import { labelPill, stateIcon } from '../../components/collab.js';
import { relativeTime } from '../../core/format.js';
import { loadRepoPage, repoPage, repoTitle, apiBase, repoBase, canWrite, issueUrl } from '../../components/repo.js';

// /projects (list) and /projects/:number (board)
export default async function projectsPage(ctx) {
  const repo = await loadRepoPage(ctx, 'projects');
  if (ctx.params.number) return board(ctx, repo);
  ctx.title = `Projects · ${repo.full_name}`;
  const state = ctx.query.get('state') === 'closed' ? 'closed' : 'open';
  const list = await api.get(`${apiBase(repo)}/projects?state=${state}`);
  const create = canWrite(repo) && h('button', {
    class: 'btn btn-primary btn-sm', type: 'button',
    onClick: () => {
      const name = field({ name: 'name', label: 'Project board name', maxlength: 140 });
      const desc = field({ name: 'description', label: 'Description (optional)', multiline: true, rows: 3 });
      const template = h('select', { class: 'form-control', id: 'proj-template' }, h('option', { value: 'basic' }, 'Basic kanban (To do, In progress, Done)'), h('option', { value: 'none' }, 'None'));
      const banner = h('div');
      const save = h('button', { class: 'btn btn-primary', type: 'button' }, 'Create project');
      const m = openModal({
        title: 'Create a new project', body: h('div', null, banner, name.group, desc.group, h('div', { class: 'form-group' }, h('label', { for: 'proj-template' }, 'Template'), template)),
        footer: [h('button', { class: 'btn', type: 'button', onClick: () => m.close() }, 'Cancel'), save],
      });
      name.input.focus();
      save.addEventListener('click', () => withBusy(save, async () => {
        try {
          const p = await api.post(`${apiBase(repo)}/projects`, { name: name.input.value, description: desc.input.value, template: template.value });
          m.close();
          ctx.navigate(`${repoBase(repo)}/projects/${p.number}`);
        } catch (err) { showErrors(err, { name, description: desc }, banner); }
      }));
    },
  }, 'New project');
  return repoPage(repo, repoTitle(repo),
    h('div', { class: 'repo-toolbar' }, h('h1', { class: 'grow', style: { fontSize: '24px', fontWeight: 400 } }, 'Projects'), create),
    h('div', { class: 'box' },
      h('div', { class: 'box-header issue-states' },
        h('a', { class: ['issue-state-link', state === 'open' && 'active'], href: `${repoBase(repo)}/projects` }, 'Open'),
        h('a', { class: ['issue-state-link', state === 'closed' && 'active'], href: `${repoBase(repo)}/projects?state=closed` }, 'Closed')),
      list.length ? list.map((p) => h('div', { class: 'box-row' },
        icon('sliders', { className: 'muted' }),
        h('div', { class: 'grow' },
          h('a', { class: 'bold link-plain', href: `${repoBase(repo)}/projects/${p.number}`, style: { fontSize: '16px' } }, p.name),
          p.description && h('p', { class: 'muted text-small' }, p.description),
          h('div', { class: 'muted text-sm' }, `#${p.number} · ${p.cards} card${p.cards === 1 ? '' : 's'} · updated ${relativeTime(p.updated_at)}`))))
        : emptyState({ icon: 'sliders', title: `No ${state} projects`, message: 'Project boards organize issues and notes into columns.' })));
}

async function board(ctx, repo) {
  const number = ctx.params.number;
  const base = `${apiBase(repo)}/projects/${encodeURIComponent(number)}`;
  const p = await api.get(base).catch((err) => {
    if (err instanceof ApiError && err.status === 404) throw new ApiError(404, `Project #${number} doesn’t exist.`);
    throw err;
  });
  ctx.title = `${p.name} · ${repo.full_name}`;
  const edit = p.can_edit;
  const run = (fn, msg) => async () => {
    try { await fn(); if (msg) toast(msg); ctx.refresh(); } catch (err) { toast(err.fields ? Object.values(err.fields)[0] : err.message, { type: 'error' }); }
  };

  const columns = p.columns.map((col, ci) => {
    const cards = col.cards.map((card) => cardNode(card, col, ci));
    const addForm = edit && addCardForm(col);
    const el = h('section', { class: 'board-column', 'data-column': col.id, 'aria-label': col.name },
      h('header', { class: 'board-column-head' },
        h('span', { class: 'counter' }, String(col.cards.length)), h('h2', { class: 'grow truncate' }, col.name),
        edit && h('button', { class: 'btn btn-invisible btn-icon btn-sm', type: 'button', 'aria-label': `Add a card to ${col.name}`, onClick: () => { addForm.hidden = !addForm.hidden; addForm.querySelector('textarea')?.focus(); } }, icon('plus')),
        edit && h('button', {
          class: 'btn btn-invisible btn-icon btn-sm', type: 'button', 'aria-label': `Delete column ${col.name}`,
          onClick: async () => {
            if (!(await confirmDialog({ title: `Delete column “${col.name}”?`, message: 'All cards in this column are removed from the board (issues themselves are kept).', confirmLabel: 'Delete column' }))) return;
            run(() => api.del(`${base}/columns/${col.id}`), 'Column deleted')();
          },
        }, icon('trash'))),
      addForm,
      h('div', { class: 'board-cards' }, cards.length ? cards : h('p', { class: 'muted text-small board-empty' }, 'No cards')));
    if (edit) {
      el.addEventListener('dragover', (e) => { e.preventDefault(); el.classList.add('drop-target'); });
      el.addEventListener('dragleave', () => el.classList.remove('drop-target'));
      el.addEventListener('drop', (e) => {
        e.preventDefault();
        el.classList.remove('drop-target');
        const id = e.dataTransfer.getData('text/kex-card');
        if (id) run(() => api.patch(`${base}/cards/${id}`, { column_id: col.id }))();
      });
    }
    return el;
  });

  function cardNode(card, col, ci) {
    const i = card.issue;
    const move = (delta) => run(() => api.patch(`${base}/cards/${card.id}`, { column_id: p.columns[ci + delta].id }));
    const controls = edit && h('div', { class: 'card-controls' },
      ci > 0 && h('button', { class: 'btn btn-invisible btn-icon btn-sm', type: 'button', 'aria-label': `Move to ${p.columns[ci - 1].name}`, title: `Move to ${p.columns[ci - 1].name}`, onClick: move(-1) }, icon('chevronLeft')),
      ci < p.columns.length - 1 && h('button', { class: 'btn btn-invisible btn-icon btn-sm', type: 'button', 'aria-label': `Move to ${p.columns[ci + 1].name}`, title: `Move to ${p.columns[ci + 1].name}`, onClick: move(1) }, icon('chevronRight')),
      h('button', { class: 'btn btn-invisible btn-icon btn-sm', type: 'button', 'aria-label': 'Remove card', title: 'Remove card', onClick: run(() => api.del(`${base}/cards/${card.id}`)) }, icon('x')));
    const content = i
      ? h('div', null,
        h('div', { class: 'flex gap-2' }, stateIcon(i),
          h('div', { class: 'grow' },
            h('a', { class: 'bold link-plain', href: issueUrl(repo, i.number) }, i.title),
            h('div', { class: 'muted text-sm' }, `#${i.number} opened by ${i.author || 'ghost'}`))),
        i.labels.length > 0 && h('div', { class: 'mt-2' }, i.labels.map((l) => labelPill(l))),
        i.assignees.length > 0 && h('div', { class: 'avatar-stack mt-2' }, i.assignees.map((a) => avatar(a, { size: 20 }))))
      : h('div', { class: 'card-note' }, card.note);
    const el = h('article', { class: 'board-card', draggable: edit ? 'true' : undefined }, content, controls,
      !i && h('div', { class: 'muted text-sm mt-2' }, `Added by ${card.creator || 'ghost'}`));
    if (edit) el.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/kex-card', String(card.id)); e.dataTransfer.effectAllowed = 'move'; });
    return el;
  }

  function addCardForm(col) {
    const text = h('textarea', { class: 'form-control', rows: 3, placeholder: 'Enter a note, or #123 to add an issue', 'aria-label': 'New card' });
    const save = h('button', { class: 'btn btn-primary btn-sm', type: 'submit' }, 'Add');
    const form = h('form', {
      class: 'board-add', hidden: true,
      onSubmit: (e) => {
        e.preventDefault();
        const v = text.value.trim();
        if (!v) return text.focus();
        const m = /^#(\d+)$/.exec(v);
        withBusy(save, run(() => api.post(`${base}/cards`, m ? { column_id: col.id, issue_number: Number(m[1]) } : { column_id: col.id, note: v })));
      },
    }, text, h('div', { class: 'form-actions mt-2' }, save, h('button', { class: 'btn btn-sm', type: 'button', onClick: () => { form.hidden = true; } }, 'Cancel')));
    return form;
  }

  const addColumn = edit && h('button', {
    class: 'board-column board-add-column', type: 'button',
    onClick: () => {
      const name = field({ name: 'name', label: 'Column name', maxlength: 140 });
      const save = h('button', { class: 'btn btn-primary', type: 'button' }, 'Create column');
      const m = openModal({ title: 'Add a column', body: name.group, footer: [h('button', { class: 'btn', type: 'button', onClick: () => m.close() }, 'Cancel'), save] });
      name.input.focus();
      save.addEventListener('click', () => withBusy(save, async () => {
        try {
          await api.post(`${base}/columns`, { name: name.input.value.trim() });
          m.close();
          ctx.refresh();
        } catch (err) { showErrors(err, { name }, null); }
      }));
    },
  }, icon('plus'), ' Add column');

  return repoPage(repo, repoTitle(repo),
    h('div', { class: 'board-head' },
      h('div', { class: 'grow' },
        h('h1', null, p.name, p.state === 'closed' && h('span', { class: 'label', style: { marginLeft: '8px' } }, 'Closed')),
        p.description && h('p', { class: 'muted' }, p.description)),
      h('a', { class: 'btn btn-sm', href: `${repoBase(repo)}/projects` }, 'All projects'),
      edit && h('button', { class: 'btn btn-sm', type: 'button', onClick: run(() => api.patch(base, { state: p.state === 'open' ? 'closed' : 'open' }), p.state === 'open' ? 'Project closed' : 'Project reopened') }, p.state === 'open' ? 'Close project' : 'Reopen project'),
      edit && h('button', {
        class: 'btn btn-sm btn-danger', type: 'button',
        onClick: async () => {
          if (!(await confirmDialog({ title: `Delete project “${p.name}”?`, message: 'The board, its columns and notes are deleted. Issues are kept.', confirmLabel: 'Delete project', requireText: p.name }))) return;
          try { await api.del(base); ctx.navigate(`${repoBase(repo)}/projects`); } catch (err) { toast(err.message, { type: 'error' }); }
        },
      }, 'Delete')),
    p.columns.length || edit
      ? h('div', { class: 'board' }, columns, addColumn)
      : h('div', { class: 'box' }, emptyState({ icon: 'sliders', title: 'This board has no columns' })));
}
