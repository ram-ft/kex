import { h } from '../core/dom.js';
import { icon } from './icons.js';

const STATUS = {
  added: ['A', 'diff-added', 'Added'],
  removed: ['D', 'diff-removed', 'Deleted'],
  modified: ['M', 'diff-modified', 'Modified'],
  renamed: ['R', 'diff-renamed', 'Renamed'],
};

// CodeDiffViewer: unified diff per file with old/new line numbers.
// files: [{ path, old_path, status, binary, additions, deletions, truncated, hunks }]
// options.review (optional) enables inline comments:
//   threads(path, side, line) -> Node | null   (existing comments under a line)
//   onAdd(path, side, line, anchorRow)         (open a comment form after a line)
export function diffViewer(files, { fileHref, review } = {}) {
  return h('div', { class: 'diff-files' }, files.map((f, i) => diffFile(f, i, fileHref, review)));
}

function diffFile(f, index, fileHref, review) {
  const [code, cls, label] = STATUS[f.status] || STATUS.modified;
  const big = f.hunks.reduce((n, hk) => n + hk.lines.length, 0) > 400;
  const body = h('div', { class: 'diff-body', hidden: big || (f.status === 'removed' && f.deletions > 200) });
  const toggle = h('button', { class: 'btn btn-invisible btn-icon btn-sm', type: 'button', 'aria-expanded': String(!body.hidden), 'aria-label': 'Toggle diff' },
    icon(body.hidden ? 'chevronRight' : 'chevronDown'));
  const note = body.hidden ? h('div', { class: 'blob-message' }, 'Large diffs are collapsed. Use the arrow to expand.') : null;
  toggle.addEventListener('click', () => {
    body.hidden = !body.hidden;
    if (note) note.hidden = !body.hidden;
    toggle.setAttribute('aria-expanded', String(!body.hidden));
    toggle.replaceChildren(icon(body.hidden ? 'chevronRight' : 'chevronDown'));
  });

  if (f.binary) body.append(h('div', { class: 'blob-message' }, 'Binary file not shown.'));
  else if (!f.hunks.length) body.append(h('div', { class: 'blob-message' }, f.status === 'renamed' ? 'File renamed without changes.' : 'No content changes.'));
  else {
    const rows = [];
    for (const hunk of f.hunks) {
      rows.push(h('tr', { class: 'diff-hunk' }, h('td', { class: 'line-num', colspan: 2 }), h('td', { class: 'line-code' }, hunk.header)));
      for (const l of hunk.lines) {
        const side = l.type === 'del' ? 'LEFT' : 'RIGHT';
        const line = side === 'LEFT' ? l.old : l.new;
        const canComment = review && l.type !== 'meta' && line;
        const row = h('tr', { class: `diff-${l.type}` },
          h('td', { class: 'line-num' }, l.old ?? ''),
          h('td', { class: 'line-num' }, l.new ?? ''),
          h('td', { class: 'line-code' },
            canComment && h('button', {
              class: 'diff-comment-btn', type: 'button', 'aria-label': `Comment on line ${line}`, title: 'Add a comment',
              onClick: () => review.onAdd(f.path, side, line, row),
            }, icon('plus', { size: 12 })),
            h('span', { class: 'diff-sign', 'aria-hidden': 'true' }, l.type === 'add' ? '+' : l.type === 'del' ? '-' : ' '), l.text || '​'));
        rows.push(row);
        const thread = canComment && review.threads(f.path, side, line);
        if (thread) rows.push(h('tr', { class: 'diff-thread-row' }, h('td', { colspan: 3 }, thread)));
      }
    }
    body.append(h('table', { class: 'diff-table' }, h('tbody', null, rows)));
    if (f.truncated) body.append(h('div', { class: 'blob-message' }, 'Diff truncated: this file has too many changes to show.'));
  }

  return h('section', { class: 'box diff-file mb-3', id: `diff-${index}`, 'data-path': f.path },
    h('div', { class: 'box-header diff-header' },
      toggle,
      h('span', { class: `diff-status ${cls}`, title: label, 'aria-label': label }, code),
      h('span', { class: 'mono truncate grow' }, f.status === 'renamed' ? `${f.old_path} → ${f.path}` : f.path),
      h('span', { class: 'diff-counts' }, h('span', { class: 'diff-add-count' }, `+${f.additions}`), ' ', h('span', { class: 'diff-del-count' }, `−${f.deletions}`)),
      fileHref && f.status !== 'removed' && h('a', { class: 'btn btn-sm', href: fileHref(f.path) }, 'View file')),
    note,
    body);
}
