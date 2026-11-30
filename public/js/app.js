import { defineRoutes, startRouter } from './core/router.js';
import { session } from './core/session.js';
import { applyTheme, storedTheme } from './core/theme.js';
import { h } from './core/dom.js';
import { createHeader } from './components/header.js';
import { createSidebar } from './components/sidebar.js';
import { autoEnhanceSelects } from './components/select.js';

applyTheme(storedTheme());

const header = createHeader(document.getElementById('header-root'));
const sidebar = createSidebar(document.getElementById('sidebar-root'));
autoEnhanceSelects(document.body);
const footer = h('footer', { class: 'app-footer' },
  h('span', null, `© ${new Date().getFullYear()} KEX contributors`),
  h('span', null, 'Open-source, self-hosted code hosting'),
  h('a', { href: '/api/health', 'data-external': '' }, 'Status'));
document.body.insertBefore(footer, document.getElementById('toast-root'));

// Other modules ask the header to recount unread notifications through this event.
window.addEventListener('kex:notifications-changed', () => header.refreshNotifications());

const page = (name) => () => import(`./pages/${name}.js`);

defineRoutes([
  { path: '/', load: page('dashboard'), auth: 'required' },
  { path: '/login', load: page('auth'), auth: 'guest' },
  { path: '/signup', load: page('auth'), auth: 'guest' },
  { path: '/login/finish', load: page('auth'), auth: 'guest' },
  { path: '/login/forgot', load: page('auth'), auth: 'guest' },
  { path: '/login/reset', load: page('auth'), auth: 'guest' },
  { path: '/notifications', load: page('notifications'), auth: 'required' },
  { path: '/search', load: page('search') },
  { path: '/settings', load: page('settings'), auth: 'required' },
  { path: '/settings/:section', load: page('settings'), auth: 'required' },
  { path: '/new', load: page('newRepo'), auth: 'required' },
  { path: '/explore', load: page('explore') },
  { path: '/packages/:owner/:name', load: page('packages') },
  { path: '/organizations/new', load: page('orgAdmin'), auth: 'required' },
  { path: '/organizations/:org/settings', load: page('orgAdmin'), auth: 'required' },
  { path: '/orgs/:org/teams/:team', load: page('orgAdmin'), auth: 'required' },
  { path: '/:username', load: page('profile') },
  { path: '/:owner/:repo', load: page('repo/code') },
  { path: '/:owner/:repo/tree/*', load: page('repo/code') },
  { path: '/:owner/:repo/blob/*', load: page('repo/blob') },
  { path: '/:owner/:repo/commits', load: page('repo/commits') },
  { path: '/:owner/:repo/commits/*', load: page('repo/commits') },
  { path: '/:owner/:repo/commit/:sha', load: page('repo/commit') },
  { path: '/:owner/:repo/branches', load: page('repo/refs') },
  { path: '/:owner/:repo/tags', load: page('repo/refs') },
  { path: '/:owner/:repo/new', load: page('repo/editor'), auth: 'required' },
  { path: '/:owner/:repo/new/*', load: page('repo/editor'), auth: 'required' },
  { path: '/:owner/:repo/edit/*', load: page('repo/editor'), auth: 'required' },
  { path: '/:owner/:repo/upload', load: page('repo/upload'), auth: 'required' },
  { path: '/:owner/:repo/upload/*', load: page('repo/upload'), auth: 'required' },
  { path: '/:owner/:repo/issues', load: page('repo/issues') },
  { path: '/:owner/:repo/issues/new', load: page('repo/issueNew'), auth: 'required' },
  { path: '/:owner/:repo/issues/:number', load: page('repo/issue') },
  { path: '/:owner/:repo/labels', load: page('repo/labels') },
  { path: '/:owner/:repo/milestones', load: page('repo/labels') },
  { path: '/:owner/:repo/releases', load: page('repo/releases') },
  { path: '/:owner/:repo/releases/new', load: page('repo/releases'), auth: 'required' },
  { path: '/:owner/:repo/releases/edit/:id', load: page('repo/releases'), auth: 'required' },
  { path: '/:owner/:repo/releases/tag/*', load: page('repo/releases') },
  { path: '/:owner/:repo/wiki', load: page('repo/wiki') },
  { path: '/:owner/:repo/wiki/_new', load: page('repo/wiki'), auth: 'required' },
  { path: '/:owner/:repo/wiki/:slug', load: page('repo/wiki') },
  { path: '/:owner/:repo/wiki/:slug/edit', load: page('repo/wiki'), auth: 'required' },
  { path: '/:owner/:repo/wiki/:slug/history', load: page('repo/wiki') },
  { path: '/:owner/:repo/actions', load: page('repo/actions') },
  { path: '/:owner/:repo/actions/runs/:run', load: page('repo/actions') },
  { path: '/:owner/:repo/insights', load: page('repo/insights') },
  { path: '/:owner/:repo/projects', load: page('repo/projects') },
  { path: '/:owner/:repo/projects/:number', load: page('repo/projects') },
  { path: '/:owner/:repo/settings', load: page('repo/settings'), auth: 'required' },
  { path: '/:owner/:repo/settings/:section', load: page('repo/settings'), auth: 'required' },
], {
  mount: document.getElementById('app'),
  afterRender(ctx) {
    header.update(ctx);
    sidebar.update(ctx);
    footer.hidden = ctx.bare;
  },
});

await session.load();
startRouter();
