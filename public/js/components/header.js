import { h, replace } from '../core/dom.js';
import { api } from '../core/api.js';
import { session } from '../core/session.js';
import { navigate } from '../core/router.js';
import { applyTheme, currentTheme } from '../core/theme.js';
import { icon } from './icons.js';
import { avatar } from './avatar.js';
import { dropdown, menuItem, menuDivider, menuHeader } from './dropdown.js';
import { openSearchDialog } from './searchDialog.js';
import { toast } from './toast.js';

// GlobalHeader: breadcrumb context, quick search, notifications,
// user menu, plus an optional local nav row (repository / profile tabs).
export function createHeader(root) {
  let state = { breadcrumbs: [], localNav: null, bare: false };
  let unread = 0;
  let lastCount = 0;

  async function refreshNotifications(force = false) {
    if (!session.user) return;
    if (!force && Date.now() - lastCount < 30_000) return;
    lastCount = Date.now();
    try {
      const r = await api.get('/api/notifications/count');
      if (r.unread !== unread) { unread = r.unread; render(); }
    } catch { /* non-critical */ }
  }

  function crumbs() {
    const list = state.breadcrumbs;
    if (!list.length) return null;
    return h('nav', { class: 'breadcrumbs', 'aria-label': 'Breadcrumbs' },
      list.map((c, i) => {
        const last = i === list.length - 1;
        const cls = last ? 'crumb-last' : '';
        return [
          i > 0 && h('span', { class: 'sep', 'aria-hidden': 'true' }, '/'),
          c.href
            ? h('a', { href: c.href, class: cls, 'aria-current': last ? 'page' : undefined }, c.label)
            : h('span', { class: `crumb ${cls}` }, c.label),
        ];
      }));
  }

  function userMenu(user) {
    const setTheme = async (theme) => {
      applyTheme(theme);
      try {
        await api.patch('/api/user/appearance', { theme });
        session.set({ ...session.user, theme });
      } catch (err) { toast(err.message, { type: 'error' }); }
    };
    const button = h('button', { class: 'avatar-btn', type: 'button', 'aria-label': 'Open user menu' },
      avatar(user.username, { size: 28 }));
    return dropdown({
      button,
      label: 'User menu',
      items: () => [
        menuHeader(h('div', { class: 'flex items-center gap-2' },
          avatar(user.username, { size: 32 }),
          h('div', { class: 'grow' },
            h('div', { class: 'bold truncate' }, user.username),
            user.display_name && h('div', { class: 'muted truncate' }, user.display_name)))),
        menuDivider(),
        menuItem({ label: 'Your profile', icon: icon('person'), href: `/${user.username}` }),
        menuItem({ label: 'Your repositories', icon: icon('repo'), href: `/${user.username}?tab=repositories` }),
        menuItem({ label: 'Your stars', icon: icon('star'), href: `/${user.username}?tab=stars` }),
        menuDivider(),
        menuHeader(h('span', { class: 'muted text-sm bold' }, 'Theme')),
        ...[['system', 'Sync with system', 'monitor'], ['light', 'Light', 'sun'], ['dark', 'Dark', 'moon']].map(([t, label, ic]) =>
          menuItem({ label, icon: icon(ic), checked: currentTheme() === t, onClick: () => setTheme(t) })),
        menuDivider(),
        menuItem({ label: 'Settings', icon: icon('sliders'), href: '/settings/profile' }),
        menuDivider(),
        menuItem({ label: 'Sign out', icon: icon('signOut'), onClick: signOut }),
      ],
    });
  }

  async function signOut() {
    try {
      await api.post('/api/auth/logout');
    } finally {
      session.set(null);
      navigate('/login');
    }
  }

  function render() {
    if (state.bare) { replace(root); return; }
    const user = session.user;
    const searchBtn = h('button', { class: 'header-search', type: 'button', 'aria-label': 'Search, type / to search', onClick: () => openSearchDialog() },
      icon('search'),
      h('span', { class: 'header-search-text' }, 'Search or jump to…'), h('kbd', null, '/'));
    const actions = user
      ? [
        dropdown({
          button: h('button', { class: 'btn btn-invisible btn-icon', type: 'button', 'aria-label': 'Create new…' }, icon('plus')),
          label: 'Create new',
          items: [
            menuItem({ label: 'New repository', icon: icon('repo'), href: '/new' }),
            menuItem({ label: 'New organization', icon: icon('people'), href: '/organizations/new' }),
          ],
        }),
        h('a', {
          class: 'btn btn-invisible btn-icon', href: '/notifications', style: { position: 'relative' },
          'aria-label': unread ? `Notifications (${unread} unread)` : 'Notifications',
        }, icon('inbox'), unread > 0 && h('span', { class: 'notification-dot', 'aria-hidden': 'true' })),
        userMenu(user),
      ]
      : [
        h('a', { class: 'btn btn-invisible btn-sm', href: '/login' }, 'Sign in'),
        h('a', { class: 'btn btn-primary btn-sm', href: '/signup' }, 'Sign up'),
      ];

    replace(root, h('header', { class: 'app-header' },
      h('div', { class: 'app-header-bar' },
        h('div', { class: 'app-header-context' },
          crumbs()),
        h('div', { class: 'app-header-center' }, searchBtn),
        h('div', { class: 'app-header-actions' }, actions)),
      state.localNav && h('div', { class: 'app-header-local' }, state.localNav)));
  }

  // "/" opens search unless the user is typing.
  document.addEventListener('keydown', (e) => {
    if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target;
    if (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName)) return;
    if (document.querySelector('dialog[open]')) return;
    e.preventDefault();
    openSearchDialog();
  });

  session.subscribe(() => { unread = 0; lastCount = 0; render(); refreshNotifications(); });

  return {
    update(next) {
      state = { breadcrumbs: next.breadcrumbs || [], localNav: next.localNav || null, bare: Boolean(next.bare) };
      render();
      refreshNotifications();
    },
    refreshNotifications: () => refreshNotifications(true),
  };
}
