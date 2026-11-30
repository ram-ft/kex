import { Validator } from '../lib/validate.js';
import { unauthorized, unprocessable, forbidden } from '../lib/errors.js';
import { hashPassword, verifyPassword, burnPasswordCheck } from '../auth/passwords.js';
import { createSession, destroySession, clearSessionCookie, USER_COLUMNS } from '../auth/sessions.js';
import { isUniqueViolation } from '../db/index.js';
import { audit } from '../lib/audit.js';

// The signed-in user's own view of their account (includes email).
export function selfUser(u) {
  if (!u) return null;
  return {
    id: u.id, username: u.username, email: u.email, display_name: u.display_name,
    bio: u.bio, pronouns: u.pronouns, company: u.company, location: u.location,
    website: u.website, theme: u.theme, is_admin: u.is_admin, created_at: u.created_at,
  };
}

/**
 * Creates a user (namespace, account, primary email, notification settings) in one transaction.
 * `extra(tx, user)` runs inside it (e.g. to link a sign-in identity). Duplicate usernames
 * or emails become field errors.
 */
export async function createAccount(db, { username, email, passwordHash }, extra) {
  try {
    return await db.tx(async (tx) => {
      const ns = await tx.one(`INSERT INTO namespaces (name, kind) VALUES ($1, 'user') RETURNING id`, [username]);
      const u = await tx.one(
        `INSERT INTO users (namespace_id, username, email, password_hash)
         VALUES ($1, $2, $3, $4) RETURNING id`,
        [ns.id, username, email, passwordHash],
      );
      await tx.query(`INSERT INTO user_emails (user_id, email, is_primary) VALUES ($1, $2, true)`, [u.id, email]);
      await tx.query(`INSERT INTO notification_preferences (user_id) VALUES ($1)`, [u.id]);
      if (extra) await extra(tx, u);
      return u;
    });
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    const field = /email/.test(err.constraint || err.message || '') ? 'email' : 'username';
    throw unprocessable('Validation failed', {
      [field]: field === 'email' ? 'That email is already registered.' : 'That username is already taken.',
    });
  }
}

export function register(router) {
  router.get('/api/session', async (ctx) => ({ user: selfUser(ctx.user) }));

  // Which sign-in methods this server offers (the login page asks before drawing itself).
  router.get('/api/auth/methods', async (ctx) => ({
    password: ctx.config.passwordLogin,
    supabase: ctx.config.supabase.url && ctx.config.supabase.anonKey ? { providers: ctx.config.supabase.providers } : null,
  }));
  // Who am I? Works with any valid token (used by the kex CLI to check a token) or a browser session.
  router.get('/api/user', async (ctx) => {
    if (!ctx.user) throw unauthorized();
    return { username: ctx.user.username, display_name: ctx.user.display_name, scopes: ctx.token ? ctx.token.scopes : null };
  });

  router.post('/api/auth/register', async (ctx) => {
    if (!ctx.config.passwordLogin) throw forbidden('Sign up with the options on the sign-in page.');
    ctx.rateLimit('register', 10, 3600_000);
    const body = await ctx.body();
    const v = new Validator();
    const username = v.username('username', body.username);
    const email = v.email('email', body.email);
    const password = v.password('password', body.password, { username });
    v.assert();

    const user = await createAccount(ctx.db, { username, email, passwordHash: await hashPassword(password) });

    await createSession(ctx.db, ctx.res, ctx.config, {
      userId: user.id, remember: true, ip: ctx.ip, userAgent: ctx.req.headers['user-agent'],
    });
    await audit(ctx.db, ctx, 'user.register', { actorId: user.id, targetType: 'user', targetId: user.id });
    const full = await ctx.db.one(`SELECT ${USER_COLUMNS} FROM users u WHERE u.id = $1`, [user.id]);
    ctx.status = 201;
    return { user: selfUser(full) };
  });

  router.post('/api/auth/login', async (ctx) => {
    if (!ctx.config.passwordLogin) throw forbidden('Password sign-in is turned off on this server.');
    ctx.rateLimit('login', 10, 60_000);
    const body = await ctx.body();
    const login = typeof body.login === 'string' ? body.login.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!login || !password || login.length > 254 || password.length > 256) {
      throw unprocessable('Enter your username or email and password.');
    }
    const row = await ctx.db.one(
      `SELECT ${USER_COLUMNS}, u.password_hash, u.is_suspended FROM users u
        WHERE (lower(u.username) = lower($1) OR lower(u.email) = lower($1)) AND u.deleted_at IS NULL`,
      [login],
    );
    const ok = row ? await verifyPassword(password, row.password_hash) : await burnPasswordCheck(password);
    if (!ok || row.is_suspended) {
      await audit(ctx.db, ctx, 'user.login_failed', { actorId: row?.id ?? null, meta: { login: login.slice(0, 64) } });
      throw unauthorized('Incorrect username or password.');
    }
    // Drop any session the browser already had (prevents session fixation).
    if (ctx.session) await destroySession(ctx.db, ctx.session.id);
    await createSession(ctx.db, ctx.res, ctx.config, {
      userId: row.id, remember: body.remember === true, ip: ctx.ip, userAgent: ctx.req.headers['user-agent'],
    });
    await audit(ctx.db, ctx, 'user.login', { actorId: row.id });
    return { user: selfUser(row) };
  });

  router.post('/api/auth/logout', async (ctx) => {
    if (ctx.session) {
      await destroySession(ctx.db, ctx.session.id);
      await audit(ctx.db, ctx, 'user.logout');
    }
    clearSessionCookie(ctx.res, ctx.config);
    return { ok: true };
  });
}
