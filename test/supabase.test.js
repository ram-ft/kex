import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { startTestServer, Client } from './helpers.js';

// A small stand-in for Supabase Auth (GoTrue) with the endpoints KEX uses.
function mockSupabase() {
  const users = new Map(); // email → { id, password, confirmed, name }
  const tokens = new Map(); // access token → email
  const codes = new Map(); // oauth code → { challenge, email }
  const state = { autoconfirm: true, recovered: [], apikeys: new Set() };
  const issue = (email) => { const t = `tok_${crypto.randomBytes(8).toString('hex')}`; tokens.set(t, email); return t; };
  const userJson = (email) => {
    const u = users.get(email);
    return { id: u.id, email, email_confirmed_at: u.confirmed ? '2026-01-01T00:00:00Z' : null, user_metadata: { full_name: u.name || '' }, app_metadata: { provider: u.provider || 'email' } };
  };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    state.apikeys.add(req.headers.apikey);
    let body = '';
    for await (const c of req) body += c;
    const data = body ? JSON.parse(body) : {};
    const send = (status, obj) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
    const bearer = (req.headers.authorization || '').replace(/^Bearer /, '');
    if (url.pathname === '/auth/v1/token' && url.searchParams.get('grant_type') === 'password') {
      const u = users.get(String(data.email).toLowerCase());
      if (!u || u.password !== data.password) return send(400, { code: 400, error_code: 'invalid_credentials', msg: 'Invalid login credentials' });
      if (!u.confirmed) return send(400, { code: 400, error_code: 'email_not_confirmed', msg: 'Email not confirmed' });
      return send(200, { access_token: issue(String(data.email).toLowerCase()), token_type: 'bearer' });
    }
    if (url.pathname === '/auth/v1/token' && url.searchParams.get('grant_type') === 'pkce') {
      const c = codes.get(data.auth_code);
      if (!c || crypto.createHash('sha256').update(String(data.code_verifier)).digest('base64url') !== c.challenge) return send(400, { error: 'invalid_grant', error_description: 'bad code' });
      codes.delete(data.auth_code);
      return send(200, { access_token: issue(c.email) });
    }
    if (url.pathname === '/auth/v1/signup') {
      const email = String(data.email).toLowerCase();
      if (users.has(email)) return send(422, { code: 422, error_code: 'user_already_exists', msg: 'User already registered' });
      users.set(email, { id: crypto.randomUUID(), password: data.password, confirmed: state.autoconfirm });
      return send(200, state.autoconfirm ? { access_token: issue(email), user: userJson(email) } : { id: users.get(email).id, email });
    }
    if (url.pathname === '/auth/v1/user' && req.method === 'GET') {
      const email = tokens.get(bearer);
      return email ? send(200, userJson(email)) : send(401, { msg: 'invalid JWT' });
    }
    if (url.pathname === '/auth/v1/user' && req.method === 'PUT') {
      const email = tokens.get(bearer);
      if (!email) return send(401, { msg: 'invalid JWT' });
      users.get(email).password = data.password;
      return send(200, userJson(email));
    }
    if (url.pathname === '/auth/v1/recover') { state.recovered.push({ email: data.email, redirect: url.searchParams.get('redirect_to') }); return send(200, {}); }
    send(404, { msg: 'not found' });
  });
  return {
    server, users, state,
    addUser: (email, password, extra = {}) => users.set(email, { id: crypto.randomUUID(), password, confirmed: true, ...extra }),
    tokenFor: (email) => issue(email),
    // Simulates the user approving the OAuth screen: Supabase remembers the challenge for a code.
    approve: (challenge, email) => { const code = crypto.randomBytes(6).toString('hex'); codes.set(code, { challenge, email }); return code; },
  };
}

let t; let sb; let sbUrl;
before(async () => {
  sb = mockSupabase();
  await new Promise((r) => sb.server.listen(0, '127.0.0.1', r));
  sbUrl = `http://127.0.0.1:${sb.server.address().port}`;
  t = await startTestServer({ supabase: { url: sbUrl, anonKey: 'anon-test-key', providers: ['github', 'google'] }, passwordLogin: true });
  // These tests sign in many times from one address; the last test checks the limit itself.
  t.app.limiter.disabled = true;
});
after(async () => { await t.close(); await new Promise((r) => sb.server.close(r)); });

test('the login page learns which methods exist', async () => {
  const c = t.client();
  const m = await c.get('/api/auth/methods');
  assert.deepEqual(m.body, { password: true, supabase: { providers: ['github', 'google'] } });
});

