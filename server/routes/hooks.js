import crypto from 'node:crypto';
import { Validator } from '../lib/validate.js';
import { notFound, unprocessable } from '../lib/errors.js';
import { audit } from '../lib/audit.js';
import { loadRepo } from '../services/repos.js';
import { WEBHOOK_EVENTS, validateHookUrl, repoSummary } from '../services/webhooks.js';
import { enqueue } from '../workers/queue.js';

const PUBLIC = 'id, url, content_type, events, is_active, last_status, last_delivery_at, created_at, (secret <> \'\') AS has_secret';

export function register(router, { worker }) {
  async function findHook(ctx, repo) {
    const hook = await ctx.db.one(`SELECT ${PUBLIC} FROM webhooks WHERE id = $1 AND repo_id = $2`, [Number(ctx.params.id) || 0, repo.id]);
    if (!hook) throw notFound('Webhook not found');
    return hook;
  }

  function input(ctx, body, partial) {
    const v = new Validator();
    const out = {};
    if (!partial || 'url' in body) {
      out.url = typeof body.url === 'string' ? body.url.trim() : '';
      const err = validateHookUrl(out.url, ctx.config.webhookAllowPrivate);
      if (err) v.add('url', err);
    }
    if ('secret' in body) {
      out.secret = typeof body.secret === 'string' ? body.secret : '';
      if (out.secret.length > 256) v.add('secret', 'Use at most 256 characters.');
    }
    if (!partial || 'events' in body) {
      out.events = Array.isArray(body.events) && body.events.length ? [...new Set(body.events)] : ['push'];
      if (out.events.some((e) => !WEBHOOK_EVENTS.includes(e))) v.add('events', 'Unknown event.');
    }
    if ('active' in body) out.is_active = body.active !== false;
    v.assert();
    return out;
  }

  async function ping(ctx, repo, hookId) {
    await enqueue(ctx.db, 'webhook.deliver', {
      hookId, event: 'ping', guid: crypto.randomUUID(),
      payload: { zen: 'Keep it logically awesome.', hook_id: hookId, repository: await repoSummary(ctx.db, repo.id), sender: { username: ctx.user.username } },
    });
    worker?.kick();
  }

  router.get('/api/repos/:owner/:repo/hooks', async (ctx) => {
    const repo = await loadRepo(ctx, 'admin');
    return { hooks: await ctx.db.many(`SELECT ${PUBLIC} FROM webhooks WHERE repo_id = $1 ORDER BY id`, [repo.id]), events: WEBHOOK_EVENTS };
  });

  router.post('/api/repos/:owner/:repo/hooks', async (ctx) => {
    ctx.requireUser();
    const repo = await loadRepo(ctx, 'admin');
    const h = input(ctx, await ctx.body(), false);
    const count = await ctx.db.one(`SELECT count(*) AS c FROM webhooks WHERE repo_id = $1`, [repo.id]);
    if (count.c >= 20) throw unprocessable('A repository can have at most 20 webhooks.');
    const row = await ctx.db.one(
      `INSERT INTO webhooks (repo_id, url, secret, events, is_active) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [repo.id, h.url, h.secret || '', h.events, h.is_active !== false]);
    await audit(ctx.db, ctx, 'webhook.create', { targetType: 'repository', targetId: repo.id, meta: { url: h.url, events: h.events } });
    await ping(ctx, repo, row.id);
    ctx.status = 201;
    return findHook({ ...ctx, params: { id: row.id } }, repo);
  });

  router.patch('/api/repos/:owner/:repo/hooks/:id', async (ctx) => {
    const repo = await loadRepo(ctx, 'admin');
    const hook = await findHook(ctx, repo);
    const h = input(ctx, await ctx.body(), true);
    const keys = Object.keys(h);
    if (keys.length) {
      await ctx.db.query(`UPDATE webhooks SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1`, [hook.id, ...keys.map((k) => h[k])]);
    }
    await audit(ctx.db, ctx, 'webhook.update', { targetType: 'repository', targetId: repo.id, meta: { id: hook.id } });
    return findHook(ctx, repo);
  });

  router.delete('/api/repos/:owner/:repo/hooks/:id', async (ctx) => {
    const repo = await loadRepo(ctx, 'admin');
    const hook = await findHook(ctx, repo);
    await ctx.db.query(`DELETE FROM webhooks WHERE id = $1`, [hook.id]);
    await audit(ctx.db, ctx, 'webhook.delete', { targetType: 'repository', targetId: repo.id, meta: { url: hook.url } });
    return { ok: true };
  });

  router.get('/api/repos/:owner/:repo/hooks/:id/deliveries', async (ctx) => {
    const repo = await loadRepo(ctx, 'admin');
    const hook = await findHook(ctx, repo);
    return ctx.db.many(
      `SELECT id, event, guid, status_code, duration_ms, error, delivered_at, request_headers, request_body, response_body
         FROM webhook_deliveries WHERE webhook_id = $1 ORDER BY id DESC LIMIT 50`, [hook.id]);
  });

  router.post('/api/repos/:owner/:repo/hooks/:id/pings', async (ctx) => {
    ctx.requireUser();
    const repo = await loadRepo(ctx, 'admin');
    const hook = await findHook(ctx, repo);
    await ping(ctx, repo, hook.id);
    return { queued: true };
  });

  router.post('/api/repos/:owner/:repo/hooks/:id/deliveries/:delivery/redeliver', async (ctx) => {
    ctx.requireUser();
    const repo = await loadRepo(ctx, 'admin');
    const hook = await findHook(ctx, repo);
    const d = await ctx.db.one(`SELECT event, request_body FROM webhook_deliveries WHERE id = $1 AND webhook_id = $2`, [Number(ctx.params.delivery) || 0, hook.id]);
    if (!d) throw notFound('Delivery not found');
    await enqueue(ctx.db, 'webhook.deliver', { hookId: hook.id, event: d.event, payload: JSON.parse(d.request_body), guid: crypto.randomUUID() });
    worker?.kick();
    return { queued: true };
  });
}
