import { h } from '../../core/dom.js';
import { api, ApiError } from '../../core/api.js';
import { icon } from '../../components/icons.js';
import { emptyState, withBusy, spinner } from '../../components/ui.js';
import { confirmDialog, openModal } from '../../components/modal.js';
import { toast } from '../../components/toast.js';
import { field, showErrors } from '../../components/form.js';
import { markdownEditor } from '../../components/collab.js';
import { renderMarkdown } from '../../core/markdown.js';
import { loadRepoPage, repoPage, repoTitle, apiBase, repoBase, copyButton } from '../../components/repo.js';
import { authorBadge, timeAgo } from './common.js';

// /wiki, /wiki/_new, /wiki/:slug, /wiki/:slug/edit, /wiki/:slug/history
export default async function wikiPage(ctx) {
  const repo = await loadRepoPage(ctx, 'wiki');
  const index = await api.get(`${apiBase(repo)}/wiki`);
  const base = `${repoBase(repo)}/wiki`;
  const slug = ctx.params.slug;
  const mode = ctx.path.endsWith('/_new') ? 'new' : ctx.path.endsWith('/edit') ? 'edit' : ctx.path.endsWith('/history') ? 'history' : 'view';
  ctx.title = `${slug ? slug.replace(/-/g, ' ') : 'Wiki'} · ${repo.full_name} Wiki`;

  const sidebar = h('aside', { class: 'wiki-sidebar' },
    h('div', { class: 'box' },
      h('div', { class: 'box-header' }, h('span', { class: 'box-title grow' }, `Pages `, h('span', { class: 'counter' }, String(index.pages.length)))),
      index.pages.length ? index.pages.map((p) => h('a', { class: ['box-row wiki-page-link', p.slug === slug && 'active'], href: `${base}/${encodeURIComponent(p.slug)}` }, icon('file', { size: 14 }), p.title))
        : h('div', { class: 'box-row muted text-small' }, 'No pages yet')),
    h('div', { class: 'box box-body mt-3' },
      h('div', { class: 'text-small bold mb-2' }, 'Clone this wiki locally'),
      h('div', { class: 'clone-url' }, h('input', { class: 'form-control form-control-sm mono', readonly: true, value: repo.clone_url.replace(/\.repo$/, '.wiki.repo'), 'aria-label': 'Wiki clone URL' }),
        copyButton(repo.clone_url.replace(/\.repo$/, '.wiki.repo'), 'Copy wiki clone URL'))));

  let main;
  if (mode === 'new' || mode === 'edit') {
    if (!index.can_edit) throw new ApiError(403, 'You need write access to edit this wiki.');
    let page = null;
    if (mode === 'edit') page = await api.get(`${apiBase(repo)}/wiki/pages/${encodeURIComponent(slug)}`);
    const title = field({ name: 'title', label: 'Title', value: page?.title || ctx.query.get('title') || (index.pages.length ? '' : 'Home') });
    const editor = markdownEditor({ value: page?.content || '', rows: 18, label: 'Page content', placeholder: 'Write the page in Markdown' });
    const message = h('input', { class: 'form-control', placeholder: 'Edit message (optional)', 'aria-label': 'Edit message' });
    const banner = h('div', { class: 'mb-3' });
    const save = h('button', { class: 'btn btn-primary', type: 'submit' }, mode === 'new' ? 'Save page' : 'Save changes');
    main = h('form', {
      novalidate: true,
      onSubmit: (e) => {
        e.preventDefault();
        withBusy(save, async () => {
          try {
            const r = await api.put(`${apiBase(repo)}/wiki/pages/${mode === 'new' ? '_new' : encodeURIComponent(slug)}`,
              { title: title.input.value, content: editor.value, message: message.value, parent_sha: index.tip });
            toast('Page saved');
            ctx.navigate(`${base}/${encodeURIComponent(r.slug)}`);
          } catch (err) { showErrors(err, { title }, banner); }
        });
      },
    }, h('h1', { class: 'wiki-title mb-3' }, mode === 'new' ? 'Create new page' : `Editing ${page.title}`),
    mode === 'new' && autoWikiCard(ctx, repo, index), banner, title.group, editor.el,
    h('div', { class: 'form-group mt-3' }, message),
    h('div', { class: 'form-actions' }, save, h('a', { class: 'btn', href: page ? `${base}/${encodeURIComponent(slug)}` : base }, 'Cancel')));
    queueMicrotask(() => (mode === 'new' ? title.input : editor.textarea).focus());
  } else if (mode === 'history') {
    const commits = await api.get(`${apiBase(repo)}/wiki/pages/${encodeURIComponent(slug)}/history`);
    main = h('div', null, h('h1', { class: 'wiki-title mb-3' }, `History of ${slug.replace(/-/g, ' ')}`),
      h('div', { class: 'box' }, commits.map((c) => h('div', { class: 'box-row' },
        authorBadge(c.author, 20), h('a', { class: 'grow link-plain', href: `${base}/${encodeURIComponent(slug)}?sha=${c.sha}` }, c.subject),
        h('span', { class: 'muted text-sm' }, timeAgo(c.committer.date)), h('span', { class: 'mono text-sm muted' }, c.sha.slice(0, 7))))));
  } else {
    const target = slug || (index.pages.find((p) => p.slug === 'Home') || index.pages[0])?.slug;
    if (!target) {
      main = h('div', { class: 'box' }, emptyState({
        icon: 'book', title: 'Welcome to the wiki!', message: 'Wikis provide a place in your repository to lay out the roadmap of your project, show the current status, and document software better.',
        action: index.can_edit && h('div', { class: 'wiki-empty-actions' },
          h('button', { class: 'btn btn-primary btn-sm', type: 'button', onClick: () => openAutoWiki(ctx, repo, index) }, icon('book', { size: 14 }), 'Auto wiki'),
          h('a', { class: 'btn btn-sm', href: `${base}/_new` }, 'Create a page manually')),
      }));
    } else {
      const sha = ctx.query.get('sha');
      const page = await api.get(`${apiBase(repo)}/wiki/pages/${encodeURIComponent(target)}${sha ? `?sha=${encodeURIComponent(sha)}` : ''}`);
      main = h('article', null,
        h('div', { class: 'wiki-head' },
          h('h1', { class: 'wiki-title grow' }, page.title),
          index.can_edit && !sha && h('a', { class: 'btn btn-sm', href: `${base}/${encodeURIComponent(page.slug)}/edit` }, 'Edit'),
          index.can_edit && h('a', { class: 'btn btn-sm btn-primary', href: `${base}/_new` }, 'New page'),
          index.can_edit && !sha && h('button', {
            class: 'btn btn-sm btn-danger', type: 'button',
            onClick: async () => {
              if (!(await confirmDialog({ title: `Delete ${page.title}?`, message: 'The page is removed from the wiki. Its history stays in the wiki repository.', confirmLabel: 'Delete page' }))) return;
              try { await api.del(`${apiBase(repo)}/wiki/pages/${encodeURIComponent(page.slug)}`); toast('Page deleted'); ctx.navigate(base); } catch (err) { toast(err.message, { type: 'error' }); }
            },
          }, 'Delete')),
        h('p', { class: 'muted text-small mb-3' },
          sha ? ['Viewing an older revision · ', h('a', { href: `${base}/${encodeURIComponent(page.slug)}` }, 'Latest version')]
            : page.latest_commit && [page.latest_commit.author.name, ' edited this page · ', h('a', { href: `${base}/${encodeURIComponent(page.slug)}/history` }, 'History')]),
        // [[Page]] and [[Link text|Page]] wiki links become normal Markdown links.
        h('div', { class: 'box box-body wiki-body' }, renderMarkdown(page.content.replace(/\[\[([^\]|\n]+)(?:\|([^\]\n]+))?\]\]/g,
          (_m, text, target) => `[${text.trim()}](${(target || text).trim().replace(/\s+/g, '-')})`), {
          resolveLink: (href) => `${base}/${encodeURIComponent(href.replace(/\.md$/i, '').split('/').pop())}`,
        })));
    }
  }
  return repoPage(repo, repoTitle(repo), h('div', { class: 'wiki-layout' }, h('div', { class: 'wiki-main' }, main), sidebar));
}

