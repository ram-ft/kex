// Sign-in with Supabase Auth: email + password, sign-up, password reset, and OAuth
// providers (Google, GitHub, …) through Supabase with PKCE.
//
// Flow: the KEX server gets an access token from Supabase, asks Supabase who it belongs
// to (GET /auth/v1/user), then finds the linked KEX account and starts a normal KEX
// session. Supabase tokens are never stored and never reach the browser's JavaScript.
//
// Account linking is explicit: a Supabase user whose email matches an existing KEX
// account must enter that account's KEX password once. Otherwise anyone who registered
// that email in Supabase could take over the KEX account.
import crypto from 'node:crypto';
import { Validator } from '../lib/validate.js';
import { HttpError, notFound, unauthorized, unprocessable } from '../lib/errors.js';
import { hashPassword, verifyPassword } from '../auth/passwords.js';
import { createSession, destroySession, USER_COLUMNS } from '../auth/sessions.js';
import { appendCookie, serializeCookie } from '../http/request.js';
import { audit } from '../lib/audit.js';
import { selfUser, createAccount } from './auth.js';
import {
  supabaseEnabled, passwordGrant, signUp, recover, updatePassword, getUser,
  pkcePair, authorizeUrl, exchangeCode, putPending, getPending, dropPending,
} from '../services/supabase.js';

const PROVIDER = 'supabase';
const PENDING_COOKIE = 'kex_signin';
const OAUTH_COOKIE = 'kex_oauth';

const origin = (ctx) => ctx.config.publicOrigin || `${ctx.req.socket.encrypted ? 'https' : 'http'}://${ctx.req.headers.host}`;
const safeReturn = (v) => (typeof v === 'string' && v.startsWith('/') && !v.startsWith('//') && !v.startsWith('/\\') && !/^\/(login|signup)/.test(v) ? v.slice(0, 500) : '/');

function setCookie(ctx, name, value, maxAge) {
  appendCookie(ctx.res, serializeCookie(name, value, { httpOnly: true, secure: ctx.config.secureCookies, sameSite: 'Lax', maxAge, path: '/' }));
}

function requireSupabase(ctx) {
  if (!supabaseEnabled(ctx.config)) throw notFound('Supabase sign-in is not set up on this server.');
}

/** A free username based on the person's name or email, e.g. "ram-kumar" or "ram2". */
async function suggestUsername(db, base) {
  let s = String(base || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/-{2,}/g, '-').slice(0, 30);
  if (!s) s = 'user';
  for (let i = 0; i < 50; i++) {
    const candidate = i ? `${s}${i + 1}` : s;
    const taken = await db.one(`SELECT 1 AS t FROM namespaces WHERE lower(name) = lower($1)`, [candidate]);
    if (!taken) return candidate;
  }
  return `${s}-${crypto.randomBytes(3).toString('hex')}`;
}

async function startSession(ctx, userId, remember, meta) {
  if (ctx.session) await destroySession(ctx.db, ctx.session.id); // no session fixation
  await createSession(ctx.db, ctx.res, ctx.config, { userId, remember, ip: ctx.ip, userAgent: ctx.req.headers['user-agent'] });
  await ctx.db.query(`UPDATE user_identities SET last_login_at = now() WHERE provider = $1 AND user_id = $2`, [PROVIDER, userId]);
  await audit(ctx.db, ctx, 'user.login', { actorId: userId, meta: { method: 'supabase', ...meta } });
  const full = await ctx.db.one(`SELECT ${USER_COLUMNS} FROM users u WHERE u.id = $1`, [userId]);
  return { user: selfUser(full) };
}

/**
 * Turns a Supabase access token into a KEX sign-in. Returns { user } when signed in, or
 * { status: 'choose_username' | 'link_account', ... } when one more step is needed.
 */
