import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startTestServer } from './helpers.js';

let t;
let tmp;
const PW = 'correct horse battery';
const clients = {};

function sh(args, cwd) {
  return new Promise((resolve, reject) => {
    execFile('git', ['-c', 'credential.helper=', '-c', 'init.defaultBranch=main', ...args], {
      cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', GIT_CONFIG_NOSYSTEM: '1' }, windowsHide: true,
    }, (err, stdout, stderr) => (err ? reject(Object.assign(err, { stderr })) : resolve(stdout)));
  });
}
const url = (who, repo) => {
  const base = new URL(t.base);
  return who ? `http://${who}:${encodeURIComponent(PW)}@${base.host}/${repo}.git` : `${t.base}/${repo}.git`;
};

before(async () => {
  t = await startTestServer();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kex-test-'));
  for (const name of ['owner', 'other', 'writer', 'reader']) {
    const c = t.client();
    const r = await c.post('/api/auth/register', { username: name, email: `${name}@example.test`, password: PW });
    assert.equal(r.status, 201);
    clients[name] = c;
  }
});
after(async () => {
  await t.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('create repository validates names and initialises git', async () => {
  const c = clients.owner;
  assert.equal((await c.post('/api/repos', { name: '../evil' })).status, 422);
  assert.equal((await c.post('/api/repos', { name: 'x.git' })).status, 422);
  assert.equal((await c.post('/api/repos', { name: 'docs.wiki' })).status, 422);
  assert.equal((await c.post('/api/repos', { name: 'kex.repo' })).status, 422, '".repo" is the clone-address suffix');
  assert.equal((await c.post('/api/repos', { name: 'legit' })).status, 201, 'names merely ending in "git" are fine');
  const r = await c.post('/api/repos', { name: 'demo', description: 'A demo', visibility: 'public', auto_init: true });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.is_empty, false);
  assert.equal((await c.post('/api/repos', { name: 'DEMO' })).status, 422, 'names are unique case-insensitively');
  const tree = await c.get('/api/repos/owner/demo/contents');
  assert.equal(tree.body.kind, 'tree');
  assert.deepEqual(tree.body.entries.map((e) => e.name), ['README.md']);
  assert.match(tree.body.readme.content, /# demo/);
  assert.equal(tree.body.entries[0].last_commit.subject, 'Initial commit');
});

test('web commits create, update and reject stale or unsafe writes', async () => {
  const c = clients.owner;
  const repo = await c.get('/api/repos/owner/demo/refs');
  const tip = repo.body.branches[0].sha;
  const created = await c.post('/api/repos/owner/demo/contents', {
    branch: 'main', path: 'src/app.js', content: 'console.log(1);\n', parent_sha: tip,
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  // Stale parent -> conflict instead of silently overwriting.
  const stale = await c.post('/api/repos/owner/demo/contents', { branch: 'main', path: 'b.txt', content: 'x', parent_sha: tip });
  assert.equal(stale.status, 409);
  for (const bad of ['../x', '.git/config', 'a//b', 'src/../../x', '/']) {
    const r = await c.post('/api/repos/owner/demo/contents', { branch: 'main', path: bad, content: 'x', parent_sha: created.body.commit });
    assert.equal(r.status, 422, `path ${bad} must be rejected`);
  }
  const updated = await c.post('/api/repos/owner/demo/contents', {
    branch: 'main', path: 'src/app.js', old_path: 'src/app.js', content: 'console.log(2);\n', parent_sha: created.body.commit, message: 'Tweak app',
  });
  assert.equal(updated.status, 201);
  // Renaming and deleting go through the same index update (regression: bare repos).
  const renamed = await c.post('/api/repos/owner/demo/contents', {
    branch: 'main', path: 'src/main.js', old_path: 'src/app.js', content: 'console.log(2);\n', parent_sha: updated.body.commit,
  });
  assert.equal(renamed.status, 201, JSON.stringify(renamed.body));
  const deleted = await c.request('DELETE', '/api/repos/owner/demo/contents', { branch: 'main', path: 'src/main.js', parent_sha: renamed.body.commit });
  assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
  const restored = await c.post('/api/repos/owner/demo/contents', {
    branch: 'main', path: 'src/app.js', content: 'console.log(2);\n', parent_sha: deleted.body.commit, message: 'Tweak app',
  });
  assert.equal(restored.status, 201);
  const blob = await c.get('/api/repos/owner/demo/contents?spec=main/src/app.js');
  assert.equal(blob.body.kind, 'blob');
  assert.equal(blob.body.content, 'console.log(2);\n');
  assert.equal(blob.body.latest_commit.subject, 'Tweak app');

  const commits = await c.get('/api/repos/owner/demo/commits?spec=main');
  assert.deepEqual(commits.body.commits.map((x) => x.subject),
    ['Tweak app', 'Delete src/main.js', 'Rename src/app.js to src/main.js', 'Tweak app', 'Create src/app.js', 'Initial commit']);
  const diff = await c.get(`/api/repos/owner/demo/commits/${updated.body.commit}`);
  assert.equal(diff.body.files[0].path, 'src/app.js');
  assert.deepEqual(diff.body.stats, { files: 1, additions: 1, deletions: 1 });
  const lang = await c.get('/api/repos/owner/demo');
  assert.equal(lang.body.primary_language, 'JavaScript');
});

test('raw files are sandboxed and archives are zip files', async () => {
  const res = await fetch(`${t.base}/api/repos/owner/demo/raw?spec=main/src/app.js`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-security-policy'), /sandbox/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.match(res.headers.get('content-type'), /^text\/plain/);
  const zip = await fetch(`${t.base}/api/repos/owner/demo/archive?ref=main`);
  const buf = Buffer.from(await zip.arrayBuffer());
  assert.equal(buf.subarray(0, 2).toString(), 'PK');
});

test('branches can be created and deleted, but not the default', async () => {
  const c = clients.owner;
  assert.equal((await c.post('/api/repos/owner/demo/branches', { name: 'bad..name' })).status, 422);
  const r = await c.post('/api/repos/owner/demo/branches', { name: 'feature/x', from: 'main' });
  assert.equal(r.status, 201);
  const spec = await c.get('/api/repos/owner/demo/contents?spec=feature/x/src');
  assert.equal(spec.body.ref, 'feature/x');
  assert.equal(spec.body.path, 'src');
  assert.equal((await c.del('/api/repos/owner/demo/branches?name=main')).status, 422);
  assert.equal((await c.del('/api/repos/owner/demo/branches?name=feature%2Fx')).status, 200);
});

test('anonymous clone of a public repo works; push needs write access', async () => {
  const dir = path.join(tmp, 'anon');
  await sh(['clone', '--quiet', url(null, 'owner/demo'), dir]);
  assert.ok(fs.existsSync(path.join(dir, 'src', 'app.js')));
  fs.writeFileSync(path.join(dir, 'new.txt'), 'hi\n');
  await sh(['add', '.'], dir);
  await sh(['-c', 'user.name=T', '-c', 'user.email=t@example.test', 'commit', '-qm', 'from cli'], dir);
  await assert.rejects(sh(['push', '-q', 'origin', 'main'], dir), 'anonymous push must fail');
  await assert.rejects(sh(['push', '-q', url('other', 'owner/demo'), 'main'], dir), 'non-collaborator push must fail');
  await sh(['push', '-q', url('owner', 'owner/demo'), 'main'], dir);
  await t.app.worker.drain();
  const commits = await clients.owner.get('/api/repos/owner/demo/commits?spec=main');
  assert.equal(commits.body.commits[0].subject, 'from cli');
  const events = await t.db.many(`SELECT kind, payload FROM events WHERE kind = 'push' ORDER BY id`);
  assert.equal(events.at(-1).payload.ref, 'main');
});

test('collaborator permissions are enforced on push', async () => {
  const owner = clients.owner;
  assert.equal((await owner.put('/api/repos/owner/demo/collaborators/writer', { permission: 'write' })).status, 200);
  assert.equal((await owner.put('/api/repos/owner/demo/collaborators/reader', { permission: 'read' })).status, 200);
  assert.equal((await clients.writer.put('/api/repos/owner/demo/collaborators/other', { permission: 'admin' })).status, 403);
  const dir = path.join(tmp, 'collab');
  await sh(['clone', '--quiet', url('writer', 'owner/demo'), dir]);
  fs.writeFileSync(path.join(dir, 'w.txt'), 'w\n');
  await sh(['add', '.'], dir);
  await sh(['-c', 'user.name=W', '-c', 'user.email=w@example.test', 'commit', '-qm', 'writer change'], dir);
  await assert.rejects(sh(['push', '-q', url('reader', 'owner/demo'), 'main'], dir), 'read collaborators cannot push');
  await sh(['push', '-q', url('writer', 'owner/demo'), 'main'], dir);
});

test('private repositories are invisible to outsiders over API and git', async () => {
  const owner = clients.owner;
  assert.equal((await owner.post('/api/repos', { name: 'secret', visibility: 'private', auto_init: true })).status, 201);
  assert.equal((await clients.other.get('/api/repos/owner/secret')).status, 404);
  assert.equal((await t.client().get('/api/repos/owner/secret/contents')).status, 404);
  assert.equal((await fetch(`${t.base}/api/repos/owner/secret/raw?spec=main/README.md`)).status, 404);
  assert.equal((await clients.other.put('/api/repos/owner/secret/star')).status, 404);
  await assert.rejects(sh(['clone', '-q', url(null, 'owner/secret'), path.join(tmp, 'p1')]));
  await assert.rejects(sh(['clone', '-q', url('other', 'owner/secret'), path.join(tmp, 'p2')]));
  await sh(['clone', '-q', url('owner', 'owner/secret'), path.join(tmp, 'p3')]);
  const search = await clients.other.get('/api/search?q=secret');
  assert.equal(search.body.counts.repositories, 0);
});

test('stars and watching update counters', async () => {
  const c = clients.other;
  assert.equal((await c.put('/api/repos/owner/demo/star')).body.stars_count, 1);
  assert.equal((await c.put('/api/repos/owner/demo/star')).body.stars_count, 1, 'starring twice is idempotent');
  assert.equal((await c.del('/api/repos/owner/demo/star')).body.stars_count, 0);
  assert.equal((await c.put('/api/repos/owner/demo/subscription', { level: 'all' })).body.watchers_count, 2);
});

test('archived repositories reject writes and pushes', async () => {
  const owner = clients.owner;
  assert.equal((await clients.writer.patch('/api/repos/owner/demo', { is_archived: true })).status, 403, 'only admins change settings');
  assert.equal((await owner.patch('/api/repos/owner/demo', { is_archived: true })).status, 200);
  const refs = await owner.get('/api/repos/owner/demo/refs');
  const r = await owner.post('/api/repos/owner/demo/contents', { branch: 'main', path: 'z.txt', content: 'z', parent_sha: refs.body.branches[0].sha });
  assert.equal(r.status, 403);
  const dir = path.join(tmp, 'collab');
  fs.writeFileSync(path.join(dir, 'z.txt'), 'z\n');
  await sh(['add', '.'], dir);
  await sh(['-c', 'user.name=W', '-c', 'user.email=w@example.test', 'commit', '-qm', 'late'], dir);
  await assert.rejects(sh(['push', '-q', url('owner', 'owner/demo'), 'main'], dir));
  assert.equal((await owner.patch('/api/repos/owner/demo', { is_archived: false })).status, 200);
});

test('rename and delete require admin and confirmation', async () => {
  const owner = clients.owner;
  assert.equal((await owner.patch('/api/repos/owner/secret', { name: 'demo' })).status, 422);
  assert.equal((await owner.patch('/api/repos/owner/secret', { name: 'hidden' })).status, 200);
  assert.equal((await owner.del('/api/repos/owner/hidden')).status, 422);
  const repo = await t.db.one(`SELECT id FROM repositories WHERE name = 'hidden'`);
  const dir = path.join(t.dataDir, 'repos', String(repo.id % 100).padStart(2, '0'), `${repo.id}.git`);
  assert.ok(fs.existsSync(dir));
  assert.equal((await owner.request('DELETE', '/api/repos/owner/hidden', { confirm: 'owner/hidden' })).status, 200);
  assert.ok(!fs.existsSync(dir));
  assert.equal((await owner.get('/api/repos/owner/hidden')).status, 404);
});

test('clone addresses end in .repo; .git and bare paths still work; /api/user names the caller', async () => {
  const c = clients.owner;
  assert.equal((await c.post('/api/repos', { name: 'suffixes', visibility: 'public', auto_init: true })).status, 201);
  const meta = await c.get('/api/repos/owner/suffixes');
  assert.equal(meta.status, 200);
  assert.match(meta.body.clone_url, /\/owner\/suffixes\.repo$/);
  for (const suffix of ['.repo', '.git', '']) {
    const dir = path.join(tmp, `suffix${suffix || '-none'}`);
    await sh(['clone', '-q', `${t.base}/owner/suffixes${suffix}`, dir]);
    assert.ok(fs.existsSync(path.join(dir, 'README.md')), suffix);
  }
  const tok = await c.post('/api/user/tokens', { name: 'whoami', scopes: ['repo'], expires_in_days: 7 });
  assert.equal(tok.status, 201);
  const who = await fetch(`${t.base}/api/user`, { headers: { Authorization: `Bearer ${tok.body.token}` } });
  assert.equal(who.status, 200);
  assert.deepEqual(await who.json(), { username: 'owner', display_name: (await c.get('/api/session')).body.user.display_name, scopes: ['repo'] });
  assert.equal((await fetch(`${t.base}/api/user`, { headers: { Authorization: 'Bearer kex_nope' } })).status, 401);
});
