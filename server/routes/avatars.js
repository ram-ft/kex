import { Readable } from 'node:stream';
import { notFound, unprocessable, forbidden, HttpError } from '../lib/errors.js';
import { audit } from '../lib/audit.js';

const MAX_AVATAR = 1024 * 1024;

// Detects the image type from its first bytes. SVG is deliberately not accepted.
export function sniffImage(buf) {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 6 && /^GIF8[79]a$/.test(buf.subarray(0, 6).toString('latin1'))) return 'image/gif';
  if (buf.length >= 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

async function readLimited(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new HttpError(413, 'Avatars are limited to 1 MB.');
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

// Deterministic 5×5 mirrored pattern (same algorithm as the client fallback).
export function identiconSvg(name) {
  let x = 2166136261;
  for (const ch of String(name).toLowerCase()) { x ^= ch.charCodeAt(0); x = Math.imul(x, 16777619); }
  const seed = x >>> 0;
  const hue = seed % 360;
  let bits = seed;
  let rects = '';
  for (let y = 0; y < 5; y++) {
    for (let col = 0; col < 3; col++) {
      bits = Math.imul(bits ^ (bits >>> 13), 0x5bd1e995) >>> 0;
      if (bits & 1) {
        rects += `<rect x="${col + 1}" y="${y + 1}" width="1" height="1"/>`;
        if (col < 2) rects += `<rect x="${5 - col}" y="${y + 1}" width="1" height="1"/>`;
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 7 7" shape-rendering="crispEdges"><rect width="7" height="7" fill="hsl(${hue} 30% 92%)"/><g fill="hsl(${hue} 55% 52%)">${rects}</g></svg>`;
}

export function register(router, { objects }) {
  async function store(ctx, table, id, oldKey) {
    const buf = await readLimited(ctx.req, MAX_AVATAR);
    const type = sniffImage(buf);
    if (!type) throw unprocessable('Upload a PNG, JPEG, GIF or WebP image.');
    const key = objects.newKey('avatars');
    await objects.putStream(key, Readable.from([buf]), { maxBytes: MAX_AVATAR });
    // table is one of two fixed names.
    await ctx.db.query(`UPDATE ${table} SET avatar_key = $2, avatar_type = $3, avatar_updated_at = now() WHERE id = $1`, [id, key, type]);
    if (oldKey) await objects.delete(oldKey);
    return { type, size: buf.length };
  }

  router.put('/api/user/avatar', async (ctx) => {
    const me = ctx.requireUser();
    ctx.rateLimit('avatar', 60, 600_000); // picking between ready-made pictures is many quick uploads
    const row = await ctx.db.one(`SELECT avatar_key FROM users WHERE id = $1`, [me.id]);
    const r = await store(ctx, 'users', me.id, row.avatar_key);
    await audit(ctx.db, ctx, 'user.avatar_update');
    return r;
  });

  router.delete('/api/user/avatar', async (ctx) => {
    const me = ctx.requireUser();
    const row = await ctx.db.one(`SELECT avatar_key FROM users WHERE id = $1`, [me.id]);
    await ctx.db.query(`UPDATE users SET avatar_key = NULL, avatar_type = NULL, avatar_updated_at = now() WHERE id = $1`, [me.id]);
    if (row.avatar_key) await objects.delete(row.avatar_key);
    return { ok: true };
  });

  router.put('/api/orgs/:org/avatar', async (ctx) => {
    const me = ctx.requireUser();
    ctx.rateLimit('avatar', 60, 600_000); // picking between ready-made pictures is many quick uploads
    const org = await ctx.db.one(
      `SELECT o.id, o.avatar_key, m.role FROM organizations o LEFT JOIN org_members m ON m.org_id = o.id AND m.user_id = $2 WHERE lower(o.login) = lower($1)`,
      [ctx.params.org, me.id]);
    if (!org) throw notFound('Organization not found');
    if (org.role !== 'owner') throw forbidden('Only organization owners can change the avatar.');
    return store(ctx, 'organizations', org.id, org.avatar_key);
  });

  // Public avatar for any user or organization; generated pattern when none is uploaded.
  router.get('/api/avatars/:name', async (ctx) => {
    const name = ctx.params.name;
    const row = await ctx.db.one(
      `SELECT coalesce(u.avatar_key, o.avatar_key) AS key, coalesce(u.avatar_type, o.avatar_type) AS type,
              coalesce(u.avatar_updated_at, o.avatar_updated_at) AS updated
         FROM namespaces n LEFT JOIN users u ON u.namespace_id = n.id LEFT JOIN organizations o ON o.namespace_id = n.id
        WHERE lower(n.name) = lower($1)`, [name]);
    const res = ctx.res;
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
    // Always revalidate (cheap 304s) so a new picture shows up for everyone at once.
    res.setHeader('Cache-Control', 'public, no-cache');
    if (!row?.key) {
      const svg = identiconSvg(name);
      const tag = `"id-${Buffer.from(name.toLowerCase()).toString('hex').slice(0, 40)}"`;
      res.setHeader('ETag', tag);
      if (ctx.req.headers['if-none-match'] === tag) { res.statusCode = 304; return res.end(); }
      res.statusCode = 200;
      res.setHeader('Content-Type', 'image/svg+xml');
      res.setHeader('Content-Length', Buffer.byteLength(svg));
      return res.end(svg);
    }
    const etag = `"${row.key.slice(-12)}"`;
    res.setHeader('ETag', etag);
    if (ctx.req.headers['if-none-match'] === etag) { res.statusCode = 304; return res.end(); }
    res.statusCode = 200;
    res.setHeader('Content-Type', row.type);
    await new Promise((resolve) => {
      const s = objects.createReadStream(row.key);
      s.on('error', () => { res.destroy(); resolve(); });
      s.on('end', resolve);
      s.pipe(res);
    });
  });
}
