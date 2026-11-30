import { notFound, badRequest, forbidden } from '../lib/errors.js';
import { repoVisibleSql } from '../auth/permissions.js';
import { REPO_COLUMNS, repo, userSummary } from './serializers.js';

async function findUser(db, username) {
  const u = await db.one(
    `SELECT id, namespace_id, username, display_name, bio, pronouns, company, location, website, created_at
       FROM users WHERE lower(username) = lower($1) AND deleted_at IS NULL AND NOT is_suspended`,
    [username],
  );
  if (!u) throw notFound('User not found');
  return u;
}

function pageParams(query, max = 100) {
  const perPage = Math.min(Math.max(Number(query.get('per_page')) || 30, 1), max);
  const page = Math.max(Number(query.get('page')) || 1, 1);
  return { perPage, page, offset: (page - 1) * perPage };
}

const SORTS = {
  updated: 'r.updated_at DESC',
  name: 'lower(r.name) ASC',
  stars: 'r.stars_count DESC, r.updated_at DESC',
};

export function register(router) {
  router.get('/api/users/:username', async (ctx) => {
    const u = await findUser(ctx.db, ctx.params.username);
    const viewer = ctx.repoViewer;
    const [counts, links] = await Promise.all([
      ctx.db.one(
        `SELECT
           (SELECT count(*) FROM follows WHERE followee_id = $1) AS followers,
           (SELECT count(*) FROM follows WHERE follower_id = $1) AS following,
           (SELECT count(*) FROM stars s JOIN repositories r ON r.id = s.repo_id
              WHERE s.user_id = $1 AND ${repoVisibleSql('$2')}) AS stars,
           (SELECT count(*) FROM repositories r WHERE r.namespace_id = $3 AND ${repoVisibleSql('$2')}) AS repos,
           EXISTS (SELECT 1 FROM follows WHERE follower_id = $2::bigint AND followee_id = $1) AS is_following`,
        [u.id, viewer, u.namespace_id],
      ),
      ctx.db.many(`SELECT url FROM user_social_links WHERE user_id = $1 ORDER BY position`, [u.id]),
    ]);
    return {
      id: u.id,
      username: u.username,
      display_name: u.display_name,
      bio: u.bio,
      pronouns: u.pronouns,
      company: u.company,
      location: u.location,
      website: u.website,
      social_links: links.map((l) => l.url),
      created_at: u.created_at,
      followers_count: counts.followers,
      following_count: counts.following,
      stars_count: counts.stars,
      repos_count: counts.repos,
      viewer: { is_self: viewer === u.id, is_following: counts.is_following },
    };
  });

  router.get('/api/users/:username/repos', async (ctx) => {
    const u = await findUser(ctx.db, ctx.params.username);
    const { perPage, offset } = pageParams(ctx.query);
    const order = SORTS[ctx.query.get('sort')] || SORTS.updated;
    const rows = await ctx.db.many(
      `SELECT ${REPO_COLUMNS} FROM repositories r JOIN namespaces n ON n.id = r.namespace_id
        WHERE r.namespace_id = $1 AND ${repoVisibleSql('$2')}
        ORDER BY ${order} LIMIT $3 OFFSET $4`,
      [u.namespace_id, ctx.repoViewer, perPage, offset],
    );
    return rows.map(repo);
  });

  router.get('/api/users/:username/stars', async (ctx) => {
    const u = await findUser(ctx.db, ctx.params.username);
    const { perPage, offset } = pageParams(ctx.query);
    const rows = await ctx.db.many(
      `SELECT ${REPO_COLUMNS} FROM stars s
         JOIN repositories r ON r.id = s.repo_id JOIN namespaces n ON n.id = r.namespace_id
        WHERE s.user_id = $1 AND ${repoVisibleSql('$2')}
        ORDER BY s.created_at DESC LIMIT $3 OFFSET $4`,
      [u.id, ctx.repoViewer, perPage, offset],
    );
    return rows.map(repo);
  });

  router.get('/api/users/:username/followers', async (ctx) => {
    const u = await findUser(ctx.db, ctx.params.username);
    const { perPage, offset } = pageParams(ctx.query);
    const rows = await ctx.db.many(
      `SELECT u.id, u.username, u.display_name, u.bio FROM follows f JOIN users u ON u.id = f.follower_id
        WHERE f.followee_id = $1 AND u.deleted_at IS NULL ORDER BY f.created_at DESC LIMIT $2 OFFSET $3`,
      [u.id, perPage, offset],
    );
    return rows.map(userSummary);
  });

  router.get('/api/users/:username/following', async (ctx) => {
    const u = await findUser(ctx.db, ctx.params.username);
    const { perPage, offset } = pageParams(ctx.query);
    const rows = await ctx.db.many(
      `SELECT u.id, u.username, u.display_name, u.bio FROM follows f JOIN users u ON u.id = f.followee_id
        WHERE f.follower_id = $1 AND u.deleted_at IS NULL ORDER BY f.created_at DESC LIMIT $2 OFFSET $3`,
      [u.id, perPage, offset],
    );
    return rows.map(userSummary);
  });

  // Contribution calendar: daily counts for one year. Private activity is only
  // counted when the viewer is the user themself.
  router.get('/api/users/:username/contributions', async (ctx) => {
    const u = await findUser(ctx.db, ctx.params.username);
    const yearParam = ctx.query.get('year');
    let from;
    let to;
    if (yearParam) {
      const year = Number(yearParam);
      if (!Number.isInteger(year) || year < 2000 || year > 2100) throw badRequest('Invalid year');
      from = new Date(Date.UTC(year, 0, 1));
      to = new Date(Date.UTC(year + 1, 0, 1));
    } else {
      to = new Date();
      to.setUTCHours(24, 0, 0, 0);
      from = new Date(to.getTime() - 371 * 86400_000);
    }
    const isSelf = ctx.user?.id === u.id;
    const rows = await ctx.db.many(
      `SELECT to_char(date_trunc('day', e.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day, count(*) AS count
         FROM events e
        WHERE e.actor_id = $1 AND e.created_at >= $2 AND e.created_at < $3 AND (e.is_public OR $4)
          AND e.kind NOT LIKE '%pull%' AND e.kind NOT LIKE '%review%'
        GROUP BY 1 ORDER BY 1`,
      [u.id, from, to, isSelf],
    );
    const years = await ctx.db.many(
      `SELECT DISTINCT extract(year FROM created_at)::int AS year FROM events
        WHERE actor_id = $1 AND (is_public OR $2) ORDER BY 1 DESC`,
      [u.id, isSelf],
    );
    return {
      from: from.toISOString(),
      to: to.toISOString(),
      total: rows.reduce((s, r) => s + r.count, 0),
      days: Object.fromEntries(rows.map((r) => [r.day, r.count])),
      years: years.map((y) => y.year),
    };
  });

  router.put('/api/users/:username/follow', async (ctx) => {
    const me = ctx.requireUser();
    const u = await findUser(ctx.db, ctx.params.username);
    if (u.id === me.id) throw badRequest('You cannot follow yourself');
    const blocked = await ctx.db.one(
      `SELECT 1 FROM blocked_users WHERE (blocker_id = $1 AND blocked_id = $2) OR (blocker_id = $2 AND blocked_id = $1)`,
      [me.id, u.id],
    );
    if (blocked) throw forbidden('You cannot follow this user');
    await ctx.db.query(
      `INSERT INTO follows (follower_id, followee_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [me.id, u.id]);
    return { following: true };
  });

  router.delete('/api/users/:username/follow', async (ctx) => {
    const me = ctx.requireUser();
    const u = await findUser(ctx.db, ctx.params.username);
    await ctx.db.query(`DELETE FROM follows WHERE follower_id = $1 AND followee_id = $2`, [me.id, u.id]);
    return { following: false };
  });
}
