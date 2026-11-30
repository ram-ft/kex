import path from 'node:path';
import { notFound, unprocessable, badRequest, conflict, HttpError } from '../lib/errors.js';
import { Validator } from '../lib/validate.js';
import { loadRepo, assertWritable, refreshRepository } from '../services/repos.js';
import {
  listRefs, cachedRefs, resolveCommit, objectType, lsTree, lastCommitsForEntries, readBlob, isBinary, log, getCommit,
  countCommits, diffCommit, listFiles, commitChanges, createBranch, deleteBranch, isValidBranchName,
  normalizeRepoPath, gitSpawn, GitError,
} from '../git/git.js';
import { audit } from '../lib/audit.js';
import { ruleForBranch } from '../services/protection.js';
import { gitCache, LruCache } from '../lib/cache.js';

// Small file payloads (≤ 256 KB each), bounded separately from the general cache.
const blobCache = new LruCache(300);
const inflight = new Map();
import { forbidden } from '../lib/errors.js';

const MAX_DISPLAY = 1024 * 1024;          // render blobs up to 1 MiB
const MAX_EDIT_FILE = 10 * 1024 * 1024;   // web editor / upload per file
const MAX_UPLOAD_BODY = 40 * 1024 * 1024; // base64 JSON upload request
const README_RE = /^readme(\.(md|markdown|txt|rst))?$/i;

export function commitAuthor(user) {
  return { name: user.display_name || user.username, email: `${user.username.toLowerCase()}@users.noreply.kex` };
}

export function cloneUrl(ctx, repo) {
  const origin = ctx.config.publicOrigin || `${ctx.config.secureCookies ? 'https' : 'http'}://${ctx.req.headers.host || 'localhost'}`;
  return `${origin}/${repo.owner}/${repo.name}.repo`;
}

// Splits "<ref>/<path>" where the ref itself may contain slashes, by matching
// the longest existing branch or tag name, or a commit SHA.
async function resolveSpec(repo, spec) {
  spec = typeof spec === 'string' ? spec.replace(/^\/+/, '') : '';
  const { branches, tags } = await cachedRefs(repo.gitDir);
  if (!spec) {
    const sha = branches.find((b) => b.name === repo.default_branch)?.sha || await resolveCommit(repo.gitDir, `refs/heads/${repo.default_branch}`);
    if (!sha) throw notFound('This repository is empty');
    return { ref: repo.default_branch, refType: 'branch', sha, path: '' };
  }
  const candidates = [
    ...branches.map((b) => ({ name: b.name, sha: b.sha, type: 'branch' })),
    ...tags.map((t) => ({ name: t.name, sha: t.sha, type: 'tag' })),
  ].sort((a, b) => b.name.length - a.name.length);
  for (const c of candidates) {
    if (spec === c.name || spec.startsWith(`${c.name}/`)) {
      const p = normalizeRepoPath(spec.slice(c.name.length + 1), { allowEmpty: true });
      if (p === null) throw notFound('Path not found');
      const sha = c.type === 'tag' ? await resolveCommit(repo.gitDir, `refs/tags/${c.name}`) : c.sha;
      return { ref: c.name, refType: c.type, sha, path: p };
    }
  }
  const [first, ...rest] = spec.split('/');
  if (/^[0-9a-f]{7,40}$/i.test(first)) {
    const sha = await resolveCommit(repo.gitDir, first);
    const p = normalizeRepoPath(rest.join('/'), { allowEmpty: true });
    if (sha && p !== null) return { ref: sha, refType: 'commit', sha, path: p };
  }
  throw notFound('Branch, tag or commit not found');
}

function commitSummary(c) {
  return c && { sha: c.sha, subject: c.subject, author: c.author, date: c.author?.date ?? c.date };
}

function mimeFor(name, buf) {
  const ext = path.extname(name).toLowerCase();
  const images = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon', '.bmp': 'image/bmp' };
  if (images[ext]) return images[ext];
  if (ext === '.svg') return 'image/svg+xml';
  if (ext === '.pdf') return 'application/pdf';
  return isBinary(buf) ? 'application/octet-stream' : 'text/plain; charset=utf-8';
}

function decodeContent(v, field, body) {
  if (typeof body[field] !== 'string') { v.add(field, 'File content is required.'); return Buffer.alloc(0); }
  const buf = body.encoding === 'base64' ? Buffer.from(body[field], 'base64') : Buffer.from(body[field], 'utf8');
  if (buf.length > MAX_EDIT_FILE) v.add(field, 'Files edited on the web are limited to 10 MB.');
  return buf;
}

