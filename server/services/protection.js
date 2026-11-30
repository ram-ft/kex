import fs from 'node:fs';
import path from 'node:path';
import { hooksDir } from '../git/storage.js';

// Columns of a rule that still apply (pull request options were removed).
export const RULE_COLUMNS = 'id, pattern, block_force_push, block_deletion, created_at';

// Branch protection: glob patterns where * matches within a path segment and ** across.
export function globToRegex(pattern) {
  let re = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '*' && pattern[i + 1] === '*') { re += '.*'; i++; }
    else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

export async function listRules(db, repoId) {
  return db.many(
    `SELECT ${RULE_COLUMNS}
       FROM branch_protections WHERE repo_id = $1 ORDER BY id`, [repoId]);
}

export function ruleFor(rules, branch) {
  return rules.find((r) => globToRegex(r.pattern).test(branch)) || null;
}

export async function ruleForBranch(db, repoId, branch) {
  return ruleFor(await listRules(db, repoId), branch);
}

// Installs the KEX-owned hooks directory used by every repository (core.hooksPath).
export function installHooks(dataDir) {
  const dir = hooksDir(dataDir);
  fs.mkdirSync(dir, { recursive: true });
  const script = path.resolve(import.meta.dirname, '..', 'git', 'hooks', 'pre-receive.js').replace(/\\/g, '/');
  const hook = `#!/bin/sh
# Installed by KEX. Branch protection rules arrive in KEX_PROTECTION.
[ -z "$KEX_PROTECTION" ] && exit 0
exec node "${script}"
`;
  const file = path.join(dir, 'pre-receive');
  if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== hook) fs.writeFileSync(file, hook, { mode: 0o755 });
  return dir;
}
