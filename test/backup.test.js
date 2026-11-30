import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { startTestServer } from './helpers.js';

// A stand-in for Supabase Storage with the endpoints the backup uses.
function mockStorage() {
  const buckets = new Set();
  const objects = new Map(); // "bucket/path" → Buffer
  const seenKeys = new Set();
  const server = http.createServer(async (req, res) => {
    seenKeys.add(req.headers.apikey);
    const url = new URL(req.url, 'http://x');
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks);
    const send = (s, o) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.headers.apikey !== 'sb_secret_test') return send(401, { message: 'bad key' });
    const p = decodeURIComponent(url.pathname);
    if (p === '/storage/v1/bucket' && req.method === 'POST') {
      const { id } = JSON.parse(raw);
      if (buckets.has(id)) return send(409, { error: 'Duplicate', message: 'The resource already exists' });
      buckets.add(id);
      return send(200, { name: id });
    }
    let m = /^\/storage\/v1\/object\/list\/([^/]+)$/.exec(p);
    if (m && req.method === 'POST') {
      const { prefix } = JSON.parse(raw);
      const names = new Map();
      for (const k of objects.keys()) {
        if (!k.startsWith(`${m[1]}/${prefix}`)) continue;
        const rest = k.slice(`${m[1]}/${prefix}`.length);
        const [first, ...more] = rest.split('/');
        names.set(first, more.length ? { name: first, id: null } : { name: first, id: 'x' });
      }
      return send(200, [...names.values()]);
    }
    m = /^\/storage\/v1\/object\/([^/]+)\/(.+)$/.exec(p);
    if (m && req.method === 'POST') { objects.set(`${m[1]}/${m[2]}`, raw); return send(200, { Key: m[2] }); }
    if (m && req.method === 'GET') {
      const b = objects.get(`${m[1]}/${m[2]}`);
      if (!b) return send(400, { statusCode: '404', error: 'not_found' });
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      return res.end(b);
    }
    m = /^\/storage\/v1\/object\/([^/]+)$/.exec(p);
    if (m && req.method === 'DELETE') {
      for (const x of JSON.parse(raw).prefixes) objects.delete(`${m[1]}/${x}`);
      return send(200, []);
    }
    send(404, { message: 'not found' });
  });
  return { server, objects, buckets, seenKeys };
}

