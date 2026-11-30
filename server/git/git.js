import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

// Every git invocation goes through execFile/spawn with an argument array:
// no shell, so user input can never become a command. Revisions are passed
// after --end-of-options and paths after "--", so they can't become options.

export const ZERO_OID = '0000000000000000000000000000000000000000';
const SHA_RE = /^[0-9a-f]{40}$/;

export class GitError extends Error {
  constructor(message, stderr = '') {
    super(message);
    this.stderr = stderr;
  }
}

// An empty file used as git's global config, so host-level settings never
// leak into repository operations (os.devNull is not readable on Windows).
const EMPTY_CONFIG = path.join(os.tmpdir(), 'kex-empty.gitconfig');
try { if (!fs.existsSync(EMPTY_CONFIG)) fs.writeFileSync(EMPTY_CONFIG, ''); } catch { /* best effort */ }

function baseEnv(extra = {}) {
  return {
    PATH: process.env.PATH,
    SYSTEMROOT: process.env.SYSTEMROOT, // required by git on Windows
    HOME: os.tmpdir(),
    LANG: 'C',
    LC_ALL: 'C',
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: EMPTY_CONFIG,
    ...extra,
  };
}

// Caps concurrent git processes so load spikes queue instead of forking without bound.
const MAX_GIT = Number(process.env.KEX_GIT_CONCURRENCY) || Math.max(4, os.cpus().length * 2);
let activeGit = 0;
const gitQueue = [];
async function withGitSlot(fn) {
  if (activeGit >= MAX_GIT) await new Promise((resolve) => gitQueue.push(resolve));
  activeGit++;
  try {
    return await fn();
  } finally {
    activeGit--;
    gitQueue.shift()?.();
  }
}
export const gitStats = () => ({ active: activeGit, queued: gitQueue.length, max: MAX_GIT });

export function git(gitDir, args, opts = {}) {
  return withGitSlot(() => gitOnce(gitDir, args, opts));
}

function gitOnce(gitDir, args, { input, env, maxBuffer = 64 * 1024 * 1024, timeout = 30_000, encoding = 'utf8' } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile('git', ['--git-dir', gitDir, ...args], {
      env: baseEnv(env), maxBuffer, timeout, encoding: encoding === 'buffer' ? 'buffer' : 'utf8', windowsHide: true,
    }, (err, stdout, stderr) => {
      if (err) return reject(Object.assign(new GitError(`git ${args[0]} failed: ${String(stderr || err.message).trim()}`, String(stderr)), { code: err.code }));
      resolve(stdout);
    });
    if (input !== undefined) child.stdin.end(input);
  });
}

// Spawn for streaming output (archives). Caller handles the process.
export function gitSpawn(gitDir, args) {
  return spawn('git', ['--git-dir', gitDir, ...args], { env: baseEnv(), windowsHide: true });
}

export function gitEnv(extra) { return baseEnv(extra); }

// ───────────── Validation ─────────────

// Mirrors git check-ref-format rules for branch names (plus a length cap).
export function isValidBranchName(name) {
  if (typeof name !== 'string' || !name || name.length > 200) return false;
  if (name.startsWith('-') || name.startsWith('/') || name.endsWith('/') || name.endsWith('.') || name.endsWith('.lock')) return false;
  if (name === '@' || name.includes('..') || name.includes('//') || name.includes('@{')) return false;
  if (/[\x00-\x20\x7f~^:?*[\\]/.test(name)) return false;
  return name.split('/').every((part) => part && !part.startsWith('.') && !part.endsWith('.lock'));
}

// Repository-relative file path: no empty, ".", ".." or ".git" segments, no NUL/backslash.
export function normalizeRepoPath(p, { allowEmpty = false } = {}) {
  if (typeof p !== 'string') return null;
  const trimmed = p.replace(/^\/+|\/+$/g, '');
  if (!trimmed) return allowEmpty ? '' : null;
  if (trimmed.length > 1024 || /[\x00-\x1f\x7f\\]/.test(trimmed)) return null;
  const parts = trimmed.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || part.toLowerCase() === '.git') return null;
  }
  return parts.join('/');
}

// ───────────── Repository lifecycle ─────────────

