// Backup of Git repositories, wikis and uploaded files to Supabase Storage, and restore
// on startup.
//
// Why: free hosts such as Render's free plan have no lasting disk, so every restart starts
// from an empty data directory. The database lives in PostgreSQL (e.g. Supabase), but Git
// repositories are files. With backups on, KEX keeps a copy of each repository (as one
// "git bundle" file) and of each upload in a private Storage bucket, and rebuilds missing
// ones before it starts serving.
//
//   bucket/repos/<id>.bundle    the repository (all branches and tags)
//   bucket/wikis/<id>.bundle    its wiki
//   bucket/objects/<key>        uploaded files (avatars, release assets, packages)
//
// Uploads use the project's *secret* key, which stays on the server (never in the browser).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { git, gitRaw, initBare, setHead } from '../git/git.js';
import { repoDir, wikiDir, hooksDir } from '../git/storage.js';
import { enqueue } from '../workers/queue.js';

let active = false;
export const backupActive = () => active;

/** Queues a backup job if backups are on; a no-op otherwise. Never throws. */
export async function queueBackup(db, payload) {
  if (!active) return;
  try { await enqueue(db, 'backup.run', payload); } catch { /* a missed backup is retried by the next change */ }
}

export function backupConfigured(config) {
  return Boolean(config.backup?.enabled && config.supabase.url && config.backup.serviceKey);
}

