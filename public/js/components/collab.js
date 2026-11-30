import { h, replace } from '../core/dom.js';
import { icon } from './icons.js';
import { avatar } from './avatar.js';
import { spinner, withBusy } from './ui.js';
import { renderMarkdown } from '../core/markdown.js';
import { relativeTime, formatDateTime } from '../core/format.js';
import { toast } from './toast.js';

// ───────────── Labels ─────────────
export function labelPill(label, { href } = {}) {
  const hex = label.color || 'cccccc';
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  const light = (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.6;
  const props = {
    class: 'issue-label',
    style: { background: `#${hex}`, color: light ? '#1f2328' : '#ffffff', borderColor: light ? 'rgba(31,35,40,.15)' : 'transparent' },
    title: label.description || label.name,
  };
  return href ? h('a', { ...props, href }, label.name) : h('span', props, label.name);
}

// ───────────── State badges and icons ─────────────
export function stateInfo(item) {
  if (item.is_pull) {
    if (item.merged_at) return { cls: 'state-merged', icon: 'pull', label: 'Merged' };
    if (item.state === 'closed') return { cls: 'state-closed', icon: 'pull', label: 'Closed' };
    if (item.is_draft) return { cls: 'state-draft', icon: 'pull', label: 'Draft' };
    return { cls: 'state-open', icon: 'pull', label: 'Open' };
  }
  if (item.state === 'open') return { cls: 'state-open', icon: 'issue', label: 'Open' };
  if (item.state_reason === 'not_planned') return { cls: 'state-draft', icon: 'issue', label: 'Closed' };
  return { cls: 'state-done', icon: 'checkCircle', label: 'Closed' };
}

export function stateBadge(item) {
  const s = stateInfo(item);
  return h('span', { class: `state-badge ${s.cls}` }, icon(s.icon), s.label);
}

export function stateIcon(item) {
  const s = stateInfo(item);
  return h('span', { class: `state-icon ${s.cls}`, title: s.label, 'aria-label': s.label, role: 'img' }, icon(s.icon));
}

// ───────────── Markdown editor (Write / Preview) ─────────────
export function markdownEditor({ value = '', placeholder = 'Leave a comment', rows = 6, label = 'Comment body', autofocus = false } = {}) {
  const textarea = h('textarea', { class: 'form-control md-textarea', rows, placeholder, 'aria-label': label });
  textarea.value = value;
  const preview = h('div', { class: 'md-preview', hidden: true });
  const tabs = h('div', { class: 'md-tabs', role: 'tablist' },
    ['Write', 'Preview'].map((name) => h('button', {
      type: 'button', role: 'tab', class: 'md-tab', 'aria-selected': String(name === 'Write'),
      onClick: () => {
        tabs.querySelectorAll('button').forEach((b) => b.setAttribute('aria-selected', String(b.textContent === name)));
        textarea.hidden = name !== 'Write';
        preview.hidden = name === 'Write';
        if (name === 'Preview') replace(preview, textarea.value.trim() ? renderMarkdown(textarea.value) : h('p', { class: 'muted' }, 'Nothing to preview'));
        else textarea.focus();
      },
    }, name)));
  const el = h('div', { class: 'md-editor' }, tabs, h('div', { class: 'md-body' }, textarea, preview),
    h('div', { class: 'md-footer muted text-sm' }, icon('book', { size: 12 }), ' Markdown is supported'));
  if (autofocus) queueMicrotask(() => textarea.focus());
  // Ctrl/Cmd+Enter submits the closest form.
  textarea.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); el.closest('form')?.requestSubmit(); }
  });
  return {
    el,
    textarea,
    get value() { return textarea.value; },
    set value(v) { textarea.value = v; },
    reset() { textarea.value = ''; tabs.querySelector('button').click(); },
  };
}

