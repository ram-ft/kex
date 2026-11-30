import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { startTestServer } from './helpers.js';

let t;
before(async () => { t = await startTestServer(); });
after(async () => { await t.close(); });

const signup = (c, username, password = 'correct horse battery') =>
  c.post('/api/auth/register', { username, email: `${username}@example.test`, password });

test('health endpoint and CSRF cookie are served', async () => {
  const res = await fetch(t.base + '/api/health');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('set-cookie'), /kex_csrf=.+SameSite=Strict/);
  assert.match(res.headers.get('content-security-policy'), /script-src 'self'/);
});

test('registration validates input', async () => {
  const c = t.client();
  const r = await c.post('/api/auth/register', { username: '-bad-', email: 'nope', password: 'short' });
  assert.equal(r.status, 422);
  assert.ok(r.body.fields.username && r.body.fields.email && r.body.fields.password);
  const reserved = await c.post('/api/auth/register', { username: 'settings', email: 'a@example.test', password: 'long enough pw' });
  assert.equal(reserved.status, 422);
  assert.match(reserved.body.fields.username, /reserved/);
});

test('register signs the user in and stores only a hashed password', async () => {
  const c = t.client();
  const r = await signup(c, 'alice');
  assert.equal(r.status, 201);
  assert.equal(r.body.user.username, 'alice');
  assert.equal(r.body.user.password_hash, undefined);
  const s = await c.get('/api/session');
  assert.equal(s.body.user.username, 'alice');
  const row = await t.db.one(`SELECT password_hash FROM users WHERE username = 'alice'`);
  assert.match(row.password_hash, /^scrypt\$/);
  const sess = await t.db.one(`SELECT id FROM sessions LIMIT 1`);
  assert.notEqual(sess.id, c.cookies.get('kex_session'), 'session token must be stored hashed');
});

test('duplicate usernames are rejected case-insensitively', async () => {
  const r = await signup(t.client(), 'ALICE');
  assert.equal(r.status, 422);
  assert.match(r.body.fields.username, /taken/);
});

test('state-changing requests require the CSRF token', async () => {
  const c = t.client();
  const r = await c.post('/api/auth/login', { login: 'alice', password: 'correct horse battery' }, { csrf: false });
  assert.equal(r.status, 403);
  const cross = await c.post('/api/auth/login', { login: 'alice', password: 'correct horse battery' },
    { headers: { origin: 'https://evil.example' } });
  assert.equal(cross.status, 403);
});

test('login, wrong password, logout', async () => {
  const c = t.client();
  const bad = await c.post('/api/auth/login', { login: 'alice', password: 'wrong password' });
  assert.equal(bad.status, 401);
  const unknown = await c.post('/api/auth/login', { login: 'nobody', password: 'wrong password' });
  assert.equal(unknown.status, 401);
  assert.equal(unknown.body.error, bad.body.error, 'errors must not reveal whether the account exists');

  const ok = await c.post('/api/auth/login', { login: 'ALICE@example.test', password: 'correct horse battery' });
  assert.equal(ok.status, 200);
  assert.equal((await c.get('/api/session')).body.user.username, 'alice');
  await c.post('/api/auth/logout');
  assert.equal((await c.get('/api/session')).body.user, null);
  assert.equal((await c.get('/api/user/profile')).status, 401);
});

test('login is rate limited per IP', async () => {
  t.app.limiter.reset();
  const c = t.client();
  let last;
  for (let i = 0; i < 11; i++) last = await c.post('/api/auth/login', { login: 'alice', password: 'nope nope' });
  assert.equal(last.status, 429);
  t.app.limiter.reset();
});

test('profile edit validates URLs and is reflected publicly without email', async () => {
  const c = t.client();
  await c.post('/api/auth/login', { login: 'alice', password: 'correct horse battery' });
  const bad = await c.patch('/api/user/profile', { website: 'javascript:alert(1)' });
  assert.equal(bad.status, 422);
  const ok = await c.patch('/api/user/profile', {
    display_name: 'Alice A.', bio: 'Hello', location: 'Earth', website: 'https://alice.example',
    social_links: ['https://social.example/alice', '', '', ''],
  });
  assert.equal(ok.status, 200);
  const pub = await t.client().get('/api/users/alice');
  assert.equal(pub.body.display_name, 'Alice A.');
  assert.deepEqual(pub.body.social_links, ['https://social.example/alice']);
  assert.equal(pub.body.email, undefined);
  assert.equal((await t.client().get('/api/users/does-not-exist')).status, 404);
});

