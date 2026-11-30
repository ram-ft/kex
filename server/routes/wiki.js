import fs from 'node:fs';
import { Validator } from '../lib/validate.js';
import { notFound, unprocessable, conflict } from '../lib/errors.js';
import { loadRepo, assertWritable } from '../services/repos.js';
import { wikiDir, hooksDir } from '../git/storage.js';
import { initBare, resolveCommit, listFiles, readBlob, log, commitChanges, GitError } from '../git/git.js';
import { commitAuthor } from './repoContents.js';
import { audit } from '../lib/audit.js';
import { buildAutoWiki } from '../services/autoWiki.js';
import { queueBackup } from '../services/backup.js';

// The wiki is its own bare git repository (<id>.wiki.git): one Markdown file per page.
const BRANCH = 'main';
const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

export const titleToSlug = (title) => String(title || '').trim().replace(/\s+/g, '-').replace(/[^A-Za-z0-9._-]/g, '').replace(/^[._-]+/, '').slice(0, 100);
export const slugToTitle = (slug) => slug.replace(/-/g, ' ');

async function wikiContext(ctx, need) {
  const repo = await loadRepo(ctx, need);
  if (!repo.has_wiki) throw notFound('This repository has no wiki');
  repo.wikiDir = wikiDir(ctx.config.dataDir, repo.id);
  repo.wikiExists = fs.existsSync(repo.wikiDir);
  repo.wikiTip = repo.wikiExists ? await resolveCommit(repo.wikiDir, `refs/heads/${BRANCH}`) : null;
  return repo;
}

async function pages(repo) {
  if (!repo.wikiTip) return [];
  const { files } = await listFiles(repo.wikiDir, repo.wikiTip);
  return files.filter((f) => /\.md$/i.test(f) && !f.includes('/')).map((f) => {
    const slug = f.replace(/\.md$/i, '');
    return { slug, title: slugToTitle(slug) };
  }).sort((a, b) => (a.slug === 'Home' ? -1 : b.slug === 'Home' ? 1 : a.title.localeCompare(b.title)));
}

function checkSlug(slug) {
  if (!SLUG_RE.test(slug || '')) throw notFound('Page not found');
  return slug;
}

