import { Validator } from '../lib/validate.js';
import { notFound, forbidden, unprocessable, badRequest } from '../lib/errors.js';
import { isUniqueViolation } from '../db/index.js';
import { audit } from '../lib/audit.js';
import { repoVisibleSql } from '../auth/permissions.js';
import { REPO_COLUMNS, repo as serializeRepo } from './serializers.js';

const REPO_PERMS = ['read', 'triage', 'write', 'maintain', 'admin'];

export async function findOrg(db, login) {
  const org = await db.one(`SELECT o.* FROM organizations o WHERE lower(o.login) = lower($1)`, [login]);
  if (!org) throw notFound('Organization not found');
  return org;
}

export async function orgRole(db, orgId, userId) {
  if (!userId) return null;
  const row = await db.one(`SELECT role FROM org_members WHERE org_id = $1 AND user_id = $2`, [orgId, userId]);
  return row?.role || null;
}

async function loadOrg(ctx, need) {
  const org = await findOrg(ctx.db, ctx.params.org);
  org.role = await orgRole(ctx.db, org.id, ctx.user?.id);
  if (need === 'member' && !org.role) throw forbidden('You must be a member of this organization.');
  if (need === 'owner' && org.role !== 'owner') throw forbidden('Only organization owners can do this.');
  return org;
}

async function findTeam(db, org, slug) {
  const team = await db.one(`SELECT * FROM teams WHERE org_id = $1 AND slug = lower($2)`, [org.id, slug]);
  if (!team) throw notFound('Team not found');
  return team;
}

// Secret teams are only visible to owners and the team's own members.
async function canSeeTeam(db, org, team, userId) {
  if (team.privacy === 'visible' && org.role) return true;
  if (org.role === 'owner') return true;
  return Boolean(userId && await db.one(`SELECT 1 FROM team_members WHERE team_id = $1 AND user_id = $2`, [team.id, userId]));
}

async function canManageTeam(db, org, team, userId) {
  if (org.role === 'owner') return true;
  return Boolean(userId && await db.one(`SELECT 1 FROM team_members WHERE team_id = $1 AND user_id = $2 AND role = 'maintainer'`, [team.id, userId]));
}

const slugify = (name) => name.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);

function orgPublic(org, extra = {}) {
  return {
    login: org.login, display_name: org.display_name, description: org.description, website: org.website,
    location: org.location, email: org.email, created_at: org.created_at, ...extra,
  };
}