// Resolves the target branch for a web commit and checks the client saw the current tip.
async function prepareWrite(ctx, repo, body, v) {
  const branch = typeof body.branch === 'string' ? body.branch : repo.default_branch;
  const newBranch = body.new_branch ? String(body.new_branch) : null;
  if (newBranch && !isValidBranchName(newBranch)) v.add('new_branch', 'That isn’t a valid branch name.');
  const message = typeof body.message === 'string' ? body.message.trim().slice(0, 5000) : '';
  v.assert();
  const tip = await resolveCommit(repo.gitDir, `refs/heads/${branch}`);
  const empty = !(await listRefs(repo.gitDir)).branches.length;
  if (!tip && !empty) throw notFound('Branch not found');
  if (empty && branch !== repo.default_branch) throw notFound('Branch not found');
  const expected = body.parent_sha || null;
  if ((tip || null) !== expected) throw conflict('This branch changed since you started. Reload to get the latest version, then reapply your changes.');
  if (!newBranch) {
    const rule = await ruleForBranch(ctx.db, repo.id, branch);
  }
  if (newBranch && (await resolveCommit(repo.gitDir, `refs/heads/${newBranch}`))) {
    throw unprocessable('Validation failed', { new_branch: 'A branch with that name already exists.' });
  }
  return { base: branch, target: newBranch || branch, parent: tip, message };
}

let reactToPush = null; // set by register(): refresh + webhooks + CI

async function afterWrite(ctx, repo, target, sha, action, meta) {
  if (reactToPush) await reactToPush({ repoId: repo.id, actorId: ctx.user.id });
  else await refreshRepository(ctx.db, ctx.config.dataDir, { repoId: repo.id, actorId: ctx.user.id });
  await audit(ctx.db, ctx, action, { targetType: 'repository', targetId: repo.id, meta: { branch: target, sha, ...meta } });
  return { branch: target, commit: sha };
}

function mapGitWriteError(err) {
  if (err instanceof GitError) {
    if (/No changes to commit/.test(err.message)) throw unprocessable('No changes to commit.');
    if (/appears as both a file and as a directory|is a directory|invalid path|cannot add/i.test(err.stderr || err.message)) {
      throw unprocessable('Validation failed', { path: 'That path conflicts with an existing file or folder.' });
    }
    if (/cannot lock ref|but expected/i.test(err.message)) throw conflict('This branch changed while saving. Reload and try again.');
  }
  throw err;
}

