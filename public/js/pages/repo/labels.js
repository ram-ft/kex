import { h, replace } from '../../core/dom.js';
import { api } from '../../core/api.js';
import { icon } from '../../components/icons.js';
import { emptyState, withBusy } from '../../components/ui.js';
import { confirmDialog } from '../../components/modal.js';
import { toast } from '../../components/toast.js';
import { labelPill } from '../../components/collab.js';
import { loadRepoPage, repoPage, repoTitle, apiBase, repoBase, canWrite } from '../../components/repo.js';

// Labels (/labels) and milestones (/milestones) management pages.
export default async function labelsPage(ctx) {
  const isMilestones = ctx.path.endsWith('/milestones');
  const repo = await loadRepoPage(ctx, 'issues');
  return isMilestones ? milestones(ctx, repo) : labels(ctx, repo);
}

const randomColor = () => Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, '0');

async function labels(ctx, repo) {
  ctx.title = `Labels · ${repo.full_name}`;
  const list = await api.get(`${apiBase(repo)}/labels`);
  const editable = canWrite(repo);

  function form(label, onDone) {
    const name = h('input', { class: 'form-control form-control-sm', value: label?.name || '', placeholder: 'Label name', 'aria-label': 'Label name', maxlength: 50 });
    const desc = h('input', { class: 'form-control form-control-sm', value: label?.description || '', placeholder: 'Description (optional)', 'aria-label': 'Description', maxlength: 100 });
    const color = h('input', { class: 'form-control form-control-sm color-input', type: 'color', value: `#${label?.color || randomColor()}`, 'aria-label': 'Color' });
    const preview = h('span');
    const draw = () => replace(preview, labelPill({ name: name.value || 'Label preview', color: color.value.slice(1) }));
    name.addEventListener('input', draw); color.addEventListener('input', draw); draw();
    const save = h('button', { class: 'btn btn-primary btn-sm', type: 'submit' }, label ? 'Save changes' : 'Create label');
    return h('form', {
      class: 'label-form box-row',
      onSubmit: (e) => {
        e.preventDefault();
        withBusy(save, async () => {
          try {
            const body = { name: name.value, color: color.value, description: desc.value };
            if (label) await api.patch(`${apiBase(repo)}/labels/${label.id}`, body); else await api.post(`${apiBase(repo)}/labels`, body);
            toast(label ? 'Label updated' : 'Label created');
            ctx.refresh();
          } catch (err) { toast(err.fields ? Object.values(err.fields)[0] : err.message, { type: 'error' }); }
        });
      },
    }, preview, name, desc, color, h('button', { class: 'btn btn-sm', type: 'button', onClick: onDone }, 'Cancel'), save);
  }

  const newBox = h('div');
  const rows = list.map((l) => {
    const row = h('div', { class: 'box-row label-row' },
      h('div', { class: 'label-row-name' }, labelPill(l, { href: `${repoBase(repo)}/issues?labels=${encodeURIComponent(l.name)}` })),
      h('div', { class: 'grow muted text-small' }, l.description),
      h('a', { class: 'link-muted text-small hide-sm', href: `${repoBase(repo)}/issues?labels=${encodeURIComponent(l.name)}` }, icon('issue', { size: 14 }), ` ${l.open_count} open`),
      editable && h('div', { class: 'flex gap-1' },
        h('button', { class: 'btn btn-sm btn-invisible', type: 'button', onClick: () => row.replaceWith(form(l, () => ctx.refresh())) }, 'Edit'),
        h('button', {
          class: 'btn btn-sm btn-invisible', type: 'button', style: { color: 'var(--danger-fg)' },
          onClick: async () => {
            if (!(await confirmDialog({ title: `Delete label “${l.name}”?`, message: 'It will be removed from all issues.', confirmLabel: 'Delete label' }))) return;
            try { await api.del(`${apiBase(repo)}/labels/${l.id}`); toast('Label deleted'); ctx.refresh(); } catch (err) { toast(err.message, { type: 'error' }); }
          },
        }, 'Delete')));
    return row;
  });
  return repoPage(repo, repoTitle(repo),
    h('div', { class: 'repo-toolbar' }, navTabs(repo, 'labels'), h('div', { class: 'grow' }),
      editable && h('button', { class: 'btn btn-primary btn-sm', type: 'button', onClick: () => replace(newBox, h('div', { class: 'box mb-3' }, form(null, () => replace(newBox)))) }, 'New label')),
    newBox,
    h('div', { class: 'box' }, h('div', { class: 'box-header' }, h('span', { class: 'box-title' }, `${list.length} labels`)),
      rows.length ? rows : emptyState({ icon: 'tag', title: 'No labels yet' })));
}