export function register(router) {
  // Which kind of account owns a name: user or organization.
  router.get('/api/namespaces/:name', async (ctx) => {
    const ns = await ctx.db.one(`SELECT name, kind FROM namespaces WHERE lower(name) = lower($1)`, [ctx.params.name]);
    if (!ns) throw notFound('Not found');
    return ns;
  });

  router.post('/api/orgs', async (ctx) => {
    const me = ctx.requireUser();
    ctx.rateLimit('org-create', 10, 3600_000);
    const body = await ctx.body();
    const v = new Validator();
    const login = v.username('login', body.login);
    const displayName = v.text('display_name', body.display_name, 255);
    const email = body.email ? v.email('email', body.email) : '';
    v.assert();
    try {
      await ctx.db.tx(async (tx) => {
        const ns = await tx.one(`INSERT INTO namespaces (name, kind) VALUES ($1, 'org') RETURNING id`, [login]);
        const org = await tx.one(
          `INSERT INTO organizations (namespace_id, login, display_name, email) VALUES ($1, $2, $3, $4) RETURNING id`,
          [ns.id, login, displayName, email]);
        await tx.query(`INSERT INTO org_members (org_id, user_id, role) VALUES ($1, $2, 'owner')`, [org.id, me.id]);
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw unprocessable('Validation failed', { login: 'That name is already taken.' });
      throw err;
    }
    await audit(ctx.db, ctx, 'org.create', { meta: { login } });
    ctx.status = 201;
    return { login };
  });

  router.get('/api/orgs/:org', async (ctx) => {
    const org = await loadOrg(ctx);
    const viewer = ctx.repoViewer;
    const counts = await ctx.db.one(
      `SELECT (SELECT count(*) FROM org_members WHERE org_id = $1) AS members,
              (SELECT count(*) FROM repositories r WHERE r.namespace_id = $2 AND ${repoVisibleSql('$3')}) AS repos,
              (SELECT count(*) FROM teams WHERE org_id = $1) AS teams`, [org.id, org.namespace_id, viewer]);
    return orgPublic(org, {
      members_count: counts.members,
      repos_count: counts.repos,
      teams_count: org.role ? counts.teams : null,
      default_repo_permission: org.role ? org.default_repo_permission : undefined,
      members_can_create_repos: org.role ? org.members_can_create_repos : undefined,
      viewer: { role: org.role },
    });
  });

  router.patch('/api/orgs/:org', async (ctx) => {
    const org = await loadOrg(ctx, 'owner');
    const body = await ctx.body();
    const v = new Validator();
    const u = {};
    if ('display_name' in body) u.display_name = v.text('display_name', body.display_name, 255);
    if ('description' in body) u.description = v.text('description', body.description, 160);
    if ('website' in body) u.website = v.url('website', body.website);
    if ('location' in body) u.location = v.text('location', body.location, 255);
    if ('email' in body) u.email = body.email ? v.email('email', body.email) : '';
    if ('default_repo_permission' in body) u.default_repo_permission = v.oneOf('default_repo_permission', body.default_repo_permission, ['none', 'read', 'write', 'admin']);
    if ('members_can_create_repos' in body) {
      if (typeof body.members_can_create_repos !== 'boolean') v.add('members_can_create_repos', 'Must be true or false.');
      u.members_can_create_repos = body.members_can_create_repos;
    }
    v.assert();
    const keys = Object.keys(u);
    if (!keys.length) throw badRequest('Nothing to update');
    // Column names come from the fixed list above.
    await ctx.db.query(`UPDATE organizations SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() WHERE id = $1`,
      [org.id, ...keys.map((k) => u[k])]);
    await audit(ctx.db, ctx, 'org.update', { meta: { org: org.login, ...u } });
    return orgPublic({ ...org, ...u });
  });

  router.delete('/api/orgs/:org', async (ctx) => {
    const org = await loadOrg(ctx, 'owner');
    const body = await ctx.body();
    if (body.confirm !== org.login) throw unprocessable('Type the organization name to confirm.', { confirm: 'Does not match.' });
    const repos = await ctx.db.one(`SELECT count(*) AS c FROM repositories WHERE namespace_id = $1`, [org.namespace_id]);
    if (repos.c > 0) throw unprocessable('Delete or transfer this organization’s repositories first.');
    await ctx.db.query(`DELETE FROM namespaces WHERE id = $1`, [org.namespace_id]);
    await audit(ctx.db, ctx, 'org.delete', { meta: { org: org.login } });
    return { ok: true };
  });

  router.get('/api/orgs/:org/repos', async (ctx) => {
    const org = await loadOrg(ctx);
    const sort = { name: 'lower(r.name)', stars: 'r.stars_count DESC' }[ctx.query.get('sort')] || 'r.updated_at DESC';
    const rows = await ctx.db.many(
      `SELECT ${REPO_COLUMNS} FROM repositories r JOIN namespaces n ON n.id = r.namespace_id
        WHERE r.namespace_id = $1 AND ${repoVisibleSql('$2')} ORDER BY ${sort} LIMIT 100`,
      [org.namespace_id, ctx.repoViewer]);
    return rows.map(serializeRepo);
  });

  // Members are listed to members only; others see the count on the profile.
  router.get('/api/orgs/:org/members', async (ctx) => {
    const org = await loadOrg(ctx, 'member');
    return ctx.db.many(
      `SELECT u.username, u.display_name, m.role, m.created_at FROM org_members m JOIN users u ON u.id = m.user_id
        WHERE m.org_id = $1 ORDER BY m.role DESC, lower(u.username)`, [org.id]);
  });

  router.put('/api/orgs/:org/members/:username', async (ctx) => {
    const org = await loadOrg(ctx, 'owner');
    const body = await ctx.body();
    const v = new Validator();
    const role = v.oneOf('role', body.role ?? 'member', ['owner', 'member']);
    v.assert();
    const u = await ctx.db.one(`SELECT id, username FROM users WHERE lower(username) = lower($1) AND deleted_at IS NULL`, [ctx.params.username]);
    if (!u) throw notFound('User not found');
    const current = await orgRole(ctx.db, org.id, u.id);
    if (current === 'owner' && role !== 'owner') await assertAnotherOwner(ctx.db, org.id, u.id);
    await ctx.db.query(
      `INSERT INTO org_members (org_id, user_id, role) VALUES ($1, $2, $3)
       ON CONFLICT (org_id, user_id) DO UPDATE SET role = EXCLUDED.role`, [org.id, u.id, role]);
    await audit(ctx.db, ctx, current ? 'org.member_role' : 'org.member_add', { meta: { org: org.login, user: u.username, role } });
    return { username: u.username, role };
  });

  // Owners remove members; members may remove themselves (leave).
  router.delete('/api/orgs/:org/members/:username', async (ctx) => {
    const me = ctx.requireUser();
    const org = await loadOrg(ctx, 'member');
    const u = await ctx.db.one(`SELECT id, username FROM users WHERE lower(username) = lower($1)`, [ctx.params.username]);
    if (!u) throw notFound('User not found');
    if (u.id !== me.id && org.role !== 'owner') throw forbidden('Only organization owners can remove members.');
    if ((await orgRole(ctx.db, org.id, u.id)) === 'owner') await assertAnotherOwner(ctx.db, org.id, u.id);
    await ctx.db.tx(async (tx) => {
      await tx.query(`DELETE FROM team_members WHERE user_id = $2 AND team_id IN (SELECT id FROM teams WHERE org_id = $1)`, [org.id, u.id]);
      const r = await tx.query(`DELETE FROM org_members WHERE org_id = $1 AND user_id = $2`, [org.id, u.id]);
      if (!r.rowCount) throw notFound('Not a member');
    });
    await audit(ctx.db, ctx, 'org.member_remove', { meta: { org: org.login, user: u.username } });
    return { ok: true };
  });

  // ── Teams ──
  router.get('/api/orgs/:org/teams', async (ctx) => {
    const org = await loadOrg(ctx, 'member');
    const rows = await ctx.db.many(
      `SELECT t.*, (SELECT count(*) FROM team_members tm WHERE tm.team_id = t.id) AS members_count,
              (SELECT count(*) FROM team_repositories tr WHERE tr.team_id = t.id) AS repos_count,
              EXISTS (SELECT 1 FROM team_members tm WHERE tm.team_id = t.id AND tm.user_id = $2) AS is_member
         FROM teams t WHERE t.org_id = $1 ORDER BY lower(t.name)`, [org.id, ctx.user.id]);
    return rows.filter((t) => t.privacy === 'visible' || org.role === 'owner' || t.is_member)
      .map(({ id, org_id, ...t }) => t);
  });

  router.post('/api/orgs/:org/teams', async (ctx) => {
    const me = ctx.requireUser();
    const org = await loadOrg(ctx, 'owner');
    const body = await ctx.body();
    const v = new Validator();
    const name = v.text('name', body.name, 100);
    if (!name) v.add('name', 'A team name is required.');
    const description = v.text('description', body.description, 300);
    const privacy = v.oneOf('privacy', body.privacy ?? 'visible', ['visible', 'secret']);
    const slug = slugify(name || '');
    if (name && !slug) v.add('name', 'Use at least one letter or number.');
    v.assert();
    try {
      const team = await ctx.db.one(
        `INSERT INTO teams (org_id, name, slug, description, privacy) VALUES ($1, $2, $3, $4, $5) RETURNING id, slug`,
        [org.id, name, slug, description, privacy]);
      await ctx.db.query(`INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, 'maintainer')`, [team.id, me.id]);
      await audit(ctx.db, ctx, 'org.team_create', { meta: { org: org.login, team: slug } });
      ctx.status = 201;
      return { slug: team.slug, name };
    } catch (err) {
      if (isUniqueViolation(err)) throw unprocessable('Validation failed', { name: 'A team with this name already exists.' });
      throw err;
    }
  });

  router.get('/api/orgs/:org/teams/:team', async (ctx) => {
    const org = await loadOrg(ctx, 'member');
    const team = await findTeam(ctx.db, org, ctx.params.team);
    if (!(await canSeeTeam(ctx.db, org, team, ctx.user.id))) throw notFound('Team not found');
    const [members, repos] = await Promise.all([
      ctx.db.many(`SELECT u.username, u.display_name, tm.role FROM team_members tm JOIN users u ON u.id = tm.user_id
                    WHERE tm.team_id = $1 ORDER BY tm.role DESC, lower(u.username)`, [team.id]),
      ctx.db.many(`SELECT r.name, tr.permission FROM team_repositories tr JOIN repositories r ON r.id = tr.repo_id
                    WHERE tr.team_id = $1 ORDER BY lower(r.name)`, [team.id]),
    ]);
    return {
      name: team.name, slug: team.slug, description: team.description, privacy: team.privacy, created_at: team.created_at,
      members, repos, viewer: { can_manage: await canManageTeam(ctx.db, org, team, ctx.user.id), org_role: org.role },
    };
  });

  router.patch('/api/orgs/:org/teams/:team', async (ctx) => {
    const org = await loadOrg(ctx, 'member');
    const team = await findTeam(ctx.db, org, ctx.params.team);
    if (!(await canManageTeam(ctx.db, org, team, ctx.user.id))) throw forbidden('Only owners and team maintainers can edit this team.');
    const body = await ctx.body();
    const v = new Validator();
    const description = 'description' in body ? v.text('description', body.description, 300) : team.description;
    const privacy = 'privacy' in body ? v.oneOf('privacy', body.privacy, ['visible', 'secret']) : team.privacy;
    v.assert();
    await ctx.db.query(`UPDATE teams SET description = $2, privacy = $3 WHERE id = $1`, [team.id, description, privacy]);
    return { ok: true };
  });

  router.delete('/api/orgs/:org/teams/:team', async (ctx) => {
    const org = await loadOrg(ctx, 'owner');
    const team = await findTeam(ctx.db, org, ctx.params.team);
    await ctx.db.query(`DELETE FROM teams WHERE id = $1`, [team.id]);
    await audit(ctx.db, ctx, 'org.team_delete', { meta: { org: org.login, team: team.slug } });
    return { ok: true };
  });

  router.put('/api/orgs/:org/teams/:team/members/:username', async (ctx) => {
    const org = await loadOrg(ctx, 'member');
    const team = await findTeam(ctx.db, org, ctx.params.team);
    if (!(await canManageTeam(ctx.db, org, team, ctx.user.id))) throw forbidden('Only owners and team maintainers can change members.');
    const body = await ctx.body();
    const v = new Validator();
    const role = v.oneOf('role', body.role ?? 'member', ['member', 'maintainer']);
    v.assert();
    const u = await ctx.db.one(`SELECT id, username FROM users WHERE lower(username) = lower($1)`, [ctx.params.username]);
    if (!u || !(await orgRole(ctx.db, org.id, u.id))) throw unprocessable('Only members of the organization can join its teams.');
    await ctx.db.query(
      `INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, $3)
       ON CONFLICT (team_id, user_id) DO UPDATE SET role = EXCLUDED.role`, [team.id, u.id, role]);
    return { username: u.username, role };
  });

  router.delete('/api/orgs/:org/teams/:team/members/:username', async (ctx) => {
    const org = await loadOrg(ctx, 'member');
    const team = await findTeam(ctx.db, org, ctx.params.team);
    const u = await ctx.db.one(`SELECT id FROM users WHERE lower(username) = lower($1)`, [ctx.params.username]);
    if (!u) throw notFound('User not found');
    if (u.id !== ctx.user.id && !(await canManageTeam(ctx.db, org, team, ctx.user.id))) throw forbidden('Only owners and team maintainers can change members.');
    await ctx.db.query(`DELETE FROM team_members WHERE team_id = $1 AND user_id = $2`, [team.id, u.id]);
    return { ok: true };
  });

  // Grant a team access to one of the organization's repositories (owners only).
  router.put('/api/orgs/:org/teams/:team/repos/:repo', async (ctx) => {
    const org = await loadOrg(ctx, 'owner');
    const team = await findTeam(ctx.db, org, ctx.params.team);
    const body = await ctx.body();
    const v = new Validator();
    const permission = v.oneOf('permission', body.permission ?? 'read', REPO_PERMS);
    v.assert();
    const repo = await ctx.db.one(`SELECT id, name FROM repositories WHERE namespace_id = $1 AND lower(name) = lower($2)`, [org.namespace_id, ctx.params.repo]);
    if (!repo) throw notFound('Repository not found in this organization');
    await ctx.db.query(
      `INSERT INTO team_repositories (team_id, repo_id, permission) VALUES ($1, $2, $3)
       ON CONFLICT (team_id, repo_id) DO UPDATE SET permission = EXCLUDED.permission`, [team.id, repo.id, permission]);
    await audit(ctx.db, ctx, 'org.team_repo', { meta: { org: org.login, team: team.slug, repo: repo.name, permission } });
    return { repo: repo.name, permission };
  });

  router.delete('/api/orgs/:org/teams/:team/repos/:repo', async (ctx) => {
    const org = await loadOrg(ctx, 'owner');
    const team = await findTeam(ctx.db, org, ctx.params.team);
    await ctx.db.query(
      `DELETE FROM team_repositories WHERE team_id = $1 AND repo_id = (SELECT id FROM repositories WHERE namespace_id = $2 AND lower(name) = lower($3))`,
      [team.id, org.namespace_id, ctx.params.repo]);
    return { ok: true };
  });

  // Organizations the signed-in user belongs to (owner selector, dashboard).
  router.get('/api/user/orgs', async (ctx) => {
    const me = ctx.requireUser();
    return ctx.db.many(
      `SELECT o.login, o.display_name, m.role, o.members_can_create_repos FROM org_members m JOIN organizations o ON o.id = m.org_id
        WHERE m.user_id = $1 ORDER BY lower(o.login)`, [me.id]);
  });
}

async function assertAnotherOwner(db, orgId, userId) {
  const row = await db.one(`SELECT count(*) AS c FROM org_members WHERE org_id = $1 AND role = 'owner' AND user_id <> $2`, [orgId, userId]);
  if (!row.c) throw unprocessable('An organization must keep at least one owner.');
}
