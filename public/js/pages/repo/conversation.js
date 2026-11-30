import { h } from '../../core/dom.js';
import { api } from '../../core/api.js';
import { icon } from '../../components/icons.js';
import { avatar } from '../../components/avatar.js';
import { withBusy } from '../../components/ui.js';
import { toast } from '../../components/toast.js';
import { confirmDialog } from '../../components/modal.js';
import { relativeTime, plural } from '../../core/format.js';
import { dropdown, menuItem } from '../../components/dropdown.js';
import {
  labelPill, stateBadge, markdownEditor, sidebarPicker, commentBox, eventItem, reviewItem,
} from '../../components/collab.js';
import { apiBase, repoBase } from '../../components/repo.js';

// Pieces of the issue page: header, sidebar, timeline and comment box.

export function conversationHeader(ctx, repo, item, { subtitle, actions } = {}) {
  const titleEl = h('h1', { class: 'issue-title-h' }, h('span', { class: 'issue-title-text' }, item.title), ' ', h('span', { class: 'issue-number' }, `#${item.number}`));
  const editBtn = item.viewer.can_edit && h('button', { class: 'btn btn-sm', type: 'button' }, 'Edit');
  const head = h('div', { class: 'issue-head' },
    h('div', { class: 'issue-head-row' }, titleEl, h('div', { class: 'issue-head-actions' }, editBtn, actions)),
    h('div', { class: 'issue-meta' }, stateBadge(item),
      h('span', { class: 'muted' }, h('a', { class: 'bold link-plain', href: `/${item.author}` }, item.author || 'ghost'), ' ', subtitle)));
  editBtn?.addEventListener('click', () => {
    const row = head.firstChild;
    const input = h('input', { class: 'form-control', value: item.title, 'aria-label': 'Title', maxlength: 256 });
    const save = h('button', { class: 'btn btn-sm', type: 'submit' }, 'Save');
    const form = h('form', {
      class: 'issue-head-row',
      onSubmit: (e) => {
        e.preventDefault();
        withBusy(save, async () => {
          try {
            await api.patch(`${apiBase(repo)}/issues/${item.number}`, { title: input.value });
            ctx.refresh();
          } catch (err) { toast(err.fields?.title || err.message, { type: 'error' }); }
        });
      },
    }, h('div', { class: 'grow' }, input), save, h('button', { class: 'btn btn-sm btn-invisible', type: 'button', onClick: () => form.replaceWith(row) }, 'Cancel'));
    row.replaceWith(form);
    input.focus();
  });
  return head;
}

export function timelineView(ctx, repo, item, { fileHref } = {}) {
  const me = ctx.user?.username;
  const canModerate = ['maintain', 'admin'].includes(repo.permission);
  const first = commentBox({
    author: item.author, created_at: item.created_at, body: item.body, label: 'opened this', anchor: 'issue-body',
    badge: h('span', { class: 'label' }, 'Author'),
    actions: item.viewer.can_edit ? { onEdit: (body) => api.patch(`${apiBase(repo)}/issues/${item.number}`, { body }) } : null,
  });
  return h('div', { class: 'timeline' }, first, item.timeline.map((t) => {
    if (t.type === 'comment') {
      const mine = me && t.author === me;
      return commentBox({
        ...t, anchor: `comment-${t.id}`,
        badge: t.author === item.author ? h('span', { class: 'label' }, 'Author') : null,
        actions: mine || canModerate ? {
          onEdit: mine ? (body) => api.patch(`${apiBase(repo)}/issues/comments/${t.id}`, { body }) : null,
          onDelete: async () => {
            if (!(await confirmDialog({ title: 'Delete comment?', message: 'This comment will be removed from the conversation.', confirmLabel: 'Delete' }))) return;
            try { await api.del(`${apiBase(repo)}/issues/comments/${t.id}`); ctx.refresh(); } catch (err) { toast(err.message, { type: 'error' }); }
          },
        } : null,
      });
    }
    if (t.type === 'review') return reviewItem(t, { fileHref });
    return eventItem(t);
  }));
}