// ───────────── Sidebar picker (labels, assignees, milestone, reviewers) ─────────────
// load() -> [{ value, label, render? }]; selected: array of values; onApply(values) saves.
export function sidebarPicker({ title, canEdit, selected, multi = true, renderValue, emptyText, load, onApply }) {
  let current = [...selected];
  const valueBox = h('div', { class: 'sidebar-value' });
  const draw = () => replace(valueBox, current.length ? renderValue(current) : h('span', { class: 'muted text-small' }, emptyText));
  draw();
  const menu = h('div', { class: 'menu picker-menu', hidden: true, 'data-align': 'right' });
  const gear = canEdit && h('button', { class: 'btn btn-invisible btn-icon btn-sm', type: 'button', 'aria-label': `Edit ${title.toLowerCase()}`, 'aria-haspopup': 'true' }, icon('sliders'));
  const section = h('section', { class: 'sidebar-picker' },
    h('div', { class: 'sidebar-picker-head' }, h('h3', null, title), gear && h('div', { class: 'dropdown' }, gear, menu)),
    valueBox);
  if (!gear) return section;

  let options = null;
  let pending = null;
  const filter = h('input', { class: 'form-control form-control-sm', type: 'search', placeholder: 'Filter', 'aria-label': `Filter ${title.toLowerCase()}` });
  const list = h('div', { class: 'picker-list', role: 'listbox', 'aria-multiselectable': String(multi) });
  function drawList() {
    if (!options) return replace(list, h('div', { class: 'menu-header muted flex items-center gap-2' }, spinner(14), 'Loading…'));
    const q = filter.value.trim().toLowerCase();
    const shown = options.filter((o) => o.label.toLowerCase().includes(q));
    replace(list, shown.length ? shown.map((o) => h('button', {
      type: 'button', class: 'menu-item', role: 'option', 'aria-selected': String(pending.has(o.value)),
      onClick: () => {
        if (multi) { if (pending.has(o.value)) pending.delete(o.value); else pending.add(o.value); }
        else { const had = pending.has(o.value); pending.clear(); if (!had) pending.add(o.value); }
        drawList();
        if (!multi) close();
      },
    }, h('span', { class: 'ref-check' }, pending.has(o.value) ? icon('check', { size: 14 }) : null), o.render ? o.render() : o.label))
      : h('div', { class: 'menu-header muted' }, 'No matches'));
  }
  const onOutside = (e) => { if (!section.contains(e.target)) close(); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  async function close() {
    if (menu.hidden) return;
    menu.hidden = true;
    document.removeEventListener('pointerdown', onOutside, true);
    document.removeEventListener('keydown', onKey, true);
    const next = [...pending];
    const changed = next.length !== current.length || next.some((v) => !current.includes(v));
    if (!changed) return;
    try {
      await onApply(next);
      current = next;
      draw();
    } catch (err) { toast(err.fields ? Object.values(err.fields)[0] : err.message, { type: 'error' }); }
  }
  gear.addEventListener('click', async () => {
    if (!menu.hidden) return close();
    pending = new Set(current);
    replace(menu, h('div', { class: 'menu-header bold' }, multi ? `Apply ${title.toLowerCase()}` : `Set ${title.toLowerCase()}`), h('div', { class: 'ref-menu-filter' }, filter), list);
    filter.value = '';
    menu.hidden = false;
    document.addEventListener('pointerdown', onOutside, true);
    document.addEventListener('keydown', onKey, true);
    drawList();
    filter.focus();
    if (!options) {
      try { options = await load(); } catch (err) { options = []; toast(err.message, { type: 'error' }); }
      drawList();
    }
  });
  filter.addEventListener('input', drawList);
  return section;
}

// ───────────── Timeline ─────────────
const EVENT_TEXT = {
  labeled: (d) => ['added the ', h('strong', null, d.label), ' label'],
  unlabeled: (d) => ['removed the ', h('strong', null, d.label), ' label'],
  assigned: (d) => ['assigned ', h('a', { class: 'bold link-plain', href: `/${d.user}` }, d.user)],
  unassigned: (d) => ['unassigned ', h('a', { class: 'bold link-plain', href: `/${d.user}` }, d.user)],
  milestoned: (d) => ['added this to the ', h('strong', null, d.milestone), ' milestone'],
  demilestoned: () => ['removed this from a milestone'],
  renamed: (d) => ['changed the title ', h('del', null, d.from), ' ', h('strong', null, d.to)],
  closed: (d) => [d.reason === 'not_planned' ? 'closed this as not planned' : 'closed this'],
  reopened: () => ['reopened this'],
  merged: () => ['merged this'],
  committed: (d) => [`pushed ${d.commits || 'new'} commit${d.commits === 1 ? '' : 's'} `, h('code', null, String(d.after || '').slice(0, 7))],
  head_ref_force_pushed: (d) => ['force-pushed the branch to ', h('code', null, String(d.after || '').slice(0, 7))],
  review_requested: (d) => ['requested a review from ', h('a', { class: 'bold link-plain', href: `/${d.user}` }, d.user)],
  review_request_removed: (d) => ['removed the review request for ', h('strong', null, d.user)],
  review_dismissed: (d) => ['dismissed stale approvals: ', d.reason || ''],
  converted_to_draft: () => ['marked this pull request as draft'],
  ready_for_review: () => ['marked this pull request as ready for review'],
};
const EVENT_ICON = { labeled: 'tag', unlabeled: 'tag', assigned: 'person', unassigned: 'person', milestoned: 'history', demilestoned: 'history', renamed: 'edit', closed: 'checkCircle', reopened: 'issue', merged: 'pull', committed: 'commit', head_ref_force_pushed: 'commit', review_requested: 'eye', review_request_removed: 'eye', review_dismissed: 'x', converted_to_draft: 'pull', ready_for_review: 'eye' };

function time(date) {
  return h('time', { datetime: date, title: formatDateTime(date) }, relativeTime(date));
}

// A comment box. actions: optional { onEdit(body) -> Promise, onDelete() -> Promise }
export function commentBox({ id, author, created_at, updated_at, body, label = 'commented', badge, actions, anchor }) {
  const content = h('div', { class: 'comment-body' }, body?.trim() ? renderMarkdown(body) : h('p', { class: 'muted fst-italic' }, 'No description provided.'));
  const edited = updated_at && created_at && new Date(updated_at) - new Date(created_at) > 60_000;
  const tools = actions && h('div', { class: 'comment-tools' },
    actions.onEdit && h('button', { class: 'btn btn-invisible btn-sm', type: 'button', onClick: startEdit }, 'Edit'),
    actions.onDelete && h('button', { class: 'btn btn-invisible btn-sm', type: 'button', style: { color: 'var(--danger-fg)' }, onClick: actions.onDelete }, 'Delete'));
  const box = h('div', { class: 'timeline-item timeline-comment', id: anchor },
    h('a', { href: `/${author}`, class: 'timeline-avatar' }, avatar(author || 'ghost', { size: 40 })),
    h('div', { class: 'comment' },
      h('div', { class: 'comment-header' },
        h('span', { class: 'grow' },
          author ? h('a', { class: 'bold link-plain', href: `/${author}` }, author) : h('strong', null, 'ghost'), ` ${label} `,
          h('a', { class: 'link-muted', href: `#${anchor || ''}` }, time(created_at)), edited ? h('span', { class: 'muted' }, ' · edited') : null),
        badge, tools),
      content));
  function startEdit() {
    const editor = markdownEditor({ value: body, label: 'Edit comment' });
    const save = h('button', { class: 'btn btn-primary btn-sm', type: 'submit' }, 'Update comment');
    const form = h('form', {
      class: 'comment-edit',
      onSubmit: (e) => {
        e.preventDefault();
        withBusy(save, async () => {
          try {
            await actions.onEdit(editor.value);
            body = editor.value;
            replace(content, renderMarkdown(body));
            form.replaceWith(content);
          } catch (err) { toast(err.fields ? Object.values(err.fields)[0] : err.message, { type: 'error' }); }
        });
      },
    }, editor.el, h('div', { class: 'form-actions mt-2', style: { justifyContent: 'flex-end' } },
      h('button', { class: 'btn btn-sm', type: 'button', onClick: () => form.replaceWith(content) }, 'Cancel'), save));
    content.replaceWith(form);
    editor.textarea.focus();
  }
  void id;
  return box;
}

export function eventItem(e) {
  const text = EVENT_TEXT[e.kind];
  return h('div', { class: 'timeline-item timeline-event' },
    h('span', { class: `timeline-badge ${e.kind === 'merged' ? 'state-merged' : e.kind === 'closed' ? 'state-done' : e.kind === 'reopened' ? 'state-open' : ''}` }, icon(EVENT_ICON[e.kind] || 'dot', { size: 14 })),
    h('div', { class: 'timeline-event-text' },
      e.actor && h('a', { class: 'bold link-plain', href: `/${e.actor}` }, avatar(e.actor, { size: 20 }), ' ', e.actor), ' ',
      text ? text(e.data || {}) : e.kind.replace(/_/g, ' '), ' ', h('span', { class: 'muted' }, time(e.created_at))));
}

const REVIEW_LABEL = { approved: 'approved these changes', changes_requested: 'requested changes', commented: 'reviewed', dismissed: 'reviewed (dismissed)' };

export function reviewItem(r, { fileHref } = {}) {
  const color = r.state === 'approved' ? 'state-open' : r.state === 'changes_requested' ? 'state-closed' : '';
  const comments = r.comments.filter((c) => !c.in_reply_to);
  return h('div', { class: 'timeline-item timeline-review' },
    h('span', { class: `timeline-badge ${color}` }, icon(r.state === 'approved' ? 'check' : r.state === 'changes_requested' ? 'alert' : 'eye', { size: 14 })),
    h('div', { class: 'grow', style: { minWidth: 0 } },
      h('div', { class: 'timeline-event-text' },
        h('a', { class: 'bold link-plain', href: `/${r.author}` }, avatar(r.author || 'ghost', { size: 20 }), ' ', r.author), ` ${REVIEW_LABEL[r.state] || 'reviewed'} `, h('span', { class: 'muted' }, time(r.created_at))),
      (r.body?.trim() || comments.length > 0) && h('div', { class: 'comment review-box' },
        r.body?.trim() && h('div', { class: 'comment-body' }, renderMarkdown(r.body)),
        comments.map((c) => h('div', { class: 'review-thread' },
          h('div', { class: 'review-thread-path mono text-sm' }, fileHref ? h('a', { class: 'link-plain', href: fileHref(c) }, `${c.path}:${c.line}`) : `${c.path}:${c.line}`,
            c.is_resolved && h('span', { class: 'label', style: { marginLeft: '8px' } }, 'Resolved')),
          threadComment(c),
          r.comments.filter((x) => x.in_reply_to === c.id).map(threadComment))))));
}

export function threadComment(c) {
  return h('div', { class: 'thread-comment' },
    avatar(c.author || 'ghost', { size: 20 }),
    h('div', { class: 'grow', style: { minWidth: 0 } },
      h('div', { class: 'text-sm' }, h('a', { class: 'bold link-plain', href: `/${c.author}` }, c.author), ' ', h('span', { class: 'muted' }, time(c.created_at))),
      h('div', { class: 'comment-body compact' }, renderMarkdown(c.body))));
}