async function completeSignIn(ctx, accessToken, { remember = true, returnTo = '/' } = {}) {
  const sb = await getUser(ctx.config, accessToken);
  if (!sb.email) throw unprocessable('This Supabase account has no email address, which KEX needs.');
  const linked = await ctx.db.one(
    `SELECT u.id, u.is_suspended, u.deleted_at FROM user_identities i JOIN users u ON u.id = i.user_id
      WHERE i.provider = $1 AND i.subject = $2`, [PROVIDER, sb.id]);
  if (linked) {
    if (linked.deleted_at || linked.is_suspended) throw unauthorized('This account is not available.');
    return { ...(await startSession(ctx, linked.id, remember, { provider: sb.provider })), return_to: returnTo };
  }
  if (!sb.emailConfirmed) throw new HttpError(403, 'Confirm your email address first: open the link Supabase sent you.');
  const existing = await ctx.db.one(
    `SELECT id, username FROM users WHERE lower(email) = lower($1) AND deleted_at IS NULL`, [sb.email]);
  const pending = existing
    ? { kind: 'link', userId: existing.id, username: existing.username }
    : { kind: 'new', suggestion: await suggestUsername(ctx.db, sb.name || sb.email.split('@')[0]) };
  const id = putPending({ ...pending, subject: sb.id, email: sb.email, provider: sb.provider, remember, returnTo });
  setCookie(ctx, PENDING_COOKIE, id, 600);
  return describePending({ ...pending, email: sb.email });
}

function describePending(p) {
  return p.kind === 'link'
    ? { status: 'link_account', email: p.email, username: p.username }
    : { status: 'choose_username', email: p.email, suggestion: p.suggestion };
}

