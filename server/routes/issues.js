import { Validator, likeEscape } from '../lib/validate.js';
import { notFound, forbidden, unprocessable, badRequest } from '../lib/errors.js';
import { isUniqueViolation } from '../db/index.js';
import { atLeast } from '../auth/permissions.js';
import { loadRepo, getRepoPermission } from '../services/repos.js';
import { insertIssue, addEvent, setIssueState, findIssue, decorate, timeline } from '../services/issues.js';
import { enqueue } from '../workers/queue.js';

const SORTS = {
  newest: 'i.created_at DESC, i.id DESC',
  oldest: 'i.created_at ASC, i.id ASC',
  updated: 'i.updated_at DESC, i.id DESC',
  comments: 'i.comments_count DESC, i.id DESC',
};

export async function notifyLater(ctx, payload, worker) {
  await enqueue(ctx.db, 'notify.issue', { actorId: ctx.user?.id ?? null, ...payload });
  worker?.kick();
}

function validateBody(v, body, field = 'body') {
  const s = body ?? '';
  if (typeof s !== 'string') { v.add(field, 'Must be text.'); return ''; }
  if (s.length > 65536) v.add(field, 'Use at most 65,536 characters.');
  return s;
}

function validateTitle(v, title) {
  const s = typeof title === 'string' ? title.trim() : '';
  if (!s) v.add('title', 'A title is required.');
  else if (s.length > 256) v.add('title', 'Use at most 256 characters.');
  return s;
}

