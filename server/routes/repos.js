import { Validator } from '../lib/validate.js';
import { notFound, unprocessable, badRequest, forbidden } from '../lib/errors.js';
import { isUniqueViolation } from '../db/index.js';
import { audit } from '../lib/audit.js';
import { findRepo, loadRepo, isValidRepoName, refreshRepository } from '../services/repos.js';
import { repoDir, hooksDir, removeRepoDir } from '../git/storage.js';
import { initBare, commitChanges, listRefs, cachedRefs, setHead, shortlog } from '../git/git.js';
import { enqueue } from '../workers/queue.js';
import { commitAuthor, cloneUrl } from './repoContents.js';
import { seedLabels } from '../services/issues.js';
import { getRepoPermission } from '../services/repos.js';
import { atLeast } from '../auth/permissions.js';
import { streamRepoEvents } from '../lib/live.js';
import { queueBackup } from '../services/backup.js';

const PERMISSIONS = ['read', 'triage', 'write', 'maintain', 'admin'];

export function serializeRepo(repo, extra = {}) {
  const langs = repo.languages || {};
  const total = Object.values(langs).reduce((a, b) => a + b, 0);
  return {
    id: repo.id,
    owner: repo.owner,
    name: repo.name,
    full_name: `${repo.owner}/${repo.name}`,
    description: repo.description,
    website: repo.website,
    topics: repo.topics,
    visibility: repo.visibility,
    default_branch: repo.default_branch,
    is_archived: repo.is_archived,
    is_empty: repo.is_empty,
    stars_count: repo.stars_count,
    forks_count: repo.forks_count,
    watchers_count: repo.watchers_count,
    primary_language: repo.primary_language,
    // jsonb does not keep key order, so sort by size here.
    languages: total ? Object.entries(langs).sort((a, b) => b[1] - a[1]).map(([name, bytes]) => ({ name, bytes, percent: Math.round((bytes / total) * 1000) / 10 })) : [],
    size_kb: repo.size_kb,
    has_issues: repo.has_issues,
    has_wiki: repo.has_wiki,
    has_projects: repo.has_projects,
    owner_kind: repo.owner_kind,
    open_issues_count: repo.open_issues_count,
    created_at: repo.created_at,
    updated_at: repo.updated_at,
    pushed_at: repo.pushed_at,
    ...extra,
  };
}

