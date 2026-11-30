import { h } from '../core/dom.js';
import { icon } from './icons.js';
import { avatar } from './avatar.js';
import { relativeTime, compactNumber } from '../core/format.js';

// Hues for common languages (an independent KEX palette).
const LANG_COLORS = {
  JavaScript: '#e8d44d', TypeScript: '#3178c6', Python: '#3572a5', Rust: '#c46a3a', Go: '#00add8',
  C: '#6e6e6e', 'C++': '#f34b7d', Java: '#b07219', Ruby: '#a91401', PHP: '#4f5d95', Shell: '#89e051',
  HTML: '#e34c26', CSS: '#663399', Kotlin: '#a97bff', Swift: '#f05138',
};

export function languageDot(lang) {
  return h('span', { class: 'lang-dot', style: { background: LANG_COLORS[lang] || 'var(--fg-subtle)' } });
}

export function repoListItem(r) {
  return h('li', { class: 'list-item' },
    h('div', { class: 'grow' },
      h('h3', { class: 'list-item-title' },
        h('a', { href: `/${r.owner}/${r.name}` }, r.name),
        h('span', { class: 'label' }, r.visibility === 'private' ? 'Private' : 'Public'),
        r.is_archived && h('span', { class: 'label', style: { color: 'var(--attention-fg)', borderColor: 'currentColor' } }, 'Archived')),
      r.description && h('p', { class: 'list-item-desc' }, r.description),
      h('div', { class: 'list-item-meta' },
        r.primary_language && h('span', null, languageDot(r.primary_language), r.primary_language),
        r.stars_count > 0 && h('span', null, icon('star', { size: 14 }), compactNumber(r.stars_count)),
        h('span', null, `Updated ${relativeTime(r.updated_at)}`))));
}

export function userListItem(u) {
  return h('li', { class: 'list-item' },
    h('a', { href: `/${u.username}` }, avatar(u.username, { size: 40 })),
    h('div', { class: 'grow' },
      h('div', { class: 'flex items-center gap-2', style: { flexWrap: 'wrap' } },
        u.display_name && h('a', { class: 'link-plain bold', href: `/${u.username}`, style: { fontSize: '16px' } }, u.display_name),
        h('a', { class: u.display_name ? 'link-muted' : 'link-plain bold', href: `/${u.username}` }, u.username)),
      u.bio && h('p', { class: 'list-item-desc' }, u.bio)));
}