// ───────────── Auto wiki ─────────────
// Starter pages built from the repository's own content (README, files, manifests,
// CI workflows, commits, contributors, releases). The server does the work; this
// shows what will be created and lets the user choose which pages to replace.
function autoWikiCard(ctx, repo, index) {
  return h('div', { class: 'auto-wiki-card mb-4' },
    h('div', { class: 'auto-wiki-card-text' },
      h('strong', null, 'Auto wiki'),
      h('span', { class: 'muted' }, 'Generate Home, Getting Started, Project Structure, Development and Changelog pages from this repository.')),
    h('button', { class: 'btn btn-primary btn-sm', type: 'button', onClick: () => openAutoWiki(ctx, repo, index) }, icon('book', { size: 14 }), 'Auto wiki'));
}

async function openAutoWiki(ctx, repo, index) {
  const base = `${repoBase(repo)}/wiki`;
  const list = h('ul', { class: 'auto-wiki-list', 'aria-busy': 'true' }, h('li', { class: 'auto-wiki-loading' }, spinner(16), 'Reading the repository…'));
  const note = h('p', { class: 'muted text-small mb-3' }, 'Pages are built from the README, project files, CI workflows, commits, contributors and releases on the default branch.');
  const error = h('div');
  const go = h('button', { class: 'btn btn-primary', type: 'button', disabled: true }, 'Generate wiki');
  const cancel = h('button', { class: 'btn', type: 'button' }, 'Cancel');
  const modal = openModal({ title: 'Auto wiki', body: h('div', null, note, error, list), footer: h('div', { class: 'form-actions' }, go, cancel), className: 'dialog auto-wiki-dialog' });
  cancel.addEventListener('click', () => modal.close());

  let preview;
  try {
    preview = await api.get(`${apiBase(repo)}/wiki/auto`);
  } catch (err) {
    list.replaceChildren(h('li', { class: 'flash flash-error' }, err.message));
    return;
  }
  list.removeAttribute('aria-busy');
  if (!preview.available) {
    list.replaceChildren(h('li', { class: 'flash flash-warn' }, preview.reason));
    return;
  }
  note.textContent = `Built from ${preview.branch} at ${preview.sha.slice(0, 7)}. Pages that already exist are kept unless you tick them.`;
  const boxes = preview.pages.map((p, i) => {
    const box = h('input', { type: 'checkbox', checked: !p.exists, id: `aw-${i}`, value: p.slug });
    const row = h('li', { class: 'auto-wiki-row', style: { animationDelay: `${i * 60}ms` } },
      box,
      h('label', { for: `aw-${i}`, class: 'grow' }, h('span', { class: 'bold' }, p.title)),
      h('span', { class: ['auto-wiki-badge', p.exists ? 'is-exists' : 'is-new'] }, p.exists ? 'Exists · replace?' : 'New'),
      h('span', { class: 'auto-wiki-state', 'aria-hidden': 'true' }));
    return { box, row, page: p };
  });
  list.replaceChildren(...boxes.map((b) => b.row));
  const sync = () => { go.disabled = !boxes.some((b) => b.box.checked); };
  for (const b of boxes) b.box.addEventListener('change', sync);
  sync();

  go.addEventListener('click', () => withBusy(go, async () => {
    const chosen = boxes.filter((b) => b.box.checked);
    for (const b of boxes) b.box.disabled = true;
    list.classList.add('is-working');
    for (const b of chosen) b.row.classList.add('is-pending');
    try {
      const r = await api.post(`${apiBase(repo)}/wiki/auto`, { pages: chosen.map((b) => b.page.slug), replace: true, parent_sha: preview.tip });
      list.classList.remove('is-working');
      const done = new Set([...r.created, ...r.replaced]);
      chosen.forEach((b, i) => setTimeout(() => {
        b.row.classList.remove('is-pending');
        b.row.classList.add(done.has(b.page.slug) ? 'is-done' : 'is-skipped');
      }, i * 110));
      toast(`Auto wiki: ${r.created.length} pages created, ${r.replaced.length} replaced`);
      setTimeout(() => { modal.close(); ctx.navigate(`${base}/${encodeURIComponent(r.home)}`); }, chosen.length * 110 + 500);
    } catch (err) {
      list.classList.remove('is-working');
      for (const b of boxes) { b.box.disabled = false; b.row.classList.remove('is-pending'); }
      error.replaceChildren(h('div', { class: 'flash flash-error mb-3' }, err.message));
    }
  }));
}
