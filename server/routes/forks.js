import { Validator } from '../lib/validate.js';
import { notFound, unprocessable } from '../lib/errors.js';
import { atLeast } from '../auth/permissions.js';
import { loadRepo, getRepoPermission, refreshRepository, isValidRepoName, findRepo } from '../services/repos.js';
import { seedLabels } from '../services/issues.js';
import { listRules, RULE_COLUMNS } from '../services/protection.js';
import { cloneBare } from '../git/git.js';
import { repoDir, hooksDir, removeRepoDir } from '../git/storage.js';
import { isUniqueViolation } from '../db/index.js';
import { audit } from '../lib/audit.js';

// Forks and branch protection. (Pull requests were removed from KEX; protection rules
// now cover force pushes and branch deletion.)
export function register(router) {
  // ── Forks ──
  router.post('/api/repos/:owner/:repo/forks', async (ctx) => {
    const me = ctx.requireUser();
    ctx.rateLimit('fork', 20, 3600_000);
    const parent = await loadRepo(ctx);
    if (parent.namespace_id === me.namespace_id) throw unprocessable('You can’t fork your own repository.');
    const body = await ctx.body();
    const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim() : parent.name;
    if (!isValidRepoName(name)) throw unprocessable('Validation failed', { name: 'Invalid repository name.' });
    const existing = await findRepo(ctx.db, me.username, name);
    if (existing) {
      if (existing.fork_parent_id === parent.id) return { owner: me.username, name: existing.name, existed: true };
      throw unprocessable('Validation failed', { name: `You already have a repository named ${name}.` });
    }
    let fork;
    try {
      fork = await ctx.db.one(
        `INSERT INTO repositories (namespace_id, name, description, website, visibility, default_branch, fork_parent_id, is_empty)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        [me.namespace_id, name, parent.description, parent.website, parent.visibility, parent.default_branch, parent.id, parent.is_empty]);
    } catch (err) {
      if (isUniqueViolation(err)) throw unprocessable('Validation failed', { name: `You already have a repository named ${name}.` });
      throw err;
    }
    try {
      await cloneBare(parent.gitDir, repoDir(ctx.config.dataDir, fork.id), hooksDir(ctx.config.dataDir));
    } catch (err) {
      await ctx.db.query(`DELETE FROM repositories WHERE id = $1`, [fork.id]);
      await removeRepoDir(ctx.config.dataDir, fork.id);
      throw err;
    }
    await seedLabels(ctx.db, fork.id);
    await refreshRepository(ctx.db, ctx.config.dataDir, { repoId: fork.id, actorId: null });
    await ctx.db.query(`UPDATE repositories SET forks_count = forks_count + 1 WHERE id = $1`, [parent.id]);
    await ctx.db.query(`INSERT INTO events (actor_id, repo_id, kind, payload, is_public) VALUES ($1, $2, 'fork', $3, $4)`,
      [me.id, parent.id, { fork: `${me.username}/${name}` }, parent.visibility === 'public']);
    await audit(ctx.db, ctx, 'repo.fork', { targetType: 'repository', targetId: fork.id, meta: { parent: `${parent.owner}/${parent.name}` } });
    ctx.status = 201;
    return { owner: me.username, name };
  });

  router.get('/api/repos/:owner/:repo/forks', async (ctx) => {
    const repo = await loadRepo(ctx);
    const rows = await ctx.db.many(
      `SELECT r.id, r.name, r.visibility, n.name AS owner, r.namespace_id, r.updated_at FROM repositories r
         JOIN namespaces n ON n.id = r.namespace_id WHERE r.fork_parent_id = $1 ORDER BY r.created_at`, [repo.id]);
    const out = [];
    for (const r of rows) {
      if (atLeast(await getRepoPermission(ctx.db, r, ctx.repoViewer), 'read')) out.push({ owner: r.owner, name: r.name, updated_at: r.updated_at });
    }
    return out;
  });

  // ── Branch protection (admin) ──
  router.get('/api/repos/:owner/:repo/branch-protections', async (ctx) => {
    const repo = await loadRepo(ctx, 'admin');
    return listRules(ctx.db, repo.id);
  });

  const ruleInput = (body) => {
    const v = new Validator();
    const pattern = typeof body.pattern === 'string' ? body.pattern.trim() : '';
    if (!pattern || pattern.length > 200 || /[\s\\~^:[]/.test(pattern)) v.add('pattern', 'Enter a branch name pattern such as main or release/*.');
    v.assert();
    const b = (k, d) => (typeof body[k] === 'boolean' ? body[k] : d);
    return { pattern, block_force_push: b('block_force_push', true), block_deletion: b('block_deletion', true) };
  };

  router.post('/api/repos/:owner/:repo/branch-protections', async (ctx) => {
    const repo = await loadRepo(ctx, 'admin');
    const r = ruleInput(await ctx.body());
    try {
      const row = await ctx.db.one(
        `INSERT INTO branch_protections (repo_id, pattern, require_pull_request, required_approvals, dismiss_stale_reviews, block_force_push, block_deletion, require_status_checks)
         VALUES ($1, $2, false, 0, false, $3, $4, false) RETURNING ${RULE_COLUMNS}`,
        [repo.id, r.pattern, r.block_force_push, r.block_deletion]);
      await audit(ctx.db, ctx, 'repo.protection_create', { targetType: 'repository', targetId: repo.id, meta: r });
      ctx.status = 201;
      return row;
    } catch (err) {
      if (isUniqueViolation(err)) throw unprocessable('Validation failed', { pattern: 'A rule for this pattern already exists.' });
      throw err;
    }
  });

  router.put('/api/repos/:owner/:repo/branch-protections/:id', async (ctx) => {
    const repo = await loadRepo(ctx, 'admin');
    const r = ruleInput(await ctx.body());
    const row = await ctx.db.one(
      `UPDATE branch_protections SET pattern = $3, require_pull_request = false, required_approvals = 0, dismiss_stale_reviews = false,
              block_force_push = $4, block_deletion = $5, require_status_checks = false WHERE id = $1 AND repo_id = $2 RETURNING ${RULE_COLUMNS}`,
      [Number(ctx.params.id) || 0, repo.id, r.pattern, r.block_force_push, r.block_deletion]);
    if (!row) throw notFound('Rule not found');
    await audit(ctx.db, ctx, 'repo.protection_update', { targetType: 'repository', targetId: repo.id, meta: r });
    return row;
  });

  router.delete('/api/repos/:owner/:repo/branch-protections/:id', async (ctx) => {
    const repo = await loadRepo(ctx, 'admin');
    const r = await ctx.db.query(`DELETE FROM branch_protections WHERE id = $1 AND repo_id = $2`, [Number(ctx.params.id) || 0, repo.id]);
    if (!r.rowCount) throw notFound('Rule not found');
    await audit(ctx.db, ctx, 'repo.protection_delete', { targetType: 'repository', targetId: repo.id });
    return { ok: true };
  });
}