export function register(router) {
  router.get('/api/repos/:owner/:repo/wiki', async (ctx) => {
    const repo = await wikiContext(ctx, 'read');
    return { pages: await pages(repo), can_edit: ['write', 'maintain', 'admin'].includes(repo.permission) && !repo.is_archived, tip: repo.wikiTip };
  });

  router.get('/api/repos/:owner/:repo/wiki/pages/:slug', async (ctx) => {
    const repo = await wikiContext(ctx, 'read');
    const slug = checkSlug(ctx.params.slug);
    if (!repo.wikiTip) throw notFound('Page not found');
    const at = ctx.query.get('sha') && /^[0-9a-f]{7,40}$/.test(ctx.query.get('sha')) ? await resolveCommit(repo.wikiDir, ctx.query.get('sha')) : repo.wikiTip;
    if (!at) throw notFound('Revision not found');
    let blob;
    try { blob = await readBlob(repo.wikiDir, at, `${slug}.md`, 1024 * 1024); } catch { throw notFound('Page not found'); }
    const [latest] = await log(repo.wikiDir, at, { path: `${slug}.md`, limit: 1 });
    return {
      slug, title: slugToTitle(slug), content: blob.content ? blob.content.toString('utf8') : '',
      sha: at, tip: repo.wikiTip, latest_commit: latest ? { sha: latest.sha, subject: latest.subject, author: latest.author } : null,
    };
  });

  router.get('/api/repos/:owner/:repo/wiki/pages/:slug/history', async (ctx) => {
    const repo = await wikiContext(ctx, 'read');
    const slug = checkSlug(ctx.params.slug);
    if (!repo.wikiTip) return [];
    return log(repo.wikiDir, repo.wikiTip, { path: `${slug}.md`, limit: 100 });
  });

  // Create or update a page. A changed title renames the file.
  router.put('/api/repos/:owner/:repo/wiki/pages/:slug', async (ctx) => {
    const me = ctx.requireUser();
    const repo = await wikiContext(ctx, 'write');
    assertWritable(repo);
    const oldSlug = ctx.params.slug === '_new' ? null : checkSlug(ctx.params.slug);
    const body = await ctx.body({ limit: 2 * 1024 * 1024 });
    const v = new Validator();
    const slug = titleToSlug(body.title ?? (oldSlug ? slugToTitle(oldSlug) : ''));
    if (!SLUG_RE.test(slug)) v.add('title', 'Use letters, numbers, spaces, ".", "-" or "_".');
    const content = typeof body.content === 'string' ? body.content : '';
    if (content.length > 1024 * 1024) v.add('content', 'Pages are limited to 1 MB.');
    v.assert();
    if (!repo.wikiExists) await initBare(repo.wikiDir, { defaultBranch: BRANCH, hooksDir: hooksDir(ctx.config.dataDir) });
    if ((body.parent_sha || null) !== repo.wikiTip) throw conflict('The wiki changed since you started editing. Copy your text, reload and try again.');
    const existing = new Set((await pages(repo)).map((p) => p.slug.toLowerCase()));
    if (slug.toLowerCase() !== (oldSlug || '').toLowerCase() && existing.has(slug.toLowerCase())) {
      throw unprocessable('Validation failed', { title: 'A page with this title already exists.' });
    }
    if (oldSlug && !existing.has(oldSlug.toLowerCase())) throw notFound('Page not found');
    const changes = [{ path: `${slug}.md`, content: Buffer.from(content) }];
    if (oldSlug && oldSlug !== slug) changes.unshift({ path: `${oldSlug}.md`, delete: true });
    const verb = !oldSlug ? 'Created' : oldSlug !== slug ? 'Renamed' : 'Updated';
    const message = (typeof body.message === 'string' && body.message.trim()) || `${verb} ${slugToTitle(slug)} (markdown)`;
    try {
      await commitChanges(repo.wikiDir, { branch: BRANCH, baseBranch: BRANCH, expectedParent: repo.wikiTip, changes, message: message.slice(0, 2000), author: commitAuthor(me) });
    } catch (err) {
      if (err instanceof GitError && /No changes/.test(err.message)) return { slug };
      if (err instanceof GitError) throw conflict('The wiki changed while saving. Reload and try again.');
      throw err;
    }
    await audit(ctx.db, ctx, 'wiki.edit', { targetType: 'repository', targetId: repo.id, meta: { page: slug } });
    await queueBackup(ctx.db, { repoId: repo.id, kind: 'wiki' });
    ctx.status = oldSlug ? 200 : 201;
    return { slug };
  });

  // ── Auto wiki: starter pages generated from the repository's own content ──
  const autoOrigin = (ctx) => ctx.config.publicOrigin || `${ctx.req.socket.encrypted ? 'https' : 'http'}://${ctx.req.headers.host}`;

  router.get('/api/repos/:owner/:repo/wiki/auto', async (ctx) => {
    ctx.requireUser();
    const repo = await wikiContext(ctx, 'write');
    if (repo.is_empty) return { available: false, reason: 'Push some files first: Auto wiki builds pages from the repository’s content.', pages: [] };
    const built = await buildAutoWiki(ctx.db, repo, { origin: autoOrigin(ctx) });
    if (!built) return { available: false, reason: `The default branch ${repo.default_branch} has no commits yet.`, pages: [] };
    const existing = new Set((await pages(repo)).map((p) => p.slug.toLowerCase()));
    return {
      available: true, branch: built.branch, sha: built.sha, tip: repo.wikiTip,
      pages: built.pages.map((p) => ({ slug: p.slug, title: slugToTitle(p.slug), exists: existing.has(p.slug.toLowerCase()), bytes: Buffer.byteLength(p.content) })),
    };
  });

  router.post('/api/repos/:owner/:repo/wiki/auto', async (ctx) => {
    const me = ctx.requireUser();
    ctx.rateLimit('wiki-auto', 20, 3600_000);
    const repo = await wikiContext(ctx, 'write');
    assertWritable(repo);
    const body = await ctx.body();
    const replace = body.replace === true;
    const only = Array.isArray(body.pages) ? new Set(body.pages.map((s) => String(s).toLowerCase())) : null;
    if (repo.is_empty) throw unprocessable('Push some files first: Auto wiki builds pages from the repository’s content.');
    const built = await buildAutoWiki(ctx.db, repo, { origin: autoOrigin(ctx) });
    if (!built) throw unprocessable(`The default branch ${repo.default_branch} has no commits yet.`);
    if (!repo.wikiExists) await initBare(repo.wikiDir, { defaultBranch: BRANCH, hooksDir: hooksDir(ctx.config.dataDir) });
    if ((body.parent_sha ?? repo.wikiTip) !== repo.wikiTip) throw conflict('The wiki changed since you opened Auto wiki. Reload and try again.');
    const existing = new Set((await pages(repo)).map((p) => p.slug.toLowerCase()));
    const created = [];
    const replaced = [];
    const skipped = [];
    const changes = [];
    for (const p of built.pages) {
      if (only && !only.has(p.slug.toLowerCase())) continue;
      const exists = existing.has(p.slug.toLowerCase());
      if (exists && !replace) { skipped.push(p.slug); continue; }
      (exists ? replaced : created).push(p.slug);
      changes.push({ path: `${p.slug}.md`, content: Buffer.from(p.content) });
    }
    if (changes.length) {
      try {
        await commitChanges(repo.wikiDir, {
          branch: BRANCH, baseBranch: BRANCH, expectedParent: repo.wikiTip, changes, author: commitAuthor(me),
          message: `Auto wiki: generated from ${built.branch} at ${built.sha.slice(0, 7)}`,
        });
      } catch (err) {
        if (err instanceof GitError && /No changes/.test(err.message)) return { created: [], replaced: [], skipped, home: 'Home' };
        if (err instanceof GitError) throw conflict('The wiki changed while generating. Reload and try again.');
        throw err;
      }
      await audit(ctx.db, ctx, 'wiki.auto', { targetType: 'repository', targetId: repo.id, meta: { created, replaced } });
      await queueBackup(ctx.db, { repoId: repo.id, kind: 'wiki' });
    }
    ctx.status = created.length ? 201 : 200;
    return { created, replaced, skipped, home: 'Home' };
  });

  router.delete('/api/repos/:owner/:repo/wiki/pages/:slug', async (ctx) => {
    const me = ctx.requireUser();
    const repo = await wikiContext(ctx, 'write');
    assertWritable(repo);
    const slug = checkSlug(ctx.params.slug);
    if (!(await pages(repo)).some((p) => p.slug === slug)) throw notFound('Page not found');
    try {
      await commitChanges(repo.wikiDir, {
        branch: BRANCH, baseBranch: BRANCH, expectedParent: repo.wikiTip,
        changes: [{ path: `${slug}.md`, delete: true }], message: `Destroyed ${slugToTitle(slug)} (markdown)`, author: commitAuthor(me),
      });
    } catch (err) {
      if (err instanceof GitError) throw conflict('The wiki changed while deleting. Reload and try again.');
      throw err;
    }
    await queueBackup(ctx.db, { repoId: repo.id, kind: 'wiki' });
    return { ok: true };
  });

}
