// Central repository visibility rules. Every query that lists or loads
// repositories MUST use repoVisibleSql() so private repositories never leak.
//
// A private repository is visible to:
//   - its owning user
//   - direct collaborators
//   - members of the owning organization
//   - members of a team granted access
//
// `r` is the repositories alias, `n` the namespaces alias, `$p` the viewer id
// placeholder (may be NULL for anonymous viewers).
export function repoVisibleSql(p, r = 'r', n = 'n') {
  return `(${r}.visibility = 'public' OR (${p}::bigint IS NOT NULL AND (
      EXISTS (SELECT 1 FROM users vu WHERE vu.namespace_id = ${r}.namespace_id AND vu.id = ${p}::bigint)
   OR EXISTS (SELECT 1 FROM repository_collaborators rc WHERE rc.repo_id = ${r}.id AND rc.user_id = ${p}::bigint)
   OR EXISTS (SELECT 1 FROM organizations o JOIN org_members om ON om.org_id = o.id
               WHERE o.namespace_id = ${r}.namespace_id AND om.user_id = ${p}::bigint)
   OR EXISTS (SELECT 1 FROM team_repositories tr JOIN team_members tm ON tm.team_id = tr.team_id
               WHERE tr.repo_id = ${r}.id AND tm.user_id = ${p}::bigint)
  )))`;
}

export const PERMISSION_LEVELS = ['none', 'read', 'triage', 'write', 'maintain', 'admin'];
export const atLeast = (have, need) => PERMISSION_LEVELS.indexOf(have) >= PERMISSION_LEVELS.indexOf(need);
