import { spawn } from 'node:child_process';
import { findRepo, getRepoPermission } from '../services/repos.js';
import { atLeast } from '../auth/permissions.js';
import { verifyPassword, burnPasswordCheck } from '../auth/passwords.js';
import { reposRoot, repoRelPath, wikiDir, repoDir } from './storage.js';
import fs from 'node:fs';
import { initBare } from './git.js';
import { hooksDir } from './storage.js';
import { gitEnv, invalidateRefs } from './git.js';
import { enqueue } from '../workers/queue.js';
import { audit } from '../lib/audit.js';
import { listRules } from '../services/protection.js';
import { authenticateToken } from '../auth/tokens.js';
import { sha256 } from '../http/security.js';
import { publish } from '../lib/live.js';
import { queueBackup } from '../services/backup.js';

// Smart HTTP Git transport: /<owner>/<repo>(.repo)/info/refs?service=...,
// (".git" and no suffix are accepted too, so older remotes keep working)
// /git-upload-pack and /git-receive-pack. Authorization is decided here;
// git http-backend only ever sees a repository path derived from the id.
const GIT_PATH = /^\/([^/]+)\/([^/]+?)(?:\.repo|\.git)?\/(info\/refs|git-upload-pack|git-receive-pack)$/;
const SERVICES = new Set(['git-upload-pack', 'git-receive-pack']);
const MAX_PUSH_BYTES = 1024 * 1024 * 1024;
const TIMEOUT_MS = 10 * 60 * 1000;

export function isGitRequest(pathname) {
  return GIT_PATH.test(pathname);
}

function deny(res, status, message, { challenge = false } = {}) {
  res.statusCode = status;
  if (challenge) res.setHeader('WWW-Authenticate', 'Basic realm="KEX", charset="UTF-8"');
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.end(`${message}\n`);
}

async function authenticate(db, req) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Basic ')) return { user: null, attempted: false };
  let decoded;
  try { decoded = Buffer.from(header.slice(6), 'base64').toString('utf8'); } catch { return { user: null, attempted: true }; }
  const i = decoded.indexOf(':');
  if (i < 0) return { user: null, attempted: true };
  const login = decoded.slice(0, i);
  const password = decoded.slice(i + 1);
  if (!login || !password || login.length > 254 || password.length > 256) return { user: null, attempted: true };
  // CI job tokens: read-only access to the repository of the running job.
  if (password.startsWith('kexjob_')) {
    const job = await db.one(
      `SELECT r.repo_id FROM workflow_jobs j JOIN workflow_runs r ON r.id = j.run_id WHERE j.token_hash = $1 AND j.status = 'in_progress'`,
      [sha256(password)]);
    return { user: job ? { id: null, username: 'kex-ci', jobRepoId: job.repo_id } : null, attempted: true };
  }
  // A personal access token may be used as the password (it needs the "repo" scope).
  if (password.startsWith('kex_')) {
    const auth = await authenticateToken(db, password);
    return { user: auth && auth.token.scopes.includes('repo') ? { id: auth.user.id, username: auth.user.username } : null, attempted: true };
  }
  const row = await db.one(
    `SELECT id, username, password_hash FROM users
      WHERE (lower(username) = lower($1) OR lower(email) = lower($1)) AND deleted_at IS NULL AND NOT is_suspended`,
    [login],
  );
  const ok = row ? await verifyPassword(password, row.password_hash) : await burnPasswordCheck(password);
  return { user: ok ? { id: row.id, username: row.username } : null, attempted: true };
}