let t; let st; let c;
before(async () => {
  st = mockStorage();
  await new Promise((r) => st.server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${st.server.address().port}`;
  t = await startTestServer({
    supabase: { url, anonKey: 'anon', providers: [] },
    backup: { enabled: true, serviceKey: 'sb_secret_test', bucket: 'kex-backup' },
  });
  c = t.client();
  assert.equal((await c.post('/api/auth/register', { username: 'owner', email: 'owner@example.com', password: 'correct horse battery' })).status, 201);
});
after(async () => { await t.close(); await new Promise((r) => st.server.close(r)); });

const tip = async (repo) => (await c.get(`/api/repos/${repo}`)).body.branches_count !== undefined
  && (await c.get(`/api/repos/${repo}/contents?spec=main`)).body.sha;

test('pushes and web edits are backed up as a git bundle', async () => {
  assert.equal((await c.post('/api/repos', { name: 'app', auto_init: true })).status, 201);
  const repo = (await c.get('/api/repos/owner/app')).body;
  await t.app.worker.drain();
  assert.ok(st.buckets.has('kex-backup'), 'the private bucket is created before the first upload');
  const first = st.objects.get(`kex-backup/repos/${repo.id}.bundle`);
  assert.ok(first, 'the new repository was backed up');
  assert.match(first.subarray(0, 20).toString(), /^# v[23] git bundle/);
  const commit = await c.post('/api/repos/owner/app/contents', { branch: 'main', path: 'notes.txt', content: 'hello backup\n', parent_sha: await tip('owner/app') });
  assert.equal(commit.status, 201, JSON.stringify(commit.body));
  await t.app.worker.drain();
  assert.notDeepEqual(st.objects.get(`kex-backup/repos/${repo.id}.bundle`), first, 'a new commit updates the bundle');
  assert.ok([...st.seenKeys].every((k) => k === 'sb_secret_test'), 'only the server-side secret key is sent');
});

test('wiki edits and uploaded files are backed up too', async () => {
  const repo = (await c.get('/api/repos/owner/app')).body;
  assert.equal((await c.put('/api/repos/owner/app/wiki/pages/_new', { title: 'Home', content: '# Hello wiki', parent_sha: null })).status, 201);
  await t.app.worker.drain();
  assert.ok(st.objects.get(`kex-backup/wikis/${repo.id}.bundle`), 'wiki bundle');
  const csrf = decodeURIComponent(c.cookies.get('kex_csrf'));
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 7)]);
  const up = await fetch(`${t.base}/api/user/avatar`, { method: 'PUT', headers: { cookie: c.cookieHeader(), 'x-csrf-token': csrf, 'content-type': 'image/png' }, body: png });
  assert.equal(up.status, 200);
  await t.app.worker.drain();
  const avatar = [...st.objects.keys()].find((k) => k.startsWith('kex-backup/objects/avatars/'));
  assert.ok(avatar, 'avatar file backed up');
  assert.deepEqual(st.objects.get(avatar), png);
});

test('after a restart with an empty disk, everything is restored from the backup', async () => {
  const repo = (await c.get('/api/repos/owner/app')).body;
  // Simulate Render's free plan: the data directory is wiped, the database survives.
  fs.rmSync(path.join(t.dataDir, 'repos'), { recursive: true, force: true });
  fs.rmSync(path.join(t.dataDir, 'objects'), { recursive: true, force: true });
  assert.equal((await c.get('/api/repos/owner/app/contents?spec=main/notes.txt')).status >= 400, true, 'gone before restore');
  const r = await t.app.backup.restore();
  assert.equal(r.restored, 1);
  assert.equal(r.files, 1);
  const file = await c.get('/api/repos/owner/app/contents?spec=main/notes.txt');
  assert.equal(file.body.content, 'hello backup\n', 'repository content is back');
  const log = await c.get('/api/repos/owner/app/commits?spec=main');
  assert.equal(log.body.commits.length, 2, 'full history is back');
  const wiki = await c.get('/api/repos/owner/app/wiki/pages/Home');
  assert.equal(wiki.body.content, '# Hello wiki', 'wiki is back');
  const img = await fetch(`${t.base}/api/avatars/owner`);
  assert.equal(img.headers.get('content-type'), 'image/png', 'avatar is back');
  // Pushing still works on the restored repository.
  const commit = await c.post('/api/repos/owner/app/contents', { branch: 'main', path: 'after.txt', content: 'after restore\n', parent_sha: await tip('owner/app') });
  assert.equal(commit.status, 201, JSON.stringify(commit.body));
  void repo;
});

test('empty repositories are recreated, and deleting a repository removes its backup', async () => {
  assert.equal((await c.post('/api/repos', { name: 'empty' })).status, 201);
  const empty = (await c.get('/api/repos/owner/empty')).body;
  await t.app.worker.drain();
  fs.rmSync(path.join(t.dataDir, 'repos'), { recursive: true, force: true });
  const r = await t.app.backup.restore();
  assert.equal(r.empty, 1, 'the empty repository has no bundle but is recreated');
  assert.equal((await c.get('/api/repos/owner/empty')).status, 200);
  const app = (await c.get('/api/repos/owner/app')).body;
  const del = await c.request('DELETE', '/api/repos/owner/app', { confirm: 'owner/app' });
  assert.equal(del.status, 200, JSON.stringify(del.body));
  await t.app.worker.drain();
  assert.equal(st.objects.has(`kex-backup/repos/${app.id}.bundle`), false);
  assert.equal(st.objects.has(`kex-backup/wikis/${app.id}.bundle`), false);
  void empty;
});