export function createBackup({ config, db, log }) {
  if (!backupConfigured(config)) return null;
  active = true;
  const base = `${config.supabase.url}/storage/v1`;
  const bucket = config.backup.bucket;
  const key = config.backup.serviceKey;
  // New-style keys (sb_secret_…) go in "apikey" only; legacy JWT keys also as a Bearer token.
  const auth = key.startsWith('eyJ') ? { apikey: key, Authorization: `Bearer ${key}` } : { apikey: key };
  const enc = (p) => p.split('/').map(encodeURIComponent).join('/');

  async function call(method, url, { body, headers = {}, timeout = 120_000 } = {}) {
    const res = await fetch(base + url, { method, headers: { ...auth, ...headers }, body, redirect: 'error', signal: AbortSignal.timeout(timeout) });
    return res;
  }

  async function ensureBucket() {
    const res = await call('POST', '/bucket', {
      body: JSON.stringify({ id: bucket, name: bucket, public: false }),
      headers: { 'Content-Type': 'application/json' },
    });
    if (res.ok) { log.info(`backup: created private bucket ${bucket}`); return; }
    const text = await res.text();
    if (/already exists|Duplicate|409/i.test(text) || res.status === 409) return;
    throw new Error(`backup: cannot use bucket "${bucket}" (${res.status}): ${text.slice(0, 200)}`);
  }

  // The bucket must exist before the first upload; create it once, lazily.
  let bucketReady = null;
  const ready = () => (bucketReady ||= ensureBucket().catch((err) => { bucketReady = null; throw err; }));

  async function upload(objectPath, data) {
    await ready();
    const res = await call('POST', `/object/${bucket}/${enc(objectPath)}`, {
      body: data, headers: { 'Content-Type': 'application/octet-stream', 'x-upsert': 'true' },
    });
    if (!res.ok) throw new Error(`backup: upload of ${objectPath} failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
  }

  async function download(objectPath) {
    const res = await call('GET', `/object/${bucket}/${enc(objectPath)}`);
    if (res.status === 404 || res.status === 400) return null; // Storage answers "not found" as 400 or 404
    if (!res.ok) throw new Error(`backup: download of ${objectPath} failed (${res.status})`);
    return Buffer.from(await res.arrayBuffer());
  }

  async function remove(paths) {
    if (!paths.length) return;
    await call('DELETE', `/object/${bucket}`, { body: JSON.stringify({ prefixes: paths }), headers: { 'Content-Type': 'application/json' } });
  }

  async function list(prefix) {
    const out = [];
    for (let offset = 0; ; offset += 1000) {
      const res = await call('POST', `/object/list/${bucket}`, {
        body: JSON.stringify({ prefix, limit: 1000, offset, sortBy: { column: 'name', order: 'asc' } }),
        headers: { 'Content-Type': 'application/json' },
      });
      if (!res.ok) throw new Error(`backup: listing ${prefix} failed (${res.status})`);
      const page = await res.json();
      out.push(...page);
      if (page.length < 1000) return out;
    }
  }

  const tmpFile = () => path.join(os.tmpdir(), `kex-bundle-${crypto.randomBytes(8).toString('hex')}.bundle`);
  const objectFile = (k) => path.join(config.dataDir, 'objects', ...k.split('/'));

  // ── Backing up ──
  async function backupGit(dir, objectPath) {
    if (!fs.existsSync(dir)) return;
    const refs = (await git(dir, ['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/tags'])).trim();
    if (!refs) { await remove([objectPath]); return; } // empty repository: nothing to keep
    const file = tmpFile();
    try {
      const r = await gitRaw(dir, ['bundle', 'create', '--quiet', file, '--branches', '--tags']);
      if (r.code !== 0) throw new Error(`git bundle failed: ${r.stderr}`);
      await upload(objectPath, await fs.promises.readFile(file));
    } finally {
      await fs.promises.rm(file, { force: true });
    }
  }

  /** Runs one backup job: { repoId, kind: 'repo' | 'wiki' | 'delete' } or { key, action: 'put' | 'delete' }. */
  async function run(job) {
    if (job.key) {
      if (!/^[a-z0-9-]+\/[0-9a-f-]{36}$/.test(job.key)) return;
      if (job.action === 'delete') return remove([`objects/${job.key}`]);
      const file = objectFile(job.key);
      if (fs.existsSync(file)) await upload(`objects/${job.key}`, await fs.promises.readFile(file));
      return;
    }
    const id = Number(job.repoId);
    if (!Number.isSafeInteger(id) || id < 1) return;
    if (job.kind === 'delete') return remove([`repos/${id}.bundle`, `wikis/${id}.bundle`]);
    if (job.kind === 'wiki') return backupGit(wikiDir(config.dataDir, id), `wikis/${id}.bundle`);
    return backupGit(repoDir(config.dataDir, id), `repos/${id}.bundle`);
  }

  // ── Restoring ──
  async function restoreGit(dir, objectPath, defaultBranch) {
    const data = await download(objectPath);
    await initBare(dir, { defaultBranch, hooksDir: hooksDir(config.dataDir) });
    if (!data) return false;
    const file = tmpFile();
    try {
      await fs.promises.writeFile(file, data);
      const r = await gitRaw(dir, ['fetch', '--quiet', file, '+refs/heads/*:refs/heads/*', '+refs/tags/*:refs/tags/*']);
      if (r.code !== 0) throw new Error(`restoring ${objectPath} failed: ${r.stderr}`);
      await setHead(dir, defaultBranch).catch(() => {});
      return true;
    } finally {
      await fs.promises.rm(file, { force: true });
    }
  }

  /** Rebuilds repositories, wikis and uploads that exist in the database but not on disk. */
  async function restore() {
    await ensureBucket();
    const started = Date.now();
    const repos = await db.many(`SELECT id, default_branch, has_wiki FROM repositories ORDER BY id`);
    let restored = 0;
    let missing = 0;
    for (const r of repos) {
      const dir = repoDir(config.dataDir, r.id);
      if (!fs.existsSync(dir)) {
        if (await restoreGit(dir, `repos/${r.id}.bundle`, r.default_branch || 'main')) restored++; else missing++;
      }
      const wdir = wikiDir(config.dataDir, r.id);
      if (r.has_wiki && !fs.existsSync(wdir)) {
        const data = await download(`wikis/${r.id}.bundle`);
        if (data) {
          await fs.promises.rm(wdir, { recursive: true, force: true });
          const file = tmpFile();
          try {
            await fs.promises.writeFile(file, data);
            await initBare(wdir, { defaultBranch: 'main', hooksDir: hooksDir(config.dataDir) });
            await gitRaw(wdir, ['fetch', '--quiet', file, '+refs/heads/*:refs/heads/*']);
          } finally { await fs.promises.rm(file, { force: true }); }
        }
      }
    }
    let files = 0;
    for (const folder of await list('objects/')) {
      if (folder.id) continue; // folders have no id
      for (const item of await list(`objects/${folder.name}/`)) {
        if (!item.id) continue;
        const k = `${folder.name}/${item.name}`;
        const file = objectFile(k);
        if (fs.existsSync(file)) continue;
        const data = await download(`objects/${k}`);
        if (!data) continue;
        await fs.promises.mkdir(path.dirname(file), { recursive: true });
        await fs.promises.writeFile(file, data);
        files++;
      }
    }
    log.info(`backup: restore finished in ${Date.now() - started} ms`, { repos: repos.length, restored, empty: missing, files });
    return { repos: repos.length, restored, empty: missing, files };
  }

  /** Backs up everything once (used after turning backups on for an existing install). */
  async function backupAll() {
    await ensureBucket();
    for (const r of await db.many(`SELECT id, has_wiki FROM repositories ORDER BY id`)) {
      await run({ repoId: r.id, kind: 'repo' });
      if (r.has_wiki) await run({ repoId: r.id, kind: 'wiki' });
    }
  }

  return { run, restore, backupAll, ensureBucket };
}