export async function handleGitHttp(req, res, url, { db, config, limiter, worker, ip }) {
  const m = GIT_PATH.exec(url.pathname);
  const [, owner, rawName, action] = m;
  // "<repo>.wiki" addresses the repository's wiki (a separate bare repository).
  const isWiki = /\.wiki$/i.test(rawName);
  const name = isWiki ? rawName.slice(0, -5) : rawName;
  const service = action === 'info/refs' ? url.searchParams.get('service') : action;
  if (!SERVICES.has(service)) return deny(res, 403, 'Only the smart HTTP protocol is supported.');
  if (action === 'info/refs' ? req.method !== 'GET' : req.method !== 'POST') return deny(res, 405, 'Method not allowed');
  const isPush = service === 'git-receive-pack';

  const { user, attempted } = await authenticate(db, req);
  if (attempted && !user) {
    try { limiter.hit(`git-auth:${ip}`, 20, 60_000); } catch { return deny(res, 429, 'Too many failed authentication attempts.'); }
    await audit(db, { ip, req, user: null }, 'git.auth_failed', { meta: { repo: `${owner}/${name}` } });
    return deny(res, 401, 'Invalid username or password.', { challenge: true });
  }

  let repo;
  try { repo = await findRepo(db, owner, name); } catch { repo = null; }
  let permission = repo ? await getRepoPermission(db, repo, user?.id ?? null) : 'none';
  if (user?.jobRepoId) permission = repo && repo.id === user.jobRepoId ? 'read' : 'none';
  if (!atLeast(permission, 'read')) {
    // Anonymous: ask for credentials (private repos look the same as missing ones).
    return user ? deny(res, 404, 'Repository not found.') : deny(res, 401, 'Authentication required.', { challenge: true });
  }
  if (isWiki) {
    if (!repo.has_wiki) return deny(res, 404, 'This repository has no wiki.');
    const dir = wikiDir(config.dataDir, repo.id);
    if (!fs.existsSync(dir)) {
      if (!isPush) return deny(res, 404, 'This wiki has no pages yet.');
      if (user && atLeast(permission, 'write') && !repo.is_archived) await initBare(dir, { defaultBranch: 'main', hooksDir: hooksDir(config.dataDir) });
    }
  }
  if (isPush) {
    if (!user) return deny(res, 401, 'Authentication required to push.', { challenge: true });
    if (!atLeast(permission, 'write')) return deny(res, 403, 'You do not have permission to push to this repository.');
    if (repo.is_archived) return deny(res, 403, 'This repository is archived and read-only.');
  }

  const env = gitEnv({
    GIT_PROJECT_ROOT: reposRoot(config.dataDir),
    GIT_HTTP_EXPORT_ALL: '1',
    PATH_INFO: `/${isWiki ? repoRelPath(repo.id).replace(/\.git$/, '.wiki.git') : repoRelPath(repo.id)}/${action}`,
    REQUEST_METHOD: req.method,
    QUERY_STRING: url.search.slice(1),
    CONTENT_TYPE: req.headers['content-type'] || '',
    REMOTE_ADDR: ip,
    GIT_HTTP_MAX_REQUEST_BUFFER: '100M',
  });
  if (req.headers['content-length']) env.CONTENT_LENGTH = req.headers['content-length'];
  if (req.headers['content-encoding']) env.HTTP_CONTENT_ENCODING = req.headers['content-encoding'];
  if (req.headers['git-protocol']) env.GIT_PROTOCOL = req.headers['git-protocol'];
  // http-backend enables receive-pack only for an authenticated REMOTE_USER.
  if (user) env.REMOTE_USER = user.username;
  // Branch protection is enforced by the pre-receive hook from these rules.
  if (isPush && !isWiki) {
    const rules = await listRules(db, repo.id);
    if (rules.length) env.KEX_PROTECTION = JSON.stringify(rules.map((r) => ({
      pattern: r.pattern, block_force_push: r.block_force_push, block_deletion: r.block_deletion,
    })));
  }

  const liveRepo = isPush && !isWiki && req.method === 'POST' ? repo.id : null;
  if (liveRepo) publish(liveRepo, 'push.started', { by: user?.username ?? null });
  const child = spawn('git', ['http-backend'], { env, windowsHide: true });
  const killer = setTimeout(() => child.kill(), TIMEOUT_MS);
  let received = 0;
  req.on('data', (chunk) => {
    received += chunk.length;
    if (received > MAX_PUSH_BYTES) { child.kill(); req.destroy(); }
  });
  req.pipe(child.stdin);
  child.stdin.on('error', () => {});
  req.on('aborted', () => child.kill());

  // Parse CGI headers, then stream the body through.
  let headerBuf = Buffer.alloc(0);
  let headersDone = false;
  let report = ''; // start of the response text: the pre-receive hook's messages and "ng" (rejected ref) lines
  child.stdout.on('data', (chunk) => {
    if (liveRepo && report.length < 16_384) report += chunk.toString('latin1');
    if (headersDone) { res.write(chunk); return; }
    headerBuf = Buffer.concat([headerBuf, chunk]);
    let end = headerBuf.indexOf('\r\n\r\n');
    let sepLen = 4;
    if (end < 0) { end = headerBuf.indexOf('\n\n'); sepLen = 2; }
    if (end < 0) return;
    const head = headerBuf.slice(0, end).toString('latin1');
    const rest = headerBuf.slice(end + sepLen);
    headersDone = true;
    res.statusCode = 200;
    for (const line of head.split(/\r?\n/)) {
      const i = line.indexOf(':');
      if (i < 0) continue;
      const k = line.slice(0, i).trim();
      const v = line.slice(i + 1).trim();
      if (k.toLowerCase() === 'status') res.statusCode = Number(v.split(' ')[0]) || 500;
      else res.setHeader(k, v);
    }
    if (rest.length) res.write(rest);
  });
  let stderr = '';
  child.stderr.on('data', (d) => { if (stderr.length < 4000) stderr += d; });
  child.on('close', async (code) => {
    clearTimeout(killer);
    if (code !== 0 && stderr) console.error(`[git-http] ${owner}/${name} ${service}: ${stderr.trim()}`);
    if (liveRepo) {
      // report-status lines arrive as pkt-lines: a 4-hex-digit length, then "ng <ref> <reason>".
      const rejected = [...report.matchAll(/[0-9a-f]{4}ng (refs\/[^\s\0]+) ?([^\n\0]*)/g)].map((m) => ({ ref: m[1].replace(/^refs\/heads\//, ''), reason: m[2].trim() }));
      const why = [...report.matchAll(/error: ([^\n\0]{1,300})/g)].map((m) => m[1].trim());
      if (code !== 0) publish(liveRepo, 'push.failed', { by: user?.username ?? null });
      else if (rejected.length) publish(liveRepo, 'push.rejected', { by: user?.username ?? null, refs: rejected, messages: why.slice(0, 5) });
    }
    // Queue the metadata refresh before finishing the response, so the job
    // exists by the time the client sees the push complete.
    if (isPush && !isWiki && req.method === 'POST' && code === 0) {
      invalidateRefs(repoDir(config.dataDir, repo.id));
      try {
        await enqueue(db, 'repo.refresh', { repoId: repo.id, actorId: user.id });
        worker?.kick();
      } catch (err) { console.error('[git-http] failed to enqueue refresh', err); }
    }
    if (isPush && isWiki && req.method === 'POST' && code === 0) {
      await queueBackup(db, { repoId: repo.id, kind: 'wiki' });
      worker?.kick();
    }
    if (!headersDone && !res.headersSent) deny(res, 500, 'Git backend error.');
    else res.end();
  });
  child.on('error', (err) => {
    clearTimeout(killer);
    console.error('[git-http] spawn failed', err);
    if (!res.headersSent) deny(res, 500, 'Git backend unavailable.');
  });
}
