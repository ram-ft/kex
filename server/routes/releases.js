import { Validator } from '../lib/validate.js';
import { notFound, unprocessable, HttpError } from '../lib/errors.js';
import { isUniqueViolation } from '../db/index.js';
import { atLeast } from '../auth/permissions.js';
import { loadRepo, assertWritable } from '../services/repos.js';
import { resolveCommit, isValidBranchName, updateRef, ZERO_OID, getCommit } from '../git/git.js';
import { enqueue } from '../workers/queue.js';
import { audit } from '../lib/audit.js';

const MAX_ASSET = 100 * 1024 * 1024;
const ASSET_NAME_RE = /^[^\\/:*?"<>|\x00-\x1f]{1,200}$/;
const CONTENT_TYPE_RE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}$/i;

async function serialize(db, rows) {
  if (!rows.length) return [];
  const assets = await db.many(
    `SELECT id, release_id, name, content_type, size_bytes, download_count, created_at FROM release_assets
      WHERE release_id = ANY($1::bigint[]) ORDER BY name`, [rows.map((r) => r.id)]);
  return rows.map((r) => ({
    id: r.id, tag_name: r.tag_name, target: r.target, name: r.name || r.tag_name, body: r.body,
    is_draft: r.is_draft, is_prerelease: r.is_prerelease, author: r.author,
    created_at: r.created_at, published_at: r.published_at,
    assets: assets.filter((a) => a.release_id === r.id).map(({ release_id, ...a }) => a),
  }));
}

const SELECT = `SELECT rl.*, u.username AS author FROM releases rl LEFT JOIN users u ON u.id = rl.author_id`;

async function findRelease(ctx, repo, id) {
  const row = await ctx.db.one(`${SELECT} WHERE rl.id = $1 AND rl.repo_id = $2`, [Number(id) || 0, repo.id]);
  // Drafts are only visible to people who can write.
  if (!row || (row.is_draft && !atLeast(repo.permission, 'write'))) throw notFound('Release not found');
  return row;
}

async function announce(ctx, repo, release, worker) {
  await ctx.db.query(`INSERT INTO events (actor_id, repo_id, kind, payload, is_public) VALUES ($1, $2, 'release', $3, $4)`,
    [ctx.user.id, repo.id, { tag: release.tag_name, name: release.name }, repo.visibility === 'public']);
  await enqueue(ctx.db, 'notify.release', { releaseId: release.id, actorId: ctx.user.id });
  worker?.kick();
}