export function register(router) {
  // ── Email and password ──
  router.post('/api/auth/supabase/password', async (ctx) => {
    requireSupabase(ctx);
    ctx.rateLimit('login', 10, 60_000);
    const body = await ctx.body();
    const email = typeof body.email === 'string' ? body.email.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!email || !password || email.length > 254 || password.length > 256) throw unprocessable('Enter your email and password.');
    let token;
    try {
      token = await passwordGrant(ctx.config, email, password);
    } catch (err) {
      if (err.status === 401) await audit(ctx.db, ctx, 'user.login_failed', { meta: { method: 'supabase', login: email.slice(0, 64) } });
      throw err;
    }
    return completeSignIn(ctx, token, { remember: body.remember !== false, returnTo: safeReturn(body.return_to) });
  });

  router.post('/api/auth/supabase/signup', async (ctx) => {
    requireSupabase(ctx);
    ctx.rateLimit('register', 10, 3600_000);
    const body = await ctx.body();
    const v = new Validator();
    const email = v.email('email', body.email);
    const password = typeof body.password === 'string' ? body.password : '';
    if (password.length < 8 || password.length > 256) v.add('password', 'Use at least 8 characters.');
    v.assert();
    const r = await signUp(ctx.config, email, password, `${origin(ctx)}/login?confirmed=1`);
    if (r.confirm) return { status: 'confirm_email', email };
    return completeSignIn(ctx, r.accessToken, { returnTo: safeReturn(body.return_to) });
  });

  // ── Forgot password: Supabase emails a link back to /login/reset (tokens arrive in the URL fragment) ──
  router.post('/api/auth/supabase/recover', async (ctx) => {
    requireSupabase(ctx);
    ctx.rateLimit('recover', 5, 3600_000);
    const body = await ctx.body();
    const email = typeof body.email === 'string' ? body.email.trim() : '';
    if (!/^\S+@\S+\.\S+$/.test(email) || email.length > 254) throw unprocessable('Validation failed', { email: 'Enter a valid email address.' });
    await recover(ctx.config, email, `${origin(ctx)}/login/reset`);
    // Same answer whether or not the email exists, so accounts can't be discovered.
    return { ok: true };
  });

  router.post('/api/auth/supabase/reset', async (ctx) => {
    requireSupabase(ctx);
    ctx.rateLimit('recover', 5, 3600_000);
    const body = await ctx.body();
    const token = typeof body.access_token === 'string' ? body.access_token : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!token || token.length > 4096) throw unauthorized('This reset link is incomplete. Ask for a new one.');
    if (password.length < 8 || password.length > 256) throw unprocessable('Validation failed', { password: 'Use at least 8 characters.' });
    await updatePassword(ctx.config, token, password);
    return completeSignIn(ctx, token);
  });

  // ── OAuth providers through Supabase (PKCE) ──
  router.get('/api/auth/supabase/authorize', async (ctx) => {
    requireSupabase(ctx);
    const provider = String(ctx.query.get('provider') || '').toLowerCase();
    if (!ctx.config.supabase.providers.includes(provider)) throw notFound('That sign-in provider is not enabled.');
    const { verifier, challenge } = pkcePair();
    const returnTo = safeReturn(ctx.query.get('return_to'));
    // The verifier stays in this browser: a code stolen from the redirect is useless elsewhere.
    setCookie(ctx, OAUTH_COOKIE, `${verifier}.${Buffer.from(returnTo).toString('base64url')}`, 600);
    ctx.res.statusCode = 302;
    ctx.res.setHeader('Location', authorizeUrl(ctx.config, provider, `${origin(ctx)}/api/auth/supabase/callback`, challenge));
    ctx.res.end();
  });

  router.get('/api/auth/supabase/callback', async (ctx) => {
    const go = (to) => { ctx.res.statusCode = 302; ctx.res.setHeader('Location', to); ctx.res.end(); };
    const fail = (msg) => go(`/login?error=${encodeURIComponent(msg)}`);
    if (!supabaseEnabled(ctx.config)) return fail('Supabase sign-in is not set up on this server.');
    const raw = ctx.cookies[OAUTH_COOKIE] || '';
    setCookie(ctx, OAUTH_COOKIE, '', 0);
    const [verifier, ret] = raw.split('.');
    const code = ctx.query.get('code');
    const providerError = ctx.query.get('error_description') || ctx.query.get('error');
    if (providerError) return fail(String(providerError).slice(0, 200));
    if (!code || !verifier) return fail('The sign-in was interrupted. Please try again.');
    try {
      ctx.rateLimit('login', 10, 60_000);
      const token = await exchangeCode(ctx.config, code, verifier);
      let returnTo = '/';
      try { returnTo = safeReturn(Buffer.from(ret || '', 'base64url').toString('utf8')); } catch { /* keep "/" */ }
      const r = await completeSignIn(ctx, token, { returnTo });
      return go(r.user ? returnTo : `/login/finish${returnTo !== '/' ? `?return_to=${encodeURIComponent(returnTo)}` : ''}`);
    } catch (err) {
      return fail(err instanceof HttpError ? err.message : 'Sign-in failed. Please try again.');
    }
  });

  // ── Finishing a first sign-in ──
  router.get('/api/auth/supabase/pending', async (ctx) => {
    const p = getPending(ctx.cookies[PENDING_COOKIE]);
    if (!p) throw notFound('There is no sign-in to finish. Start again.');
    return describePending(p);
  });

  router.post('/api/auth/supabase/finish', async (ctx) => {
    requireSupabase(ctx);
    const id = ctx.cookies[PENDING_COOKIE];
    const p = getPending(id);
    if (!p) throw notFound('This sign-in expired. Start again.');
    const body = await ctx.body();
    let userId;
    if (p.kind === 'link') {
      ctx.rateLimit('login', 10, 60_000);
      const password = typeof body.password === 'string' ? body.password : '';
      const row = await ctx.db.one(`SELECT id, password_hash, is_suspended FROM users WHERE id = $1 AND deleted_at IS NULL`, [p.userId]);
      if (!row || row.is_suspended || !password || !(await verifyPassword(password, row.password_hash))) {
        await audit(ctx.db, ctx, 'user.login_failed', { actorId: row?.id ?? null, meta: { method: 'supabase-link' } });
        throw unprocessable('Validation failed', { password: 'Incorrect password for this KEX account.' });
      }
      await ctx.db.query(
        `INSERT INTO user_identities (user_id, provider, subject, email) VALUES ($1, $2, $3, $4) ON CONFLICT (provider, subject) DO NOTHING`,
        [row.id, PROVIDER, p.subject, p.email]);
      await audit(ctx.db, ctx, 'user.identity_link', { actorId: row.id, meta: { provider: PROVIDER } });
      userId = row.id;
    } else {
      const v = new Validator();
      const username = v.username('username', body.username);
      v.assert();
      // Supabase holds the password; the KEX password is random and never used.
      const unusable = await hashPassword(crypto.randomBytes(32).toString('base64url'));
      const user = await createAccount(ctx.db, { username, email: p.email, passwordHash: unusable }, (tx, u) =>
        tx.query(`INSERT INTO user_identities (user_id, provider, subject, email) VALUES ($1, $2, $3, $4)`, [u.id, PROVIDER, p.subject, p.email]));
      await audit(ctx.db, ctx, 'user.register', { actorId: user.id, targetType: 'user', targetId: user.id, meta: { method: 'supabase' } });
      userId = user.id;
      ctx.status = 201;
    }
    dropPending(id);
    setCookie(ctx, PENDING_COOKIE, '', 0);
    return { ...(await startSession(ctx, userId, p.remember !== false, { provider: p.provider })), return_to: p.returnTo || '/' };
  });
}