async function milestones(ctx, repo) {
  ctx.title = `Milestones · ${repo.full_name}`;
  const state = ctx.query.get('state') === 'closed' ? 'closed' : 'open';
  const list = await api.get(`${apiBase(repo)}/milestones?state=${state}`);
  const editable = canWrite(repo);
  const newBox = h('div');

  function form(m, onDone) {
    const title = h('input', { class: 'form-control', value: m?.title || '', placeholder: 'Title', 'aria-label': 'Title', maxlength: 120 });
    const due = h('input', { class: 'form-control', type: 'date', value: m?.due_on ? String(m.due_on).slice(0, 10) : '', 'aria-label': 'Due date' });
    const desc = h('textarea', { class: 'form-control', rows: 3, placeholder: 'Description (optional)', 'aria-label': 'Description' });
    desc.value = m?.description || '';
    const save = h('button', { class: 'btn btn-primary btn-sm', type: 'submit' }, m ? 'Save changes' : 'Create milestone');
    return h('form', {
      class: 'box box-body mb-3 milestone-form',
      onSubmit: (e) => {
        e.preventDefault();
        withBusy(save, async () => {
          try {
            const body = { title: title.value, description: desc.value, due_on: due.value || null };
            if (m) await api.patch(`${apiBase(repo)}/milestones/${m.id}`, body); else await api.post(`${apiBase(repo)}/milestones`, body);
            toast(m ? 'Milestone updated' : 'Milestone created');
            ctx.refresh();
          } catch (err) { toast(err.fields ? Object.values(err.fields)[0] : err.message, { type: 'error' }); }
        });
      },
    }, h('div', { class: 'flex gap-2 mb-2' }, h('div', { class: 'grow' }, title), due), desc,
    h('div', { class: 'form-actions mt-2' }, save, h('button', { class: 'btn btn-sm', type: 'button', onClick: onDone }, 'Cancel')));
  }

  const rows = list.map((m) => {
    const total = m.open_issues + m.closed_issues;
    const pct = total ? Math.round((m.closed_issues / total) * 100) : 0;
    const overdue = m.state === 'open' && m.due_on && new Date(m.due_on) < new Date();
    const row = h('div', { class: 'box-row milestone-row' },
      h('div', { class: 'grow' },
        h('a', { class: 'milestone-title link-plain', href: `${repoBase(repo)}/issues?milestone=${m.id}&state=all` }, m.title),
        h('div', { class: ['text-sm', overdue ? '' : 'muted'], style: overdue ? { color: 'var(--danger-fg)' } : undefined },
          icon('history', { size: 12 }), m.due_on ? ` ${overdue ? 'Past due by' : 'Due by'} ${new Date(m.due_on).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}` : ' No due date'),
        m.description && h('p', { class: 'muted text-small mt-2' }, m.description)),
      h('div', { class: 'milestone-progress' },
        h('div', { class: 'progress', role: 'progressbar', 'aria-valuenow': pct, 'aria-valuemin': 0, 'aria-valuemax': 100 }, h('span', { style: { width: `${pct}%` } })),
        h('div', { class: 'text-sm muted' }, h('strong', null, `${pct}%`), ' complete · ', `${m.open_issues} open · ${m.closed_issues} closed`),
        editable && h('div', { class: 'flex gap-1 mt-2' },
          h('button', { class: 'btn btn-sm btn-invisible', type: 'button', onClick: () => row.replaceWith(form(m, () => ctx.refresh())) }, 'Edit'),
          h('button', {
            class: 'btn btn-sm btn-invisible', type: 'button',
            onClick: async () => {
              try { await api.patch(`${apiBase(repo)}/milestones/${m.id}`, { state: m.state === 'open' ? 'closed' : 'open' }); ctx.refresh(); } catch (err) { toast(err.message, { type: 'error' }); }
            },
          }, m.state === 'open' ? 'Close' : 'Reopen'),
          h('button', {
            class: 'btn btn-sm btn-invisible', type: 'button', style: { color: 'var(--danger-fg)' },
            onClick: async () => {
              if (!(await confirmDialog({ title: `Delete milestone “${m.title}”?`, message: 'Issues in it are kept but lose their milestone.', confirmLabel: 'Delete' }))) return;
              try { await api.del(`${apiBase(repo)}/milestones/${m.id}`); ctx.refresh(); } catch (err) { toast(err.message, { type: 'error' }); }
            },
          }, 'Delete'))));
    return row;
  });

  return repoPage(repo, repoTitle(repo),
    h('div', { class: 'repo-toolbar' }, navTabs(repo, 'milestones'), h('div', { class: 'grow' }),
      editable && h('button', { class: 'btn btn-primary btn-sm', type: 'button', onClick: () => replace(newBox, form(null, () => replace(newBox))) }, 'New milestone')),
    newBox,
    h('div', { class: 'box' },
      h('div', { class: 'box-header issue-states' },
        h('a', { class: ['issue-state-link', state === 'open' && 'active'], href: `${repoBase(repo)}/milestones` }, 'Open'),
        h('a', { class: ['issue-state-link', state === 'closed' && 'active'], href: `${repoBase(repo)}/milestones?state=closed` }, 'Closed')),
      rows.length ? rows : emptyState({ icon: 'history', title: `No ${state} milestones`, message: 'Milestones group issues toward a goal or release.' })));
}

function navTabs(repo, current) {
  return h('nav', { class: 'segmented', 'aria-label': 'Labels and milestones' },
    h('a', { class: 'btn btn-sm btn-invisible', href: `${repoBase(repo)}/labels`, 'aria-current': current === 'labels' ? 'page' : undefined }, icon('tag'), 'Labels'),
    h('a', { class: 'btn btn-sm btn-invisible', href: `${repoBase(repo)}/milestones`, 'aria-current': current === 'milestones' ? 'page' : undefined }, icon('history'), 'Milestones'));
}
