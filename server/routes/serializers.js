// Public shapes returned by the API. Never include emails, hashes or secrets here.

export const REPO_COLUMNS = `r.id, n.name AS owner, r.name, r.description, r.visibility, r.is_archived,
  r.fork_parent_id, r.stars_count, r.forks_count, r.primary_language, r.updated_at, r.pushed_at`;

export function repo(r) {
  return {
    id: r.id,
    owner: r.owner,
    name: r.name,
    full_name: `${r.owner}/${r.name}`,
    description: r.description,
    visibility: r.visibility,
    is_archived: r.is_archived,
    is_fork: r.fork_parent_id !== null && r.fork_parent_id !== undefined,
    stars_count: r.stars_count,
    forks_count: r.forks_count,
    primary_language: r.primary_language,
    updated_at: r.updated_at,
    pushed_at: r.pushed_at,
  };
}

export function userSummary(u) {
  return {
    id: u.id,
    username: u.username,
    display_name: u.display_name,
    bio: u.bio,
  };
}
