import { h, replace } from '../../core/dom.js';
import { api, ApiError } from '../../core/api.js';
import { icon } from '../../components/icons.js';
import { emptyState, pagination, withBusy } from '../../components/ui.js';
import { openModal } from '../../components/modal.js';
import { toast } from '../../components/toast.js';
import { relativeTime } from '../../core/format.js';
import { codeRun } from '../../components/codeRun.js';
import { loadRepoPage, repoPage, repoTitle, apiBase, repoBase, canWrite, commitUrl } from '../../components/repo.js';

// CI/CD: /actions (runs) and /actions/runs/:run (jobs, steps, logs).
export function runStatusIcon(run, size = 16) {
  if (run.status !== 'completed') {
    return h('span', { class: 'ci-icon ci-pending', title: run.status === 'queued' || run.status === 'waiting' ? 'Queued' : 'In progress' },
      run.status === 'in_progress' ? icon('spinner', { size, className: 'spinner' }) : icon('clock', { size }));
  }
  const map = { success: ['ci-success', 'checkCircle', 'Success'], failure: ['ci-failure', 'x', 'Failed'], error: ['ci-failure', 'alert', 'Error'], cancelled: ['ci-neutral', 'x', 'Cancelled'], skipped: ['ci-neutral', 'dot', 'Skipped'] };
  const [cls, ic, label] = map[run.conclusion] || map.error;
  return h('span', { class: `ci-icon ${cls}`, title: label, role: 'img', 'aria-label': label }, icon(ic, { size }));
}

