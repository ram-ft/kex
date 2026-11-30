import { Validator } from '../lib/validate.js';
import { notFound, unprocessable, badRequest } from '../lib/errors.js';
import { atLeast } from '../auth/permissions.js';
import { loadRepo, assertWritable } from '../services/repos.js';
import { decorate } from '../services/issues.js';

// Repository project boards: columns of cards; a card is a note or an issue.

async function projectContext(ctx, need = 'read') {
  const repo = await loadRepo(ctx, need);
  if (!repo.has_projects) throw notFound('Projects are disabled for this repository');
  if (need !== 'read') assertWritable(repo);
  return repo;
}

async function findProject(ctx, repo) {
  const p = await ctx.db.one(`SELECT * FROM projects WHERE repo_id = $1 AND number = $2`, [repo.id, Number(ctx.params.number) || 0]);
  if (!p) throw notFound('Project not found');
  return p;
}

// Ensures a column / card belongs to this project before it is touched.
async function columnIn(ctx, project, id) {
  const col = await ctx.db.one(`SELECT * FROM project_columns WHERE id = $1 AND project_id = $2`, [Number(id) || 0, project.id]);
  if (!col) throw notFound('Column not found');
  return col;
}

async function cardIn(ctx, project, id) {
  const card = await ctx.db.one(
    `SELECT c.* FROM project_cards c JOIN project_columns pc ON pc.id = c.column_id WHERE c.id = $1 AND pc.project_id = $2`,
    [Number(id) || 0, project.id]);
  if (!card) throw notFound('Card not found');
  return card;
}

async function nextPosition(db, table, where, id) {
  const row = await db.one(`SELECT coalesce(max(position), 0) + 1024 AS p FROM ${table} WHERE ${where} = $1`, [id]);
  return row.p;
}

