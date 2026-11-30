import { randomToken, sha256 } from '../http/security.js';
import { USER_COLUMNS } from './sessions.js';
import { forbidden } from '../lib/errors.js';

// Personal access tokens: "kex_<random>". Only the SHA-256 is stored.
export const TOKEN_SCOPES = {
  repo: 'Full access to repositories you can access, including private ones (read and write).',
  delete_repo: 'Delete repositories.',
  user: 'Read and update your profile and account settings.',
  notifications: 'Read and manage notifications.',
  org: 'Manage organizations, members and teams.',
  packages: 'Publish and delete packages.',
};

export function newToken() {
  const token = `kex_${randomToken(30)}`;
  return { token, hash: sha256(token), prefix: token.slice(0, 10) };
}

// Returns { user, token: { id, scopes } } or null. Expired tokens are rejected.
export async function authenticateToken(db, token) {
  if (typeof token !== 'string' || !token.startsWith('kex_') || token.length > 100) return null;
  const row = await db.one(
    `SELECT t.id AS token_id, t.scopes, t.expires_at, t.last_used_at, ${USER_COLUMNS}
       FROM api_tokens t JOIN users u ON u.id = t.user_id
      WHERE t.token_hash = $1 AND u.deleted_at IS NULL AND NOT u.is_suspended`, [sha256(token)]);
  if (!row) return null;
  if (row.expires_at && new Date(row.expires_at) <= new Date()) return null;
  if (!row.last_used_at || Date.now() - new Date(row.last_used_at).getTime() > 60_000) {
    await db.query(`UPDATE api_tokens SET last_used_at = now() WHERE id = $1`, [row.token_id]);
  }
  const { token_id, scopes, expires_at, last_used_at, ...user } = row;
  return { user, token: { id: token_id, scopes } };
}

// Reads "Authorization: Bearer <t>" or "token <t>".
export function bearerFrom(req) {
  const header = req.headers.authorization || '';
  const m = /^(?:Bearer|token)\s+(\S+)$/i.exec(header);
  return m ? m[1] : null;
}

// Which scope a token-authenticated request needs, by API area.
export function scopeForPath(pathname) {
  if (pathname.startsWith('/api/repos')) return 'repo';
  if (pathname.startsWith('/api/orgs')) return 'org';
  if (pathname.startsWith('/api/packages')) return 'packages';
  if (pathname.startsWith('/api/notifications')) return 'notifications';
  return 'user';
}

// Account-security endpoints are only reachable with a browser session.
const SESSION_ONLY = [/^\/api\/auth\//, /^\/api\/user\/password$/, /^\/api\/user\/tokens/, /^\/api\/user\/sessions/, /^\/api\/session$/];
export function assertTokenAllowed(pathname) {
  if (SESSION_ONLY.some((re) => re.test(pathname))) throw forbidden('This endpoint requires signing in with a browser session.');
}
