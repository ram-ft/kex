// Talks to Supabase Auth (GoTrue) for sign-in. Only the server calls Supabase: the browser
// never holds Supabase tokens. Every user is confirmed by asking Supabase itself
// (GET /auth/v1/user with the access token), so nothing the browser sends is trusted.
import crypto from 'node:crypto';
import { HttpError } from '../lib/errors.js';

const TIMEOUT_MS = 10_000;

export const supabaseEnabled = (config) => Boolean(config.supabase.url && config.supabase.anonKey);

/** Calls a Supabase Auth endpoint. Returns { status, data }. Network failures become a 502. */
async function call(config, method, path, { body, token, query } = {}) {
  const url = new URL(`${config.supabase.url}/auth/v1${path}`);
  for (const [k, v] of Object.entries(query || {})) url.searchParams.set(k, v);
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: {
        // New-style keys (sb_publishable_…) go only in "apikey"; they aren't JWTs, so they must not be
        // sent as a Bearer token. A user's access token goes in Authorization when there is one.
        apikey: config.supabase.anonKey,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new HttpError(502, 'The sign-in service (Supabase) could not be reached. Try again in a moment.');
  }
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

/** Supabase has used a few error shapes over time; this returns a readable message and code. */
export function supabaseError({ status, data }) {
  const code = data.error_code || data.code || data.error || '';
  const msg = data.msg || data.error_description || data.message || (typeof data.error === 'string' ? data.error : '') || `HTTP ${status}`;
  return { code: String(code), message: String(msg) };
}

/** Email + password → access token. Throws a 401/403/429 HttpError with a friendly message. */
export async function passwordGrant(config, email, password) {
  const r = await call(config, 'POST', '/token', { query: { grant_type: 'password' }, body: { email, password } });
  if (r.status === 200 && r.data.access_token) return r.data.access_token;
  const e = supabaseError(r);
  if (r.status === 429) throw new HttpError(429, 'Too many sign-in attempts. Wait a minute and try again.');
  if (/email_not_confirmed|not confirmed/i.test(`${e.code} ${e.message}`)) throw new HttpError(403, 'Confirm your email address first: open the link Supabase sent you.');
  throw new HttpError(401, 'Incorrect email or password.');
}

/** Creates a Supabase user. Returns { accessToken } when the project auto-confirms, else { confirm: true }. */
export async function signUp(config, email, password, redirectTo) {
  const r = await call(config, 'POST', '/signup', { query: { redirect_to: redirectTo }, body: { email, password } });
  if (r.status === 200 || r.status === 201) {
    if (r.data.access_token) return { accessToken: r.data.access_token };
    return { confirm: true };
  }
  const e = supabaseError(r);
  if (r.status === 429) throw new HttpError(429, 'Too many sign-up attempts. Wait a minute and try again.');
  if (/already|exists|registered/i.test(`${e.code} ${e.message}`)) throw new HttpError(422, 'An account with this email already exists. Log in instead.', { email: 'This email is already registered.' });
  if (/password/i.test(`${e.code} ${e.message}`)) throw new HttpError(422, e.message, { password: e.message });
  if (/email/i.test(`${e.code} ${e.message}`)) throw new HttpError(422, e.message, { email: e.message });
  throw new HttpError(422, e.message);
}

/** Sends a password-reset email; the link returns to `redirectTo`. Always succeeds from the caller's view. */
export async function recover(config, email, redirectTo) {
  const r = await call(config, 'POST', '/recover', { query: { redirect_to: redirectTo }, body: { email } });
  if (r.status === 429) throw new HttpError(429, 'Too many requests. Wait a minute and try again.');
}

/** Sets a new password for the user a recovery access token belongs to. */
export async function updatePassword(config, accessToken, password) {
  const r = await call(config, 'PUT', '/user', { token: accessToken, body: { password } });
  if (r.status === 200) return;
  const e = supabaseError(r);
  if (r.status === 401 || r.status === 403) throw new HttpError(401, 'This reset link has expired. Ask for a new one.');
  throw new HttpError(422, e.message, { password: e.message });
}

/** The verified Supabase user behind an access token, or a 401. */
export async function getUser(config, accessToken) {
  const r = await call(config, 'GET', '/user', { token: accessToken });
  if (r.status !== 200 || !r.data?.id) throw new HttpError(401, 'Supabase did not accept this sign-in. Try again.');
  const u = r.data;
  const name = u.user_metadata?.user_name || u.user_metadata?.preferred_username || u.user_metadata?.full_name || u.user_metadata?.name || '';
  return {
    id: String(u.id),
    email: typeof u.email === 'string' ? u.email.toLowerCase() : '',
    emailConfirmed: Boolean(u.email_confirmed_at || u.confirmed_at),
    name: String(name),
    provider: u.app_metadata?.provider || 'email',
  };
}

// ── OAuth (Google, GitHub, …) with PKCE ──
export function pkcePair() {
  const verifier = crypto.randomBytes(48).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

export function authorizeUrl(config, provider, redirectTo, challenge) {
  const url = new URL(`${config.supabase.url}/auth/v1/authorize`);
  url.searchParams.set('provider', provider);
  url.searchParams.set('redirect_to', redirectTo);
  url.searchParams.set('code_challenge', challenge);
  url.searchParams.set('code_challenge_method', 's256');
  return url.toString();
}

/** One-time code from the OAuth redirect + the verifier this browser kept → access token. */
export async function exchangeCode(config, code, verifier) {
  const r = await call(config, 'POST', '/token', { query: { grant_type: 'pkce' }, body: { auth_code: code, code_verifier: verifier } });
  if (r.status === 200 && r.data.access_token) return r.data.access_token;
  throw new HttpError(401, 'The sign-in link expired or was already used. Try again.');
}

// ── Sign-ins waiting for a username or an account link ──
// Kept in memory for 10 minutes (KEX runs as one process); the browser holds only a random id.
const pending = new Map();
const PENDING_MS = 10 * 60_000;

export function putPending(data) {
  const id = crypto.randomBytes(24).toString('base64url');
  pending.set(id, { ...data, expires: Date.now() + PENDING_MS });
  for (const [k, v] of pending) if (v.expires < Date.now()) pending.delete(k);
  return id;
}
export function getPending(id) {
  const p = id && pending.get(id);
  if (!p || p.expires < Date.now()) return null;
  return p;
}
export function dropPending(id) { pending.delete(id); }