export function register(router, { worker, objects }) {
  // Create a repository owned by the signed-in user.
  router.post('/api/repos', async (ctx) => {
    const me = ctx.requireUser();
    ctx.rateLimit('repo-create', 30, 3600_000);
    const body = await ctx.body();
    const v = new Validator();
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!isValidRepoName(name)) v.add('name', 'Use letters, numbers, ".", "-" or "_" (max 100). Names cannot start with "." or end with ".git" or ".repo".');
    const description = v.text('description', body.description, 350);
    const visibility = v.oneOf('visibility', body.visibility ?? 'public', ['public', 'private']);
    const autoInit = body.auto_init === true;
    v.assert();

    // Owner: the signed-in user, or an organization they may create repositories in.
    let namespaceId = me.namespace_id;
    let ownerName = me.username;
    if (body.owner && String(body.owner).toLowerCase() !== me.username.toLowerCase()) {
      const org = await ctx.db.one(
        `SELECT o.namespace_id, o.login, o.members_can_create_repos, m.role FROM organizations o
           LEFT JOIN org_members m ON m.org_id = o.id AND m.user_id = $2 WHERE lower(o.login) = lower($1)`,
        [String(body.owner), me.id]);
      if (!org || !org.role) throw unprocessable('Validation failed', { owner: 'You can only create repositories for yourself or organizations you belong to.' });
      if (org.role !== 'owner' && !org.members_can_create_repos) throw unprocessable('Validation failed', { owner: 'Only owners can create repositories in this organization.' });
      namespaceId = org.namespace_id;
      ownerName = org.login;
    }

    let repo;
    try {
      repo = await ctx.db.one(
        `INSERT INTO repositories (namespace_id, name, description, visibility, default_branch)
         VALUES ($1, $2, $3, $4, 'main') RETURNING *`,
        [namespaceId, name, description, visibility],
      );
    } catch (err) {
      if (isUniqueViolation(err)) throw unprocessable('Validation failed', { name: `${ownerName} already has a repository with this name.` });
      throw err;
    }
    const dir = repoDir(ctx.config.dataDir, repo.id);
    try {
      await initBare(dir, { defaultBranch: 'main', hooksDir: hooksDir(ctx.config.dataDir) });
      if (autoInit) {
        const readme = `# ${name}\n${description ? `\n${description}\n` : ''}`;
        await commitChanges(dir, {
          branch: 'main', baseBranch: 'main', expectedParent: null,
          changes: [{ path: 'README.md', content: Buffer.from(readme) }],
          message: 'Initial commit', author: commitAuthor(me),
        });
      }
    } catch (err) {
      // Undo the database row so a half-created repository never appears.
      await ctx.db.query(`DELETE FROM repositories WHERE id = $1`, [repo.id]);
      await removeRepoDir(ctx.config.dataDir, repo.id);
      throw err;
    }
    await seedLabels(ctx.db, repo.id);
    const prefs = await ctx.db.one(`SELECT watch_on_create FROM notification_preferences WHERE user_id = $1`, [me.id]);
    if (prefs?.watch_on_create !== false) {
      await ctx.db.query(`INSERT INTO watches (user_id, repo_id, level) VALUES ($1, $2, 'all')`, [me.id, repo.id]);
      await ctx.db.query(`UPDATE repositories SET watchers_count = 1 WHERE id = $1`, [repo.id]);
    }
    await ctx.db.query(
      `INSERT INTO events (actor_id, repo_id, kind, payload, is_public) VALUES ($1, $2, 'create_repo', '{}', $3)`,
      [me.id, repo.id, visibility === 'public'],
    );
    if (autoInit) await refreshRepository(ctx.db, ctx.config.dataDir, { repoId: repo.id, actorId: null });
    await audit(ctx.db, ctx, 'repo.create', { targetType: 'repository', targetId: repo.id, meta: { name, visibility } });
    ctx.status = 201;
    return serializeRepo({ ...(await findRepo(ctx.db, ownerName, name)) });
  });

  // Live events for open tabs (Server-Sent Events): pushes, issues, CI runs.
  router.get('/api/repos/:owner/:repo/events', async (ctx) => {
    const repo = await loadRepo(ctx);
    streamRepoEvents(ctx, repo);
    await new Promise((resolve) => ctx.res.on('close', resolve));
    if (!ctx.res.writableEnded) ctx.res.end();
  });

  router.get('/api/repos/:owner/:repo', async (ctx) => {
    const repo = await loadRepo(ctx);
    const viewer = ctx.repoViewer;
    const [state, refs] = await Promise.all([
      ctx.db.one(
        `SELECT EXISTS (SELECT 1 FROM stars WHERE user_id = $2::bigint AND repo_id = $1) AS starred,
                (SELECT level FROM watches WHERE user_id = $2::bigint AND repo_id = $1) AS watching`,
        [repo.id, viewer]),
      repo.is_empty ? { branches: [], tags: [] } : cachedRefs(repo.gitDir),
    ]);
    let parent = null;
    if (repo.fork_parent_id) {
      const p = await ctx.db.one(`SELECT r.*, n.name AS owner FROM repositories r JOIN namespaces n ON n.id = r.namespace_id WHERE r.id = $1`, [repo.fork_parent_id]);
      if (p && atLeast(await getRepoPermission(ctx.db, p, viewer), 'read')) parent = { owner: p.owner, name: p.name, full_name: `${p.owner}/${p.name}` };
    }
    return serializeRepo(repo, {
      parent,
      permission: repo.permission,
      viewer: { starred: state.starred, watching: state.watching },
      branches_count: refs.branches.length,
      tags_count: refs.tags.length,
      clone_url: cloneUrl(ctx, repo),
    });
  });

  router.patch('/api/repos/:owner/:repo', async (ctx) => {
    const repo = await loadRepo(ctx, 'admin');
    const body = await ctx.body();
    const v = new Validator();
    const updates = {};
    if ('name' in body) {
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (!isValidRepoName(name)) v.add('name', 'Use letters, numbers, ".", "-" or "_" (max 100).');
      updates.name = name;
    }
    if ('description' in body) updates.description = v.text('description', body.description, 350);
    if ('website' in body) updates.website = v.url('website', body.website);
    if ('visibility' in body) updates.visibility = v.oneOf('visibility', body.visibility, ['public', 'private']);
    if ('is_archived' in body) {
      if (typeof body.is_archived !== 'boolean') v.add('is_archived', 'Must be true or false.');
      updates.is_archived = body.is_archived;
    }
    for (const flag of ['has_issues', 'has_wiki', 'has_projects']) {
      if (flag in body) {
        if (typeof body[flag] !== 'boolean') v.add(flag, 'Must be true or false.');
        updates[flag] = body[flag];
      }
    }
    if ('topics' in body) {
      const topics = Array.isArray(body.topics) ? body.topics : [];
      if (topics.length > 20 || !topics.every((t) => typeof t === 'string' && /^[a-z0-9][a-z0-9-]{0,49}$/.test(t))) {
        v.add('topics', 'Up to 20 topics of lowercase letters, numbers and hyphens.');
      }
      updates.topics = [...new Set(topics)];
    }
    if ('default_branch' in body) {
      const { branches } = await listRefs(repo.gitDir);
      if (!branches.some((b) => b.name === body.default_branch)) v.add('default_branch', 'Choose an existing branch.');
      updates.default_branch = body.default_branch;
    }
    v.assert();
    // Archived repositories only accept the unarchive change.
    if (repo.is_archived && Object.keys(updates).some((k) => k !== 'is_archived')) {
      throw badRequest('Unarchive this repository before changing its settings.');
    }
    const keys = Object.keys(updates);
    if (!keys.length) return serializeRepo(repo, { permission: repo.permission });
    try {
      // Column names come from the fixed set above.
      await ctx.db.query(
        `UPDATE repositories SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() WHERE id = $1`,
        [repo.id, ...keys.map((k) => updates[k])],
      );
    } catch (err) {
      if (isUniqueViolation(err)) throw unprocessable('Validation failed', { name: 'A repository with this name already exists.' });
      throw err;
    }
    if (updates.default_branch) await setHead(repo.gitDir, updates.default_branch);
    await audit(ctx.db, ctx, 'repo.update', { targetType: 'repository', targetId: repo.id, meta: updates });
    const fresh = await ctx.db.one(
      `SELECT r.*, n.name AS owner FROM repositories r JOIN namespaces n ON n.id = r.namespace_id WHERE r.id = $1`, [repo.id]);
    return serializeRepo(fresh, { permission: repo.permission });
  });

  // Deleting requires typing the full name, as in the UI confirmation.
  router.delete('/api/repos/:owner/:repo', async (ctx) => {
    if (ctx.token && !ctx.token.scopes.includes('delete_repo')) throw forbidden('This token needs the "delete_repo" scope.');
    const repo = await loadRepo(ctx, 'admin');
    const body = await ctx.body();
    if (body.confirm !== `${repo.owner}/${repo.name}`) throw unprocessable('Type the full repository name to confirm.', { confirm: 'Does not match.' });
    const assets = await ctx.db.many(
      `SELECT a.storage_key FROM release_assets a JOIN releases r ON r.id = a.release_id WHERE r.repo_id = $1`, [repo.id]);
    await ctx.db.query(`DELETE FROM repositories WHERE id = $1`, [repo.id]);
    await removeRepoDir(ctx.config.dataDir, repo.id);
    await queueBackup(ctx.db, { repoId: repo.id, kind: 'delete' });
    for (const a of assets) await objects.delete(a.storage_key);
    await audit(ctx.db, ctx, 'repo.delete', { targetType: 'repository', targetId: repo.id, meta: { name: `${repo.owner}/${repo.name}` } });
    return { ok: true };
  });

  router.put('/api/repos/:owner/:repo/star', async (ctx) => {
    const me = ctx.requireUser();
    const repo = await loadRepo(ctx);
    const r = await ctx.db.query(`INSERT INTO stars (user_id, repo_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [me.id, repo.id]);
    if (r.rowCount) {
      await ctx.db.query(`UPDATE repositories SET stars_count = stars_count + 1 WHERE id = $1`, [repo.id]);
      await ctx.db.query(`INSERT INTO events (actor_id, repo_id, kind, is_public) VALUES ($1, $2, 'star', $3)`, [me.id, repo.id, repo.visibility === 'public']);
    }
    const { stars_count } = await ctx.db.one(`SELECT stars_count FROM repositories WHERE id = $1`, [repo.id]);
    return { starred: true, stars_count };
  });

  router.delete('/api/repos/:owner/:repo/star', async (ctx) => {
    const me = ctx.requireUser();
    const repo = await loadRepo(ctx);
    const r = await ctx.db.query(`DELETE FROM stars WHERE user_id = $1 AND repo_id = $2`, [me.id, repo.id]);
    if (r.rowCount) await ctx.db.query(`UPDATE repositories SET stars_count = greatest(stars_count - 1, 0) WHERE id = $1`, [repo.id]);
    const { stars_count } = await ctx.db.one(`SELECT stars_count FROM repositories WHERE id = $1`, [repo.id]);
    return { starred: false, stars_count };
  });

  // level: participating (default, no row) | all | ignore
  router.put('/api/repos/:owner/:repo/subscription', async (ctx) => {
    const me = ctx.requireUser();
    const repo = await loadRepo(ctx);
    const body = await ctx.body();
    const v = new Validator();
    const level = v.oneOf('level', body.level, ['participating', 'all', 'ignore']);
    v.assert();
    await ctx.db.tx(async (tx) => {
      if (level === 'participating') await tx.query(`DELETE FROM watches WHERE user_id = $1 AND repo_id = $2`, [me.id, repo.id]);
      else {
        await tx.query(
          `INSERT INTO watches (user_id, repo_id, level) VALUES ($1, $2, $3)
           ON CONFLICT (user_id, repo_id) DO UPDATE SET level = EXCLUDED.level`, [me.id, repo.id, level]);
      }
      await tx.query(`UPDATE repositories SET watchers_count = (SELECT count(*) FROM watches WHERE repo_id = $1 AND level = 'all') WHERE id = $1`, [repo.id]);
    });
    const { watchers_count } = await ctx.db.one(`SELECT watchers_count FROM repositories WHERE id = $1`, [repo.id]);
    return { level: level === 'participating' ? null : level, watchers_count };
  });

  // Contributors from git history, linked to accounts by verified email or KEX noreply address.
  router.get('/api/repos/:owner/:repo/contributors', async (ctx) => {
    const repo = await loadRepo(ctx);
    if (repo.is_empty) return [];
    const people = await shortlog(repo.gitDir, repo.default_branch);
    const byEmail = new Map();
    for (const p of people) {
      const key = p.email.toLowerCase();
      const noreply = /^([a-z0-9-]+)@users\.noreply\.kex$/i.exec(key);
      const row = noreply
        ? await ctx.db.one(`SELECT username FROM users WHERE lower(username) = $1`, [noreply[1]])
        : await ctx.db.one(`SELECT u.username FROM user_emails e JOIN users u ON u.id = e.user_id WHERE lower(e.email) = $1`, [key]);
      const id = row?.username || `email:${key}`;
      const prev = byEmail.get(id);
      if (prev) prev.commits += p.commits;
      else byEmail.set(id, { username: row?.username || null, name: p.name, commits: p.commits });
    }
    return [...byEmail.values()].sort((a, b) => b.commits - a.commits).slice(0, 100);
  });

  // ── Collaborators (admin) ──
  router.get('/api/repos/:owner/:repo/collaborators', async (ctx) => {
    const repo = await loadRepo(ctx, 'admin');
    return ctx.db.many(
      `SELECT u.username, u.display_name, rc.permission, rc.created_at FROM repository_collaborators rc
         JOIN users u ON u.id = rc.user_id WHERE rc.repo_id = $1 ORDER BY lower(u.username)`, [repo.id]);
  });

  router.put('/api/repos/:owner/:repo/collaborators/:username', async (ctx) => {
    const repo = await loadRepo(ctx, 'admin');
    const body = await ctx.body();
    const v = new Validator();
    const permission = v.oneOf('permission', body.permission ?? 'write', PERMISSIONS);
    v.assert();
    const u = await ctx.db.one(`SELECT id, namespace_id, username FROM users WHERE lower(username) = lower($1) AND deleted_at IS NULL`, [ctx.params.username]);
    if (!u) throw notFound('User not found');
    if (u.namespace_id === repo.namespace_id) throw badRequest('The owner already has full access.');
    await ctx.db.query(
      `INSERT INTO repository_collaborators (repo_id, user_id, permission) VALUES ($1, $2, $3)
       ON CONFLICT (repo_id, user_id) DO UPDATE SET permission = EXCLUDED.permission`, [repo.id, u.id, permission]);
    await audit(ctx.db, ctx, 'repo.collaborator_add', { targetType: 'repository', targetId: repo.id, meta: { user: u.username, permission } });
    return { username: u.username, permission };
  });

  router.delete('/api/repos/:owner/:repo/collaborators/:username', async (ctx) => {
    const repo = await loadRepo(ctx, 'admin');
    const r = await ctx.db.query(
      `DELETE FROM repository_collaborators WHERE repo_id = $1 AND user_id = (SELECT id FROM users WHERE lower(username) = lower($2))`,
      [repo.id, ctx.params.username]);
    if (!r.rowCount) throw notFound('Collaborator not found');
    await audit(ctx.db, ctx, 'repo.collaborator_remove', { targetType: 'repository', targetId: repo.id, meta: { user: ctx.params.username } });
    return { ok: true };
  });

  // Re-scan refs and metadata (also runs automatically after every push).
  router.post('/api/repos/:owner/:repo/refresh', async (ctx) => {
    const repo = await loadRepo(ctx, 'write');
    await enqueue(ctx.db, 'repo.refresh', { repoId: repo.id, actorId: null });
    worker?.kick();
    return { queued: true };
  });

}
