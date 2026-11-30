// Live repository events for open browser tabs, sent as Server-Sent Events.
//
// KEX runs as one process (Git storage is on local disk and the job worker runs
// in-process), so an in-memory bus reaches every subscriber. Events carry only
// identifiers (numbers, refs, states); clients refetch through the normal API,
// so every detail they show still passes the usual permission checks.
import { getRepoPermission } from '../services/repos.js';
import { atLeast } from '../auth/permissions.js';

const subscribers = new Map(); // repoId → Set<fn>
const streams = new Set();     // open responses, closed on shutdown
const perClient = new Map();   // ip → open stream count

export const MAX_STREAMS_PER_CLIENT = 20;
const HEARTBEAT_MS = 25_000;
const RECHECK_MS = 60_000;

export function publish(repoId, type, data = {}) {
  const set = subscribers.get(String(repoId));
  if (!set?.size) return;
  const event = { type, at: new Date().toISOString(), ...data };
  for (const fn of set) {
    try { fn(event); } catch { /* a broken stream must not affect the publisher */ }
  }
}

export function subscribe(repoId, fn) {
  const key = String(repoId);
  if (!subscribers.has(key)) subscribers.set(key, new Set());
  subscribers.get(key).add(fn);
  return () => {
    const set = subscribers.get(key);
    set?.delete(fn);
    if (set && !set.size) subscribers.delete(key);
  };
}

export const liveStats = () => ({ streams: streams.size, repos: subscribers.size });

/** Ends every open stream (used on shutdown so server.close() isn't held open). */
export function closeAllStreams() {
  for (const res of streams) { try { res.end(); } catch { /* ignore */ } }
  streams.clear();
}

/**
 * Streams events for one repository. `ctx` has already passed loadRepo (read access).
 * Access is re-checked every minute; the stream ends if the viewer loses it
 * (repository made private, collaborator removed, session signed out).
 */
export function streamRepoEvents(ctx, repo) {
  const { req, res, db } = ctx;
  const ip = ctx.ip || 'unknown';
  const open = perClient.get(ip) || 0;
  if (open >= MAX_STREAMS_PER_CLIENT) {
    res.statusCode = 429;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Retry-After', '30');
    return res.end(JSON.stringify({ error: 'Too many live connections from this address.' }));
  }
  perClient.set(ip, open + 1);
  streams.add(res);

  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no'); // nginx: don't buffer the stream
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();
  res.write('retry: 5000\n\n');
  res.write(`event: hello\ndata: ${JSON.stringify({ repo: repo.full_name || `${repo.owner}/${repo.name}` })}\n\n`);

  const send = (event) => {
    if (res.writableEnded) return;
    res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  };
  const unsubscribe = subscribe(repo.id, send);
  const heartbeat = setInterval(() => { if (!res.writableEnded) res.write(': ping\n\n'); }, HEARTBEAT_MS);
  heartbeat.unref?.();

  const recheck = setInterval(async () => {
    try {
      if (!(await stillAllowed(db, repo.id, ctx))) {
        send({ type: 'access.revoked' });
        cleanup();
        res.end();
      }
    } catch { /* database hiccup: keep the stream; try again next minute */ }
  }, RECHECK_MS);
  recheck.unref?.();

  let done = false;
  function cleanup() {
    if (done) return;
    done = true;
    clearInterval(heartbeat);
    clearInterval(recheck);
    unsubscribe();
    streams.delete(res);
    const n = (perClient.get(ip) || 1) - 1;
    if (n > 0) perClient.set(ip, n); else perClient.delete(ip);
  }
  req.on('close', cleanup);
  res.on('close', cleanup);
}

async function stillAllowed(db, repoId, ctx) {
  const repo = await db.one(`SELECT id, namespace_id, visibility FROM repositories WHERE id = $1`, [repoId]);
  if (!repo) return false;
  if (ctx.session?.id) {
    const s = await db.one(`SELECT 1 AS ok FROM sessions WHERE id = $1 AND expires_at > now()`, [ctx.session.id]);
    if (!s) return false;
  }
  if (ctx.token?.id) {
    const t = await db.one(`SELECT 1 AS ok FROM api_tokens WHERE id = $1 AND (expires_at IS NULL OR expires_at > now())`, [ctx.token.id]);
    if (!t) return false;
  }
  return atLeast(await getRepoPermission(db, repo, ctx.repoViewer), 'read');
}
