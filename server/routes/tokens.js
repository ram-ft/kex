import { Validator } from '../lib/validate.js';
import { notFound } from '../lib/errors.js';
import { audit } from '../lib/audit.js';
import { newToken, TOKEN_SCOPES } from '../auth/tokens.js';

export function register(router) {
  router.get('/api/user/tokens', async (ctx) => {
    const me = ctx.requireUser();
    const rows = await ctx.db.many(
      `SELECT id, name, token_prefix, scopes, expires_at, last_used_at, created_at FROM api_tokens WHERE user_id = $1 ORDER BY created_at DESC`, [me.id]);
    return { tokens: rows, scopes: TOKEN_SCOPES };
  });

  // The full token is returned once, here, and never again.
  router.post('/api/user/tokens', async (ctx) => {
    const me = ctx.requireUser();
    ctx.rateLimit('token-create', 20, 3600_000);
    const body = await ctx.body();
    const v = new Validator();
    const name = v.text('name', body.name, 100);
    if (!name) v.add('name', 'Give the token a name so you can recognise it later.');
    const scopes = Array.isArray(body.scopes) ? [...new Set(body.scopes)] : [];
    if (scopes.some((s) => !(s in TOKEN_SCOPES))) v.add('scopes', 'Unknown scope.');
    const days = body.expires_in_days === null ? null : Number(body.expires_in_days ?? 30);
    if (days !== null && ![7, 30, 60, 90, 365].includes(days)) v.add('expires_in_days', 'Choose 7, 30, 60, 90 or 365 days, or no expiration.');
    v.assert();
    const { token, hash, prefix } = newToken();
    const row = await ctx.db.one(
      `INSERT INTO api_tokens (user_id, name, token_hash, token_prefix, scopes, expires_at)
       VALUES ($1, $2, $3, $4, $5, CASE WHEN $6::int IS NULL THEN NULL ELSE now() + ($6::int || ' days')::interval END)
       RETURNING id, name, token_prefix, scopes, expires_at, created_at`,
      [me.id, name, hash, prefix, scopes, days]);
    await audit(ctx.db, ctx, 'token.create', { meta: { name, scopes } });
    ctx.status = 201;
    return { ...row, token };
  });

  router.delete('/api/user/tokens/:id', async (ctx) => {
    const me = ctx.requireUser();
    const r = await ctx.db.query(`DELETE FROM api_tokens WHERE id = $1 AND user_id = $2`, [Number(ctx.params.id) || 0, me.id]);
    if (!r.rowCount) throw notFound('Token not found');
    await audit(ctx.db, ctx, 'token.revoke');
    return { ok: true };
  });
}
