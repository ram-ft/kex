import { h } from '../../core/dom.js';
import { api } from '../../core/api.js';
import { icon } from '../../components/icons.js';
import { avatar } from '../../components/avatar.js';
import { emptyState } from '../../components/ui.js';
import { formatDate } from '../../core/format.js';
import { loadRepoPage, repoPage, repoTitle, apiBase, repoBase } from '../../components/repo.js';

// Insights: pulse for a period, weekly commit activity and contributors.
export default async function insightsPage(ctx) {
  const repo = await loadRepoPage(ctx, 'insights');
  const days = [1, 7, 30].includes(Number(ctx.query.get('days'))) ? Number(ctx.query.get('days')) : 7;
  ctx.title = `Insights · ${repo.full_name}`;
  const data = await api.get(`${apiBase(repo)}/insights?days=${days}`);
  const p = data.pulse;
  const period = { 1: '24 hours', 7: 'week', 30: 'month' }[days];
  const stat = (n, label, ic, cls = '') => h('div', { class: 'pulse-stat' }, h('span', { class: `pulse-num ${cls}` }, icon(ic, { size: 16 }), ` ${n}`), h('span', { class: 'muted text-small' }, label));
  const max = Math.max(1, ...data.commit_activity);
  const weekLabel = (i) => {
    const d = new Date(Date.now() - (51 - i) * 7 * 86400_000);
    return `Week of ${formatDate(d, { month: 'short', day: 'numeric' })}`;
  };
  return repoPage(repo, repoTitle(repo),
    h('div', { class: 'repo-toolbar' }, h('h1', { class: 'grow', style: { fontSize: '24px', fontWeight: 400 } }, 'Pulse'),
      h('nav', { class: 'segmented', 'aria-label': 'Period' }, [1, 7, 30].map((d) => h('a', { class: 'btn btn-sm btn-invisible', href: `${repoBase(repo)}/insights?days=${d}`, 'aria-current': d === days ? 'page' : undefined }, d === 1 ? '24 hours' : d === 7 ? '1 week' : '1 month')))),
    h('section', { class: 'box mb-4' },
      h('div', { class: 'box-header' }, h('span', { class: 'box-title' }, `Activity in the last ${period}`)),
      h('div', { class: 'pulse-grid' },
        stat(p.issues_closed, 'Closed issues', 'checkCircle', 'state-merged-fg'),
        stat(p.issues_opened, 'New issues', 'issue', 'state-open-fg')),
      h('div', { class: 'box-row text-small' },
        `${p.commit_authors} author${p.commit_authors === 1 ? '' : 's'} pushed ${p.commits} commit${p.commits === 1 ? '' : 's'} to ${data.default_branch}`,
        p.releases ? ` · ${p.releases} release${p.releases === 1 ? '' : 's'} published` : '',
        p.workflow_runs ? ` · ${p.workflow_success} of ${p.workflow_runs} workflow runs succeeded` : '')),
    h('section', { class: 'box mb-4' },
      h('div', { class: 'box-header' }, h('span', { class: 'box-title' }, 'Commit activity (last 52 weeks)')),
      h('div', { class: 'box-body' },
        h('div', { class: 'bar-chart', role: 'img', 'aria-label': `Commits per week over the last year, ${data.commit_activity.reduce((a, b) => a + b, 0)} in total` },
          data.commit_activity.map((n, i) => h('span', { class: 'bar', style: { height: `${Math.max(2, (n / max) * 100)}%` }, title: `${weekLabel(i)}: ${n} commit${n === 1 ? '' : 's'}` }))),
        h('div', { class: 'flex muted text-sm mt-2', style: { justifyContent: 'space-between' } }, h('span', null, 'A year ago'), h('span', null, 'This week')))),
    h('section', { class: 'box' },
      h('div', { class: 'box-header' }, h('span', { class: 'box-title' }, 'Contributors')),
      data.contributors.length ? data.contributors.map((c, idx) => {
        const cmax = Math.max(1, ...c.weeks);
        return h('div', { class: 'box-row contributor-row' },
          h('span', { class: 'muted text-sm', style: { width: '24px' } }, `#${idx + 1}`),
          avatar(c.username || c.name, { size: 32 }),
          h('div', { class: 'grow' },
            c.username ? h('a', { class: 'bold', href: `/${c.username}` }, c.username) : h('strong', null, c.name),
            h('div', { class: 'muted text-sm' }, `${c.commits} commit${c.commits === 1 ? '' : 's'} · active ${formatDate(c.first)} – ${formatDate(c.last)}`)),
          h('div', { class: 'spark hide-sm', 'aria-hidden': 'true' }, c.weeks.slice(-26).map((n) => h('span', { style: { height: `${Math.max(1, (n / cmax) * 100)}%` } }))));
      }) : emptyState({ icon: 'people', title: 'No commits yet', compact: true })));
}
