import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startTestServer } from './helpers.js';
import { runMaintenance } from '../server/services/maintenance.js';

// Security and permission matrix: every API route is exercised as an anonymous
// visitor and as an unrelated signed-in user against a private repository.
let t;
const PW = 'correct horse battery';
const SENTINEL = 'TOPSECRET-SENTINEL-7f3a';
const c = {};

before(async () => {
  t = await startTestServer({ metricsToken: 'metrics-token-for-tests-123456' });
  for (const name of ['owner', 'outsider']) {
    c[name] = t.client();
    assert.equal((await c[name].post('/api/auth/register', { username: name, email: `${name}@example.test`, password: PW })).status, 201);
  }
  await c.owner.post('/api/repos', { name: 'secret', visibility: 'private', description: SENTINEL, auto_init: true });
  await c.owner.post('/api/repos/owner/secret/issues', { title: `Issue ${SENTINEL}`, body: SENTINEL });
  await c.owner.post('/api/repos/owner/secret/releases', { tag_name: 'v1', name: SENTINEL });
  await c.owner.put('/api/repos/owner/secret/wiki/pages/_new', { title: 'Home', content: SENTINEL, parent_sha: null });
  await c.owner.post('/api/repos/owner/secret/projects', { name: SENTINEL });
  await c.owner.post('/api/repos/owner/secret/milestones', { title: SENTINEL });
  await t.app.worker.drain();
});
after(async () => { await t.close(); });

const PARAMS = {
  owner: 'owner', repo: 'secret', number: '1', id: '1', sha: 'HEAD', run: '1', job: '1', slug: 'Home', tab: 'files',
  username: 'outsider', org: 'owner', team: 'x', name: 'secret', version: '1', filename: 'f', asset: '1', delivery: '1', section: 'x',
};
const fill = (pattern) => pattern.replace(/:([a-z]+)/g, (_, k) => PARAMS[k] ?? 'x');

test('no route leaks a private repository or crashes, for anonymous and outside users', async () => {
  const routes = t.app.router.routes.filter((r) => r.pattern.startsWith('/api/repos/:owner/:repo'));
  assert.ok(routes.length > 80, `expected many repository routes, got ${routes.length}`);
  for (const who of ['anonymous', 'outsider']) {
    const client = who === 'anonymous' ? t.client() : c.outsider;
    for (const r of routes) {
      const url = fill(r.pattern) + (r.pattern.endsWith('/contents') || r.pattern.endsWith('/raw') ? '?spec=main/README.md' : '');
      const res = await client.request(r.method, url, r.method === 'GET' ? undefined : {});
      const label = `${who} ${r.method} ${r.pattern} -> ${res.status}`;
      assert.ok(res.status < 500, label);
      assert.ok(res.status >= 400, `${label} must not succeed`);
      assert.doesNotMatch(JSON.stringify(res.body ?? ''), new RegExp(SENTINEL), `${label} leaked data`);
    }
  }
});

test('every route rejects state changes without a CSRF token and never errors', async () => {
  const anon = t.client();
  for (const r of t.app.router.routes) {
    if (r.method === 'GET' || r.options.machine) continue;
    const res = await anon.request(r.method, fill(r.pattern), {}, { csrf: false });
    assert.equal(res.status, 403, `${r.method} ${r.pattern} -> ${res.status}`);
  }
  // Machine (runner) endpoints authenticate with their own secret.
  for (const r of t.app.router.routes.filter((x) => x.options.machine)) {
    const res = await anon.request(r.method, fill(r.pattern), {}, { csrf: false });
    assert.ok([401, 409, 503].includes(res.status), `${r.pattern} -> ${res.status}`);
  }
});

test('signed-in routes require authentication', async () => {
  const anon = t.client();
  for (const p of ['/api/user/profile', '/api/user/repos', '/api/user/tokens', '/api/user/sessions', '/api/notifications', '/api/user/orgs', '/api/user/security-log']) {
    assert.equal((await anon.get(p)).status, 401, p);
  }
});

test('git and API inputs that look like options or traversal are rejected safely', async () => {
  const o = c.owner;
  for (const name of ['--upload-pack=touch x', '-x', 'a..b', 'a b', 'refs/../x', '.hidden', 'x.lock', '@{1}', 'a~1', 'a:b']) {
    const r = await o.post('/api/repos/owner/secret/branches', { name, from: 'main' });
    assert.equal(r.status, 422, `branch ${name}`);
  }
  // Shell syntax is a legal git ref name; since no shell is ever used it is just a name.
  assert.equal((await o.post('/api/repos/owner/secret/branches', { name: '$(whoami)', from: 'main' })).status, 201);
  const refs = await o.get('/api/repos/owner/secret/refs');
  assert.ok(refs.body.branches.some((b) => b.name === '$(whoami)'));
  for (const spec of ['--help', '-n', 'main/../../etc/passwd', 'main/.git/config', 'main/%00', '../../']) {
    const r = await o.get(`/api/repos/owner/secret/contents?spec=${encodeURIComponent(spec)}`);
    assert.ok([400, 404].includes(r.status), `spec ${spec} -> ${r.status}`);
  }
  assert.equal((await o.get('/api/repos/owner/secret/commits/--all')).status, 404);
  assert.equal((await o.request('POST', '/api/repos/owner/secret/releases', { tag_name: '--force' })).status, 422);
});