// List endpoint for issues. (Rows with is_pull = true are old pull requests: never listed.)
export async function listIssues(ctx, repo, isPull) {
  const q = ctx.query;
  const state = q.get('state') || 'open';
  if (!['open', 'closed', 'all'].includes(state)) throw badRequest('Invalid state');
  const where = ['i.repo_id = $1', 'NOT i.is_pull'];
  const params = [repo.id];
  void isPull;
  const add = (sql, value) => { params.push(value); where.push(sql.replace('?', `$${params.length}`)); };
  const search = (q.get('q') || '').trim().slice(0, 256);
  if (search) add(`(lower(i.title) LIKE ? ESCAPE '\\' OR lower(i.body) LIKE ? ESCAPE '\\')`.replace(/\?/g, `$${params.length + 1}`), `%${likeEscape(search.toLowerCase())}%`);
  const author = q.get('author');
  if (author) add(`i.author_id = (SELECT id FROM users WHERE lower(username) = lower(?))`, author);
  const assignee = q.get('assignee');
  if (assignee === 'none') where.push(`NOT EXISTS (SELECT 1 FROM issue_assignees ia WHERE ia.issue_id = i.id)`);
  else if (assignee) add(`EXISTS (SELECT 1 FROM issue_assignees ia JOIN users u ON u.id = ia.user_id WHERE ia.issue_id = i.id AND lower(u.username) = lower(?))`, assignee);
  for (const label of (q.get('labels') || '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 10)) {
    add(`EXISTS (SELECT 1 FROM issue_labels il JOIN labels l ON l.id = il.label_id WHERE il.issue_id = i.id AND lower(l.name) = lower(?))`, label);
  }
  const milestone = q.get('milestone');
  if (milestone === 'none') where.push('i.milestone_id IS NULL');
  else if (milestone) add('i.milestone_id = ?::bigint', Number(milestone) || 0);
  const base = where.join(' AND ');
  const counts = await ctx.db.one(
    `SELECT count(*) FILTER (WHERE i.state = 'open') AS open, count(*) FILTER (WHERE i.state = 'closed') AS closed FROM issues i WHERE ${base}`, params);
  const stateSql = state === 'all' ? '' : ` AND i.state = '${state === 'open' ? 'open' : 'closed'}'`;
  const page = Math.max(Number(q.get('page')) || 1, 1);
  const perPage = 25;
  const order = SORTS[q.get('sort')] || SORTS.newest;
  const rows = await ctx.db.many(
    `SELECT i.* FROM issues i WHERE ${base}${stateSql} ORDER BY ${order} LIMIT ${perPage + 1} OFFSET ${(page - 1) * perPage}`, params);
  const items = await decorate(ctx.db, rows.slice(0, perPage));
  return { items, counts, page, has_next: rows.length > perPage };
}

async function resolveAssignees(ctx, repo, usernames) {
  if (!Array.isArray(usernames)) return null;
  const names = [...new Set(usernames.map(String))].slice(0, 10);
  const users = names.length ? await ctx.db.many(`SELECT id, namespace_id, username FROM users WHERE lower(username) = ANY($1::text[]) AND deleted_at IS NULL`, [names.map((n) => n.toLowerCase())]) : [];
  if (users.length !== names.length) throw unprocessable('Validation failed', { assignees: 'One or more users were not found.' });
  for (const u of users) {
    if (!atLeast(await getRepoPermission(ctx.db, repo, u.id), 'triage')) {
      throw unprocessable('Validation failed', { assignees: `${u.username} can’t be assigned: they need triage access to this repository.` });
    }
  }
  return users;
}

async function resolveLabels(ctx, repo, names) {
  if (!Array.isArray(names)) return null;
  const list = [...new Set(names.map((n) => String(n).toLowerCase()))].slice(0, 30);
  const labels = list.length ? await ctx.db.many(`SELECT id, name FROM labels WHERE repo_id = $1 AND lower(name) = ANY($2::text[])`, [repo.id, list]) : [];
  if (labels.length !== list.length) throw unprocessable('Validation failed', { labels: 'One or more labels do not exist.' });
  return labels;
}

// Applies label/assignee/milestone changes and records timeline events.
export async function applyMetadata(ctx, tx, repo, issue, { labels, assignees, milestoneId }) {
  const actor = ctx.user.id;
  if (labels) {
    const current = await tx.many(`SELECT l.id, l.name FROM issue_labels il JOIN labels l ON l.id = il.label_id WHERE il.issue_id = $1`, [issue.id]);
    const want = new Set(labels.map((l) => l.id));
    for (const l of current.filter((c) => !want.has(c.id))) {
      await tx.query(`DELETE FROM issue_labels WHERE issue_id = $1 AND label_id = $2`, [issue.id, l.id]);
      await addEvent(tx, issue.id, actor, 'unlabeled', { label: l.name });
    }
    const have = new Set(current.map((c) => c.id));
    for (const l of labels.filter((x) => !have.has(x.id))) {
      await tx.query(`INSERT INTO issue_labels (issue_id, label_id) VALUES ($1, $2)`, [issue.id, l.id]);
      await addEvent(tx, issue.id, actor, 'labeled', { label: l.name });
    }
  }
  const added = [];
  if (assignees) {
    const current = await tx.many(`SELECT ia.user_id, u.username FROM issue_assignees ia JOIN users u ON u.id = ia.user_id WHERE ia.issue_id = $1`, [issue.id]);
    const want = new Set(assignees.map((u) => u.id));
    for (const a of current.filter((c) => !want.has(c.user_id))) {
      await tx.query(`DELETE FROM issue_assignees WHERE issue_id = $1 AND user_id = $2`, [issue.id, a.user_id]);
      await addEvent(tx, issue.id, actor, 'unassigned', { user: a.username });
    }
    const have = new Set(current.map((c) => c.user_id));
    for (const u of assignees.filter((x) => !have.has(x.id))) {
      await tx.query(`INSERT INTO issue_assignees (issue_id, user_id) VALUES ($1, $2)`, [issue.id, u.id]);
      await addEvent(tx, issue.id, actor, 'assigned', { user: u.username });
      added.push(u.id);
    }
  }
  if (milestoneId !== undefined && (milestoneId ?? null) !== (issue.milestone_id ?? null)) {
    let title = null;
    if (milestoneId !== null) {
      const m = await tx.one(`SELECT id, title FROM milestones WHERE id = $1 AND repo_id = $2`, [milestoneId, repo.id]);
      if (!m) throw unprocessable('Validation failed', { milestone: 'Milestone not found.' });
      title = m.title;
    }
    await tx.query(`UPDATE issues SET milestone_id = $2 WHERE id = $1`, [issue.id, milestoneId]);
    await addEvent(tx, issue.id, actor, milestoneId === null ? 'demilestoned' : 'milestoned', { milestone: title });
  }
  await tx.query(`UPDATE issues SET updated_at = now() WHERE id = $1`, [issue.id]);
  return { addedAssignees: added };
}

function parseMilestone(v, body) {
  if (!('milestone_id' in body)) return undefined;
  if (body.milestone_id === null) return null;
  const n = Number(body.milestone_id);
  if (!Number.isSafeInteger(n) || n < 1) { v.add('milestone', 'Invalid milestone.'); return undefined; }
  return n;
}

export async function issueDetail(ctx, repo, issue) {
  const [decorated] = await decorate(ctx.db, [issue]);
  const { items } = await timeline(ctx.db, issue.id);
  const participants = [...new Set([decorated.author, ...items.map((t) => t.author || t.actor)].filter(Boolean))];
  const isAuthor = ctx.user?.id === issue.author_id;
  return {
    ...decorated,
    timeline: items,
    participants,
    viewer: {
      can_comment: Boolean(ctx.user) && (!issue.is_locked || atLeast(repo.permission, 'triage')),
      can_edit: Boolean(ctx.user) && (isAuthor || atLeast(repo.permission, 'triage')),
      can_triage: atLeast(repo.permission, 'triage'),
      can_close: Boolean(ctx.user) && (isAuthor || atLeast(repo.permission, 'triage')),
      is_author: isAuthor,
    },
  };
}

export function register(router, { worker }) {
  router.get('/api/repos/:owner/:repo/issues', async (ctx) => {
    const repo = await loadRepo(ctx);
    return listIssues(ctx, repo, false);
  });

  router.post('/api/repos/:owner/:repo/issues', async (ctx) => {
    const me = ctx.requireUser();
    ctx.rateLimit('issue-create', 30, 600_000);
    const repo = await loadRepo(ctx);
    if (repo.is_archived) throw forbidden('This repository is archived.');
    if (!repo.has_issues) throw forbidden('Issues are disabled for this repository.');
    const body = await ctx.body();
    const v = new Validator();
    const title = validateTitle(v, body.title);
    const text = validateBody(v, body.body);
    const milestoneId = parseMilestone(v, body);
    v.assert();
    const triage = atLeast(repo.permission, 'triage');
    const labels = triage ? await resolveLabels(ctx, repo, body.labels) : null;
    const assignees = triage ? await resolveAssignees(ctx, repo, body.assignees) : null;
    const issue = await ctx.db.tx(async (tx) => {
      const created = await insertIssue(tx, { repoId: repo.id, authorId: me.id, title, body: text, isPull: false });
      if (triage) await applyMetadata(ctx, tx, repo, created, { labels, assignees, milestoneId: triage ? milestoneId : undefined });
      await tx.query(`INSERT INTO events (actor_id, repo_id, kind, payload, is_public) VALUES ($1, $2, 'open_issue', $3, $4)`,
        [me.id, repo.id, { number: created.number, title }, repo.visibility === 'public']);
      return created;
    });
    await notifyLater(ctx, { issueId: issue.id, action: 'opened', text, targets: (assignees || []).map((a) => a.id) }, worker);
    ctx.status = 201;
    return (await decorate(ctx.db, [await findIssue(ctx.db, repo.id, issue.number)]))[0];
  });

  router.get('/api/repos/:owner/:repo/issues/:number', async (ctx) => {
    const repo = await loadRepo(ctx);
    const issue = await findIssue(ctx.db, repo.id, ctx.params.number);
    return issueDetail(ctx, repo, issue);
  });

  // Edit title/body (author or triage), state (author or triage/write), metadata (triage).
  router.patch('/api/repos/:owner/:repo/issues/:number', async (ctx) => {
    const me = ctx.requireUser();
    const repo = await loadRepo(ctx);
    if (repo.is_archived) throw forbidden('This repository is archived.');
    const issue = await findIssue(ctx.db, repo.id, ctx.params.number);
    const body = await ctx.body();
    const isAuthor = issue.author_id === me.id;
    const triage = atLeast(repo.permission, 'triage');
    const v = new Validator();
    const title = 'title' in body ? validateTitle(v, body.title) : undefined;
    const text = 'body' in body ? validateBody(v, body.body) : undefined;
    let state;
    if ('state' in body) state = v.oneOf('state', body.state, ['open', 'closed']);
    const reason = body.state_reason === 'not_planned' ? 'not_planned' : 'completed';
    const milestoneId = parseMilestone(v, body);
    v.assert();

    if ((title !== undefined || text !== undefined) && !isAuthor && !triage) throw forbidden('Only the author or maintainers can edit this.');
    if (state !== undefined && !isAuthor && !atLeast(repo.permission, 'triage')) throw forbidden('You can’t change the state of this.');
    if (('labels' in body || 'assignees' in body || milestoneId !== undefined) && !triage) throw forbidden('You need triage access to change labels, assignees or milestones.');
    const labels = 'labels' in body ? await resolveLabels(ctx, repo, body.labels) : null;
    const assignees = 'assignees' in body ? await resolveAssignees(ctx, repo, body.assignees) : null;

    let changedState = false;
    let added = [];
    await ctx.db.tx(async (tx) => {
      if (title !== undefined && title !== issue.title) {
        await tx.query(`UPDATE issues SET title = $2, updated_at = now() WHERE id = $1`, [issue.id, title]);
        await addEvent(tx, issue.id, me.id, 'renamed', { from: issue.title, to: title });
      }
      if (text !== undefined) await tx.query(`UPDATE issues SET body = $2, updated_at = now() WHERE id = $1`, [issue.id, text]);
      if (labels || assignees || milestoneId !== undefined) {
        ({ addedAssignees: added } = await applyMetadata(ctx, tx, repo, issue, { labels, assignees, milestoneId }));
      }
      if (state) changedState = await setIssueState(tx, issue, state, state === 'closed' ? reason : 'reopened', me.id);
    });
    if (changedState) await notifyLater(ctx, { issueId: issue.id, action: state === 'closed' ? 'closed' : 'reopened' }, worker);
    if (added.length) await notifyLater(ctx, { issueId: issue.id, action: 'assigned', targets: added }, worker);
    return issueDetail(ctx, repo, await findIssue(ctx.db, repo.id, issue.number));
  });

  router.post('/api/repos/:owner/:repo/issues/:number/comments', async (ctx) => {
    const me = ctx.requireUser();
    ctx.rateLimit('comment', 60, 600_000);
    const repo = await loadRepo(ctx);
    if (repo.is_archived) throw forbidden('This repository is archived.');
    const issue = await findIssue(ctx.db, repo.id, ctx.params.number);
    if (issue.is_locked && !atLeast(repo.permission, 'triage')) throw forbidden('This conversation is locked.');
    const body = await ctx.body();
    const v = new Validator();
    const text = validateBody(v, body.body);
    if (!text.trim()) v.add('body', 'Comment cannot be empty.');
    v.assert();
    const comment = await ctx.db.tx(async (tx) => {
      const c = await tx.one(`INSERT INTO comments (issue_id, author_id, body) VALUES ($1, $2, $3) RETURNING id, body, created_at, updated_at`, [issue.id, me.id, text]);
      await tx.query(`UPDATE issues SET comments_count = comments_count + 1, updated_at = now() WHERE id = $1`, [issue.id]);
      return c;
    });
    await notifyLater(ctx, { issueId: issue.id, action: 'commented', text }, worker);
    ctx.status = 201;
    return { ...comment, author: me.username };
  });

  router.patch('/api/repos/:owner/:repo/issues/comments/:id', async (ctx) => {
    const me = ctx.requireUser();
    const repo = await loadRepo(ctx);
    const c = await ctx.db.one(
      `SELECT c.* FROM comments c JOIN issues i ON i.id = c.issue_id WHERE c.id = $1 AND i.repo_id = $2 AND c.deleted_at IS NULL`,
      [Number(ctx.params.id) || 0, repo.id]);
    if (!c) throw notFound('Comment not found');
    if (c.author_id !== me.id && !atLeast(repo.permission, 'maintain')) throw forbidden('You can only edit your own comments.');
    const body = await ctx.body();
    const v = new Validator();
    const text = validateBody(v, body.body);
    if (!text.trim()) v.add('body', 'Comment cannot be empty.');
    v.assert();
    return ctx.db.one(`UPDATE comments SET body = $2, updated_at = now() WHERE id = $1 RETURNING id, body, created_at, updated_at`, [c.id, text]);
  });

  router.delete('/api/repos/:owner/:repo/issues/comments/:id', async (ctx) => {
    const me = ctx.requireUser();
    const repo = await loadRepo(ctx);
    const c = await ctx.db.one(
      `SELECT c.* FROM comments c JOIN issues i ON i.id = c.issue_id WHERE c.id = $1 AND i.repo_id = $2 AND c.deleted_at IS NULL`,
      [Number(ctx.params.id) || 0, repo.id]);
    if (!c) throw notFound('Comment not found');
    if (c.author_id !== me.id && !atLeast(repo.permission, 'maintain')) throw forbidden('You can only delete your own comments.');
    await ctx.db.tx(async (tx) => {
      await tx.query(`UPDATE comments SET deleted_at = now() WHERE id = $1`, [c.id]);
      await tx.query(`UPDATE issues SET comments_count = greatest(comments_count - 1, 0) WHERE id = $1`, [c.issue_id]);
    });
    return { ok: true };
  });

  // People who can be assigned (triage access or more).
  router.get('/api/repos/:owner/:repo/assignees', async (ctx) => {
    const repo = await loadRepo(ctx);
    const rows = await ctx.db.many(
      `SELECT u.username, u.display_name FROM users u WHERE u.namespace_id = $1 AND u.deleted_at IS NULL
       UNION
       SELECT u.username, u.display_name FROM repository_collaborators rc JOIN users u ON u.id = rc.user_id
        WHERE rc.repo_id = $2 AND rc.permission IN ('triage', 'write', 'maintain', 'admin')
       ORDER BY 1`, [repo.namespace_id, repo.id]);
    return rows;
  });

  // ── Labels ──
  router.get('/api/repos/:owner/:repo/labels', async (ctx) => {
    const repo = await loadRepo(ctx);
    return ctx.db.many(
      `SELECT l.id, l.name, l.color, l.description,
              (SELECT count(*) FROM issue_labels il JOIN issues i ON i.id = il.issue_id WHERE il.label_id = l.id AND i.state = 'open') AS open_count
         FROM labels l WHERE l.repo_id = $1 ORDER BY lower(l.name)`, [repo.id]);
  });

  const labelInput = (body, partial) => {
    const v = new Validator();
    const out = {};
    if (!partial || 'name' in body) {
      out.name = typeof body.name === 'string' ? body.name.trim() : '';
      if (!out.name || out.name.length > 50) v.add('name', 'Use 1–50 characters.');
    }
    if (!partial || 'color' in body) {
      out.color = typeof body.color === 'string' ? body.color.replace(/^#/, '').toLowerCase() : '';
      if (!/^[0-9a-f]{6}$/.test(out.color)) v.add('color', 'Use a 6-digit hex colour like #d73a4a.');
    }
    if ('description' in body) out.description = v.text('description', body.description, 100);
    v.assert();
    return out;
  };

  router.post('/api/repos/:owner/:repo/labels', async (ctx) => {
    ctx.requireUser();
    const repo = await loadRepo(ctx, 'write');
    const l = labelInput(await ctx.body(), false);
    try {
      ctx.status = 201;
      return await ctx.db.one(`INSERT INTO labels (repo_id, name, color, description) VALUES ($1, $2, $3, $4) RETURNING id, name, color, description`,
        [repo.id, l.name, l.color, l.description || '']);
    } catch (err) {
      if (isUniqueViolation(err)) throw unprocessable('Validation failed', { name: 'A label with this name already exists.' });
      throw err;
    }
  });

  router.patch('/api/repos/:owner/:repo/labels/:id', async (ctx) => {
    ctx.requireUser();
    const repo = await loadRepo(ctx, 'write');
    const l = labelInput(await ctx.body(), true);
    const keys = Object.keys(l);
    if (!keys.length) throw badRequest('Nothing to update');
    try {
      const row = await ctx.db.one(
        `UPDATE labels SET ${keys.map((k, i) => `${k} = $${i + 3}`).join(', ')} WHERE id = $1 AND repo_id = $2 RETURNING id, name, color, description`,
        [Number(ctx.params.id) || 0, repo.id, ...keys.map((k) => l[k])]);
      if (!row) throw notFound('Label not found');
      return row;
    } catch (err) {
      if (isUniqueViolation(err)) throw unprocessable('Validation failed', { name: 'A label with this name already exists.' });
      throw err;
    }
  });

  router.delete('/api/repos/:owner/:repo/labels/:id', async (ctx) => {
    ctx.requireUser();
    const repo = await loadRepo(ctx, 'write');
    const r = await ctx.db.query(`DELETE FROM labels WHERE id = $1 AND repo_id = $2`, [Number(ctx.params.id) || 0, repo.id]);
    if (!r.rowCount) throw notFound('Label not found');
    return { ok: true };
  });

  // ── Milestones ──
  router.get('/api/repos/:owner/:repo/milestones', async (ctx) => {
    const repo = await loadRepo(ctx);
    const state = ctx.query.get('state') === 'closed' ? 'closed' : ctx.query.get('state') === 'all' ? 'all' : 'open';
    return ctx.db.many(
      `SELECT m.id, m.title, m.description, m.due_on, m.state, m.created_at, m.closed_at,
              count(i.id) FILTER (WHERE i.state = 'open') AS open_issues,
              count(i.id) FILTER (WHERE i.state = 'closed') AS closed_issues
         FROM milestones m LEFT JOIN issues i ON i.milestone_id = m.id
        WHERE m.repo_id = $1 AND ($2 = 'all' OR m.state = $2)
        GROUP BY m.id ORDER BY m.due_on NULLS LAST, m.id`, [repo.id, state]);
  });

  const milestoneInput = (body, partial) => {
    const v = new Validator();
    const out = {};
    if (!partial || 'title' in body) {
      out.title = typeof body.title === 'string' ? body.title.trim() : '';
      if (!out.title || out.title.length > 120) v.add('title', 'Use 1–120 characters.');
    }
    if ('description' in body) out.description = v.text('description', body.description, 2000);
    if ('due_on' in body) {
      out.due_on = body.due_on || null;
      if (out.due_on && !/^\d{4}-\d{2}-\d{2}$/.test(out.due_on)) v.add('due_on', 'Use a date like 2026-12-31.');
    }
    if ('state' in body) out.state = v.oneOf('state', body.state, ['open', 'closed']);
    v.assert();
    return out;
  };

  router.post('/api/repos/:owner/:repo/milestones', async (ctx) => {
    ctx.requireUser();
    const repo = await loadRepo(ctx, 'write');
    const m = milestoneInput(await ctx.body(), false);
    try {
      ctx.status = 201;
      return await ctx.db.one(
        `INSERT INTO milestones (repo_id, title, description, due_on) VALUES ($1, $2, $3, $4) RETURNING *`,
        [repo.id, m.title, m.description || '', m.due_on || null]);
    } catch (err) {
      if (isUniqueViolation(err)) throw unprocessable('Validation failed', { title: 'A milestone with this title already exists.' });
      throw err;
    }
  });

  router.patch('/api/repos/:owner/:repo/milestones/:id', async (ctx) => {
    ctx.requireUser();
    const repo = await loadRepo(ctx, 'write');
    const m = milestoneInput(await ctx.body(), true);
    const keys = Object.keys(m);
    if (!keys.length) throw badRequest('Nothing to update');
    const sets = keys.map((k, i) => `${k} = $${i + 3}`);
    if ('state' in m) sets.push(`closed_at = CASE WHEN $${keys.indexOf('state') + 3} = 'closed' THEN now() END`);
    try {
      const row = await ctx.db.one(`UPDATE milestones SET ${sets.join(', ')} WHERE id = $1 AND repo_id = $2 RETURNING *`,
        [Number(ctx.params.id) || 0, repo.id, ...keys.map((k) => m[k])]);
      if (!row) throw notFound('Milestone not found');
      return row;
    } catch (err) {
      if (isUniqueViolation(err)) throw unprocessable('Validation failed', { title: 'A milestone with this title already exists.' });
      throw err;
    }
  });

  router.delete('/api/repos/:owner/:repo/milestones/:id', async (ctx) => {
    ctx.requireUser();
    const repo = await loadRepo(ctx, 'write');
    const r = await ctx.db.query(`DELETE FROM milestones WHERE id = $1 AND repo_id = $2`, [Number(ctx.params.id) || 0, repo.id]);
    if (!r.rowCount) throw notFound('Milestone not found');
    return { ok: true };
  });
}
