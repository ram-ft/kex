import { h } from '../../core/dom.js';
import { avatar } from '../../components/avatar.js';
import { relativeTime, formatDateTime } from '../../core/format.js';

// Maps a commit author to a KEX username when the email is a KEX noreply address.
export function authorUsername(author) {
  const m = /^([a-z0-9-]+)@users\.noreply\.kex$/i.exec(author?.email || '');
  return m ? m[1] : null;
}

export function authorBadge(author, size = 20) {
  const user = authorUsername(author);
  const name = user || author?.name || 'unknown';
  return h('span', { class: 'author' },
    avatar(name, { size }),
    user ? h('a', { class: 'bold link-plain', href: `/${user}` }, user) : h('span', { class: 'bold' }, name));
}

export function timeAgo(date) {
  return h('time', { datetime: date, title: formatDateTime(date) }, relativeTime(date));
}

// "Branch" / file-path parameter from a wildcard route: everything after /tree/, /blob/ …
export function specFrom(ctx) {
  return ctx.params.rest || '';
}

// Splits a spec into ref + path using the response from the API (which knows the ref).
export function pathAfterRef(spec, ref) {
  return spec === ref ? '' : spec.slice(ref.length + 1);
}

export function humanSize(bytes) {
  if (bytes < 1024) return `${bytes} Bytes`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