export function register(router, { worker, objects }) {
  router.get('/api/repos/:owner/:repo/releases', async (ctx) => {
    const repo = await loadRepo(ctx);
    const drafts = atLeast(repo.permission, 'write');
    const rows = await ctx.db.many(
      `${SELECT} WHERE rl.repo_id = $1 AND ($2 OR NOT rl.is_draft) ORDER BY coalesce(rl.published_at, rl.created_at) DESC LIMIT 100`,
      [repo.id, drafts]);
    const items = await serialize(ctx.db, rows);
    const latest = items.find((r) => !r.is_draft && !r.is_prerelease);
    return { items, latest_id: latest?.id ?? null };
  });

  router.get('/api/repos/:owner/:repo/releases/tags/:tag', async (ctx) => {
    const repo = await loadRepo(ctx);
    const row = await ctx.db.one(`${SELECT} WHERE rl.repo_id = $1 AND rl.tag_name = $2`, [repo.id, ctx.params.tag]);
    if (!row || (row.is_draft && !atLeast(repo.permission, 'write'))) throw notFound('Release not found');
    const [release] = await serialize(ctx.db, [row]);
    const sha = await resolveCommit(repo.gitDir, `refs/tags/${row.tag_name}`);
    return { ...release, tag_sha: sha, commit: sha ? await getCommit(repo.gitDir, sha) : null };
  });

  router.post('/api/repos/:owner/:repo/releases', async (ctx) => {
    const me = ctx.requireUser();
    const repo = await loadRepo(ctx, 'write');
    assertWritable(repo);
    const body = await ctx.body();
    const v = new Validator();
    const tag = typeof body.tag_name === 'string' ? body.tag_name.trim() : '';
    if (!isValidBranchName(tag)) v.add('tag_name', 'Enter a valid tag name such as v1.0.0.');
    const name = v.text('name', body.name, 255);
    const notes = v.text('body', body.body, 65536);
    v.assert();
    const draft = body.draft === true;
    let tagSha = await resolveCommit(repo.gitDir, `refs/tags/${tag}`);
    const target = typeof body.target === 'string' && body.target ? body.target : repo.default_branch;
    if (!tagSha) {
      const sha = (await resolveCommit(repo.gitDir, `refs/heads/${target}`)) || (await resolveCommit(repo.gitDir, target));
      if (!sha) throw unprocessable('Validation failed', { target: 'Choose an existing branch or commit to tag.' });
      await updateRef(repo.gitDir, `refs/tags/${tag}`, sha, ZERO_OID);
      tagSha = sha;
    }
    let release;
    try {
      release = await ctx.db.one(
        `INSERT INTO releases (repo_id, tag_name, target, name, body, is_draft, is_prerelease, author_id, published_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, CASE WHEN $6 THEN NULL ELSE now() END) RETURNING *`,
        [repo.id, tag, target, name, notes, draft, body.prerelease === true, me.id]);
    } catch (err) {
      if (isUniqueViolation(err)) throw unprocessable('Validation failed', { tag_name: 'A release for this tag already exists.' });
      throw err;
    }
    if (!draft) await announce(ctx, repo, release, worker);
    await audit(ctx.db, ctx, 'release.create', { targetType: 'repository', targetId: repo.id, meta: { tag, sha: tagSha } });
    ctx.status = 201;
    return { id: release.id, tag_name: tag };
  });

  router.patch('/api/repos/:owner/:repo/releases/:id', async (ctx) => {
    ctx.requireUser();
    const repo = await loadRepo(ctx, 'write');
    assertWritable(repo);
    const release = await findRelease(ctx, repo, ctx.params.id);
    const body = await ctx.body();
    const v = new Validator();
    const name = 'name' in body ? v.text('name', body.name, 255) : release.name;
    const notes = 'body' in body ? v.text('body', body.body, 65536) : release.body;
    v.assert();
    const draft = typeof body.draft === 'boolean' ? body.draft : release.is_draft;
    const pre = typeof body.prerelease === 'boolean' ? body.prerelease : release.is_prerelease;
    const publishing = release.is_draft && !draft;
    await ctx.db.query(
      `UPDATE releases SET name = $2, body = $3, is_draft = $4, is_prerelease = $5,
              published_at = CASE WHEN $4 THEN NULL ELSE coalesce(published_at, now()) END WHERE id = $1`,
      [release.id, name, notes, draft, pre]);
    if (publishing) await announce(ctx, repo, release, worker);
    return { ok: true };
  });

  router.delete('/api/repos/:owner/:repo/releases/:id', async (ctx) => {
    ctx.requireUser();
    const repo = await loadRepo(ctx, 'write');
    const release = await findRelease(ctx, repo, ctx.params.id);
    const assets = await ctx.db.many(`SELECT storage_key FROM release_assets WHERE release_id = $1`, [release.id]);
    await ctx.db.query(`DELETE FROM releases WHERE id = $1`, [release.id]);
    for (const a of assets) await objects.delete(a.storage_key);
    await audit(ctx.db, ctx, 'release.delete', { targetType: 'repository', targetId: repo.id, meta: { tag: release.tag_name } });
    return { ok: true };
  });

  // Upload one asset: raw request body, ?name=<file name>. The tag itself is kept.
  router.post('/api/repos/:owner/:repo/releases/:id/assets', async (ctx) => {
    ctx.requireUser();
    ctx.rateLimit('asset-upload', 60, 3600_000);
    const repo = await loadRepo(ctx, 'write');
    assertWritable(repo);
    const release = await findRelease(ctx, repo, ctx.params.id);
    const name = (ctx.query.get('name') || '').trim();
    if (!ASSET_NAME_RE.test(name) || name === '.' || name === '..') throw unprocessable('Validation failed', { name: 'Invalid file name.' });
    const declared = Number(ctx.req.headers['content-length'] || 0);
    if (declared > MAX_ASSET) throw new HttpError(413, 'Release assets are limited to 100 MB.');
    const rawType = String(ctx.req.headers['content-type'] || '').split(';')[0].trim();
    const contentType = CONTENT_TYPE_RE.test(rawType) ? rawType.toLowerCase() : 'application/octet-stream';
    if (await ctx.db.one(`SELECT 1 FROM release_assets WHERE release_id = $1 AND name = $2`, [release.id, name])) {
      throw unprocessable('Validation failed', { name: 'An asset with this name already exists.' });
    }
    const key = objects.newKey('release-assets');
    const { size } = await objects.putStream(key, ctx.req, { maxBytes: MAX_ASSET });
    if (size === 0) { await objects.delete(key); throw unprocessable('The file is empty.'); }
    try {
      const asset = await ctx.db.one(
        `INSERT INTO release_assets (release_id, name, content_type, size_bytes, storage_key) VALUES ($1, $2, $3, $4, $5)
         RETURNING id, name, content_type, size_bytes, download_count, created_at`, [release.id, name, contentType, size, key]);
      ctx.status = 201;
      return asset;
    } catch (err) {
      await objects.delete(key);
      if (isUniqueViolation(err)) throw unprocessable('Validation failed', { name: 'An asset with this name already exists.' });
      throw err;
    }
  });

  // Download: always as an attachment with nosniff so assets never render as KEX pages.
  router.get('/api/repos/:owner/:repo/releases/:id/assets/:asset', async (ctx) => {
    const repo = await loadRepo(ctx);
    const release = await findRelease(ctx, repo, ctx.params.id);
    const asset = await ctx.db.one(`SELECT * FROM release_assets WHERE id = $1 AND release_id = $2`, [Number(ctx.params.asset) || 0, release.id]);
    if (!asset) throw notFound('Asset not found');
    await ctx.db.query(`UPDATE release_assets SET download_count = download_count + 1 WHERE id = $1`, [asset.id]);
    const res = ctx.res;
    res.statusCode = 200;
    res.setHeader('Content-Type', asset.content_type);
    res.setHeader('Content-Length', asset.size_bytes);
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(asset.name)}`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    const stream = objects.createReadStream(asset.storage_key);
    await new Promise((resolve) => {
      stream.on('error', () => { res.destroy(); resolve(); });
      stream.on('end', resolve);
      stream.pipe(res);
    });
  });

  router.delete('/api/repos/:owner/:repo/releases/:id/assets/:asset', async (ctx) => {
    ctx.requireUser();
    const repo = await loadRepo(ctx, 'write');
    const release = await findRelease(ctx, repo, ctx.params.id);
    const asset = await ctx.db.one(`DELETE FROM release_assets WHERE id = $1 AND release_id = $2 RETURNING storage_key`, [Number(ctx.params.asset) || 0, release.id]);
    if (!asset) throw notFound('Asset not found');
    await objects.delete(asset.storage_key);
    return { ok: true };
  });

}
