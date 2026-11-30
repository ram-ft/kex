import { notFound, badRequest } from '../lib/errors.js';
import { repoVisibleSql } from '../auth/permissions.js';

const REASONS = ['subscribed', 'mention', 'author', 'assign', 'review_requested', 'comment', 'state_change', 'invitation', 'security'];
const SUBJECTS = ['issue', 'release', 'repository', 'commit'];

export function register(router) {
  // Filters: ?filter=unread|all|done  &reason=<reason>  &type=<subject_type>
  router.get('/api/notifications', async (ctx) => {
    const me = ctx.requireUser();
    const filter = ctx.query.get('filter') || 'unread';
    const reason = ctx.query.get('reason');
    const type = ctx.query.get('type');
    if (!['unread', 'all', 'done'].includes(filter)) throw badRequest('Invalid filter');
    if (reason && !REASONS.includes(reason)) throw badRequest('Invalid reason');
    if (type && !SUBJECTS.includes(type)) throw badRequest('Invalid type');

    const rows = await ctx.db.many(
      `SELECT nt.id, nt.subject_type, nt.reason, nt.title, nt.url, nt.is_unread, nt.is_done, nt.updated_at,
              n.name AS repo_owner, r.name AS repo_name
         FROM notifications nt
         LEFT JOIN repositories r ON r.id = nt.repo_id
         LEFT JOIN namespaces n ON n.id = r.namespace_id
        WHERE nt.user_id = $1 AND nt.subject_type <> 'pull_request'
          AND (nt.repo_id IS NULL OR ${repoVisibleSql('$1')})
          AND CASE $2::text WHEN 'unread' THEN nt.is_unread AND NOT nt.is_done
                            WHEN 'done' THEN nt.is_done ELSE NOT nt.is_done END
          AND ($3::text IS NULL OR nt.reason = $3::text)
          AND ($4::text IS NULL OR nt.subject_type = $4::text)
        ORDER BY nt.updated_at DESC LIMIT 100`,
      [me.id, filter, reason || null, type || null],
    );
    return rows;
  });

  router.get('/api/notifications/count', async (ctx) => {
    const me = ctx.requireUser();
    const row = await ctx.db.one(
      `SELECT count(*) AS unread FROM notifications WHERE user_id = $1 AND is_unread AND NOT is_done AND subject_type <> 'pull_request'`, [me.id]);
    return { unread: row.unread };
  });

  router.patch('/api/notifications/:id', async (ctx) => {
    const me = ctx.requireUser();
    const id = Number(ctx.params.id);
    if (!Number.isSafeInteger(id)) throw notFound();
    const body = await ctx.body();
    const unread = typeof body.unread === 'boolean' ? body.unread : null;
    const done = typeof body.done === 'boolean' ? body.done : null;
    const r = await ctx.db.query(
      `UPDATE notifications SET is_unread = COALESCE($3, is_unread), is_done = COALESCE($4, is_done)
        WHERE id = $1 AND user_id = $2`,
      [id, me.id, unread, done],
    );
    if (!r.rowCount) throw notFound('Notification not found');
    return { ok: true };
  });

  router.post('/api/notifications/mark-all-read', async (ctx) => {
    const me = ctx.requireUser();
    await ctx.db.query(`UPDATE notifications SET is_unread = false WHERE user_id = $1 AND is_unread`, [me.id]);
    return { ok: true };
  });
}
