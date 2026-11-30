import { badRequest } from '../lib/errors.js';
import { likeEscape } from '../lib/validate.js';
import { repoVisibleSql } from '../auth/permissions.js';
import { REPO_COLUMNS, repo, userSummary } from './serializers.js';

export function register(router) {
  // GET /api/search?q=term&type=repositories|users
  router.get('/api/search', async (ctx) => {
    ctx.rateLimit('search', 60, 60_000);
    const q = (ctx.query.get('q') || '').trim();
    const type = ctx.query.get('type') || 'repositories';
    if (q.length > 128) throw badRequest('Query too long');
    if (!['repositories', 'users', 'issues'].includes(type)) throw badRequest('Invalid type');
    if (!q) return { type, q, items: [], counts: { repositories: 0, users: 0, issues: 0 } };

    const pattern = `%${likeEscape(q.toLowerCase())}%`;
    const viewer = ctx.repoViewer;
    const issueWhere = `i.repo_id IN (SELECT r.id FROM repositories r WHERE ${repoVisibleSql('$2')})
            AND (lower(i.title) LIKE $1 ESCAPE '\\' OR lower(i.body) LIKE $1 ESCAPE '\\')`;
    const [repoCount, userCount, issueCount] = await Promise.all([
      ctx.db.one(
        `SELECT count(*) AS c FROM repositories r JOIN namespaces n ON n.id = r.namespace_id
          WHERE ${repoVisibleSql('$2')}
            AND (lower(r.name) LIKE $1 ESCAPE '\\' OR lower(r.description) LIKE $1 ESCAPE '\\'
                 OR lower(n.name || '/' || r.name) LIKE $1 ESCAPE '\\')`,
        [pattern, viewer]),
      ctx.db.one(
        `SELECT count(*) AS c FROM users u WHERE u.deleted_at IS NULL AND NOT u.is_suspended
            AND (lower(u.username) LIKE $1 ESCAPE '\\' OR lower(u.display_name) LIKE $1 ESCAPE '\\')`,
        [pattern]),
      ctx.db.one(`SELECT count(*) AS c FROM issues i WHERE NOT i.is_pull AND ${issueWhere}`, [pattern, viewer]),
    ]);

    let items;
    if (type === 'repositories') {
      const rows = await ctx.db.many(
        `SELECT ${REPO_COLUMNS} FROM repositories r JOIN namespaces n ON n.id = r.namespace_id
          WHERE ${repoVisibleSql('$2')}
            AND (lower(r.name) LIKE $1 ESCAPE '\\' OR lower(r.description) LIKE $1 ESCAPE '\\'
                 OR lower(n.name || '/' || r.name) LIKE $1 ESCAPE '\\')
          ORDER BY (lower(r.name) = $3) DESC, r.stars_count DESC, r.updated_at DESC LIMIT 30`,
        [pattern, viewer, q.toLowerCase()]);
      items = rows.map(repo);
    } else if (type === 'issues') {
      const rows = await ctx.db.many(
        `SELECT i.number, i.title, i.state, i.is_pull, i.created_at, i.comments_count, n.name AS owner, r.name AS repo,
                NULL AS merged_at, u.username AS author
           FROM issues i JOIN repositories r ON r.id = i.repo_id JOIN namespaces n ON n.id = r.namespace_id
           LEFT JOIN users u ON u.id = i.author_id
          WHERE NOT i.is_pull AND ${issueWhere} ORDER BY i.updated_at DESC LIMIT 30`, [pattern, viewer]);
      items = rows;
    } else {
      const rows = await ctx.db.many(
        `SELECT u.id, u.username, u.display_name, u.bio FROM users u
          WHERE u.deleted_at IS NULL AND NOT u.is_suspended
            AND (lower(u.username) LIKE $1 ESCAPE '\\' OR lower(u.display_name) LIKE $1 ESCAPE '\\')
          ORDER BY (lower(u.username) = $2) DESC, u.created_at ASC LIMIT 30`,
        [pattern, q.toLowerCase()]);
      items = rows.map(userSummary);
    }
    return { type, q, items, counts: { repositories: repoCount.c, users: userCount.c, issues: issueCount.c } };
  });

  // Developers with the most followers (dashboard "Popular developers").
  router.get('/api/explore/developers', async (ctx) => {
    const rows = await ctx.db.many(
      `SELECT u.id, u.username, u.display_name, u.bio, count(f.follower_id) AS followers
         FROM users u LEFT JOIN follows f ON f.followee_id = u.id
        WHERE u.deleted_at IS NULL AND NOT u.is_suspended AND ($1::bigint IS NULL OR u.id <> $1::bigint)
        GROUP BY u.id ORDER BY followers DESC, u.created_at ASC LIMIT 5`,
      [ctx.repoViewer]);
    return rows.map((u) => ({ ...userSummary(u), followers_count: u.followers }));
  });

  // Public repositories with the most stars gained in the last 7 days.
  router.get('/api/explore/trending', async (ctx) => {
    const rows = await ctx.db.many(
      `SELECT ${REPO_COLUMNS}, count(s.user_id) AS recent_stars
         FROM repositories r JOIN namespaces n ON n.id = r.namespace_id
         JOIN stars s ON s.repo_id = r.id AND s.created_at > now() - interval '7 days'
        WHERE r.visibility = 'public'
        GROUP BY r.id, n.name ORDER BY recent_stars DESC, r.stars_count DESC LIMIT 5`);
    return rows.map((r) => ({ ...repo(r), recent_stars: r.recent_stars }));
  });
}
