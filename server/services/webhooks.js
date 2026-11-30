import crypto from 'node:crypto';
import dns from 'node:dns';
import net from 'node:net';
import http from 'node:http';
import https from 'node:https';
import { enqueue } from '../workers/queue.js';
import { publish } from '../lib/live.js';

export const WEBHOOK_EVENTS = ['push', 'issues', 'issue_comment', 'release', 'workflow_run'];

// ───────────── SSRF protection ─────────────
function ipv4ToInt(ip) { return ip.split('.').reduce((a, b) => (a << 8) + Number(b), 0) >>> 0; }
const V4_BLOCKS = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4],
].map(([base, bits]) => [ipv4ToInt(base), bits]);

export function isPrivateAddress(ip) {
  if (net.isIPv4(ip)) {
    const n = ipv4ToInt(ip);
    return V4_BLOCKS.some(([base, bits]) => (n >>> (32 - bits)) === (base >>> (32 - bits)));
  }
  const v6 = ip.toLowerCase();
  if (v6 === '::' || v6 === '::1') return true;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v6);
  if (mapped) return isPrivateAddress(mapped[1]);
  return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(v6);
}

// DNS lookup that refuses private addresses; used as the socket's lookup so the
// address that was checked is the one connected to (no DNS-rebinding window).
function guardedLookup(allowPrivate) {
  return (hostname, options, callback) => {
    dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) return callback(err);
      const ok = addresses.filter((a) => allowPrivate || !isPrivateAddress(a.address));
      if (!ok.length) return callback(Object.assign(new Error(`Refusing to deliver to a private address (${hostname})`), { code: 'EPRIVATE' }));
      if (options.all) return callback(null, ok);
      callback(null, ok[0].address, ok[0].family);
    });
  };
}

export function validateHookUrl(value, allowPrivate) {
  let u;
  try { u = new URL(value); } catch { return 'Enter a full http:// or https:// URL.'; }
  if (!['http:', 'https:'].includes(u.protocol)) return 'Only http and https URLs are supported.';
  if (u.username || u.password) return 'Put credentials in the secret, not the URL.';
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!allowPrivate && (host === 'localhost' || host.endsWith('.localhost') || (net.isIP(host) && isPrivateAddress(host)))) {
    return 'Webhooks cannot target private or local addresses on this server.';
  }
  return null;
}

export function sign(secret, body) {
  return `sha256=${crypto.createHmac('sha256', secret).update(body).digest('hex')}`;
}

// POSTs a JSON payload; resolves { status, body, duration, error }.
function post(url, body, headers, allowPrivate) {
  return new Promise((resolve) => {
    const u = new URL(url);
    const started = Date.now();
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(u, {
      method: 'POST', headers: { ...headers, 'Content-Length': Buffer.byteLength(body) }, timeout: 10_000,
      lookup: guardedLookup(allowPrivate),
    }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { if (data.length < 8192) data += d; });
      res.on('end', () => resolve({ status: res.statusCode, body: data.slice(0, 8192), duration: Date.now() - started }));
    });
    req.on('timeout', () => req.destroy(new Error('Timed out after 10 seconds')));
    req.on('error', (err) => resolve({ status: null, body: null, duration: Date.now() - started, error: err.message }));
    req.end(body);
  });
}

// ───────────── Emitting and delivering ─────────────
export async function repoSummary(db, repoId) {
  const r = await db.one(
    `SELECT r.id, r.name, r.visibility, r.default_branch, n.name AS owner FROM repositories r JOIN namespaces n ON n.id = r.namespace_id WHERE r.id = $1`, [repoId]);
  return r && { id: r.id, name: r.name, full_name: `${r.owner}/${r.name}`, owner: r.owner, private: r.visibility === 'private', default_branch: r.default_branch };
}

export async function emitWebhook(db, repoId, event, payload, worker) {
  if (event !== 'push') {
    const subject = payload.issue || payload.workflow_run || payload.release || {};
    publish(repoId, event, {
      action: payload.action ?? null,
      number: subject.number ?? null,
      ...(payload.workflow_run ? { conclusion: subject.conclusion ?? null, name: subject.name ?? null } : {}),
      ...(payload.release ? { tag: subject.tag_name ?? null } : {}),
    });
  }
  const hooks = await db.one(`SELECT count(*) AS c FROM webhooks WHERE repo_id = $1 AND is_active AND $2 = ANY(events)`, [repoId, event]);
  if (!hooks.c) return;
  const repository = await repoSummary(db, repoId);
  await enqueue(db, 'webhook.dispatch', { repoId, event, payload: { ...payload, repository } });
  worker?.kick();
}

