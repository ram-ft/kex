import { getRepoPermission } from './repos.js';
import { atLeast } from '../auth/permissions.js';

// Extracts @mentions from Markdown text (ignores code spans and fenced blocks).
export function extractMentions(text) {
  const plain = String(text || '').replace(/```[\s\S]*?```/g, '').replace(/`[^`]*`/g, '');
  const out = new Set();
  for (const m of plain.matchAll(/(?:^|[^\w@/])@([a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,38})\b/gi)) out.add(m[1].toLowerCase());
  return [...out];
}

const REASON_RANK = ['subscribed', 'comment', 'author', 'state_change', 'assign', 'review_requested', 'mention'];

// Background job: notify everyone involved in an issue / pull request.
// payload: { issueId, actorId, action: 'opened'|'commented'|'closed'|'reopened'|'merged'|'review'|'assigned'|'review_requested', text, targets: [userId] }
export async function notifyIssueActivity(db, payload) {
  const issue = await db.one(
    `SELECT i.id, i.number, i.title, i.is_pull, i.author_id, i.repo_id, r.name AS repo, n.name AS owner, r.visibility, r.namespace_id
       FROM issues i JOIN repositories r ON r.id = i.repo_id JOIN namespaces n ON n.id = r.namespace_id WHERE i.id = $1`,
    [payload.issueId],
  );
  if (!issue) return;
  const reasons = new Map(); // userId -> reason
  const add = (id, reason) => {
    if (!id || id === payload.actorId) return;
    const prev = reasons.get(id);
    if (!prev || REASON_RANK.indexOf(reason) > REASON_RANK.indexOf(prev)) reasons.set(id, reason);
  };

  const watchers = await db.many(`SELECT user_id FROM watches WHERE repo_id = $1 AND level = 'all'`, [issue.repo_id]);
  for (const w of watchers) add(w.user_id, 'subscribed');
  const participants = await db.many(
    `SELECT DISTINCT author_id AS id FROM comments WHERE issue_id = $1 AND deleted_at IS NULL
     UNION SELECT reviewer_id FROM reviews WHERE issue_id = $1
     UNION SELECT user_id FROM issue_assignees WHERE issue_id = $1`, [issue.id]);
  for (const p of participants) add(p.id, 'comment');
  add(issue.author_id, 'author');
  if (payload.action === 'closed' || payload.action === 'reopened' || payload.action === 'merged') {
    for (const id of [...reasons.keys()]) if (reasons.get(id) !== 'subscribed') reasons.set(id, 'state_change');
  }
  for (const id of payload.targets || []) add(id, payload.action === 'review_requested' ? 'review_requested' : 'assign');
  const mentioned = extractMentions(payload.text);
  if (mentioned.length) {
    const rows = await db.many(`SELECT id FROM users WHERE lower(username) = ANY($1::text[]) AND deleted_at IS NULL`, [mentioned]);
    for (const r of rows) add(r.id, 'mention');
  }
  // Users who ignore the repository only hear about direct mentions and requests.
  const ignoring = new Set((await db.many(`SELECT user_id FROM watches WHERE repo_id = $1 AND level = 'ignore'`, [issue.repo_id])).map((r) => r.user_id));

  if (issue.is_pull) return; // pull requests were removed
  const subjectType = 'issue';
  const url = `/${issue.owner}/${issue.repo}/${issue.is_pull ? 'pull' : 'issues'}/${issue.number}`;
  for (const [userId, reason] of reasons) {
    if (ignoring.has(userId) && !['mention', 'review_requested', 'assign'].includes(reason)) continue;
    // Never notify anyone who cannot read the repository.
    const perm = await getRepoPermission(db, issue, userId);
    if (!atLeast(perm, 'read')) continue;
    const existing = await db.one(
      `SELECT id, reason, is_unread FROM notifications WHERE user_id = $1 AND subject_type = $2 AND subject_id = $3 AND NOT is_done ORDER BY id DESC LIMIT 1`,
      [userId, subjectType, issue.id]);
    if (existing) {
      // While unread, keep the most important reason (e.g. a mention beats a later comment).
      const keep = existing.is_unread && REASON_RANK.indexOf(existing.reason) > REASON_RANK.indexOf(reason);
      await db.query(
        `UPDATE notifications SET reason = $2, title = $3, url = $4, is_unread = true, updated_at = now() WHERE id = $1`,
        [existing.id, keep ? existing.reason : reason, issue.title, url]);
    } else {
      await db.query(
        `INSERT INTO notifications (user_id, repo_id, subject_type, subject_id, reason, title, url)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [userId, issue.repo_id, subjectType, issue.id, reason, issue.title, url]);
    }
  }
}

// Release published: tell everyone watching the repository (who can still read it).
export async function notifyRelease(db, { releaseId, actorId }) {
  const rel = await db.one(
    `SELECT rl.id, rl.tag_name, rl.name, r.id AS repo_id, r.name AS repo, r.visibility, r.namespace_id, n.name AS owner
       FROM releases rl JOIN repositories r ON r.id = rl.repo_id JOIN namespaces n ON n.id = r.namespace_id WHERE rl.id = $1`, [releaseId]);
  if (!rel) return;
  const watchers = await db.many(`SELECT user_id FROM watches WHERE repo_id = $1 AND level = 'all' AND user_id <> $2::bigint`, [rel.repo_id, actorId ?? null]);
  const repo = { id: rel.repo_id, visibility: rel.visibility, namespace_id: rel.namespace_id };
  for (const w of watchers) {
    if (!atLeast(await getRepoPermission(db, repo, w.user_id), 'read')) continue;
    await db.query(
      `INSERT INTO notifications (user_id, repo_id, subject_type, subject_id, reason, title, url)
       VALUES ($1, $2, 'release', $3, 'subscribed', $4, $5)`,
      [w.user_id, rel.repo_id, rel.id, `Release ${rel.name || rel.tag_name}`, `/${rel.owner}/${rel.repo}/releases/tag/${encodeURIComponent(rel.tag_name)}`]);
  }
}
