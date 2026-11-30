import { Router } from './http/router.js';
import { parseCookies, serializeCookie, appendCookie, clientIp, readJson, sendJson } from './http/request.js';
import { resolveStatic, sendFile, sendSelfContainedPage } from './http/static.js';
import { setSecurityHeaders, checkCsrf, RateLimiter, randomToken, CSRF_COOKIE } from './http/security.js';
import { loadSession, SESSION_COOKIE } from './auth/sessions.js';
import { HttpError, unauthorized, notFound, forbidden } from './lib/errors.js';
import { authenticateToken, bearerFrom, scopeForPath, assertTokenAllowed } from './auth/tokens.js';
import * as tokenRoutes from './routes/tokens.js';
import * as authRoutes from './routes/auth.js';
import * as supabaseAuthRoutes from './routes/supabaseAuth.js';
import * as userRoutes from './routes/users.js';
import * as accountRoutes from './routes/account.js';
import * as notificationRoutes from './routes/notifications.js';
import * as searchRoutes from './routes/search.js';
import * as repoRoutes from './routes/repos.js';
import * as repoContentRoutes from './routes/repoContents.js';
import * as issueRoutes from './routes/issues.js';
import * as forkRoutes from './routes/forks.js';
import { notifyIssueActivity } from './services/notify.js';
import { installHooks } from './services/protection.js';
import * as exploreRoutes from './routes/explore.js';
import * as orgRoutes from './routes/orgs.js';
import * as releaseRoutes from './routes/releases.js';
import * as wikiRoutes from './routes/wiki.js';
import * as projectRoutes from './routes/projects.js';
import { notifyRelease } from './services/notify.js';
import { LocalObjectStore } from './storage/objects.js';
import * as hookRoutes from './routes/hooks.js';
import * as actionRoutes from './routes/actions.js';
import * as packageRoutes from './routes/packages.js';
import * as insightRoutes from './routes/insights.js';
import * as avatarRoutes from './routes/avatars.js';
import { emitWebhook, emitIssueWebhook, dispatchWebhook, deliverWebhook } from './services/webhooks.js';
import { publish as publishLive } from './lib/live.js';
import { createBackup, queueBackup } from './services/backup.js';
import { isGitRequest, handleGitHttp } from './git/http.js';
import { createWorker } from './workers/queue.js';
import { refreshRepository } from './services/repos.js';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { Metrics } from './lib/metrics.js';
import { gitCache } from './lib/cache.js';
import { safeEqual } from './http/security.js';

