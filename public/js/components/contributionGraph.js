import { h } from '../core/dom.js';
import { plural } from '../core/format.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY_MS = 86400_000;

const key = (d) => d.toISOString().slice(0, 10);

function level(count, max) {
  if (!count) return 0;
  if (max <= 4) return Math.min(count, 4);
  return Math.min(4, Math.ceil((count / max) * 4));
}

// data: { from, to, days: { 'YYYY-MM-DD': n }, total }
export function contributionGraph(data, { title } = {}) {
  const from = new Date(data.from);
  const to = new Date(data.to);
  const max = Math.max(0, ...Object.values(data.days));
  // Start on the Sunday on or before `from` (UTC).
  const start = new Date(from.getTime() - from.getUTCDay() * DAY_MS);
  const cells = [];
  const labels = [];
  let lastMonth = -1;
  let weekIndex = 0;
  for (let week = new Date(start); week < to; week = new Date(week.getTime() + 7 * DAY_MS), weekIndex++) {
    // Month label goes in the first week whose days include a 1st-of-month (or the first column).
    let label = '';
    for (let i = 0; i < 7; i++) {
      const d = new Date(week.getTime() + i * DAY_MS);
      if (d >= from && d < to && d.getUTCMonth() !== lastMonth && (d.getUTCDate() <= 7 || lastMonth === -1)) {
        label = MONTHS[d.getUTCMonth()];
        lastMonth = d.getUTCMonth();
        break;
      }
    }
    const monthCell = h('span', { class: 'month' }, label);
    if (label) labels.push({ cell: monthCell, week: weekIndex });
    cells.push(monthCell);
    for (let i = 0; i < 7; i++) {
      const d = new Date(week.getTime() + i * DAY_MS);
      if (d < from || d >= to) { cells.push(h('span', { class: 'day pad' })); continue; }
      const count = data.days[key(d)] || 0;
      const text = `${count ? plural(count, 'contribution') : 'No contributions'} on ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
      cells.push(h('span', { class: 'day', 'data-level': level(count, max), title: text, role: 'img', 'aria-label': text }));
    }
  }
  // Drop a leading partial-month label that would collide with the next one.
  if (labels.length > 1 && labels[1].week - labels[0].week < 3) labels[0].cell.textContent = '';

  const legend = h('div', { class: 'contrib-legend', 'aria-hidden': 'true' },
    'Less', [0, 1, 2, 3, 4].map((l) => h('span', { class: 'day', style: { background: `var(--contrib-${l})` } })), 'More');

  return h('div', null,
    h('h2', { class: 'text-md mb-2', style: { fontSize: '16px', fontWeight: 400 } },
      title || `${plural(data.total, 'contribution')} in the last year`),
    h('div', { class: 'contrib' },
      h('div', { class: 'contrib-scroll' },
        h('div', { class: 'contrib-wrap' },
          h('div', { class: 'contrib-days', 'aria-hidden': 'true' }, h('span'), h('span'), 'Mon', h('span'), 'Wed', h('span'), 'Fri', h('span')),
          h('div', { class: 'contrib-grid' }, cells))),
      h('div', { class: 'contrib-footer' },
        h('span', null, 'Activity from pushes and issues.'),
        legend)));
}
