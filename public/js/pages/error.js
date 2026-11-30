import { h } from '../core/dom.js';
import { emptyState } from '../components/ui.js';

// Rendered by the router for unknown routes and failed page loads.
export default function errorPage(ctx, err) {
  const notFound = err?.status === 404;
  ctx.title = notFound ? 'Page not found' : 'Error';
  if (!notFound) console.error(err);
  return h('div', { class: 'container container-narrow page', id: 'main' },
    h('div', { class: 'box', style: { marginTop: '48px' } },
      emptyState({
        icon: notFound ? 'search' : 'alert',
        title: notFound ? 'Page not found' : 'Something went wrong',
        message: notFound
          ? (err?.message && err.message !== 'Not found' ? err.message : 'The page you’re looking for doesn’t exist, or you don’t have access to it.')
          : (err?.message || 'An unexpected error occurred. Try again in a moment.'),
        action: h('div', { class: 'flex gap-2' },
          h('a', { class: 'btn', href: '/' }, 'Go to dashboard'),
          !notFound && h('button', { class: 'btn btn-primary', type: 'button', onClick: () => ctx.refresh() }, 'Try again')),
      })));
}
