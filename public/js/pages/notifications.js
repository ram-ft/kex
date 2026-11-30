import { h, replace } from '../core/dom.js';
import { api } from '../core/api.js';
import { relativeTime } from '../core/format.js';
import { icon } from '../components/icons.js';
import { emptyState, withBusy } from '../components/ui.js';
import { toast } from '../components/toast.js';

const FILTERS = [
  { id: 'all', label: 'Inbox', icon: 'inbox' },
  { id: 'unread', label: 'Unread', icon: 'dot' },
  { id: 'done', label: 'Done', icon: 'check' },
];
const REASONS = [
  ['mention', 'Mentioned'],
  ['review_requested', 'Review requested'],
  ['assign', 'Assigned'],
  ['comment', 'Participating'],
  ['subscribed', 'Watching'],
  ['security', 'Security alerts'],
];
const SUBJECT_ICONS = { issue: 'issue', release: 'star', repository: 'repo', commit: 'code' };
const changed = () => window.dispatchEvent(new Event('kex:notifications-changed'));

export default async function notificationsPage(ctx) {
  const filter = FILTERS.some((f) => f.id === ctx.query.get('filter')) ? ctx.query.get('filter') : 'all';
  const reason = REASONS.some(([r]) => r === ctx.query.get('reason')) ? ctx.query.get('reason') : '';
  ctx.title = 'Notifications';
  ctx.breadcrumbs = [{ label: 'Notifications' }];

  const qs = new URLSearchParams({ filter });
  if (reason) qs.set('reason', reason);
  const items = await api.get(`/api/notifications?${qs}`);
  const href = (f, r) => `/notifications?filter=${f}${r ? `&reason=${r}` : ''}`;

  const markAll = h('button', { class: 'btn btn-sm', type: 'button', disabled: !items.some((n) => n.is_unread) }, icon('check'), 'Mark all as read');
  markAll.addEventListener('click', () => withBusy(markAll, async () => {
    try {
      await api.post('/api/notifications/mark-all-read');
      changed();
      ctx.refresh();
    } catch (err) { toast(err.message, { type: 'error' }); }
  }));

  const list = h('div', { class: 'box' },
    h('div', { class: 'box-header' },
      h('span', { class: 'box-title grow' }, FILTERS.find((f) => f.id === filter).label, reason && ` · ${REASONS.find(([r]) => r === reason)[1]}`),
      filter !== 'done' && markAll),
    items.length ? items.map((n) => row(ctx, n)) : emptyState({
      icon: 'inbox',
      title: filter === 'done' ? 'Nothing marked as done' : 'All caught up!',
      message: 'Notifications about issues, releases and mentions in repositories you watch appear here.',
    }));

  return h('div', { class: 'container page' },
    h('div', { class: 'notif-layout' },
      h('nav', { class: 'settings-nav', 'aria-label': 'Notification filters' },
        FILTERS.map((f) => h('a', { class: 'settings-nav-item', href: href(f.id), 'aria-current': f.id === filter && !reason ? 'page' : undefined }, icon(f.icon), f.label)),
        h('div', { class: 'settings-nav-group' }, 'Filters'),
        REASONS.map(([r, label]) => h('a', { class: 'settings-nav-item', href: href(filter === 'done' ? 'all' : filter, r), 'aria-current': reason === r ? 'page' : undefined }, label)),
        h('div', { class: 'settings-nav-group' }, 'Preferences'),
        h('a', { class: 'settings-nav-item', href: '/settings/notifications' }, icon('sliders'), 'Notification settings')),
      h('main', { id: 'main' }, list)));
}

function row(ctx, n) {
  const update = (body, msg) => async () => {
    try {
      await api.patch(`/api/notifications/${n.id}`, body);
      changed();
      if (msg) toast(msg);
      ctx.refresh();
    } catch (err) { toast(err.message, { type: 'error' }); }
  };
  const open = async (e) => {
    if (n.is_unread) {
      e.preventDefault();
      try { await api.patch(`/api/notifications/${n.id}`, { unread: false }); changed(); } catch { /* still navigate */ }
      ctx.navigate(n.url || '/notifications');
    }
  };
  return h('div', { class: ['box-row notif-row', n.is_unread && 'box-row-unread'] },
    icon(SUBJECT_ICONS[n.subject_type] || 'dot', { className: 'muted' }),
    h('div', { class: 'grow' },
      n.repo_name && h('div', { class: 'muted text-sm' }, `${n.repo_owner}/${n.repo_name}`),
      h('a', { class: 'notif-title', href: n.url || '/notifications', onClick: open }, n.title),
      h('div', { class: 'muted text-sm' }, `${n.reason.replace(/_/g, ' ')} · ${relativeTime(n.updated_at)}`)),
    h('div', { class: 'notif-actions' },
      !n.is_done && h('button', {
        class: 'btn btn-sm btn-icon', type: 'button',
        'aria-label': n.is_unread ? 'Mark as read' : 'Mark as unread', title: n.is_unread ? 'Mark as read' : 'Mark as unread',
        onClick: update({ unread: !n.is_unread }),
      }, icon(n.is_unread ? 'eye' : 'dot')),
      h('button', {
        class: 'btn btn-sm btn-icon', type: 'button',
        'aria-label': n.is_done ? 'Move to inbox' : 'Mark as done', title: n.is_done ? 'Move to inbox' : 'Mark as done',
        onClick: update({ done: !n.is_done, unread: false }, n.is_done ? 'Moved to inbox' : 'Marked as done'),
      }, icon(n.is_done ? 'inbox' : 'check'))));
}
