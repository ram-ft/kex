import { notFound, forbidden } from '../lib/errors.js';
import { PERMISSION_LEVELS, atLeast } from '../auth/permissions.js';
import { repoDir } from '../git/storage.js';
import { listRefs, revListCount, git, ZERO_OID, invalidateRefs } from '../git/git.js';
import { computeLanguages } from '../git/languages.js';
import { queueBackup } from './backup.js';

export const REPO_NAME_RE = /^[A-Za-z0-9._-]{1,100}$/;

export function isValidRepoName(name) {
  return typeof name === 'string' && REPO_NAME_RE.test(name) && name !== '.' && name !== '..'
    && !/\.(git|repo|wiki)$/i.test(name) && !name.startsWith('.');
}

export async function findRepo(db, owner, name) {
  return db.one(
    `SELECT r.*, n.name AS owner, n.kind AS owner_kind
       FROM repositories r JOIN namespaces n ON n.id = r.namespace_id
      WHERE lower(n.name) = lower($1) AND lower(r.name) = lower($2)`,
    [owner, name],
  );
}

const max = (a, b) => (PERMISSION_LEVELS.indexOf(a) >= PERMISSION_LEVELS.indexOf(b) ? a : b);

// The single source of truth for "what may this user do in this repository".
export async function getRepoPermission(db, repo, userId) {
  let perm = repo.visibility === 'public' ? 'read' : 'none';
  if (!userId) return perm;
  const row = await db.one(
    `SELECT
       EXISTS (SELECT 1 FROM users WHERE id = $2 AND namespace_id = $3) AS is_owner,
       (SELECT permission FROM repository_collaborators WHERE repo_id = $1 AND user_id = $2) AS collab,
       (SELECT om.role FROM organizations o JOIN org_members om ON om.org_id = o.id
         WHERE o.namespace_id = $3 AND om.user_id = $2) AS org_role,
       (SELECT o.default_repo_permission FROM organizations o WHERE o.namespace_id = $3) AS org_default,
       (SELECT array_agg(tr.permission) FROM team_repositories tr JOIN team_members tm ON tm.team_id = tr.team_id
         WHERE tr.repo_id = $1 AND tm.user_id = $2) AS team_perms`,
    [repo.id, userId, repo.namespace_id],
  );
  if (row.is_owner || row.org_role === 'owner') return 'admin';
  if (row.collab) perm = max(perm, row.collab);
  if (row.org_role === 'member' && row.org_default && row.org_default !== 'none') perm = max(perm, row.org_default);
  for (const p of row.team_perms || []) perm = max(perm, p);
  return perm;
}

// Loads a repository for the current request and enforces the needed level.
// Repositories the user cannot read are reported as 404 so their existence is not revealed.
export async function loadRepo(ctx, need = 'read') {
  const repo = await findRepo(ctx.db, ctx.params.owner, ctx.params.repo);
  if (!repo) throw notFound('Repository not found');
  const permission = await getRepoPermission(ctx.db, repo, ctx.repoViewer);
  if (!atLeast(permission, 'read')) throw notFound('Repository not found');
  if (!atLeast(permission, need)) throw forbidden(`You need ${need} access to this repository`);
  repo.permission = permission;
  repo.gitDir = repoDir(ctx.config.dataDir, repo.id);
  return repo;
}

export function assertWritable(repo) {
  if (repo.is_archived) throw forbidden('This repository is archived and read-only');
}

// Background job: re-read refs after a push or web commit, record push events,
// and refresh cached metadata (branches, languages, size, emptiness).
export async function refreshRepository(db, dataDir, { repoId, actorId }) {
  const repo = await db.one(`SELECT id, default_branch, visibility FROM repositories WHERE id = $1`, [repoId]);
  if (!repo) return;
  const dir = repoDir(dataDir, repoId);
  invalidateRefs(dir);
  // Every push, web edit, merge or fork passes through here: keep the backup current.
  await queueBackup(db, { repoId, kind: 'repo' });
  const { branches } = await listRefs(dir);
  const cached = new Map((await db.many(`SELECT name, head_sha FROM branches WHERE repo_id = $1`, [repoId])).map((b) => [b.name, b.head_sha]));

  const pushes = [];
  for (const b of branches) {
    const before = cached.get(b.name);
    if (before === b.sha) continue;
    let commits = 0;
    try { commits = await revListCount(dir, before || null, b.sha); } catch { commits = 0; }
    pushes.push({ ref: b.name, before: before || ZERO_OID, after: b.sha, commits });
  }

  // Keep the default branch pointing at something that exists.
  let defaultBranch = repo.default_branch;
  if (branches.length && !branches.some((b) => b.name === defaultBranch)) {
    defaultBranch = (branches.find((b) => b.name === 'main') || branches.find((b) => b.name === 'master') || branches[0]).name;
    await git(dir, ['symbolic-ref', 'HEAD', `refs/heads/${defaultBranch}`]);
  }
  const head = branches.find((b) => b.name === defaultBranch);
  const langs = head ? await computeLanguages(dir, head.sha) : { languages: {}, primary: null };
  let sizeKb = 0;
  try {
    const out = await git(dir, ['count-objects', '-v']);
    for (const line of out.split('\n')) {
      const [k, v] = line.split(': ');
      if (k === 'size' || k === 'size-pack') sizeKb += Number(v) || 0;
    }
  } catch { /* size is informational */ }

  await db.tx(async (tx) => {
    await tx.query(`DELETE FROM branches WHERE repo_id = $1`, [repoId]);
    for (const b of branches) {
      await tx.query(`INSERT INTO branches (repo_id, name, head_sha) VALUES ($1, $2, $3)`, [repoId, b.name, b.sha]);
    }
    await tx.query(
      `UPDATE repositories SET is_empty = $2, default_branch = $3, languages = $4, primary_language = $5,
              size_kb = $6, pushed_at = CASE WHEN $7 THEN now() ELSE pushed_at END, updated_at = now()
        WHERE id = $1`,
      [repoId, branches.length === 0, defaultBranch, langs.languages, langs.primary, sizeKb, pushes.length > 0],
    );
    if (actorId) {
      for (const p of pushes) {
        await tx.query(
          `INSERT INTO events (actor_id, repo_id, kind, payload, is_public) VALUES ($1, $2, 'push', $3, $4)`,
          [actorId, repoId, p, repo.visibility === 'public'],
        );
      }
    }
  });
  return { pushes };
}