export async function dispatchWebhook(db, { repoId, event, payload }) {
  const hooks = await db.many(`SELECT id FROM webhooks WHERE repo_id = $1 AND is_active AND $2 = ANY(events)`, [repoId, event]);
  for (const h of hooks) await enqueue(db, 'webhook.deliver', { hookId: h.id, event, payload, guid: crypto.randomUUID() });
}

// One delivery attempt. Throwing lets the job queue retry with backoff.
export async function deliverWebhook(db, config, { hookId, event, payload, guid }) {
  const hook = await db.one(`SELECT * FROM webhooks WHERE id = $1`, [hookId]);
  if (!hook || !hook.is_active) return;
  const body = JSON.stringify(payload);
  const headers = {
    'Content-Type': 'application/json',
    'User-Agent': 'KEX-Hookshot',
    'X-KEX-Event': event,
    'X-KEX-Delivery': guid,
    'X-KEX-Hook-ID': String(hook.id),
  };
  if (hook.secret) headers['X-KEX-Signature-256'] = sign(hook.secret, body);
  const urlError = validateHookUrl(hook.url, config.webhookAllowPrivate);
  const result = urlError ? { status: null, body: null, duration: 0, error: urlError } : await post(hook.url, body, headers, config.webhookAllowPrivate);
  await db.query(
    `INSERT INTO webhook_deliveries (webhook_id, event, guid, request_body, request_headers, status_code, response_body, duration_ms, error)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [hook.id, event, guid, body, { ...headers, 'X-KEX-Signature-256': headers['X-KEX-Signature-256'] ? '(signed)' : undefined }, result.status, result.body, result.duration, result.error || null]);
  await db.query(`UPDATE webhooks SET last_status = $2, last_delivery_at = now() WHERE id = $1`, [hook.id, result.status ?? 0]);
  // Keep the newest 100 deliveries per hook.
  await db.query(`DELETE FROM webhook_deliveries WHERE webhook_id = $1 AND id NOT IN (SELECT id FROM webhook_deliveries WHERE webhook_id = $1 ORDER BY id DESC LIMIT 100)`, [hook.id]);
  const ok = result.status >= 200 && result.status < 300;
  if (!ok && !urlError && result.error?.includes('private') !== true) throw new Error(`Delivery failed: ${result.error || `HTTP ${result.status}`}`);
}

// Translates issue / pull request activity (the notify.issue job payload) into webhook events.
export async function emitIssueWebhook(db, { issueId, actorId, action, text }, worker) {
  const i = await db.one(
    `SELECT i.id, i.number, i.title, i.state, i.state_reason, i.is_pull, i.repo_id, i.created_at, u.username AS author,
            p.head_ref, p.base_ref, p.head_sha, p.merged_at, p.merge_commit_sha
       FROM issues i LEFT JOIN users u ON u.id = i.author_id LEFT JOIN pull_requests p ON p.issue_id = i.id WHERE i.id = $1`, [issueId]);
  if (!i) return;
  if (i.is_pull) return; // pull requests were removed
  const sender = actorId ? (await db.one(`SELECT username FROM users WHERE id = $1`, [actorId]))?.username : null;
  const subject = {
    number: i.number, title: i.title, state: i.state, state_reason: i.state_reason, author: i.author, created_at: i.created_at,
    ...(i.is_pull ? { head: i.head_ref, base: i.base_ref, head_sha: i.head_sha, merged: Boolean(i.merged_at), merge_commit_sha: i.merge_commit_sha } : {}),
  };
  const key = i.is_pull ? 'pull_request' : 'issue';
  let event = i.is_pull ? 'pull_request' : 'issues';
  let act = action;
  if (action === 'commented') { event = 'issue_comment'; act = 'created'; }
  else if (action === 'review') { event = 'pull_request_review'; act = 'submitted'; }
  else if (action === 'merged') act = 'closed';
  else if (!['opened', 'closed', 'reopened', 'assigned', 'review_requested'].includes(action)) return;
  await emitWebhook(db, i.repo_id, event, { action: act, [key]: subject, ...(text && event !== key ? { comment: { body: text } } : {}), sender: { username: sender } }, worker);
}