export async function initBare(gitDir, { defaultBranch, hooksDir }) {
  fs.mkdirSync(path.dirname(gitDir), { recursive: true });
  await new Promise((resolve, reject) => {
    execFile('git', ['init', '--bare', '--quiet', `--initial-branch=${defaultBranch}`, gitDir],
      { env: baseEnv(), windowsHide: true }, (err, _o, stderr) => (err ? reject(new GitError(`git init failed: ${stderr}`)) : resolve()));
  });
  // Hooks come only from a KEX-owned (empty) directory; reject corrupt objects on push.
  fs.mkdirSync(hooksDir, { recursive: true });
  await git(gitDir, ['config', 'core.hooksPath', hooksDir]);
  await git(gitDir, ['config', 'receive.fsckObjects', 'true']);
  await git(gitDir, ['config', 'http.receivepack', 'true']);
  await git(gitDir, ['config', 'uploadpack.allowFilter', 'true']);
}

export async function setHead(gitDir, branch) {
  await git(gitDir, ['symbolic-ref', 'HEAD', `refs/heads/${branch}`]);
}

// ───────────── Reading ─────────────

export async function resolveCommit(gitDir, rev) {
  if (typeof rev !== 'string' || !rev || rev.length > 256 || rev.startsWith('-')) return null;
  try {
    const out = await git(gitDir, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${rev}^{commit}`]);
    const sha = out.trim();
    return SHA_RE.test(sha) ? sha : null;
  } catch {
    return null;
  }
}

// Branch/tag lists change only on pushes, web commits, merges and branch edits,
// all of which call invalidateRefs(); the TTL is a safety net.
const refsCache = new Map();
const REFS_TTL_MS = 60_000;
export function cachedRefs(gitDir) {
  const hit = refsCache.get(gitDir);
  if (hit && Date.now() - hit.at < REFS_TTL_MS) return hit.promise;
  const promise = listRefs(gitDir);
  refsCache.set(gitDir, { at: Date.now(), promise });
  promise.catch(() => refsCache.delete(gitDir));
  if (refsCache.size > 5000) refsCache.delete(refsCache.keys().next().value);
  return promise;
}
export function invalidateRefs(gitDir) {
  refsCache.delete(gitDir);
}

export async function listRefs(gitDir) {
  const out = await git(gitDir, ['for-each-ref', '--format=%(refname)%00%(objectname)%00%(*objectname)%00%(committerdate:unix)%00%(*committerdate:unix)%00%(subject)', 'refs/heads', 'refs/tags']);
  const branches = [];
  const tags = [];
  for (const line of out.split('\n')) {
    if (!line) continue;
    const [ref, oid, peeled, date, peeledDate, subject] = line.split('\0');
    if (ref.startsWith('refs/heads/')) branches.push({ name: ref.slice(11), sha: oid, date: Number(date) * 1000 || null, subject });
    else tags.push({ name: ref.slice(10), sha: peeled || oid, date: Number(peeledDate || date) * 1000 || null });
  }
  branches.sort((a, b) => (b.date || 0) - (a.date || 0));
  tags.sort((a, b) => (b.date || 0) - (a.date || 0));
  return { branches, tags };
}

const COMMIT_FMT = '%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%cn%x1f%ce%x1f%ct%x1f%s%x1f%b%x1e';

function parseCommits(out) {
  return out.split('\x1e').map((s) => s.replace(/^\n/, '')).filter(Boolean).map((rec) => {
    const [sha, parents, an, ae, at, cn, ce, ct, subject, body] = rec.split('\x1f');
    return {
      sha, parents: parents ? parents.split(' ') : [],
      author: { name: an, email: ae, date: new Date(Number(at) * 1000).toISOString() },
      committer: { name: cn, email: ce, date: new Date(Number(ct) * 1000).toISOString() },
      subject, body: (body || '').trim(),
    };
  });
}

export async function log(gitDir, sha, { path: p = '', skip = 0, limit = 30 } = {}) {
  const args = ['log', `--format=${COMMIT_FMT}`, `--skip=${skip}`, `-n`, String(limit), '--end-of-options', sha];
  if (p) args.push('--', p);
  return parseCommits(await git(gitDir, args));
}

export async function countCommits(gitDir, sha, p = '') {
  const args = ['rev-list', '--count', '--end-of-options', sha];
  if (p) args.push('--', p);
  return Number((await git(gitDir, args)).trim());
}

export async function getCommit(gitDir, sha) {
  const [c] = parseCommits(await git(gitDir, ['log', '-n', '1', `--format=${COMMIT_FMT}`, '--end-of-options', sha]));
  return c || null;
}

// Returns the object type at sha:path ('tree' | 'blob' | 'commit') or null.
export async function objectType(gitDir, sha, p) {
  try {
    return (await git(gitDir, ['cat-file', '-t', '--end-of-options', p ? `${sha}:${p}` : `${sha}^{tree}`])).trim();
  } catch {
    return null;
  }
}

export async function lsTree(gitDir, sha, p = '') {
  const out = await git(gitDir, ['ls-tree', '-l', '-z', '--end-of-options', p ? `${sha}:${p}` : `${sha}^{tree}`]);
  const entries = out.split('\0').filter(Boolean).map((line) => {
    const tab = line.indexOf('\t');
    const [mode, type, oid, size] = line.slice(0, tab).split(/\s+/);
    const name = line.slice(tab + 1);
    return { name, path: p ? `${p}/${name}` : name, mode, type: type === 'commit' ? 'submodule' : type, sha: oid, size: size === '-' ? null : Number(size) };
  });
  entries.sort((a, b) => (a.type === 'tree') === (b.type === 'tree') ? a.name.localeCompare(b.name) : a.type === 'tree' ? -1 : 1);
  return entries;
}

// For each entry in a directory, the most recent commit that touched it.
// One `git log` walk, capped, instead of one process per entry.
export async function lastCommitsForEntries(gitDir, sha, dir, names) {
  const wanted = new Set(names);
  const found = {};
  if (!wanted.size) return found;
  const args = ['log', '--format=%x1e%H%x1f%an%x1f%ae%x1f%at%x1f%s', '--name-only', '--no-renames', '-z', '-n', '2000', '--end-of-options', sha, '--'];
  args.push(dir || '.');
  const out = await git(gitDir, args, { timeout: 20_000 });
  const prefix = dir ? `${dir}/` : '';
  for (const rec of out.split('\x1e')) {
    if (!rec) continue;
    // With -z the header is NUL-terminated and file names are NUL-separated.
    const parts = rec.split('\0');
    const [csha, an, ae, at, subject] = parts[0].split('\x1f');
    const commit = { sha: csha, author: { name: an, email: ae }, date: new Date(Number(at) * 1000).toISOString(), subject };
    for (const raw of parts.slice(1)) {
      const f = raw.replace(/^\n/, '');
      if (!f || !f.startsWith(prefix)) continue;
      const top = f.slice(prefix.length).split('/')[0];
      if (wanted.has(top) && !found[top]) {
        found[top] = commit;
        wanted.delete(top);
      }
    }
    if (!wanted.size) break;
  }
  return found;
}

export async function blobSize(gitDir, sha, p) {
  return Number((await git(gitDir, ['cat-file', '-s', '--end-of-options', `${sha}:${p}`])).trim());
}

// Reads a blob in one process; returns content null when it exceeds maxBytes.
export async function readBlob(gitDir, sha, p, maxBytes = 100 * 1024 * 1024) {
  try {
    const content = await git(gitDir, ['cat-file', 'blob', '--end-of-options', `${sha}:${p}`], { encoding: 'buffer', maxBuffer: maxBytes });
    return { size: content.length, content };
  } catch (err) {
    if (err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return { size: await blobSize(gitDir, sha, p), content: null };
    throw err;
  }
}

export function isBinary(buf) {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

export async function listFiles(gitDir, sha, limit = 20000) {
  const out = await git(gitDir, ['ls-tree', '-r', '--name-only', '-z', '--end-of-options', sha]);
  const files = out.split('\0').filter(Boolean);
  return { files: files.slice(0, limit), truncated: files.length > limit };
}

// ───────────── Diffs ─────────────

export async function diffCommit(gitDir, sha, { maxBytes = 2 * 1024 * 1024 } = {}) {
  const commit = await getCommit(gitDir, sha);
  return { commit, ...(await diffRange(gitDir, commit.parents[0] || null, sha, { maxBytes })) };
}

// Diff between two commits (base may be null for a root commit).
export async function diffRange(gitDir, base, sha, { maxBytes = 2 * 1024 * 1024 } = {}) {
  // Two passes keep parsing simple: numstat for totals, then the patch.
  const statArgs = ['diff-tree', '-r', '--numstat', '-z', '--find-renames', '--no-commit-id'];
  const patchArgs = ['diff-tree', '-p', '-r', '--no-color', '--find-renames', '--no-commit-id'];
  if (!base) { statArgs.push('--root'); patchArgs.push('--root'); }
  statArgs.push('--end-of-options');
  patchArgs.push('--end-of-options');
  if (base) { statArgs.push(base, sha); patchArgs.push(base, sha); } else { statArgs.push(sha); patchArgs.push(sha); }
  const [stat, patch] = await Promise.all([
    git(gitDir, statArgs),
    gitHead(gitDir, patchArgs, maxBytes * 4),
  ]);
  const files = parseDiff(patch.text, maxBytes);
  // A huge commit (e.g. a multi-megabyte generated file) is cut short rather than failing.
  if (patch.truncated && files.length) files[files.length - 1].truncated = true;
  return { files, stats: parseNumstat(stat), truncated: patch.truncated };
}

// Runs git and keeps at most `limit` bytes of stdout, stopping git once it has produced that much.
function gitHead(gitDir, args, limit) {
  return withGitSlot(() => new Promise((resolve, reject) => {
    const child = gitSpawn(gitDir, args);
    const chunks = [];
    let size = 0;
    let truncated = false;
    let stderr = '';
    const timer = setTimeout(() => child.kill(), 30_000);
    child.stdout.on('data', (c) => {
      if (truncated) return;
      if (size + c.length > limit) {
        chunks.push(c.subarray(0, limit - size));
        size = limit;
        truncated = true;
        child.kill();
        return;
      }
      chunks.push(c);
      size += c.length;
    });
    child.stderr.on('data', (d) => { if (stderr.length < 2000) stderr += d; });
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0 && !truncated) return reject(new GitError(`git ${args[0]} failed: ${stderr.trim() || `exit ${code}`}`, stderr));
      let text = Buffer.concat(chunks).toString('utf8');
      if (truncated) text = text.slice(0, text.lastIndexOf('\n') + 1); // drop the cut-off partial line
      resolve({ text, truncated });
    });
  }));
}

function parseNumstat(out) {
  let additions = 0;
  let deletions = 0;
  let files = 0;
  const parts = out.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const m = /^(\d+|-)\t(\d+|-)\t(.*)$/.exec(parts[i]);
    if (!m) continue;
    files++;
    if (m[1] !== '-') additions += Number(m[1]);
    if (m[2] !== '-') deletions += Number(m[2]);
    if (m[3] === '') i += 2; // rename: two following path fields
  }
  return { files, additions, deletions };
}

// Parses unified diff text into [{ path, old_path, status, binary, additions, deletions, hunks: [{ header, lines: [{ type, old, new, text }] }] }]
export function parseDiff(text, maxBytes = Infinity) {
  const files = [];
  let file = null;
  let hunk = null;
  let oldLine = 0;
  let newLine = 0;
  let budget = maxBytes;
  const unquote = (s) => (s.startsWith('"') ? JSON.parse(s) : s);
  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git ')) {
      file = { path: '', old_path: '', status: 'modified', binary: false, additions: 0, deletions: 0, hunks: [], truncated: false };
      files.push(file);
      hunk = null;
      continue;
    }
    if (!file) continue;
    if (!hunk) {
      if (line.startsWith('new file mode')) file.status = 'added';
      else if (line.startsWith('deleted file mode')) file.status = 'removed';
      else if (line.startsWith('rename from ')) { file.status = 'renamed'; file.old_path = unquote(line.slice(12)); }
      else if (line.startsWith('rename to ')) file.path = unquote(line.slice(10));
      else if (line.startsWith('--- ')) { const p = unquote(line.slice(4)); if (p !== '/dev/null') file.old_path = file.old_path || p.replace(/^a\//, ''); }
      else if (line.startsWith('+++ ')) { const p = unquote(line.slice(4)); if (p !== '/dev/null') file.path = p.replace(/^b\//, ''); }
      else if (line.startsWith('Binary files ')) {
        file.binary = true;
        const m = /^Binary files (?:a\/(.+)|\/dev\/null) and (?:b\/(.+)|\/dev\/null) differ$/.exec(line);
        if (m) { file.old_path = m[1] || ''; file.path = m[2] || m[1] || ''; }
      }
    }
    const hm = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(line);
    if (hm) {
      oldLine = Number(hm[1]);
      newLine = Number(hm[2]);
      hunk = { header: line, lines: [] };
      if (budget > 0) file.hunks.push(hunk); else file.truncated = true;
      continue;
    }
    if (!hunk) continue;
    const c = line[0];
    if (c === '+') { file.additions++; push({ type: 'add', old: null, new: newLine++, text: line.slice(1) }); }
    else if (c === '-') { file.deletions++; push({ type: 'del', old: oldLine++, new: null, text: line.slice(1) }); }
    else if (c === ' ') push({ type: 'ctx', old: oldLine++, new: newLine++, text: line.slice(1) });
    else if (c === '\\') push({ type: 'meta', old: null, new: null, text: line });
  }
  for (const f of files) { if (!f.path) f.path = f.old_path; if (f.status !== 'renamed') f.old_path = f.status === 'added' ? '' : f.path; }
  return files;

  function push(l) {
    budget -= l.text.length + 1;
    if (budget < 0) { file.truncated = true; return; }
    hunk.lines.push(l);
  }
}

// ───────────── Writing ─────────────

// Creates a commit on `branch` from a set of file changes, without a working tree.
// changes: [{ path, content: Buffer }] to add/update, [{ path, delete: true }] to remove.
// expectedParent: the branch tip the user was looking at (null for an empty repository).
// The ref update is a compare-and-swap, so concurrent edits fail instead of overwriting.
export async function commitChanges(gitDir, { branch, baseBranch, expectedParent, changes, message, author }) {
  const tmpIndex = path.join(os.tmpdir(), `kex-index-${crypto.randomBytes(8).toString('hex')}`);
  const env = { GIT_INDEX_FILE: tmpIndex };
  try {
    if (expectedParent) await git(gitDir, ['read-tree', '--end-of-options', expectedParent], { env });
    else await git(gitDir, ['read-tree', '--empty'], { env });
    // One NUL-separated --index-info batch: "<mode> <sha>\t<path>"; mode 0 removes
    // the entry (works in bare repositories, unlike --force-remove).
    const entries = [];
    for (const ch of changes) {
      if (ch.delete) entries.push(`0 ${ZERO_OID}\t${ch.path}`);
      else {
        const blob = (await git(gitDir, ['hash-object', '-w', '--stdin'], { input: ch.content })).trim();
        entries.push(`100644 ${blob}\t${ch.path}`);
      }
    }
    if (entries.length) await git(gitDir, ['update-index', '-z', '--index-info'], { env, input: entries.join('\0') + '\0' });
    const tree = (await git(gitDir, ['write-tree'], { env })).trim();
    if (expectedParent) {
      const parentTree = (await git(gitDir, ['rev-parse', '--end-of-options', `${expectedParent}^{tree}`])).trim();
      if (parentTree === tree) throw new GitError('No changes to commit');
    }
    const ident = {
      GIT_AUTHOR_NAME: author.name, GIT_AUTHOR_EMAIL: author.email,
      GIT_COMMITTER_NAME: author.name, GIT_COMMITTER_EMAIL: author.email,
    };
    const args = ['commit-tree', tree];
    if (expectedParent) args.push('-p', expectedParent);
    const sha = (await git(gitDir, args, { env: ident, input: message })).trim();
    const creatingBranch = branch !== baseBranch || !expectedParent;
    const old = creatingBranch ? ZERO_OID : expectedParent;
    await git(gitDir, ['update-ref', '-m', 'kex web commit', `refs/heads/${branch}`, sha, old]);
    return sha;
  } finally {
    fs.rm(tmpIndex, { force: true }, () => {});
  }
}

export async function createBranch(gitDir, name, sha) {
  await git(gitDir, ['update-ref', `refs/heads/${name}`, sha, ZERO_OID]);
}

export async function deleteBranch(gitDir, name, sha) {
  await git(gitDir, ['update-ref', '-d', `refs/heads/${name}`, sha]);
}

export async function shortlog(gitDir, sha) {
  const out = await git(gitDir, ['shortlog', '-sne', '--end-of-options', sha]);
  return out.split('\n').filter(Boolean).map((l) => {
    const m = /^\s*(\d+)\t(.*) <(.*)>$/.exec(l);
    return m ? { commits: Number(m[1]), name: m[2], email: m[3] } : null;
  }).filter(Boolean);
}

export async function revListCount(gitDir, from, to) {
  const args = ['rev-list', '--count', '--end-of-options', to];
  if (from && from !== ZERO_OID) args.push(`^${from}`);
  return Number((await git(gitDir, args)).trim());
}

// ───────────── Merging and cross-repository refs ─────────────

// Runs git and resolves with { code, stdout, stderr } instead of rejecting on a non-zero exit.
export function gitRaw(gitDir, args, opts = {}) {
  return withGitSlot(() => gitRawOnce(gitDir, args, opts));
}

function gitRawOnce(gitDir, args, { env, input, timeout = 60_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile('git', ['--git-dir', gitDir, ...args], {
      env: baseEnv(env), timeout, maxBuffer: 64 * 1024 * 1024, windowsHide: true,
    }, (err, stdout, stderr) => {
      if (err && typeof err.code !== 'number') return reject(new GitError(`git ${args[0]} failed: ${err.message}`, String(stderr)));
      resolve({ code: err ? err.code : 0, stdout: String(stdout), stderr: String(stderr) });
    });
    if (input !== undefined) child.stdin.end(input);
  });
}

export async function mergeBase(gitDir, a, b) {
  const r = await gitRaw(gitDir, ['merge-base', '--end-of-options', a, b]);
  return r.code === 0 ? r.stdout.trim() : null;
}

export async function isAncestor(gitDir, a, b) {
  const r = await gitRaw(gitDir, ['merge-base', '--is-ancestor', '--end-of-options', a, b]);
  return r.code === 0;
}

// Three-way merge without a working tree (git >= 2.38).
// Returns { clean: true, tree } or { clean: false, conflicts: [paths] }.
export async function mergeTree(gitDir, base, head) {
  const r = await gitRaw(gitDir, ['merge-tree', '--write-tree', '--name-only', '--no-messages', '--end-of-options', base, head]);
  const lines = r.stdout.split('\n');
  if (r.code === 0) return { clean: true, tree: lines[0].trim() };
  if (r.code === 1) return { clean: false, tree: lines[0].trim(), conflicts: [...new Set(lines.slice(1).filter(Boolean))] };
  throw new GitError(`git merge-tree failed: ${r.stderr.trim()}`, r.stderr);
}

export async function commitTree(gitDir, tree, parents, message, author) {
  const args = ['commit-tree', tree];
  for (const p of parents) args.push('-p', p);
  const ident = {
    GIT_AUTHOR_NAME: author.name, GIT_AUTHOR_EMAIL: author.email,
    GIT_COMMITTER_NAME: author.name, GIT_COMMITTER_EMAIL: author.email,
  };
  return (await git(gitDir, args, { env: ident, input: message })).trim();
}

// Compare-and-swap ref update; old may be ZERO_OID to require that the ref not exist.
export async function updateRef(gitDir, ref, sha, old) {
  const args = ['update-ref', ref, sha];
  if (old) args.push(old);
  await git(gitDir, args);
}

export async function deleteRef(gitDir, ref) {
  await gitRaw(gitDir, ['update-ref', '-d', ref]);
}

// Copies a branch from another local repository into a ref of this one.
export async function fetchRef(gitDir, fromDir, fromRef, toRef) {
  await git(gitDir, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', fromDir, `+${fromRef}:${toRef}`], { timeout: 120_000 });
}

// Full bare clone for forks. Objects are hard-linked when on the same disk,
// so forks are cheap and survive deletion of the parent.
export async function cloneBare(fromDir, toDir, hooksDir) {
  fs.mkdirSync(path.dirname(toDir), { recursive: true });
  await new Promise((resolve, reject) => {
    execFile('git', ['clone', '--bare', '--quiet', '--no-tags', fromDir, toDir], { env: baseEnv(), windowsHide: true, timeout: 300_000 },
      (err, _o, stderr) => (err ? reject(new GitError(`git clone failed: ${stderr}`, String(stderr))) : resolve()));
  });
  // Bring tags across explicitly and drop the origin remote.
  await git(toDir, ['fetch', '--quiet', fromDir, '+refs/tags/*:refs/tags/*']);
  await gitRaw(toDir, ['remote', 'remove', 'origin']);
  await git(toDir, ['config', 'core.hooksPath', hooksDir]);
  await git(toDir, ['config', 'receive.fsckObjects', 'true']);
  await git(toDir, ['config', 'http.receivepack', 'true']);
}