test('follow and unfollow', async () => {
  const bob = t.client();
  await signup(bob, 'bob');
  assert.equal((await bob.put('/api/users/alice/follow')).status, 200);
  assert.equal((await bob.get('/api/users/alice')).body.viewer.is_following, true);
  assert.equal((await bob.get('/api/users/alice')).body.followers_count, 1);
  assert.equal((await bob.put('/api/users/bob/follow')).status, 400);
  await bob.del('/api/users/alice/follow');
  assert.equal((await bob.get('/api/users/alice')).body.followers_count, 0);
  assert.equal((await t.client().put('/api/users/alice/follow')).status, 401);
});

test('password change revokes other sessions', async () => {
  const a1 = t.client();
  const a2 = t.client();
  await a1.post('/api/auth/login', { login: 'alice', password: 'correct horse battery' });
  await a2.post('/api/auth/login', { login: 'alice', password: 'correct horse battery' });
  const wrong = await a1.put('/api/user/password', { current_password: 'nope', new_password: 'another long pw' });
  assert.equal(wrong.status, 422);
  const ok = await a1.put('/api/user/password', { current_password: 'correct horse battery', new_password: 'another long pw' });
  assert.equal(ok.status, 200);
  assert.equal((await a1.get('/api/session')).body.user.username, 'alice');
  assert.equal((await a2.get('/api/session')).body.user, null);
  const log = await a1.get('/api/user/security-log');
  assert.ok(log.body.some((e) => e.action === 'user.password_change'));
});

test('private repositories are hidden from other users', async () => {
  const alice = await t.db.one(`SELECT id, namespace_id FROM users WHERE username = 'alice'`);
  await t.db.query(`INSERT INTO repositories (namespace_id, name, visibility) VALUES ($1, 'secret', 'private'), ($1, 'open', 'public')`, [alice.namespace_id]);
  const anon = await t.client().get('/api/users/alice/repos');
  assert.deepEqual(anon.body.map((r) => r.name), ['open']);
  assert.equal((await t.client().get('/api/users/alice')).body.repos_count, 1);
  const search = await t.client().get('/api/search?q=secret');
  assert.equal(search.body.counts.repositories, 0);

  const owner = t.client();
  await owner.post('/api/auth/login', { login: 'alice', password: 'another long pw' });
  const mine = await owner.get('/api/users/alice/repos?sort=name');
  assert.deepEqual(mine.body.map((r) => r.name), ['open', 'secret']);
});

test('static files cannot escape the public directory and SPA routes fall back', async () => {
  const trav = await fetch(t.base + '/%2e%2e/package.json');
  assert.doesNotMatch(await trav.text(), /"dependencies"/);
  // fetch() normalises dot segments, so test the resolver directly too.
  const { resolveStatic } = await import('../server/http/static.js');
  const root = path.resolve('public');
  for (const p of ['/../package.json', '/%2e%2e/package.json', '/js/../../package.json', '/..%2fpackage.json', '/%00x']) {
    assert.equal(resolveStatic(root, p), null, p);
  }
  assert.ok(resolveStatic(root, '/js/app.js'));
  const spa = await fetch(t.base + '/alice');
  assert.equal(spa.status, 200);
  assert.match(spa.headers.get('content-type'), /text\/html/);
});

test('notification preferences only accept known boolean keys', async () => {
  const a = t.client();
  await a.post('/api/auth/login', { login: 'alice', password: 'another long pw' });
  assert.equal((await a.get('/api/user/notification-preferences')).body.email_mentions, true);
  assert.equal((await a.patch('/api/user/notification-preferences', { email_mentions: 'yes' })).status, 422);
  assert.equal((await a.patch('/api/user/notification-preferences', { 'is_admin = true --': true })).status, 422);
  const ok = await a.patch('/api/user/notification-preferences', { email_mentions: false });
  assert.equal(ok.body.email_mentions, false);
});

test('notifications are scoped to the owner', async () => {
  const alice = await t.db.one(`SELECT id FROM users WHERE username = 'alice'`);
  const n = await t.db.one(`INSERT INTO notifications (user_id, subject_type, reason, title) VALUES ($1, 'repository', 'security', 'x') RETURNING id`, [alice.id]);
  const bob = t.client();
  await bob.post('/api/auth/login', { login: 'bob', password: 'correct horse battery' });
  assert.equal((await bob.patch(`/api/notifications/${n.id}`, { unread: false })).status, 404);
  assert.equal((await bob.get('/api/notifications')).body.length, 0);
  const a = t.client();
  await a.post('/api/auth/login', { login: 'alice', password: 'another long pw' });
  assert.equal((await a.get('/api/notifications/count')).body.unread, 1);
  await a.post('/api/notifications/mark-all-read');
  assert.equal((await a.get('/api/notifications/count')).body.unread, 0);
});