// Comment box with Close / Reopen. extraButtons: nodes placed before "Comment".
export function commentForm(ctx, repo, item, { closeLabel, reopenable = true } = {}) {
  if (!ctx.user) {
    return h('div', { class: 'box box-body mt-4 text-small' }, h('a', { href: `/login?return_to=${encodeURIComponent(location.pathname)}` }, 'Sign in'), ' to join this conversation.');
  }
  if (!item.viewer.can_comment) return h('p', { class: 'muted mt-4' }, 'This conversation has been locked.');
  const editor = markdownEditor({ placeholder: 'Use Markdown to format your comment' });
  const submit = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Comment');
  const buttons = h('div', { class: 'form-actions mt-2', style: { justifyContent: 'flex-end' } });
  const isOpen = item.state === 'open';
  if (item.viewer.can_close && (isOpen || (reopenable && !item.merged_at))) {
    const setState = (state, state_reason) => async () => {
      const comment = editor.value.trim();
      try {
        if (comment) await api.post(`${apiBase(repo)}/issues/${item.number}/comments`, { body: comment });
        await api.patch(`${apiBase(repo)}/issues/${item.number}`, { state, state_reason });
        ctx.refresh();
      } catch (err) { toast(err.message, { type: 'error' }); }
    };
    if (isOpen && !item.is_pull) {
      const main = h('button', { class: 'btn', type: 'button', onClick: setState('closed', 'completed') }, icon('checkCircle', { className: 'state-done-fg' }), closeLabel || 'Close issue');
      buttons.append(h('div', { class: 'btn-group' }, main, dropdown({
        button: h('button', { class: 'btn btn-icon', type: 'button', 'aria-label': 'More close options' }, icon('chevronDown', { size: 12 })),
        label: 'Close reason',
        items: [
          menuItem({ label: 'Close as completed', icon: icon('checkCircle'), onClick: setState('closed', 'completed') }),
          menuItem({ label: 'Close as not planned', icon: icon('x'), onClick: setState('closed', 'not_planned') }),
        ],
      })));
    } else if (isOpen) {
      buttons.append(h('button', { class: 'btn', type: 'button', onClick: setState('closed', 'completed') }, icon('pull', { className: 'state-closed-fg' }), closeLabel || 'Close pull request'));
    } else {
      buttons.append(h('button', { class: 'btn', type: 'button', onClick: setState('open') }, item.is_pull ? 'Reopen pull request' : 'Reopen issue'));
    }
  }
  buttons.append(submit);
  return h('form', {
    class: 'comment-form timeline-item',
    onSubmit: (e) => {
      e.preventDefault();
      if (!editor.value.trim()) return editor.textarea.focus();
      withBusy(submit, async () => {
        try {
          await api.post(`${apiBase(repo)}/issues/${item.number}/comments`, { body: editor.value });
          ctx.refresh();
        } catch (err) { toast(err.fields?.body || err.message, { type: 'error' }); }
      });
    },
  },
  h('a', { href: `/${ctx.user.username}`, class: 'timeline-avatar' }, avatar(ctx.user.username, { size: 40 })),
  h('div', { class: 'comment grow' }, h('div', { class: 'comment-header' }, h('strong', null, 'Add a comment')), h('div', { class: 'comment-form-body' }, editor.el, buttons)));
}

// Sidebar: assignees, labels, milestone (+ extra sections such as reviewers).
export function issueSidebar(ctx, repo, item, extra = []) {
  const can = item.viewer.can_triage;
  const patch = (body) => api.patch(`${apiBase(repo)}/issues/${item.number}`, body);
  return h('aside', { class: 'issue-sidebar', 'aria-label': 'Details' },
    ...extra,
    sidebarPicker({
      title: 'Assignees', canEdit: can, selected: item.assignees, emptyText: 'No one assigned',
      renderValue: (vals) => h('ul', { class: 'sidebar-people' }, vals.map((u) => h('li', null, h('a', { class: 'link-plain bold', href: `/${u}` }, avatar(u, { size: 20 }), ` ${u}`)))),
      load: async () => (await api.get(`${apiBase(repo)}/assignees`)).map((a) => ({
        value: a.username, label: `${a.username} ${a.display_name || ''}`,
        render: () => h('span', { class: 'flex items-center gap-2' }, avatar(a.username, { size: 20 }), h('strong', null, a.username), a.display_name && h('span', { class: 'muted' }, a.display_name)),
      })),
      onApply: (assignees) => patch({ assignees }),
    }),
    labelsPicker(repo, item, can, (labels) => patch({ labels })),
    milestonePicker(repo, item, can, (id) => patch({ milestone_id: id })),
    h('section', { class: 'sidebar-picker' },
      h('div', { class: 'sidebar-picker-head' }, h('h3', null, plural(item.participants.length, 'participant'))),
      h('div', { class: 'contributors' }, item.participants.map((p) => h('a', { href: `/${p}`, title: p }, avatar(p, { size: 26 }))))));
}

function labelsPicker(repo, item, canEdit, save) {
  let all = null;
  return sidebarPicker({
    title: 'Labels', canEdit, selected: item.labels.map((l) => l.name), emptyText: 'None yet',
    renderValue: (vals) => h('div', { class: 'sidebar-labels' }, vals.map((name) => {
      const l = all?.find((x) => x.name === name) || item.labels.find((x) => x.name === name) || { name, color: 'cccccc' };
      return labelPill(l, { href: `${repoBase(repo)}/${item.is_pull ? 'pulls' : 'issues'}?labels=${encodeURIComponent(name)}` });
    })),
    load: async () => {
      all = await api.get(`${apiBase(repo)}/labels`);
      return all.map((l) => ({ value: l.name, label: `${l.name} ${l.description}`, render: () => h('span', { class: 'picker-label' }, h('span', { class: 'label-swatch', style: { background: `#${l.color}` } }), h('span', null, h('strong', null, l.name), l.description && h('span', { class: 'muted text-sm', style: { display: 'block' } }, l.description))) }));
    },
    onApply: save,
  });
}

function milestonePicker(repo, item, canEdit, save) {
  let all = null;
  return sidebarPicker({
    title: 'Milestone', canEdit, multi: false, selected: item.milestone ? [String(item.milestone.id)] : [], emptyText: 'No milestone',
    renderValue: ([id]) => {
      const m = all?.find((x) => String(x.id) === id) || item.milestone;
      return h('a', { class: 'link-plain bold', href: `${repoBase(repo)}/milestones` }, icon('history', { size: 14 }), ` ${m?.title || 'Milestone'}`);
    },
    load: async () => {
      all = await api.get(`${apiBase(repo)}/milestones`);
      return all.map((m) => ({ value: String(m.id), label: m.title }));
    },
    onApply: ([id]) => save(id ? Number(id) : null),
  });
}

export function openedSubtitle(item) {
  return [`opened this ${item.is_pull ? 'pull request' : 'issue'} ${relativeTime(item.created_at)}`, ` · ${plural(item.comments_count, 'comment')}`];
}