function duration(a, b) {
  if (!a) return '';
  const s = Math.max(0, Math.round(((b ? new Date(b) : new Date()) - new Date(a)) / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

export default async function actionsPage(ctx) {
  const repo = await loadRepoPage(ctx, 'actions');
  return ctx.params.run ? runPage(ctx, repo) : listPage(ctx, repo);
}

async function listPage(ctx, repo) {
  ctx.title = `Actions · ${repo.full_name}`;
  const workflow = ctx.query.get('workflow');
  const page = Math.max(Number(ctx.query.get('page')) || 1, 1);
  const data = await api.get(`${apiBase(repo)}/actions/runs?page=${page}${workflow ? `&workflow=${encodeURIComponent(workflow)}` : ''}`);
  const current = data.workflows.find((w) => w.path === workflow);
  const dispatch = current?.manual && canWrite(repo) && h('button', { class: 'btn btn-sm', type: 'button', onClick: () => dispatchDialog(ctx, repo, current) }, icon('code'), 'Run workflow');
  // Refresh automatically while anything is still running.
  if (data.runs.some((r) => r.status !== 'completed')) {
    const timer = setTimeout(() => ctx.isCurrent() && ctx.refresh(), 4000);
    ctx.onCleanup(() => clearTimeout(timer));
  }
  return repoPage(repo, repoTitle(repo),
    h('div', { class: 'actions-layout' },
      h('nav', { class: 'settings-nav', 'aria-label': 'Workflows' },
        h('a', { class: 'settings-nav-item', href: `${repoBase(repo)}/actions`, 'aria-current': !workflow ? 'page' : undefined }, icon('history'), 'All workflows'),
        h('div', { class: 'settings-nav-group' }, 'Workflows'),
        data.workflows.length ? data.workflows.map((w) => h('a', {
          class: 'settings-nav-item', href: `${repoBase(repo)}/actions?workflow=${encodeURIComponent(w.path)}`, 'aria-current': w.path === workflow ? 'page' : undefined,
        }, icon(w.error ? 'alert' : 'code'), h('span', { class: 'truncate' }, w.name)))
          : h('p', { class: 'muted text-small', style: { padding: '8px' } }, 'No workflows on the default branch.')),
      h('main', { id: 'main' },
        h('div', { class: 'repo-toolbar' }, h('h1', { class: 'grow', style: { fontSize: '20px', fontWeight: 600 } }, current ? current.name : 'All workflows'), dispatch),
        current?.error && h('div', { class: 'flash flash-error mb-3' }, icon('alert'), h('div', null, h('strong', null, 'This workflow file is invalid: '), current.error)),
        data.runs.length
          ? h('div', { class: 'box' }, h('div', { class: 'box-header' }, h('span', { class: 'box-title' }, `${data.runs.length}${data.has_next ? '+' : ''} workflow runs`)),
            data.runs.map((r) => h('div', {
              class: 'box-row run-row', 'data-live-key': String(r.number), 'data-live-sig': `${r.status}|${r.conclusion || ''}`,
              'data-live-fail': r.status === 'completed' && r.conclusion && !['success', 'skipped', 'cancelled'].includes(r.conclusion) ? '1' : undefined,
            },
              runStatusIcon(r),
              h('div', { class: 'grow' },
                h('a', { class: 'bold link-plain', href: `${repoBase(repo)}/actions/runs/${r.number}` }, r.name),
                h('div', { class: 'muted text-sm' }, `${r.name} #${r.number}: `, r.event === 'pull_request' ? `Pull request #${r.pull_number}` : r.event === 'manual' ? 'Manually run' : 'Commit ',
                  r.event === 'push' && h('a', { class: 'link-muted mono', href: commitUrl(repo, r.head_sha) }, r.head_sha.slice(0, 7)),
                  r.actor ? ` by ${r.actor}` : '', r.error ? ' · invalid workflow' : '')),
              h('code', { class: 'branch-name hide-sm' }, r.ref),
              h('div', { class: 'muted text-sm run-time' }, h('div', null, icon('history', { size: 12 }), ` ${relativeTime(r.created_at)}`), r.started_at && h('div', null, icon('clock', { size: 12 }), ` ${duration(r.started_at, r.completed_at)}`)))))
          : h('div', { class: 'box' }, emptyState({
            icon: 'code', title: 'No workflow runs yet',
            message: 'Add a workflow file in .kex/workflows/ (for example ci.yml) and push. Runs are executed by a KEX runner connected to this server.',
          })),
        pagination({ page, hasNext: data.has_next, hrefFor: (n) => `${repoBase(repo)}/actions?page=${n}${workflow ? `&workflow=${encodeURIComponent(workflow)}` : ''}` }))));
}

function dispatchDialog(ctx, repo, workflow) {
  const ref = h('input', { class: 'form-control', value: repo.default_branch, 'aria-label': 'Branch' });
  const go = h('button', { class: 'btn btn-primary', type: 'button' }, 'Run workflow');
  const m = openModal({ title: `Run ${workflow.name}`, body: h('div', null, h('label', { class: 'form-label' }, 'Use workflow from branch'), ref),
    footer: [h('button', { class: 'btn', type: 'button', onClick: () => m.close() }, 'Cancel'), go] });
  go.addEventListener('click', () => withBusy(go, async () => {
    try {
      const r = await api.post(`${apiBase(repo)}/actions/dispatch`, { workflow: workflow.path, ref: ref.value.trim() });
      m.close();
      ctx.navigate(`${repoBase(repo)}/actions/runs/${r.number}`);
    } catch (err) { toast(err.fields ? Object.values(err.fields)[0] : err.message, { type: 'error' }); }
  }));
}

async function runPage(ctx, repo) {
  const runUrl = `${apiBase(repo)}/actions/runs/${encodeURIComponent(ctx.params.run)}`;
  let run = await api.get(runUrl).catch((err) => {
    if (err instanceof ApiError && err.status === 404) throw new ApiError(404, `Run #${ctx.params.run} doesn’t exist.`);
    throw err;
  });
  ctx.title = `${run.name} #${run.number} · ${repo.full_name}`;
  const jobId = ctx.query.get('job');
  const pick = (r) => r.jobs.find((j) => String(j.id) === jobId) || r.jobs.find((j) => j.status === 'in_progress') || r.jobs[0];

  const head = h('div');
  const jobsNav = h('div');
  const cardBox = h('div', { 'aria-live': 'polite' });
  const summaryBox = h('p', { class: 'cr-summary' });
  let markerIndex = null;
  let lastSummary = null;
  let timer = null;
  ctx.onCleanup(() => clearTimeout(timer));

  function runActions() {
    if (!canWrite(repo)) return null;
    if (run.status !== 'completed') {
      return h('button', {
        class: 'btn btn-sm btn-invisible cr-action', type: 'button',
        onClick: (e) => withBusy(e.currentTarget, async () => {
          try { await api.post(`${apiBase(repo)}/actions/runs/${run.number}/cancel`); poll(); } catch (err) { toast(err.message, { type: 'error' }); }
        }),
      }, icon('x', { size: 14 }), 'Cancel');
    }
    return h('button', {
      class: 'btn btn-sm btn-invisible btn-icon cr-action', type: 'button', 'aria-label': 'Re-run workflow', title: 'Re-run workflow',
      onClick: (e) => withBusy(e.currentTarget, async () => {
        try { const r = await api.post(`${apiBase(repo)}/actions/runs/${run.number}/rerun`); ctx.navigate(`${repoBase(repo)}/actions/runs/${r.number}`); } catch (err) { toast(err.message, { type: 'error' }); }
      }),
    }, icon('rotate', { size: 14 }));
  }

  function drawHead() {
    replace(head, h('div', { class: 'run-head' },
      h('div', { class: 'grow' },
        h('p', { class: 'run-crumbs' },
          h('a', { class: 'link-muted', href: `${repoBase(repo)}/actions` }, 'Actions'), h('span', { class: 'subtle' }, ' / '),
          h('a', { class: 'link-muted', href: `${repoBase(repo)}/actions?workflow=${encodeURIComponent(run.workflow_path)}` }, run.name)),
        h('h1', null, `${run.name} `, h('span', { class: 'subtle' }, `#${run.number}`)),
        h('p', { class: 'run-meta' },
          runStatusIcon(run, 14),
          `${run.event === 'pull_request' ? `Pull request #${run.pull_number}` : run.event === 'manual' ? 'Manual run' : 'Push'}`,
          run.actor ? ` by ${run.actor}` : '', ' · ', h('code', { class: 'branch-name' }, run.ref), ' · ',
          h('a', { class: 'mono link-muted', href: commitUrl(repo, run.head_sha) }, run.head_sha.slice(0, 7)),
          run.started_at ? ` · ${duration(run.started_at, run.completed_at)}` : '')),
      run.error && h('div', { class: 'flash flash-error mt-3' }, icon('alert'), h('div', null, h('strong', null, 'Invalid workflow file: '), run.error))));
  }

  function drawJobs(selected) {
    replace(jobsNav, run.jobs.length > 1 && h('nav', { class: 'underline-nav underline-nav-boxed', 'aria-label': 'Jobs' },
      run.jobs.map((j) => {
        const dot = j.status !== 'completed' ? (j.status === 'in_progress' ? 'is-running' : 'is-waiting') : j.conclusion === 'success' ? 'is-success' : j.conclusion === 'skipped' || j.conclusion === 'cancelled' ? '' : 'is-failure';
        return h('a', { href: `${repoBase(repo)}/actions/runs/${run.number}?job=${j.id}`, 'aria-current': j.id === selected.id ? 'page' : undefined },
          h('span', { class: 'tab-inner' }, h('span', { class: ['status-dot', dot] }), j.name,
            j.started_at && h('span', { class: 'subtle text-sm' }, duration(j.started_at, j.completed_at))));
      })));
  }

  async function poll() {
    clearTimeout(timer);
    try {
      run = await api.get(runUrl);
      const selected = pick(run);
      drawHead();
      if (!selected) { replace(cardBox, h('div', { class: 'box' }, emptyState({ compact: true, icon: 'code', title: 'This run has no jobs' }))); return; }
      drawJobs(selected);
      const l = await api.get(`${apiBase(repo)}/actions/runs/${run.number}/jobs/${selected.id}/log`);
      const prevLog = cardBox.querySelector('.cr-log');
      const stick = !prevLog || prevLog.scrollTop + prevLog.clientHeight >= prevLog.scrollHeight - 20;
      const cr = codeRun({ job: selected, log: l.log, workflowPath: run.workflow_path, previousIndex: markerIndex, actions: runActions() });
      markerIndex = cr.markerIndex;
      replace(cardBox, cr.el);
      const logEl = cardBox.querySelector('.cr-log');
      if (logEl && stick) logEl.scrollTop = logEl.scrollHeight;
      if (cr.summary !== lastSummary) {
        lastSummary = cr.summary;
        replace(summaryBox, cr.summary || '');
        summaryBox.classList.toggle('is-shown', Boolean(cr.summary));
      }
      if (ctx.isCurrent() && (run.status !== 'completed' || selected.status !== 'completed')) timer = setTimeout(poll, 2000);
    } catch (err) {
      replace(cardBox, h('div', { class: 'flash flash-error' }, icon('alert'), h('div', null, err.message)));
    }
  }
  drawHead();
  await poll();

  return repoPage(repo, repoTitle(repo), h('div', { class: 'run-page' }, head, jobsNav, cardBox, summaryBox));
}
