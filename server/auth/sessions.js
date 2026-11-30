import { randomToken, sha256 } from '../http/security.js';
import { serializeCookie, appendCookie } from '../http/request.js';

export const SESSION_COOKIE = 'kex_session';
const TOUCH_INTERVAL_MS = 5 * 60 * 1000;

// Columns of the signed-in user exposed to the API layer.
export const USER_COLUMNS = `u.id, u.namespace_id, u.username, u.email, u.display_name, u.bio, u.pronouns, u.company,
  u.location, u.website, u.avatar_key, u.theme, u.is_admin, u.created_at`;

export async function createSession(db, res, config, { userId, remember, ip, userAgent }) {
  const token = randomToken(32);
  const ttlMs = remember ? config.session.longDays * 86400_000 : config.session.shortHours * 3600_000;
  const expires = new Date(Date.now() + ttlMs);
  await db.query(
    `INSERT INTO sessions (id, user_id, ip, user_agent, expires_at) VALUES ($1, $2, $3, $4, $5)`,
    [sha256(token), userId, ip, String(userAgent || '').slice(0, 300), expires],
  );
  appendCookie(res, serializeCookie(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: config.secureCookies,
    sameSite: 'Lax',
    // Without "remember", a browser-session cookie (no Max-Age); the DB still expires it.
    maxAge: remember ? ttlMs / 1000 : undefined,
  }));
  return sha256(token);
}

export function clearSessionCookie(res, config) {
  appendCookie(res, serializeCookie(SESSION_COOKIE, '', { httpOnly: true, secure: config.secureCookies, maxAge: 0 }));
}

// Resolves the cookie to { session, user } or null. Expired sessions are deleted.
export async function loadSession(db, token) {
  if (!token || token.length > 100) return null;
  const id = sha256(token);
  const row = await db.one(
    `SELECT s.id AS session_id, s.expires_at, s.last_seen_at, ${USER_COLUMNS}
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.id = $1 AND u.deleted_at IS NULL AND NOT u.is_suspended`,
    [id],
  );
  if (!row) return null;
  if (new Date(row.expires_at) <= new Date()) {
    await db.query('DELETE FROM sessions WHERE id = $1', [id]);
    return null;
  }
  if (Date.now() - new Date(row.last_seen_at).getTime() > TOUCH_INTERVAL_MS) {
    await db.query('UPDATE sessions SET last_seen_at = now() WHERE id = $1', [id]);
  }
  const { session_id, expires_at, last_seen_at, ...user } = row;
  return { session: { id: session_id, expires_at }, user };
}

export async function destroySession(db, id) {
  await db.query('DELETE FROM sessions WHERE id = $1', [id]);
}