test('first Supabase sign-in picks a username; later sign-ins go straight in', async () => {
  sb.addUser('asha@example.com', 'supa-pass-1', { name: 'Asha Rao' });
  const c = t.client();
  let r = await c.post('/api/auth/supabase/password', { email: 'asha@example.com', password: 'supa-pass-1' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body, { status: 'choose_username', email: 'asha@example.com', suggestion: 'asha-rao' });
  assert.equal((await c.get('/api/session')).body.user, null, 'not signed in yet');
  assert.equal((await c.get('/api/auth/supabase/pending')).body.status, 'choose_username');
  assert.equal((await c.post('/api/auth/supabase/finish', { username: '-bad' })).status, 422);
  r = await c.post('/api/auth/supabase/finish', { username: 'asha' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.user.username, 'asha');
  assert.equal(r.body.user.email, 'asha@example.com');
  assert.equal((await c.get('/api/session')).body.user.username, 'asha');
  assert.equal(sb.state.apikeys.has('anon-test-key'), true, 'the anon key is sent to Supabase');

  // The random KEX password can't be used; Supabase holds the real one.
  assert.equal((await t.client().post('/api/auth/login', { login: 'asha', password: 'supa-pass-1' })).status, 401);

  const again = t.client();
  r = await again.post('/api/auth/supabase/password', { email: 'asha@example.com', password: 'supa-pass-1' });
  assert.equal(r.body.user.username, 'asha', 'linked accounts sign in directly');
});

test('personal access tokens from a Supabase account work for the CLI and Git', async () => {
  const c = t.client();
  await c.post('/api/auth/supabase/password', { email: 'asha@example.com', password: 'supa-pass-1' });
  const tok = await c.post('/api/user/tokens', { name: 'cli', scopes: ['repo'], expires_in_days: 7 });
  assert.equal(tok.status, 201, JSON.stringify(tok.body));
  const who = await fetch(`${t.base}/api/user`, { headers: { Authorization: `Bearer ${tok.body.token}` } });
  assert.deepEqual(await who.json(), { username: 'asha', display_name: '', scopes: ['repo'] });
});

test('an existing KEX account is linked only after its KEX password is entered', async () => {
  const owner = t.client();
  assert.equal((await owner.post('/api/auth/register', { username: 'ravi', email: 'ravi@example.com', password: 'kex-pass-123' })).status, 201);
  sb.addUser('ravi@example.com', 'supa-pass-2');
  const c = t.client();
  let r = await c.post('/api/auth/supabase/password', { email: 'ravi@example.com', password: 'supa-pass-2' });
  assert.deepEqual(r.body, { status: 'link_account', email: 'ravi@example.com', username: 'ravi' });
  r = await c.post('/api/auth/supabase/finish', { password: 'wrong-password' });
  assert.equal(r.status, 422);
  assert.equal((await c.get('/api/session')).body.user, null);
  r = await c.post('/api/auth/supabase/finish', { password: 'kex-pass-123' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.user.username, 'ravi');
  r = await t.client().post('/api/auth/supabase/password', { email: 'ravi@example.com', password: 'supa-pass-2' });
  assert.equal(r.body.user.username, 'ravi', 'linked from now on');
  assert.equal((await t.client().post('/api/auth/login', { login: 'ravi', password: 'kex-pass-123' })).status, 200, 'KEX password still works');
});

test('wrong Supabase password, unconfirmed email, and expired pending sign-ins are refused', async () => {
  const c = t.client();
  let r = await c.post('/api/auth/supabase/password', { email: 'asha@example.com', password: 'nope' });
  assert.equal(r.status, 401);
  assert.equal(r.body.error, 'Incorrect email or password.');
  sb.addUser('new@example.com', 'supa-pass-3', { confirmed: false });
  r = await c.post('/api/auth/supabase/password', { email: 'new@example.com', password: 'supa-pass-3' });
  assert.equal(r.status, 403);
  assert.match(r.body.error, /Confirm your email/);
  assert.equal((await t.client().post('/api/auth/supabase/finish', { username: 'x' })).status, 404, 'no pending sign-in');
});

test('sign-up: email confirmation, or straight to choosing a username', async () => {
  const c = t.client();
  sb.state.autoconfirm = false;
  let r = await c.post('/api/auth/supabase/signup', { email: 'mira@example.com', password: 'long-enough-1' });
  assert.deepEqual(r.body, { status: 'confirm_email', email: 'mira@example.com' });
  r = await c.post('/api/auth/supabase/signup', { email: 'mira@example.com', password: 'long-enough-1' });
  assert.equal(r.status, 422);
  assert.equal(r.body.fields.email, 'This email is already registered.');
  sb.state.autoconfirm = true;
  r = await c.post('/api/auth/supabase/signup', { email: 'zoe@example.com', password: 'long-enough-2' });
  assert.equal(r.body.status, 'choose_username');
  assert.equal((await c.post('/api/auth/supabase/signup', { email: 'x@example.com', password: 'short' })).status, 422);
});

test('OAuth through Supabase uses PKCE and only works in the browser that started it', async () => {
  const c = t.client();
  const go = await fetch(`${t.base}/api/auth/supabase/authorize?provider=github&return_to=%2Fasha`, { redirect: 'manual', headers: { cookie: c.cookieHeader() } });
  assert.equal(go.status, 302);
  c.store(go);
  const loc = new URL(go.headers.get('location'));
  assert.equal(`${loc.origin}${loc.pathname}`, `${sbUrl}/auth/v1/authorize`);
  assert.equal(loc.searchParams.get('provider'), 'github');
  assert.equal(loc.searchParams.get('code_challenge_method'), 's256');
  assert.equal(loc.searchParams.get('redirect_to'), `${t.base}/api/auth/supabase/callback`);
  assert.equal((await fetch(`${t.base}/api/auth/supabase/authorize?provider=twitter`, { redirect: 'manual' })).status, 404, 'only enabled providers');

  // The user approves on GitHub; Supabase sends them back with a one-time code.
  const code = sb.approve(loc.searchParams.get('code_challenge'), 'asha@example.com');
  const stolen = await fetch(`${t.base}/api/auth/supabase/callback?code=${code}`, { redirect: 'manual' });
  assert.match(stolen.headers.get('location'), /^\/login\?error=/, 'a code without this browser’s verifier is useless');
  const code2 = sb.approve(loc.searchParams.get('code_challenge'), 'asha@example.com');
  const back = await fetch(`${t.base}/api/auth/supabase/callback?code=${code2}`, { redirect: 'manual', headers: { cookie: c.cookieHeader() } });
  assert.equal(back.status, 302);
  assert.equal(back.headers.get('location'), '/asha', 'returns to where the user started');
  c.store(back);
  assert.equal((await c.get('/api/session')).body.user.username, 'asha');

  // A provider error comes back as a readable message.
  const denied = await fetch(`${t.base}/api/auth/supabase/callback?error=access_denied&error_description=User%20cancelled`, { redirect: 'manual' });
  assert.equal(denied.headers.get('location'), `/login?error=${encodeURIComponent('User cancelled')}`);
});

test('forgot password: reset email, then a new password signs you in', async () => {
  const c = t.client();
  const r = await c.post('/api/auth/supabase/recover', { email: 'asha@example.com' });
  assert.deepEqual(r.body, { ok: true });
  assert.equal(sb.state.recovered.at(-1).redirect, `${t.base}/login/reset`);
  assert.equal((await c.post('/api/auth/supabase/recover', { email: 'nobody@example.com' })).status, 200, 'unknown emails get the same answer');
  const recoveryToken = sb.tokenFor('asha@example.com'); // what the emailed link carries
  const reset = await c.post('/api/auth/supabase/reset', { access_token: recoveryToken, password: 'brand-new-pass' });
  assert.equal(reset.body.user.username, 'asha');
  assert.equal(sb.users.get('asha@example.com').password, 'brand-new-pass');
  assert.equal((await t.client().post('/api/auth/supabase/reset', { access_token: 'bogus', password: 'brand-new-pass' })).status, 401);
});

test('Supabase sign-in attempts are rate limited per address', async () => {
  t.app.limiter.disabled = false;
  const c = t.client();
  const codes = [];
  for (let i = 0; i < 12; i++) codes.push((await c.post('/api/auth/supabase/password', { email: 'asha@example.com', password: `guess-${i}` })).status);
  assert.ok(codes.includes(429), `expected a 429 among ${codes.join(',')}`);
  t.app.limiter.disabled = true;
});

test('password sign-in can be turned off, and Supabase routes 404 when not set up', async () => {
  const off = await startTestServer({ supabase: { url: sbUrl, anonKey: 'anon-test-key', providers: [] }, passwordLogin: false });
  try {
    const c = off.client();
    assert.equal((await c.post('/api/auth/login', { login: 'x', password: 'y' })).status, 403);
    assert.equal((await c.post('/api/auth/register', { username: 'x', email: 'x@example.com', password: 'long-enough' })).status, 403);
    assert.deepEqual((await c.get('/api/auth/methods')).body, { password: false, supabase: { providers: [] } });
  } finally { await off.close(); }
  const plain = await startTestServer({ supabase: { url: '', anonKey: '', providers: [] } });
  try {
    const c = plain.client();
    assert.equal((await c.post('/api/auth/supabase/password', { email: 'a@b.co', password: 'x' })).status, 404);
    assert.deepEqual((await c.get('/api/auth/methods')).body, { password: true, supabase: null });
  } finally { await plain.close(); }
});
