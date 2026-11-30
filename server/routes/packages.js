import { Validator } from '../lib/validate.js';
import { notFound, forbidden, unprocessable, conflict, HttpError } from '../lib/errors.js';
import { isUniqueViolation } from '../db/index.js';
import { audit } from '../lib/audit.js';

// Generic package registry: <owner>/<package>@<version> with one or more files.
// Versions are immutable once a file is published (re-publishing a file is refused).
const NAME_RE = /^[a-z0-9][a-z0-9._-]{0,99}$/i;
const VERSION_RE = /^[0-9A-Za-z][0-9A-Za-z.+_-]{0,63}$/;
const FILE_RE = /^[^\\/:*?"<>|\x00-\x1f]{1,200}$/;
const MAX_FILE = 500 * 1024 * 1024;

async function ownerFor(ctx, name) {
  const ns = await ctx.db.one(`SELECT id, name, kind FROM namespaces WHERE lower(name) = lower($1)`, [name]);
  if (!ns) throw notFound('Owner not found');
  return ns;
}

// Can the viewer publish to (and see private packages of) this namespace?
async function canPublish(ctx, ns) {
  const uid = ctx.user?.id;
  if (!uid) return false;
  if (ns.kind === 'user') return ctx.user.namespace_id === ns.id;
  return Boolean(await ctx.db.one(
    `SELECT 1 FROM organizations o JOIN org_members m ON m.org_id = o.id WHERE o.namespace_id = $1 AND m.user_id = $2`, [ns.id, uid]));
}

async function findPackage(ctx, ns, name, { write = false } = {}) {
  const pkg = await ctx.db.one(`SELECT * FROM packages WHERE namespace_id = $1 AND lower(name) = lower($2)`, [ns.id, name]);
  const allowed = await canPublish(ctx, ns);
  // Private packages are reported as missing to everyone who can't see them.
  if (!pkg || (pkg.visibility === 'private' && !allowed)) throw notFound('Package not found');
  if (write && !allowed) throw forbidden('You can’t manage packages for this owner.');
  return pkg;
}

export function register(router, { objects }) {
  router.get('/api/packages/:owner', async (ctx) => {
    const ns = await ownerFor(ctx, ctx.params.owner);
    const all = await canPublish(ctx, ns);
    return ctx.db.many(
      `SELECT p.name, p.description, p.visibility, p.updated_at, r.name AS repo,
              (SELECT version FROM package_versions v WHERE v.package_id = p.id ORDER BY v.id DESC LIMIT 1) AS latest_version,
              (SELECT coalesce(sum(f.download_count), 0) FROM package_versions v JOIN package_files f ON f.version_id = v.id WHERE v.package_id = p.id) AS downloads
         FROM packages p LEFT JOIN repositories r ON r.id = p.repo_id
        WHERE p.namespace_id = $1 AND (p.visibility = 'public' OR $2) ORDER BY p.updated_at DESC`, [ns.id, all]);
  });

  router.get('/api/packages/:owner/:name', async (ctx) => {
    const ns = await ownerFor(ctx, ctx.params.owner);
    const pkg = await findPackage(ctx, ns, ctx.params.name);
    const versions = await ctx.db.many(
      `SELECT v.id, v.version, v.created_at, u.username AS publisher FROM package_versions v LEFT JOIN users u ON u.id = v.publisher_id
        WHERE v.package_id = $1 ORDER BY v.id DESC LIMIT 100`, [pkg.id]);
    const files = await ctx.db.many(
      `SELECT version_id, id, filename, content_type, size_bytes, sha256, download_count, created_at FROM package_files
        WHERE version_id = ANY($1::bigint[]) ORDER BY filename`, [versions.map((v) => v.id)]);
    const repo = pkg.repo_id ? await ctx.db.one(`SELECT name FROM repositories WHERE id = $1`, [pkg.repo_id]) : null;
    return {
      owner: ns.name, name: pkg.name, description: pkg.description, visibility: pkg.visibility, repo: repo?.name || null,
      created_at: pkg.created_at, updated_at: pkg.updated_at, can_manage: await canPublish(ctx, ns),
      versions: versions.map((v) => ({ version: v.version, publisher: v.publisher, created_at: v.created_at, files: files.filter((f) => f.version_id === v.id).map(({ version_id, ...f }) => f) })),
    };
  });

  // Publish one file: PUT /api/packages/<owner>/<name>/<version>/<filename>  (raw body)
  router.put('/api/packages/:owner/:name/:version/:filename', async (ctx) => {
    const me = ctx.requireUser();
    ctx.rateLimit('package-publish', 120, 3600_000);
    const { name, version, filename } = ctx.params;
    const v = new Validator();
    if (!NAME_RE.test(name)) v.add('name', 'Package names use letters, numbers, ".", "-" and "_".');
    if (!VERSION_RE.test(version)) v.add('version', 'Invalid version.');
    if (!FILE_RE.test(filename) || filename === '.' || filename === '..') v.add('filename', 'Invalid file name.');
    v.assert();
    const ns = await ownerFor(ctx, ctx.params.owner);
    if (!(await canPublish(ctx, ns))) throw forbidden('You can’t publish packages for this owner.');
    if (Number(ctx.req.headers['content-length'] || 0) > MAX_FILE) throw new HttpError(413, 'Package files are limited to 500 MB.');

    let pkg = await ctx.db.one(`SELECT * FROM packages WHERE namespace_id = $1 AND lower(name) = lower($2)`, [ns.id, name]);
    if (!pkg) {
      const visibility = ctx.query.get('visibility') === 'private' ? 'private' : 'public';
      let repoId = null;
      if (ctx.query.get('repo')) {
        const r = await ctx.db.one(`SELECT id FROM repositories WHERE namespace_id = $1 AND lower(name) = lower($2)`, [ns.id, ctx.query.get('repo')]);
        if (!r) throw unprocessable('Validation failed', { repo: 'Repository not found for this owner.' });
        repoId = r.id;
      }
      try {
        pkg = await ctx.db.one(`INSERT INTO packages (namespace_id, name, visibility, repo_id, description) VALUES ($1, $2, $3, $4, $5) RETURNING *`,
          [ns.id, name, visibility, repoId, (ctx.query.get('description') || '').slice(0, 300)]);
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        pkg = await ctx.db.one(`SELECT * FROM packages WHERE namespace_id = $1 AND lower(name) = lower($2)`, [ns.id, name]);
      }
    }
    const ver = await ctx.db.one(
      `INSERT INTO package_versions (package_id, version, publisher_id) VALUES ($1, $2, $3)
       ON CONFLICT (package_id, version) DO UPDATE SET version = EXCLUDED.version RETURNING id`, [pkg.id, version, me.id]);
    if (await ctx.db.one(`SELECT 1 FROM package_files WHERE version_id = $1 AND filename = $2`, [ver.id, filename])) {
      throw conflict(`${filename} is already published in ${name}@${version}. Published files can’t be replaced; publish a new version.`);
    }
    const rawType = String(ctx.req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    const contentType = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(rawType) ? rawType : 'application/octet-stream';
    const key = objects.newKey('packages');
    const { size, sha256 } = await objects.putStream(key, ctx.req, { maxBytes: MAX_FILE });
    try {
      await ctx.db.query(
        `INSERT INTO package_files (version_id, filename, content_type, size_bytes, sha256, storage_key) VALUES ($1, $2, $3, $4, $5, $6)`,
        [ver.id, filename, contentType, size, sha256, key]);
    } catch (err) {
      await objects.delete(key);
      if (isUniqueViolation(err)) throw conflict(`${filename} is already published in ${name}@${version}.`);
      throw err;
    }
    await ctx.db.query(`UPDATE packages SET updated_at = now() WHERE id = $1`, [pkg.id]);
    await audit(ctx.db, ctx, 'package.publish', { meta: { owner: ns.name, name, version, filename, sha256 } });
    ctx.status = 201;
    return { name: pkg.name, version, filename, size, sha256 };
  });

  router.get('/api/packages/:owner/:name/:version/:filename', async (ctx) => {
    const ns = await ownerFor(ctx, ctx.params.owner);
    const pkg = await findPackage(ctx, ns, ctx.params.name);
    const f = await ctx.db.one(
      `SELECT f.* FROM package_files f JOIN package_versions v ON v.id = f.version_id WHERE v.package_id = $1 AND v.version = $2 AND f.filename = $3`,
      [pkg.id, ctx.params.version, ctx.params.filename]);
    if (!f) throw notFound('File not found');
    await ctx.db.query(`UPDATE package_files SET download_count = download_count + 1 WHERE id = $1`, [f.id]);
    const res = ctx.res;
    res.statusCode = 200;
    res.setHeader('Content-Type', f.content_type);
    res.setHeader('Content-Length', f.size_bytes);
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(f.filename)}`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('X-Checksum-SHA256', f.sha256);
    await new Promise((resolve) => {
      const s = objects.createReadStream(f.storage_key);
      s.on('error', () => { res.destroy(); resolve(); });
      s.on('end', resolve);
      s.pipe(res);
    });
  });

  router.patch('/api/packages/:owner/:name', async (ctx) => {
    ctx.requireUser();
    const ns = await ownerFor(ctx, ctx.params.owner);
    const pkg = await findPackage(ctx, ns, ctx.params.name, { write: true });
    const body = await ctx.body();
    const v = new Validator();
    const description = 'description' in body ? v.text('description', body.description, 300) : pkg.description;
    const visibility = 'visibility' in body ? v.oneOf('visibility', body.visibility, ['public', 'private']) : pkg.visibility;
    v.assert();
    await ctx.db.query(`UPDATE packages SET description = $2, visibility = $3, updated_at = now() WHERE id = $1`, [pkg.id, description, visibility]);
    return { ok: true };
  });

  router.delete('/api/packages/:owner/:name/versions/:version', async (ctx) => {
    ctx.requireUser();
    const ns = await ownerFor(ctx, ctx.params.owner);
    const pkg = await findPackage(ctx, ns, ctx.params.name, { write: true });
    const ver = await ctx.db.one(`SELECT id FROM package_versions WHERE package_id = $1 AND version = $2`, [pkg.id, ctx.params.version]);
    if (!ver) throw notFound('Version not found');
    const files = await ctx.db.many(`SELECT storage_key FROM package_files WHERE version_id = $1`, [ver.id]);
    await ctx.db.query(`DELETE FROM package_versions WHERE id = $1`, [ver.id]);
    for (const f of files) await objects.delete(f.storage_key);
    // A package without versions is removed entirely.
    const left = await ctx.db.one(`SELECT count(*) AS c FROM package_versions WHERE package_id = $1`, [pkg.id]);
    if (!left.c) await ctx.db.query(`DELETE FROM packages WHERE id = $1`, [pkg.id]);
    await audit(ctx.db, ctx, 'package.delete_version', { meta: { owner: ns.name, name: pkg.name, version: ctx.params.version } });
    return { ok: true };
  });
}
