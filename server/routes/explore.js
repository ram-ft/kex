import { badRequest } from '../lib/errors.js';
import { likeEscape } from '../lib/validate.js';
import { REPO_COLUMNS, repo as serializeRepo } from './serializers.js';

// Discovery: public repositories only (explore never shows private content).
const SORTS = {
  stars: 'r.stars_count DESC, r.updated_at DESC',
  updated: 'coalesce(r.pushed_at, r.updated_at) DESC',
  newest: 'r.created_at DESC',
  trending: 'recent_stars DESC, r.stars_count DESC, r.updated_at DESC',
  forks: 'r.forks_count DESC, r.stars_count DESC',
};

export function register(router) {
  // GET /api/explore/repos?sort=&language=&topic=&q=&page=
  router.get('/api/explore/repos', async (ctx) => {
    ctx.rateLimit('explore', 120, 60_000);
    const q = ctx.query;
    const sort = q.get('sort') || 'stars';
    if (!SORTS[sort]) throw badRequest('Invalid sort');
    const where = [`r.visibility = 'public'`, 'NOT r.is_empty'];
    const params = [];
    const add = (sql, v) => { params.push(v); where.push(sql.replaceAll('?', `$${params.length}`)); };
    if (q.get('language')) add('lower(r.primary_language) = lower(?)', q.get('language').slice(0, 50));
    if (q.get('topic')) add('? = ANY(r.topics)', q.get('topic').toLowerCase().slice(0, 50));
    const term = (q.get('q') || '').trim().toLowerCase().slice(0, 128);
    if (term) add(`(lower(r.name) LIKE ? ESCAPE '\\' OR lower(r.description) LIKE ? ESCAPE '\\')`, `%${likeEscape(term)}%`);
    const page = Math.max(Number(q.get('page')) || 1, 1);
    const per = 20;
    const rows = await ctx.db.many(
      `SELECT ${REPO_COLUMNS}, r.topics,
              (SELECT count(*) FROM stars s WHERE s.repo_id = r.id AND s.created_at > now() - interval '7 days') AS recent_stars
         FROM repositories r JOIN namespaces n ON n.id = r.namespace_id
        WHERE ${where.join(' AND ')}
        ORDER BY ${SORTS[sort]} LIMIT ${per + 1} OFFSET ${(page - 1) * per}`, params);
    return {
      page,
      has_next: rows.length > per,
      items: rows.slice(0, per).map((r) => ({ ...serializeRepo(r), topics: r.topics, recent_stars: r.recent_stars })),
    };
  });

  router.get('/api/explore/topics', async (ctx) => {
    return ctx.db.many(
      `SELECT t.topic AS name, count(*) AS repos FROM repositories r, unnest(r.topics) AS t(topic)
        WHERE r.visibility = 'public' GROUP BY t.topic ORDER BY repos DESC, t.topic LIMIT 60`);
  });

  router.get('/api/explore/languages', async (ctx) => {
    return ctx.db.many(
      `SELECT primary_language AS name, count(*) AS repos FROM repositories
        WHERE visibility = 'public' AND primary_language IS NOT NULL GROUP BY primary_language ORDER BY repos DESC LIMIT 30`);
  });

  // Developers ranked by followers, then public stars received.
  router.get('/api/explore/people', async (ctx) => {
    const page = Math.max(Number(ctx.query.get('page')) || 1, 1);
    const per = 20;
    const rows = await ctx.db.many(
      `SELECT u.username, u.display_name, u.bio,
              (SELECT count(*) FROM follows f WHERE f.followee_id = u.id) AS followers,
              (SELECT coalesce(sum(r.stars_count), 0) FROM repositories r WHERE r.namespace_id = u.namespace_id AND r.visibility = 'public') AS stars,
              (SELECT count(*) FROM repositories r WHERE r.namespace_id = u.namespace_id AND r.visibility = 'public') AS public_repos
         FROM users u WHERE u.deleted_at IS NULL AND NOT u.is_suspended
        ORDER BY followers DESC, stars DESC, u.created_at ASC LIMIT ${per + 1} OFFSET ${(page - 1) * per}`);
    return { page, has_next: rows.length > per, items: rows.slice(0, per) };
  });
}