export function register(router, { refreshAndReact } = {}) {
  reactToPush = refreshAndReact || null;
  router.get('/api/repos/:owner/:repo/refs', async (ctx) => {
    const repo = await loadRepo(ctx);
    const refs = await cachedRefs(repo.gitDir);
    return {
      default_branch: repo.default_branch,
      branches: refs.branches.map((b) => ({ ...b, date: b.date && new Date(b.date).toISOString(), is_default: b.name === repo.default_branch })),
      tags: refs.tags.map((t) => ({ ...t, date: t.date && new Date(t.date).toISOString() })),
    };
  });

  // Directory listing or file contents for ?spec=<ref>/<path>
  router.get('/api/repos/:owner/:repo/contents', async (ctx) => {
    const repo = await loadRepo(ctx);
    if (repo.is_empty) return { kind: 'empty' };
    const at = await resolveSpec(repo, ctx.query.get('spec'));
    // Everything below depends only on (commit SHA, path), so the whole payload is
    // cached; blobs only when small, to bound memory.
    const key = `contents:${repo.gitDir}:${at.sha}:${at.path}`;
    const cached = gitCache.get(key) ?? blobCache.get(key);
    let payload;
    if (cached) payload = await cached;
    else {
      // Concurrent requests for the same uncached commit/path share one computation.
      let pending = inflight.get(key);
      if (!pending) {
        pending = buildContents(repo, at, key).finally(() => inflight.delete(key));
        inflight.set(key, pending);
      }
      payload = await pending;
    }
    return { ...payload, ref: at.ref, ref_type: at.refType };
  });

  async function buildContents(repo, at, key) {
    const [type, latestList] = await Promise.all([
      objectType(repo.gitDir, at.sha, at.path),
      log(repo.gitDir, at.sha, { path: at.path, limit: 1 }),
    ]);
    if (!type) throw notFound(`“${at.path}” does not exist on ${at.ref}`);
    const base = { sha: at.sha, path: at.path, latest_commit: commitSummary(latestList[0]) };

    if (type === 'tree') {
      const entries = await lsTree(repo.gitDir, at.sha, at.path);
      const readmeEntry = entries.find((e) => e.type === 'blob' && README_RE.test(e.name));
      const [last, readmeBlob, commitCount] = await Promise.all([
        // Keyed by commit SHA: immutable, so safe to cache without invalidation.
        entries.length <= 1000 ? gitCache.wrap(`last:${repo.gitDir}:${at.sha}:${at.path}`, () => lastCommitsForEntries(repo.gitDir, at.sha, at.path, entries.map((e) => e.name))) : {},
        readmeEntry ? readBlob(repo.gitDir, at.sha, readmeEntry.path, MAX_DISPLAY) : null,
        gitCache.wrap(`count:${repo.gitDir}:${at.sha}:${at.path}`, () => countCommits(repo.gitDir, at.sha, at.path)),
      ]);
      const readme = readmeEntry && {
        path: readmeEntry.path, name: readmeEntry.name, size: readmeBlob.size,
        content: readmeBlob.content && !isBinary(readmeBlob.content) ? readmeBlob.content.toString('utf8') : null,
      };
      const tree = {
        kind: 'tree', ...base,
        commit_count: commitCount,
        entries: entries.map((e) => ({ name: e.name, path: e.path, type: e.type, size: e.size, last_commit: commitSummary(last[e.name]) })),
        readme,
      };
      if (entries.length <= 2000 && (!readme?.content || readme.content.length < 256 * 1024)) gitCache.set(key, Promise.resolve(tree));
      return tree;
    }
    if (type !== 'blob') throw notFound('Not a file or directory');
    const { content, size } = await readBlob(repo.gitDir, at.sha, at.path, MAX_DISPLAY);
    const binary = content ? isBinary(content) : true;
    const text = content && !binary ? content.toString('utf8') : null;
    const blob = {
      kind: 'blob', ...base,
      name: at.path.split('/').pop(),
      size,
      binary,
      too_large: content === null,
      mime: content ? mimeFor(at.path, content) : 'application/octet-stream',
      content: text,
      lines: text === null ? null : text.split('\n').length - (text.endsWith('\n') ? 1 : 0),
    };
    if (size <= 256 * 1024) blobCache.set(key, Promise.resolve(blob));
    return blob;
  }

  // Raw file bytes. Served with a sandbox CSP and nosniff so repository content
  // can never run as part of KEX. Non-image files are sent as text or attachments.
  router.get('/api/repos/:owner/:repo/raw', async (ctx) => {
    const repo = await loadRepo(ctx);
    const at = await resolveSpec(repo, ctx.query.get('spec'));
    if ((await objectType(repo.gitDir, at.sha, at.path)) !== 'blob') throw notFound('File not found');
    const { content } = await readBlob(repo.gitDir, at.sha, at.path, 100 * 1024 * 1024);
    if (!content) throw new HttpError(413, 'File too large to download here; clone the repository instead.');
    const name = at.path.split('/').pop();
    const res = ctx.res;
    res.statusCode = 200;
    res.setHeader('Content-Type', mimeFor(name, content));
    res.setHeader('Content-Length', content.length);
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', repo.visibility === 'public' ? 'public, max-age=60' : 'private, max-age=60');
    const forceDownload = ctx.query.get('download') === '1' || /^(application\/(octet-stream|pdf))$/.test(res.getHeader('Content-Type'));
    res.setHeader('Content-Disposition', `${forceDownload ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(name)}`);
    res.end(content);
  });

  router.get('/api/repos/:owner/:repo/files', async (ctx) => {
    const repo = await loadRepo(ctx);
    if (repo.is_empty) return { ref: null, files: [], truncated: false };
    const at = await resolveSpec(repo, ctx.query.get('ref') || '');
    return { ref: at.ref, ...(await listFiles(repo.gitDir, at.sha)) };
  });

  router.get('/api/repos/:owner/:repo/commits', async (ctx) => {
    const repo = await loadRepo(ctx);
    if (repo.is_empty) return { commits: [], has_next: false };
    const at = await resolveSpec(repo, ctx.query.get('spec'));
    const page = Math.max(Number(ctx.query.get('page')) || 1, 1);
    const perPage = 35;
    const commits = await gitCache.wrap(`log:${repo.gitDir}:${at.sha}:${at.path}:${page}`,
      () => log(repo.gitDir, at.sha, { path: at.path, skip: (page - 1) * perPage, limit: perPage + 1 }));
    return { ref: at.ref, path: at.path, page, commits: commits.slice(0, perPage), has_next: commits.length > perPage };
  });

  router.get('/api/repos/:owner/:repo/commits/:sha', async (ctx) => {
    const repo = await loadRepo(ctx);
    if (!/^[0-9a-f]{7,40}$/i.test(ctx.params.sha)) throw notFound('Commit not found');
    const sha = await resolveCommit(repo.gitDir, ctx.params.sha);
    if (!sha) throw notFound('Commit not found');
    const { commit, files, stats } = await diffCommit(repo.gitDir, sha);
    return { ...commit, stats, files };
  });

  // Download a ZIP archive of a branch, tag or commit.
  router.get('/api/repos/:owner/:repo/archive', async (ctx) => {
    const repo = await loadRepo(ctx);
    const at = await resolveSpec(repo, ctx.query.get('ref') || '');
    const label = at.ref.replace(/[^A-Za-z0-9._-]+/g, '-');
    const res = ctx.res;
    const child = gitSpawn(repo.gitDir, ['archive', '--format=zip', `--prefix=${repo.name}-${label}/`, '--end-of-options', at.sha]);
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${repo.name}-${label}.zip"`);
    child.stdout.pipe(res);
    await new Promise((resolve) => child.on('close', resolve));
    if (!res.writableEnded) res.end();
  });

  // Create or update one file (optionally renaming it) with a commit.
  router.post('/api/repos/:owner/:repo/contents', async (ctx) => {
    ctx.requireUser();
    const repo = await loadRepo(ctx, 'write');
    assertWritable(repo);
    const body = await ctx.body({ limit: 15 * 1024 * 1024 });
    const v = new Validator();
    const filePath = normalizeRepoPath(body.path);
    if (!filePath) v.add('path', 'Enter a valid file path (no "..", ".git" or empty segments).');
    const oldPath = body.old_path ? normalizeRepoPath(body.old_path) : null;
    if (body.old_path && !oldPath) v.add('path', 'Invalid original path.');
    const content = decodeContent(v, 'content', body);
    const w = await prepareWrite(ctx, repo, body, v);

    const isNew = !oldPath;
    if (w.parent) {
      const existing = await objectType(repo.gitDir, w.parent, filePath);
      if (existing && (isNew || oldPath !== filePath)) throw unprocessable('Validation failed', { path: 'A file or folder with this name already exists.' });
      if (oldPath && (await objectType(repo.gitDir, w.parent, oldPath)) !== 'blob') throw notFound('The file you are editing no longer exists.');
    }
    const changes = [{ path: filePath, content }];
    if (oldPath && oldPath !== filePath) changes.unshift({ path: oldPath, delete: true });
    const message = w.message || (isNew ? `Create ${filePath}` : oldPath !== filePath ? `Rename ${oldPath} to ${filePath}` : `Update ${filePath}`);
    let sha;
    try {
      sha = await commitChanges(repo.gitDir, { branch: w.target, baseBranch: w.base, expectedParent: w.parent, changes, message, author: commitAuthor(ctx.user) });
    } catch (err) { mapGitWriteError(err); }
    ctx.status = 201;
    return { ...(await afterWrite(ctx, repo, w.target, sha, 'repo.web_commit', { path: filePath })), path: filePath };
  });

  router.delete('/api/repos/:owner/:repo/contents', async (ctx) => {
    ctx.requireUser();
    const repo = await loadRepo(ctx, 'write');
    assertWritable(repo);
    const body = await ctx.body();
    const v = new Validator();
    const filePath = normalizeRepoPath(body.path);
    if (!filePath) v.add('path', 'Invalid path.');
    const w = await prepareWrite(ctx, repo, body, v);
    if (!w.parent || (await objectType(repo.gitDir, w.parent, filePath)) !== 'blob') throw notFound('File not found');
    let sha;
    try {
      sha = await commitChanges(repo.gitDir, {
        branch: w.target, baseBranch: w.base, expectedParent: w.parent,
        changes: [{ path: filePath, delete: true }], message: w.message || `Delete ${filePath}`, author: commitAuthor(ctx.user),
      });
    } catch (err) { mapGitWriteError(err); }
    return afterWrite(ctx, repo, w.target, sha, 'repo.web_commit', { deleted: filePath });
  });

  // Upload several files into a directory in one commit. Content is base64.
  router.post('/api/repos/:owner/:repo/upload', async (ctx) => {
    ctx.requireUser();
    const repo = await loadRepo(ctx, 'write');
    assertWritable(repo);
    const body = await ctx.body({ limit: MAX_UPLOAD_BODY });
    const v = new Validator();
    const dir = normalizeRepoPath(body.dir || '', { allowEmpty: true });
    if (dir === null) v.add('dir', 'Invalid directory.');
    const files = Array.isArray(body.files) ? body.files : [];
    if (!files.length || files.length > 100) v.add('files', 'Choose between 1 and 100 files.');
    const changes = [];
    const seen = new Set();
    let total = 0;
    for (const f of files.slice(0, 100)) {
      const p = normalizeRepoPath(dir ? `${dir}/${f?.path}` : f?.path);
      if (!p || typeof f.content !== 'string') { v.add('files', `Invalid file: ${String(f?.path).slice(0, 80)}`); continue; }
      if (seen.has(p)) { v.add('files', `Duplicate file: ${p}`); continue; }
      seen.add(p);
      const buf = Buffer.from(f.content, 'base64');
      if (buf.length > MAX_EDIT_FILE) v.add('files', `${p} is larger than 10 MB.`);
      total += buf.length;
      changes.push({ path: p, content: buf });
    }
    if (total > 30 * 1024 * 1024) v.add('files', 'Uploads are limited to 30 MB per commit.');
    const w = await prepareWrite(ctx, repo, body, v);
    let sha;
    try {
      sha = await commitChanges(repo.gitDir, {
        branch: w.target, baseBranch: w.base, expectedParent: w.parent, changes,
        message: w.message || (changes.length === 1 ? `Add ${changes[0].path}` : 'Add files via upload'), author: commitAuthor(ctx.user),
      });
    } catch (err) { mapGitWriteError(err); }
    ctx.status = 201;
    return afterWrite(ctx, repo, w.target, sha, 'repo.upload', { files: changes.length });
  });

  router.post('/api/repos/:owner/:repo/branches', async (ctx) => {
    ctx.requireUser();
    const repo = await loadRepo(ctx, 'write');
    assertWritable(repo);
    const body = await ctx.body();
    const v = new Validator();
    if (!isValidBranchName(body.name)) v.add('name', 'That isn’t a valid branch name.');
    v.assert();
    const from = await resolveCommit(repo.gitDir, typeof body.from === 'string' ? body.from : repo.default_branch);
    if (!from) throw unprocessable('Validation failed', { from: 'Source branch or commit not found.' });
    if (await resolveCommit(repo.gitDir, `refs/heads/${body.name}`)) throw unprocessable('Validation failed', { name: 'A branch with that name already exists.' });
    try { await createBranch(repo.gitDir, body.name, from); } catch (err) {
      if (err instanceof GitError) throw unprocessable('Validation failed', { name: 'Could not create a branch with that name.' });
      throw err;
    }
    await afterWrite(ctx, repo, body.name, from, 'repo.branch_create', {});
    ctx.status = 201;
    return { name: body.name, sha: from };
  });

  // DELETE /branches?name=<branch>  (names may contain slashes)
  router.delete('/api/repos/:owner/:repo/branches', async (ctx) => {
    ctx.requireUser();
    const repo = await loadRepo(ctx, 'write');
    assertWritable(repo);
    const name = ctx.query.get('name');
    if (!isValidBranchName(name)) throw badRequest('Invalid branch name');
    if (name === repo.default_branch) throw unprocessable('The default branch cannot be deleted.');
    if ((await ruleForBranch(ctx.db, repo.id, name))?.block_deletion) throw forbidden(`${name} is protected and can’t be deleted.`);
    const sha = await resolveCommit(repo.gitDir, `refs/heads/${name}`);
    if (!sha) throw notFound('Branch not found');
    await deleteBranch(repo.gitDir, name, sha);
    await afterWrite(ctx, repo, name, sha, 'repo.branch_delete', {});
    return { ok: true, sha };
  });
}
