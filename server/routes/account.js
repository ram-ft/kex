import { Validator } from '../lib/validate.js';
import { notFound, unprocessable } from '../lib/errors.js';
import { hashPassword, verifyPassword } from '../auth/passwords.js';
import { USER_COLUMNS } from '../auth/sessions.js';
import { repoVisibleSql } from '../auth/permissions.js';
import { audit } from '../lib/audit.js';
import { selfUser } from './auth.js';
import { REPO_COLUMNS, repo } from './serializers.js';

// Endpoints acting on the signed-in user's own account (/api/user/...).
export function register(router) {
  router.get('/api/user/profile', async (ctx) => {
    const me = ctx.requireUser();
    const links = await ctx.db.many(`SELECT position, url FROM user_social_links WHERE user_id = $1 ORDER BY position`, [me.id]);
    const social = ['', '', '', ''];
    for (const l of links) social[l.position] = l.url;
    return { ...selfUser(me), social_links: social };
  });

  router.patch('/api/user/profile', async (ctx) => {
    const me = ctx.requireUser();
    const body = await ctx.body();
    const v = new Validator();
    const fields = {
      display_name: v.text('display_name', body.display_name, 255),
      bio: v.text('bio', body.bio, 160),
      pronouns: v.text('pronouns', body.pronouns, 50),
      company: v.text('company', body.company, 255),
      location: v.text('location', body.location, 255),
      website: v.url('website', body.website),
    };
    const social = Array.isArray(body.social_links) ? body.social_links.slice(0, 4) : [];
    const socialClean = social.map((s, i) => v.url(`social_links.${i}`, s));
    v.assert();

    await ctx.db.tx(async (tx) => {
      await tx.query(
        `UPDATE users SET display_name = $2, bio = $3, pronouns = $4, company = $5, location = $6,
                website = $7, updated_at = now() WHERE id = $1`,
        [me.id, fields.display_name, fields.bio, fields.pronouns, fields.company, fields.location, fields.website],
      );
      await tx.query(`DELETE FROM user_social_links WHERE user_id = $1`, [me.id]);
      for (let i = 0; i < socialClean.length; i++) {
        if (socialClean[i]) {
          await tx.query(`INSERT INTO user_social_links (user_id, position, url) VALUES ($1, $2, $3)`, [me.id, i, socialClean[i]]);
        }
      }
    });
    await audit(ctx.db, ctx, 'user.profile_update');
    const user = await ctx.db.one(`SELECT ${USER_COLUMNS} FROM users u WHERE u.id = $1`, [me.id]);
    return { user: selfUser(user) };
  });

  router.patch('/api/user/appearance', async (ctx) => {
    const me = ctx.requireUser();
    const body = await ctx.body();
    const v = new Validator();
    const theme = v.oneOf('theme', body.theme, ['system', 'light', 'dark']);
    v.assert();
    await ctx.db.query(`UPDATE users SET theme = $2, updated_at = now() WHERE id = $1`, [me.id, theme]);
    return { theme };
  });

  // Changing the password signs out every other session.
  router.put('/api/user/password', async (ctx) => {
    const me = ctx.requireUser();
    ctx.rateLimit('password', 10, 3600_000);
    const body = await ctx.body();
    const row = await ctx.db.one(`SELECT password_hash FROM users WHERE id = $1`, [me.id]);
    const current = typeof body.current_password === 'string' ? body.current_password : '';
    if (!current || current.length > 256 || !(await verifyPassword(current, row.password_hash))) {
      throw unprocessable('Validation failed', { current_password: 'Current password is incorrect.' });
    }
    const v = new Validator();
    const next = v.password('new_password', body.new_password, { username: me.username });
    if (v.ok && next === current) v.add('new_password', 'Choose a password different from the current one.');
    v.assert();
    const hash = await hashPassword(next);
    await ctx.db.tx(async (tx) => {
      await tx.query(`UPDATE users SET password_hash = $2, updated_at = now() WHERE id = $1`, [me.id, hash]);
      await tx.query(`DELETE FROM sessions WHERE user_id = $1 AND id <> $2`, [me.id, ctx.session.id]);
    });
    await audit(ctx.db, ctx, 'user.password_change');
    return { ok: true };
  });

  router.get('/api/user/sessions', async (ctx) => {
    const me = ctx.requireUser();
    const rows = await ctx.db.many(
      `SELECT id, ip, user_agent, created_at, last_seen_at, expires_at FROM sessions
        WHERE user_id = $1 AND expires_at > now() ORDER BY last_seen_at DESC`,
      [me.id],
    );
    // The session id is a hash; expose a short prefix as the handle.
    return rows.map((s) => ({
      id: s.id.slice(0, 16), ip: s.ip, user_agent: s.user_agent, created_at: s.created_at,
      last_seen_at: s.last_seen_at, expires_at: s.expires_at, current: s.id === ctx.session.id,
    }));
  });

  router.delete('/api/user/sessions/:id', async (ctx) => {
    const me = ctx.requireUser();
    const prefix = ctx.params.id;
    if (!/^[0-9a-f]{16}$/.test(prefix)) throw notFound('Session not found');
    const r = await ctx.db.query(
      `DELETE FROM sessions WHERE user_id = $1 AND left(id, 16) = $2 AND id <> $3`,
      [me.id, prefix, ctx.session.id],
    );
    if (!r.rowCount) throw notFound('Session not found');
    await audit(ctx.db, ctx, 'user.session_revoke');
    return { ok: true };
  });

  const PREF_KEYS = ['watch_on_create', 'email_mentions', 'email_reviews', 'email_activity'];

  router.get('/api/user/notification-preferences', async (ctx) => {
    const me = ctx.requireUser();
    await ctx.db.query(`INSERT INTO notification_preferences (user_id) VALUES ($1) ON CONFLICT DO NOTHING`, [me.id]);
    const row = await ctx.db.one(`SELECT ${PREF_KEYS.join(', ')} FROM notification_preferences WHERE user_id = $1`, [me.id]);
    return row;
  });

  router.patch('/api/user/notification-preferences', async (ctx) => {
    const me = ctx.requireUser();
    const body = await ctx.body();
    const v = new Validator();
    const updates = {};
    for (const [k, val] of Object.entries(body)) {
      if (!PREF_KEYS.includes(k)) v.add(k, 'Unknown preference.');
      else if (typeof val !== 'boolean') v.add(k, 'Must be true or false.');
      else updates[k] = val;
    }
    v.assert();
    await ctx.db.query(`INSERT INTO notification_preferences (user_id) VALUES ($1) ON CONFLICT DO NOTHING`, [me.id]);
    const keys = Object.keys(updates);
    if (keys.length) {
      // Keys are from the fixed allow-list above, so interpolating column names is safe.
      await ctx.db.query(
        `UPDATE notification_preferences SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE user_id = $1`,
        [me.id, ...keys.map((k) => updates[k])],
      );
    }
    return ctx.db.one(`SELECT ${PREF_KEYS.join(', ')} FROM notification_preferences WHERE user_id = $1`, [me.id]);
  });

  router.get('/api/user/security-log', async (ctx) => {
    const me = ctx.requireUser();
    const rows = await ctx.db.many(
      `SELECT id, action, ip, user_agent, created_at FROM audit_log WHERE actor_id = $1
        ORDER BY created_at DESC, id DESC LIMIT 100`,
      [me.id],
    );
    return rows;
  });

  // Repositories the user owns or can push to, most recently updated first.
  router.get('/api/user/repos', async (ctx) => {
    const me = ctx.requireUser();
    const limit = Math.min(Math.max(Number(ctx.query.get('per_page')) || 20, 1), 100);
    const rows = await ctx.db.many(
      `SELECT ${REPO_COLUMNS} FROM repositories r JOIN namespaces n ON n.id = r.namespace_id
        WHERE ${repoVisibleSql('$1')} AND (
              r.namespace_id = $2
           OR EXISTS (SELECT 1 FROM repository_collaborators rc WHERE rc.repo_id = r.id AND rc.user_id = $1)
           OR EXISTS (SELECT 1 FROM organizations o JOIN org_members om ON om.org_id = o.id
                       WHERE o.namespace_id = r.namespace_id AND om.user_id = $1))
        ORDER BY r.updated_at DESC LIMIT $3`,
      [me.id, me.namespace_id, limit],
    );
    return rows.map(repo);
  });

  // Dashboard activity: events by people the user follows and in repositories
  // the user can see, newest first.
  router.get('/api/user/feed', async (ctx) => {
    const me = ctx.requireUser();
    const rows = await ctx.db.many(
      `SELECT e.id, e.kind, e.payload, e.created_at, a.username AS actor,
              n.name AS repo_owner, r.name AS repo_name
         FROM events e
         JOIN users a ON a.id = e.actor_id
         LEFT JOIN repositories r ON r.id = e.repo_id
         LEFT JOIN namespaces n ON n.id = r.namespace_id
        WHERE (e.actor_id = $1 OR e.actor_id IN (SELECT followee_id FROM follows WHERE follower_id = $1))
          AND (e.repo_id IS NULL OR ${repoVisibleSql('$1')})
          AND (e.is_public OR e.actor_id = $1)
          AND e.kind NOT LIKE '%pull%' AND e.kind NOT LIKE '%review%'
        ORDER BY e.created_at DESC LIMIT 50`,
      [me.id],
    );
    return rows;
  });
}