export function createApp({ db, config, log: baseLog = console }) {
  // Accept console-like loggers (tests pass a stub with only error()).
  const log = { debug() {}, info() {}, warn() {}, error() {}, ...baseLog };
  if (baseLog === console) Object.assign(log, { info: console.log, warn: console.warn, error: console.error });
  const metrics = new Metrics();
  const startedAt = Date.now();
  let gitVersion = 'unknown';
  try { gitVersion = execFileSync('git', ['--version'], { encoding: 'utf8', windowsHide: true }).trim().replace(/^git version /, ''); } catch { /* reported by health */ }
  const router = new Router();
  // Liveness/readiness: database round-trip, git availability, migrations.
  router.get('/api/health', async (ctx) => {
    const t0 = Date.now();
    const migrations = await ctx.db.one(`SELECT max(version) AS latest, count(*) AS applied FROM schema_migrations`);
    return {
      status: gitVersion === 'unknown' ? 'degraded' : 'ok',
      db: { ok: true, driver: ctx.db.driver, latency_ms: Date.now() - t0, migration: migrations.latest },
      git: { ok: gitVersion !== 'unknown', version: gitVersion },
      uptime_s: Math.round((Date.now() - startedAt) / 1000),
    };
  });
  // Extension points used by CI (and future features) to react to pushes / PR activity.
  const onPushHooks = [];
  const onIssueHooks = [];
  // Re-reads a repository after a push / web commit / merge, then reacts to the
  // updated branches: push webhooks and CI triggers.
  async function refreshAndReact(payload) {
    const result = await refreshRepository(db, config.dataDir, payload);
    const pushes = result?.pushes || [];
    publishLive(payload.repoId, 'repo.updated', { refs: pushes.map((p) => ({ ref: p.ref, before: p.before, after: p.after })) });
    if (!pushes.length) return result;
    const pusher = payload.actorId ? (await db.one(`SELECT username FROM users WHERE id = $1`, [payload.actorId]))?.username : null;
    for (const p of pushes) {
      await emitWebhook(db, payload.repoId, 'push', { ref: `refs/heads/${p.ref}`, before: p.before, after: p.after, commits: p.commits, pusher: { username: pusher } }, worker);
    }
    for (const fn of onPushHooks) await fn(payload, pushes);
    return result;
  }
  const backup = createBackup({ config, db, log });
  // Background jobs run in-process; index.js starts polling, tests call drain().
  const worker = createWorker(db, {
    'repo.refresh': (payload) => refreshAndReact(payload),
    'notify.issue': async (payload) => {
      await notifyIssueActivity(db, payload);
      await emitIssueWebhook(db, payload, worker);
      await onIssueHooks.reduce((pr, fn) => pr.then(() => fn(payload)), Promise.resolve());
    },
    'notify.release': async (payload) => {
      await notifyRelease(db, payload);
      const rel = await db.one(`SELECT r.repo_id, r.tag_name, r.name, r.body, r.is_prerelease, u.username FROM releases r LEFT JOIN users u ON u.id = r.author_id WHERE r.id = $1`, [payload.releaseId]);
      if (rel) await emitWebhook(db, rel.repo_id, 'release', { action: 'published', release: { tag_name: rel.tag_name, name: rel.name, body: rel.body, prerelease: rel.is_prerelease, author: rel.username } }, worker);
    },
    'webhook.dispatch': (payload) => dispatchWebhook(db, payload),
    'backup.run': (payload) => backup?.run(payload),
    'webhook.deliver': (payload) => deliverWebhook(db, config, payload),
  }, { log });
  installHooks(config.dataDir);
  const objects = new LocalObjectStore(path.join(config.dataDir, 'objects'));
  // Uploaded files are copied to the backup too (when backups are on).
  objects.onChange = (key, action) => { queueBackup(db, { key, action }).then(() => worker.kick()); };
  for (const mod of [authRoutes, supabaseAuthRoutes, userRoutes, accountRoutes, notificationRoutes, searchRoutes, repoRoutes, repoContentRoutes, issueRoutes,
    forkRoutes, exploreRoutes, orgRoutes, releaseRoutes, wikiRoutes, projectRoutes, tokenRoutes, hookRoutes, actionRoutes, packageRoutes, insightRoutes, avatarRoutes]) {
    mod.register(router, { worker, objects, onPushHooks, onIssueHooks, db, config, refreshAndReact });
  }

  const limiter = new RateLimiter();
  // Only for load testing on an isolated instance; refused in production by index.js.
  limiter.disabled = process.env.KEX_DISABLE_RATE_LIMITS === "1";
  // Third-party browser modules served from node_modules (exact files only).
  const VENDOR = {
    '/vendor/marked.esm.js': path.join(config.root, 'node_modules', 'marked', 'lib', 'marked.esm.js'),
  };

  async function handleApi(req, res, url, cookies) {
    const ctx = {
      req, res, url, db, config,
      query: url.searchParams,
      params: {},
      cookies,
      ip: clientIp(req, config.trustProxy),
      status: 200,
      user: null,
      session: null,
      body: (opts) => readJson(req, opts?.limit),
      rateLimit: (bucket, limit, windowMs) => limiter.hit(`${bucket}:${ctx.ip}`, limit, windowMs),
      token: null,
      // The user id used for repository visibility: tokens without the "repo" scope see what anonymous visitors see.
      get repoViewer() { return ctx.token && !ctx.token.scopes.includes('repo') ? null : ctx.user?.id ?? null; },
      requireUser() {
        if (!ctx.user) throw unauthorized();
        // Token requests must carry the scope for this API area.
        if (ctx.token) {
          const need = scopeForPath(url.pathname);
          if (!ctx.token.scopes.includes(need)) throw forbidden(`This token needs the "${need}" scope.`);
        }
        return ctx.user;
      },
    };
    try {
      ctx.rateLimit('api', 600, 60_000);
      const match = router.match(req.method, url.pathname);
      if (!match) throw notFound('API endpoint not found');
      if (match.methodNotAllowed) throw new HttpError(405, 'Method not allowed');
      const bearer = bearerFrom(req);
      if (match.route.options.machine) {
        // Machine endpoints (CI runners) authenticate themselves; no cookies involved.
      } else if (bearer) {
        // Token auth: no cookies are used, so CSRF does not apply.
        assertTokenAllowed(url.pathname);
        const auth = await authenticateToken(db, bearer);
        if (!auth) throw unauthorized('Bad credentials: the token is invalid or expired.');
        Object.assign(ctx, auth);
        limiter.hit(`token:${auth.token.id}`, 5000, 3600_000);
      } else {
        checkCsrf(req, cookies, config);
        const loaded = await loadSession(db, cookies[SESSION_COOKIE]);
        if (loaded) Object.assign(ctx, loaded);
      }
      ctx.params = match.params;
      req.kex.route = match.route.pattern;
      req.kex.userId = ctx.user?.id ?? null;
      const result = await match.route.handler(ctx);
      if (res.writableEnded) return;
      if (result === undefined) sendJson(res, 204);
      else sendJson(res, ctx.status, result);
    } catch (err) {
      if (err instanceof HttpError) {
        sendJson(res, err.status, { error: err.message, ...(err.details ? { fields: err.details } : {}) });
      } else {
        log.error('unhandled API error', { err, request_id: req.kex.id, route: req.kex.route });
        if (!res.headersSent) sendJson(res, 500, { error: 'Something went wrong on our side.', request_id: req.kex.id });
        else res.destroy();
      }
    }
  }

  function handleStatic(req, res, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.statusCode = 405;
      return res.end();
    }
    if (VENDOR[url.pathname]) {
      const vendored = resolveStatic(path.dirname(VENDOR[url.pathname]), '/' + path.basename(VENDOR[url.pathname]));
      if (vendored) return sendFile(req, res, vendored, { cache: 'public, max-age=86400' });
    }
    // The landing page is one self-contained file, served with its own hash-based policy.
    if (url.pathname === '/welcome' || url.pathname === '/landing.html') {
      const landing = resolveStatic(config.publicDir, '/landing.html');
      if (landing) return sendSelfContainedPage(req, res, landing);
    }
    const file = resolveStatic(config.publicDir, url.pathname);
    if (file && url.pathname !== '/index.html') return sendFile(req, res, file);
    // Missing asset files get a real 404; every other path is an app route
    // (including repository paths such as /owner/repo/blob/main/app.js).
    if (/^\/(css|js|vendor)\//.test(url.pathname) || url.pathname === '/favicon.ico') {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      return res.end('Not found');
    }
    // Everything else is an application route rendered by the SPA.
    return sendFile(req, res, resolveStatic(config.publicDir, '/index.html'));
  }

  // Prometheus scrape endpoint; disabled unless KEX_METRICS_TOKEN is set.
  async function handleMetrics(req, res) {
    const auth = /^Bearer (.+)$/.exec(req.headers.authorization || '')?.[1] || '';
    if (!config.metricsToken || !safeEqual(auth, config.metricsToken)) {
      res.statusCode = 404;
      return res.end('Not found');
    }
    const [jobs, runners, wf] = await Promise.all([
      db.many(`SELECT queue, status, count(*) AS c FROM jobs WHERE status IN ('queued', 'running', 'failed') GROUP BY queue, status`),
      db.one(`SELECT count(*) FILTER (WHERE last_seen_at > now() - interval '2 minutes') AS online FROM runners`),
      db.many(`SELECT status, count(*) AS c FROM workflow_jobs WHERE status <> 'completed' GROUP BY status`),
    ]);
    const mem = process.memoryUsage();
    res.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
    res.end(metrics.render([
      { name: 'kex_jobs', help: 'Background jobs by queue and status', values: jobs.map((j) => ({ labels: { queue: j.queue, status: j.status }, value: j.c })) },
      { name: 'kex_ci_jobs', help: 'CI jobs not yet completed', values: wf.map((j) => ({ labels: { status: j.status }, value: j.c })) },
      { name: 'kex_ci_runners_online', help: 'Runners seen in the last 2 minutes', value: runners.online },
      { name: 'kex_git_cache_hits_total', help: 'Git result cache hits', value: gitCache.hits },
      { name: 'kex_git_cache_misses_total', help: 'Git result cache misses', value: gitCache.misses },
      { name: 'kex_process_resident_memory_bytes', help: 'Resident set size', value: mem.rss },
      { name: 'kex_process_heap_used_bytes', help: 'V8 heap used', value: mem.heapUsed },
      { name: 'kex_process_uptime_seconds', help: 'Process uptime', value: Math.round((Date.now() - startedAt) / 1000) },
    ]));
  }

  const handler = async (req, res) => {
    // Request id: echoed in X-Request-Id, logs and 500 responses.
    const incoming = req.headers['x-request-id'];
    req.kex = { id: config.trustProxy && typeof incoming === 'string' && /^[\w-]{8,64}$/.test(incoming) ? incoming : crypto.randomUUID(), route: null, userId: null };
    res.setHeader('X-Request-Id', req.kex.id);
    const started = process.hrtime.bigint();
    res.on('finish', () => {
      const seconds = Number(process.hrtime.bigint() - started) / 1e9;
      const reqPath = req.url.split('?')[0];
      const group = reqPath.startsWith('/api/') ? 'api' : isGitRequest(reqPath) ? 'git' : 'web';
      const route = req.kex.route || (group === 'git' ? reqPath.replace(/^\/[^/]+\/[^/]+?\//, '/:owner/:repo/') : group);
      metrics.inc('kex_http_requests_total', { group, route, method: req.method, status: `${Math.floor(res.statusCode / 100)}xx` }, 1, 'HTTP requests');
      metrics.observe('kex_http_request_duration_seconds', { group }, seconds, 'HTTP request duration');
      if (group !== 'web' || res.statusCode >= 500) {
        const entry = { request_id: req.kex.id, method: req.method, route, status: res.statusCode, ms: Math.round(seconds * 1000), user_id: req.kex.userId };
        if (res.statusCode >= 500) log.error('request failed', entry);
        else log.info('request', entry);
      }
    });
    setSecurityHeaders(res, { secure: config.secureCookies });
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      res.statusCode = 400;
      return res.end();
    }
    const cookies = parseCookies(req.headers.cookie);
    // Issue the CSRF double-submit token to every client that lacks one.
    if (!cookies[CSRF_COOKIE] || cookies[CSRF_COOKIE].length < 20) {
      const token = randomToken(24);
      appendCookie(res, serializeCookie(CSRF_COOKIE, token, { secure: config.secureCookies, sameSite: 'Strict', maxAge: 365 * 86400 }));
      // The token only protects later requests; this one keeps the cookie it sent.
    }
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return handleApi(req, res, url, cookies);
    if (url.pathname === '/metrics') return handleMetrics(req, res).catch((err) => { log.error('metrics failed', { err }); res.statusCode = 500; res.end(); });
    if (isGitRequest(url.pathname)) {
      return handleGitHttp(req, res, url, { db, config, limiter, worker, ip: clientIp(req, config.trustProxy) })
        .catch((err) => { log.error(err); if (!res.headersSent) { res.statusCode = 500; res.end(); } });
    }
    return handleStatic(req, res, url);
  };
  handler.limiter = limiter;
  handler.backup = backup;
  handler.metrics = metrics;
  handler.router = router;
  handler.worker = worker;
  handler.onPushHooks = onPushHooks;
  handler.onIssueHooks = onIssueHooks;
  return handler;
}