test('request bodies are size-limited and must be well-formed JSON', async () => {
  const csrf = decodeURIComponent(c.owner.cookies.get('kex_csrf'));
  const headers = { cookie: c.owner.cookieHeader(), 'x-csrf-token': csrf, 'content-type': 'application/json' };
  const big = await fetch(`${t.base}/api/repos/owner/secret/issues`, { method: 'POST', headers, body: JSON.stringify({ title: 'x', body: 'y'.repeat(1_100_000) }) });
  assert.equal(big.status, 413);
  const bad = await fetch(`${t.base}/api/repos/owner/secret/issues`, { method: 'POST', headers, body: '{"title":' });
  assert.equal(bad.status, 400);
  const wrongType = await fetch(`${t.base}/api/repos/owner/secret/issues`, { method: 'POST', headers: { ...headers, 'content-type': 'text/plain' }, body: '{}' });
  assert.equal(wrongType.status, 415);
});

test('security headers, cookies and request ids', async () => {
  const page = await fetch(`${t.base}/owner`);
  assert.match(page.headers.get('content-security-policy'), /script-src 'self'/);
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal(page.headers.get('x-frame-options'), 'DENY');
  assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
  assert.ok(page.headers.get('x-request-id'));
  const login = t.client();
  await login.request('GET', '/api/health');
  const res = await fetch(`${t.base}/api/auth/login`, {
    method: 'POST',
    headers: { cookie: login.cookieHeader(), 'x-csrf-token': decodeURIComponent(login.cookies.get('kex_csrf')), 'content-type': 'application/json' },
    body: JSON.stringify({ login: 'owner', password: PW }),
  });
  const cookie = res.headers.getSetCookie().find((x) => x.startsWith('kex_session='));
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
  const api = await c.owner.get('/api/session');
  assert.match(api.headers.get('content-type'), /application\/json/);
  assert.equal(api.headers.get('cache-control'), 'no-store');
});

test('avatars: only real raster images are accepted and served safely', async () => {
  const csrf = decodeURIComponent(c.owner.cookies.get('kex_csrf'));
  const put = (body, type) => fetch(`${t.base}/api/user/avatar`, { method: 'PUT', headers: { cookie: c.owner.cookieHeader(), 'x-csrf-token': csrf, 'content-type': type }, body });
  assert.equal((await put('<svg onload="alert(1)"/>', 'image/svg+xml')).status, 422);
  assert.equal((await put('GIF89a-but-actually-html<script>', 'image/png')).status, 200, 'GIF magic is a real GIF signature');
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
  assert.equal((await put(png, 'image/png')).status, 200);
  const img = await fetch(`${t.base}/api/avatars/owner`);
  assert.equal(img.headers.get('content-type'), 'image/png', 'type comes from the bytes, not the request');
  assert.equal(img.headers.get('x-content-type-options'), 'nosniff');
  assert.match(img.headers.get('content-security-policy'), /sandbox/);
  const generated = await fetch(`${t.base}/api/avatars/outsider`);
  assert.equal(generated.headers.get('content-type'), 'image/svg+xml');
  assert.doesNotMatch(await generated.text(), /<script|on\w+=/i);
  assert.equal((await put(Buffer.alloc(1_100_000), 'image/png')).status, 413);
});

test('metrics require their token; health reports components', async () => {
  assert.equal((await fetch(`${t.base}/metrics`)).status, 404);
  const m = await fetch(`${t.base}/metrics`, { headers: { authorization: 'Bearer metrics-token-for-tests-123456' } });
  assert.equal(m.status, 200);
  const text = await m.text();
  assert.match(text, /kex_http_requests_total\{.*route="\/api\/repos\/:owner\/:repo/);
  assert.match(text, /kex_http_request_duration_seconds_bucket/);
  assert.doesNotMatch(text, /secret"/, 'raw paths never become labels');
  const h = await (await fetch(`${t.base}/api/health`)).json();
  assert.equal(h.status, 'ok');
  assert.equal(h.db.ok, true);
  const latest = fs.readdirSync(new URL('../server/db/migrations/', import.meta.url)).filter((f) => f.endsWith('.sql')).sort().at(-1);
  assert.equal(h.db.migration, latest.replace(/\.sql$/, ''), 'health reports the newest migration');
});

test('maintenance removes expired sessions and old job rows', async () => {
  const u = await t.db.one(`SELECT id FROM users WHERE username = 'owner'`);
  await t.db.query(`INSERT INTO sessions (id, user_id, expires_at) VALUES ('expired-session-hash', $1, now() - interval '1 day')`, [u.id]);
  await t.db.query(`INSERT INTO jobs (queue, status, finished_at) VALUES ('x', 'done', now() - interval '8 days')`);
  const removed = await runMaintenance(t.db);
  assert.ok(removed.sessions >= 1);
  assert.ok(removed.jobs >= 1);
  assert.equal(await t.db.one(`SELECT 1 FROM sessions WHERE id = 'expired-session-hash'`), null);
});