export function register(router) {
  router.get('/api/repos/:owner/:repo/projects', async (ctx) => {
    const repo = await projectContext(ctx);
    const state = ctx.query.get('state') === 'closed' ? 'closed' : 'open';
    return ctx.db.many(
      `SELECT p.number, p.name, p.description, p.state, p.updated_at, u.username AS creator,
              (SELECT count(*) FROM project_cards c JOIN project_columns pc ON pc.id = c.column_id WHERE pc.project_id = p.id) AS cards
         FROM projects p LEFT JOIN users u ON u.id = p.creator_id WHERE p.repo_id = $1 AND p.state = $2 ORDER BY p.updated_at DESC`,
      [repo.id, state]);
  });

  router.post('/api/repos/:owner/:repo/projects', async (ctx) => {
    const me = ctx.requireUser();
    const repo = await projectContext(ctx, 'write');
    const body = await ctx.body();
    const v = new Validator();
    const name = v.text('name', body.name, 140);
    if (!name) v.add('name', 'A project name is required.');
    const description = v.text('description', body.description, 2000);
    v.assert();
    const project = await ctx.db.tx(async (tx) => {
      const { n } = await tx.one(`SELECT coalesce(max(number), 0) + 1 AS n FROM projects WHERE repo_id = $1`, [repo.id]);
      const p = await tx.one(`INSERT INTO projects (repo_id, number, name, description, creator_id) VALUES ($1, $2, $3, $4, $5) RETURNING id, number`,
        [repo.id, n, name, description, me.id]);
      const columns = body.template === 'none' ? [] : ['To do', 'In progress', 'Done'];
      for (let i = 0; i < columns.length; i++) {
        await tx.query(`INSERT INTO project_columns (project_id, name, position) VALUES ($1, $2, $3)`, [p.id, columns[i], (i + 1) * 1024]);
      }
      return p;
    });
    ctx.status = 201;
    return { number: project.number };
  });

  router.get('/api/repos/:owner/:repo/projects/:number', async (ctx) => {
    const repo = await projectContext(ctx);
    const p = await findProject(ctx, repo);
    const columns = await ctx.db.many(`SELECT id, name, position FROM project_columns WHERE project_id = $1 ORDER BY position, id`, [p.id]);
    const cards = await ctx.db.many(
      `SELECT c.id, c.column_id, c.position, c.note, c.issue_id, c.created_at, u.username AS creator
         FROM project_cards c JOIN project_columns pc ON pc.id = c.column_id LEFT JOIN users u ON u.id = c.creator_id
        WHERE pc.project_id = $1 ORDER BY c.position, c.id`, [p.id]);
    // Cards that pointed at (removed) pull requests are left out.
    const issueRows = await ctx.db.many(`SELECT * FROM issues WHERE id = ANY($1::bigint[]) AND NOT is_pull`, [cards.map((c) => c.issue_id).filter(Boolean)]);
    const issues = new Map((await decorate(ctx.db, issueRows)).map((i) => [i.id, i]));
    return {
      number: p.number, name: p.name, description: p.description, state: p.state, created_at: p.created_at, updated_at: p.updated_at,
      can_edit: atLeast(repo.permission, 'write') && !repo.is_archived,
      columns: columns.map((col) => ({
        ...col,
        cards: cards.filter((c) => c.column_id === col.id && (!c.issue_id || issues.has(c.issue_id))).map((c) => {
          const issue = c.issue_id ? issues.get(c.issue_id) : null;
          return {
            id: c.id, note: c.note, creator: c.creator, created_at: c.created_at,
            issue: issue && { number: issue.number, title: issue.title, state: issue.state, state_reason: issue.state_reason, is_pull: false, labels: issue.labels, assignees: issue.assignees, author: issue.author },
          };
        }),
      })),
    };
  });

  router.patch('/api/repos/:owner/:repo/projects/:number', async (ctx) => {
    const repo = await projectContext(ctx, 'write');
    const p = await findProject(ctx, repo);
    const body = await ctx.body();
    const v = new Validator();
    const name = 'name' in body ? v.text('name', body.name, 140) : p.name;
    if (!name) v.add('name', 'A project name is required.');
    const description = 'description' in body ? v.text('description', body.description, 2000) : p.description;
    const state = 'state' in body ? v.oneOf('state', body.state, ['open', 'closed']) : p.state;
    v.assert();
    await ctx.db.query(`UPDATE projects SET name = $2, description = $3, state = $4, updated_at = now() WHERE id = $1`, [p.id, name, description, state]);
    return { ok: true };
  });

  router.delete('/api/repos/:owner/:repo/projects/:number', async (ctx) => {
    const repo = await projectContext(ctx, 'write');
    const p = await findProject(ctx, repo);
    await ctx.db.query(`DELETE FROM projects WHERE id = $1`, [p.id]);
    return { ok: true };
  });

  router.post('/api/repos/:owner/:repo/projects/:number/columns', async (ctx) => {
    const repo = await projectContext(ctx, 'write');
    const p = await findProject(ctx, repo);
    const body = await ctx.body();
    const v = new Validator();
    const name = v.text('name', body.name, 140);
    if (!name) v.add('name', 'A column name is required.');
    v.assert();
    const count = await ctx.db.one(`SELECT count(*) AS c FROM project_columns WHERE project_id = $1`, [p.id]);
    if (count.c >= 20) throw unprocessable('A project can have at most 20 columns.');
    const col = await ctx.db.one(`INSERT INTO project_columns (project_id, name, position) VALUES ($1, $2, $3) RETURNING id, name, position`,
      [p.id, name, await nextPosition(ctx.db, 'project_columns', 'project_id', p.id)]);
    await ctx.db.query(`UPDATE projects SET updated_at = now() WHERE id = $1`, [p.id]);
    ctx.status = 201;
    return col;
  });

  router.patch('/api/repos/:owner/:repo/projects/:number/columns/:id', async (ctx) => {
    const repo = await projectContext(ctx, 'write');
    const p = await findProject(ctx, repo);
    const col = await columnIn(ctx, p, ctx.params.id);
    const body = await ctx.body();
    const v = new Validator();
    const name = 'name' in body ? v.text('name', body.name, 140) : col.name;
    if (!name) v.add('name', 'A column name is required.');
    v.assert();
    const position = Number.isFinite(body.position) ? body.position : col.position;
    await ctx.db.query(`UPDATE project_columns SET name = $2, position = $3 WHERE id = $1`, [col.id, name, position]);
    return { ok: true };
  });

  router.delete('/api/repos/:owner/:repo/projects/:number/columns/:id', async (ctx) => {
    const repo = await projectContext(ctx, 'write');
    const p = await findProject(ctx, repo);
    const col = await columnIn(ctx, p, ctx.params.id);
    await ctx.db.query(`DELETE FROM project_columns WHERE id = $1`, [col.id]);
    return { ok: true };
  });

  // Add a card: { column_id, note } or { column_id, issue_number }.
  router.post('/api/repos/:owner/:repo/projects/:number/cards', async (ctx) => {
    const me = ctx.requireUser();
    const repo = await projectContext(ctx, 'write');
    const p = await findProject(ctx, repo);
    const body = await ctx.body();
    const col = await columnIn(ctx, p, body.column_id);
    let issueId = null;
    let note = '';
    if (body.issue_number !== undefined && body.issue_number !== null && body.issue_number !== '') {
      const issue = await ctx.db.one(`SELECT id FROM issues WHERE repo_id = $1 AND number = $2 AND NOT is_pull`, [repo.id, Number(body.issue_number) || 0]);
      if (!issue) throw unprocessable('Validation failed', { issue_number: `No issue #${body.issue_number} in this repository.` });
      const dup = await ctx.db.one(
        `SELECT 1 FROM project_cards c JOIN project_columns pc ON pc.id = c.column_id WHERE pc.project_id = $1 AND c.issue_id = $2`, [p.id, issue.id]);
      if (dup) throw unprocessable('Validation failed', { issue_number: 'That item is already on this board.' });
      issueId = issue.id;
    } else {
      note = typeof body.note === 'string' ? body.note.trim() : '';
      if (!note || note.length > 4000) throw unprocessable('Validation failed', { note: 'Write a note of up to 4,000 characters.' });
    }
    const card = await ctx.db.one(
      `INSERT INTO project_cards (column_id, position, note, issue_id, creator_id) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [col.id, await nextPosition(ctx.db, 'project_cards', 'column_id', col.id), note, issueId, me.id]);
    await ctx.db.query(`UPDATE projects SET updated_at = now() WHERE id = $1`, [p.id]);
    ctx.status = 201;
    return { id: card.id };
  });

  // Move (column_id, position) or edit a note.
  router.patch('/api/repos/:owner/:repo/projects/:number/cards/:id', async (ctx) => {
    const repo = await projectContext(ctx, 'write');
    const p = await findProject(ctx, repo);
    const card = await cardIn(ctx, p, ctx.params.id);
    const body = await ctx.body();
    let columnId = card.column_id;
    if (body.column_id !== undefined) columnId = (await columnIn(ctx, p, body.column_id)).id;
    let position = card.position;
    if (body.position !== undefined) {
      if (!Number.isFinite(body.position)) throw badRequest('Invalid position');
      position = body.position;
    } else if (columnId !== card.column_id) {
      position = await nextPosition(ctx.db, 'project_cards', 'column_id', columnId);
    }
    let note = card.note;
    if (typeof body.note === 'string') {
      if (card.issue_id) throw unprocessable('Issue cards have no note to edit.');
      note = body.note.trim();
      if (!note || note.length > 4000) throw unprocessable('Validation failed', { note: 'Write a note of up to 4,000 characters.' });
    }
    await ctx.db.query(`UPDATE project_cards SET column_id = $2, position = $3, note = $4, updated_at = now() WHERE id = $1`, [card.id, columnId, position, note]);
    await ctx.db.query(`UPDATE projects SET updated_at = now() WHERE id = $1`, [p.id]);
    return { ok: true };
  });

  router.delete('/api/repos/:owner/:repo/projects/:number/cards/:id', async (ctx) => {
    const repo = await projectContext(ctx, 'write');
    const p = await findProject(ctx, repo);
    const card = await cardIn(ctx, p, ctx.params.id);
    await ctx.db.query(`DELETE FROM project_cards WHERE id = $1`, [card.id]);
    return { ok: true };
  });

}
