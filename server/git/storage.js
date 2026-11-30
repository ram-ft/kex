import path from 'node:path';
import fs from 'node:fs';

// Repositories are stored by numeric id, never by user-supplied name:
//   <dataDir>/repos/<id mod 100>/<id>.git
// Renames and transfers therefore never touch the disk, and no request
// value ever becomes part of a filesystem path.
export function repoRelPath(id) {
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('invalid repository id');
  return `${String(id % 100).padStart(2, '0')}/${id}.git`;
}

export function reposRoot(dataDir) {
  return path.join(dataDir, 'repos');
}

export function repoDir(dataDir, id) {
  return path.join(reposRoot(dataDir), ...repoRelPath(id).split('/'));
}

export function wikiDir(dataDir, id) {
  return repoDir(dataDir, id).replace(/\.git$/, '.wiki.git');
}

export function hooksDir(dataDir) {
  return path.join(dataDir, 'git-hooks');
}

export async function removeRepoDir(dataDir, id) {
  await fs.promises.rm(repoDir(dataDir, id), { recursive: true, force: true });
  await fs.promises.rm(wikiDir(dataDir, id), { recursive: true, force: true });
}
