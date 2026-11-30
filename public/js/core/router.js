import { h, replace } from './dom.js';
import { ApiError } from './api.js';
import { session } from './session.js';

// History-API router.
// A route: { path: '/settings/:section', load: () => import(...), auth: 'required' | 'guest' }
// A page module's default export is `async (ctx) => Node`. It may set on ctx:
//   ctx.title, ctx.breadcrumbs [{label, href}], ctx.localNav (Node), ctx.bare (no header)
const routes = [];
let outlet;
let onRendered = () => {};
let renderToken = 0;
let cleanups = [];

export function defineRoutes(list, { mount, afterRender }) {
  outlet = mount;
  onRendered = afterRender || onRendered;
  for (const r of list) {
    const keys = [];
    // ":name" matches one segment; a trailing "*" matches the rest (params.rest).
    const source = r.path.split('/').map((seg) => {
      if (seg.startsWith(':')) { keys.push(seg.slice(1)); return '([^/]+)'; }
      if (seg === '*') { keys.push('rest'); return '(.+)'; }
      return seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }).join('/');
    routes.push({ ...r, keys, regex: new RegExp(`^${source || '/'}/?$`) });
  }
}

function match(pathname) {
  for (const r of routes) {
    const m = r.regex.exec(pathname);
    if (!m) continue;
    const params = {};
    r.keys.forEach((k, i) => {
      try { params[k] = decodeURIComponent(m[i + 1]); } catch { params[k] = m[i + 1]; }
    });
    return { route: r, params };
  }
  return null;
}

export function navigate(to, { replace: rep = false } = {}) {
  const url = new URL(to, location.origin);
  if (url.origin !== location.origin) { location.href = to; return; }
  const next = url.pathname + url.search + url.hash;
  if (rep) history.replaceState(null, '', next);
  else if (next !== location.pathname + location.search + location.hash) history.pushState(null, '', next);
  render({ scroll: !rep });
}

// quiet: a background re-render (live updates). No skeleton, no focus move, the scroll position is
// kept, and if loading fails the current page simply stays.
export const refresh = ({ quiet = false } = {}) => render({ scroll: false, quiet });

export function loginUrl() {
  const back = location.pathname + location.search;
  return back === '/' || back.startsWith('/login') || back.startsWith('/signup')
    ? '/login' : `/login?return_to=${encodeURIComponent(back)}`;
}

async function render({ scroll = true, quiet = false } = {}) {
  const token = ++renderToken;
  // A quiet re-render keeps the current page's cleanups until the new page is ready,
  // so a failed background refresh leaves the page (and its live updates) as it was.
  const previous = cleanups;
  cleanups = [];
  const runPrevious = () => { for (const fn of previous) { try { fn(); } catch { /* ignore */ } } };
  if (!quiet) runPrevious();

  const found = match(location.pathname);
  const ctx = {
    path: location.pathname,
    query: new URLSearchParams(location.search),
    params: found?.params || {},
    title: 'KEX',
    breadcrumbs: [],
    localNav: null,
    repoNav: null,
    bare: false,
    navigate,
    refresh,
    onCleanup: (fn) => cleanups.push(fn),
    get user() { return session.user; },
    isCurrent: () => token === renderToken,
  };

  if (found?.route.auth === 'required' && !session.user) return navigate(loginUrl(), { replace: true });
  if (found?.route.auth === 'guest' && session.user) return navigate('/', { replace: true });

  // Show a skeleton only if the page is slow, to avoid flashing.
  const slow = quiet ? null : setTimeout(() => {
    if (token === renderToken) replace(outlet, loadingView());
  }, 150);

  let node;
  try {
    if (!found) throw new ApiError(404, 'Not found');
    const mod = await found.route.load();
    node = await mod.default(ctx);
  } catch (err) {
    if (token !== renderToken) { if (quiet) runPrevious(); return; }
    if (quiet) {
      for (const fn of cleanups) { try { fn(); } catch { /* ignore */ } }
      cleanups = previous;
      return;
    }
    if (err instanceof ApiError && err.status === 401) {
      clearTimeout(slow);
      return navigate(loginUrl(), { replace: true });
    }
    const mod = await import('../pages/error.js');
    ctx.breadcrumbs = [];
    ctx.localNav = null;
    ctx.repoNav = null;
    node = mod.default(ctx, err);
  }
  clearTimeout(slow);
  if (token !== renderToken) { if (quiet) runPrevious(); return; }

  document.title = ctx.title === 'KEX' ? 'KEX' : `${ctx.title} · KEX`;
  const keepY = quiet ? window.scrollY : null;
  if (quiet) runPrevious();
  onRendered(ctx);
  replace(outlet, node);
  if (quiet) { window.scrollTo(0, keepY); return; }
  if (scroll && !location.hash) window.scrollTo(0, 0);
  outlet.focus({ preventScroll: true });
}

function loadingView() {
  return h('div', { class: 'container container-narrow', 'aria-busy': 'true' },
    h('span', { class: 'sr-only' }, 'Loading'),
    h('span', { class: 'skeleton skeleton-line', style: { width: '40%', height: '20px' } }),
    h('span', { class: 'skeleton skeleton-line', style: { width: '90%' } }),
    h('span', { class: 'skeleton skeleton-line', style: { width: '75%' } }),
    h('span', { class: 'skeleton skeleton-line', style: { width: '82%' } }));
}

export function startRouter() {
  window.addEventListener('popstate', () => render({ scroll: false }));
  document.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = e.target.closest('a[href]');
    if (!a || a.target || a.hasAttribute('download') || a.dataset.external !== undefined) return;
    const url = new URL(a.href, location.origin);
    if (url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
    if (url.pathname === location.pathname && url.search === location.search && url.hash) return;
    e.preventDefault();
    navigate(url.pathname + url.search + url.hash);
  });
  render();
}
