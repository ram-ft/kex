import { notFound } from '../lib/errors.js';

export const DEFAULT_LABELS = [
  ['bug', 'd73a4a', 'Something isn\'t working'],
  ['documentation', '0075ca', 'Improvements or additions to documentation'],
  ['duplicate', 'cfd3d7', 'This issue or pull request already exists'],
  ['enhancement', 'a2eeef', 'New feature or request'],
  ['good first issue', '7057ff', 'Good for newcomers'],
  ['help wanted', '008672', 'Extra attention is needed'],
  ['question', 'd876e3', 'Further information is requested'],
  ['wontfix', 'ffffff', 'This will not be worked on'],
];

export async function seedLabels(db, repoId) {
  for (const [name, color, description] of DEFAULT_LABELS) {
    await db.query(`INSERT INTO labels (repo_id, name, color, description) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
      [repoId, name, color, description]);
  }
}

// Allocates the next number (shared by issues and pull requests) and inserts
// the issue. Must run inside a transaction.
export async function insertIssue(tx, { repoId, authorId, title, body, isPull }) {
  const { number } = await tx.one(
    `UPDATE repositories SET next_issue_number = next_issue_number + 1,
            ${isPull ? 'open_pulls_count = open_pulls_count + 1' : 'open_issues_count = open_issues_count + 1'}, updated_at = now()
      WHERE id = $1 RETURNING next_issue_number - 1 AS number`, [repoId]);
  return tx.one(
    `INSERT INTO issues (repo_id, number, is_pull, author_id, title, body) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
    [repoId, number, isPull, authorId, title, body]);
}

export async function addEvent(db, issueId, actorId, kind, data = {}) {
  await db.query(`INSERT INTO issue_events (issue_id, actor_id, kind, data) VALUES ($1, $2, $3, $4)`, [issueId, actorId, kind, data]);
}

// Open/close bookkeeping including the repository's open counters.
export async function setIssueState(tx, issue, state, reason, actorId) {
  if (issue.state === state) return false;
  await tx.query(
    `UPDATE issues SET state = $2, state_reason = $3, closed_at = CASE WHEN $2 = 'closed' THEN now() END,
            closed_by_id = CASE WHEN $2 = 'closed' THEN $4::bigint END, updated_at = now() WHERE id = $1`,
    [issue.id, state, reason, actorId]);
  const col = issue.is_pull ? 'open_pulls_count' : 'open_issues_count';
  await tx.query(`UPDATE repositories SET ${col} = greatest(${col} + $2, 0) WHERE id = $1`, [issue.repo_id, state === 'open' ? 1 : -1]);
  await addEvent(tx, issue.id, actorId, state === 'open' ? 'reopened' : reason === 'merged' ? 'merged' : 'closed', reason ? { reason } : {});
  return true;
}

export async function findIssue(db, repoId, number) {
  const n = Number(number);
  if (!Number.isSafeInteger(n) || n < 1) throw notFound('Issue not found');
  const issue = await db.one(`SELECT * FROM issues WHERE repo_id = $1 AND number = $2 AND NOT is_pull`, [repoId, n]);
  if (!issue) throw notFound('Issue not found');
  return issue;
}

// Labels, assignees, milestone and author for a set of issues.
export async function decorate(db, issues) {
  if (!issues.length) return [];
  const ids = issues.map((i) => i.id);
  const [labels, assignees, users, milestones] = await Promise.all([
    db.many(`SELECT il.issue_id, l.id, l.name, l.color, l.description FROM issue_labels il JOIN labels l ON l.id = il.label_id
              WHERE il.issue_id = ANY($1::bigint[]) ORDER BY lower(l.name)`, [ids]),
    db.many(`SELECT ia.issue_id, u.username FROM issue_assignees ia JOIN users u ON u.id = ia.user_id
              WHERE ia.issue_id = ANY($1::bigint[]) ORDER BY lower(u.username)`, [ids]),
    db.many(`SELECT id, username FROM users WHERE id = ANY($1::bigint[])`, [[...new Set(issues.flatMap((i) => [i.author_id, i.closed_by_id]).filter(Boolean))]]),
    db.many(`SELECT id, title, state, due_on FROM milestones WHERE id = ANY($1::bigint[])`, [[...new Set(issues.map((i) => i.milestone_id).filter(Boolean))]]),
  ]);
  const userName = new Map(users.map((u) => [u.id, u.username]));
  const ms = new Map(milestones.map((m) => [m.id, m]));
  return issues.map((i) => ({
    id: i.id,
    number: i.number,
    is_pull: i.is_pull,
    title: i.title,
    body: i.body,
    state: i.state,
    state_reason: i.state_reason,
    author: userName.get(i.author_id) || null,
    closed_by: userName.get(i.closed_by_id) || null,
    comments_count: i.comments_count,
    is_locked: i.is_locked,
    labels: labels.filter((l) => l.issue_id === i.id).map(({ issue_id, ...l }) => l),
    assignees: assignees.filter((a) => a.issue_id === i.id).map((a) => a.username),
    milestone: i.milestone_id ? ms.get(i.milestone_id) || null : null,
    created_at: i.created_at,
    updated_at: i.updated_at,
    closed_at: i.closed_at,
  }));
}

// Comments + events (+ reviews for pull requests), oldest first.
export async function timeline(db, issueId) {
  const [comments, events, reviews, reviewComments] = await Promise.all([
    db.many(`SELECT c.id, c.body, c.created_at, c.updated_at, u.username AS author FROM comments c
               LEFT JOIN users u ON u.id = c.author_id WHERE c.issue_id = $1 AND c.deleted_at IS NULL ORDER BY c.created_at, c.id`, [issueId]),
    db.many(`SELECT e.id, e.kind, e.data, e.created_at, u.username AS actor FROM issue_events e
               LEFT JOIN users u ON u.id = e.actor_id WHERE e.issue_id = $1 ORDER BY e.created_at, e.id`, [issueId]),
    db.many(`SELECT r.id, r.state, r.body, r.commit_sha, r.submitted_at AS created_at, u.username AS author FROM reviews r
               LEFT JOIN users u ON u.id = r.reviewer_id WHERE r.issue_id = $1 AND r.state <> 'pending' ORDER BY r.submitted_at, r.id`, [issueId]),
    db.many(`SELECT rc.id, rc.review_id, rc.path, rc.line, rc.side, rc.commit_sha, rc.body, rc.in_reply_to, rc.is_resolved, rc.created_at, u.username AS author
               FROM review_comments rc LEFT JOIN users u ON u.id = rc.author_id WHERE rc.issue_id = $1 ORDER BY rc.created_at, rc.id`, [issueId]),
  ]);
  const items = [
    ...comments.map((c) => ({ type: 'comment', ...c })),
    ...events.map((e) => ({ type: 'event', ...e })),
    ...reviews.map((r) => ({ type: 'review', ...r, comments: reviewComments.filter((c) => c.review_id === r.id) })),
  ];
  items.sort((a, b) => new Date(a.created_at) - new Date(b.created_at) || (a.id - b.id));
  return { items, review_comments: reviewComments };
}
