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
const c = {};

function sh(args, cwd) {
  return new Promise((resolve, reject) => {
    execFile('git', ['-c', 'credential.helper=', '-c', 'user.name=T', '-c', 'user.email=t@example.test', ...args], {
      cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, windowsHide: true,
    }, (err, stdout, stderr) => (err ? reject(Object.assign(err, { stderr })) : resolve(stdout)));
  });
}
const gitUrl = (who, repo) => `http://${who}:${encodeURIComponent(PW)}@${new URL(t.base).host}/${repo}.git`;

before(async () => {
  t = await startTestServer();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kex-platform-'));
  for (const name of ['owner', 'member', 'outsider']) {
    c[name] = t.client();
    assert.equal((await c[name].post('/api/auth/register', { username: name, email: `${name}@example.test`, password: PW })).status, 201);
  }
  await c.owner.post('/api/repos', { name: 'tool', description: 'A useful tool', auto_init: true });
  await c.owner.patch('/api/repos/owner/tool', { topics: ['cli', 'devtools'] });
  await c.owner.post('/api/repos', { name: 'hidden', visibility: 'private', auto_init: true });
});
after(async () => {
  await t.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('explore lists only public repositories and supports topic filters', async () => {
  const all = await c.outsider.get('/api/explore/repos?sort=updated');
  assert.deepEqual(all.body.items.map((r) => r.name), ['tool']);
  assert.equal((await c.outsider.get('/api/explore/repos?topic=cli')).body.items.length, 1);
  assert.equal((await c.outsider.get('/api/explore/repos?topic=nothing')).body.items.length, 0);
  const topics = await c.outsider.get('/api/explore/topics');
  assert.deepEqual(topics.body.map((x) => x.name).sort(), ['cli', 'devtools']);
  assert.equal((await c.outsider.get('/api/explore/repos?sort=bogus')).status, 400);
  assert.ok((await c.outsider.get('/api/explore/people')).body.items.some((p) => p.username === 'owner'));
});

test('issue search never returns issues from private repositories', async () => {
  await c.owner.post('/api/repos/owner/hidden/issues', { title: 'Secret roadmap item' });
  await c.owner.post('/api/repos/owner/tool/issues', { title: 'Public roadmap item' });
  const out = await c.outsider.get('/api/search?type=issues&q=roadmap');
  assert.deepEqual(out.body.items.map((i) => i.title), ['Public roadmap item']);
  assert.equal(out.body.counts.issues, 1);
  assert.equal((await c.owner.get('/api/search?type=issues&q=roadmap')).body.counts.issues, 2);
});

test('organizations: create, membership, repositories and default permissions', async () => {
  assert.equal((await c.owner.post('/api/orgs', { login: 'owner' })).status, 422, 'names are shared with users');
  assert.equal((await c.owner.post('/api/orgs', { login: 'settings' })).status, 422, 'reserved names are rejected');
  assert.equal((await c.owner.post('/api/orgs', { login: 'acme', display_name: 'Acme Inc.' })).status, 201);
  assert.equal((await c.outsider.get('/api/namespaces/acme')).body.kind, 'org');
  assert.equal((await c.outsider.get('/api/orgs/acme')).body.members_count, 1);
  assert.equal((await c.outsider.get('/api/orgs/acme/members')).status, 403, 'members are listed to members only');

  assert.equal((await c.outsider.post('/api/repos', { owner: 'acme', name: 'x' })).status, 422);
  assert.equal((await c.member.put('/api/orgs/acme/members/member', { role: 'member' })).status, 403);
  assert.equal((await c.owner.put('/api/orgs/acme/members/member', { role: 'member' })).status, 200);
  const created = await c.member.post('/api/repos', { owner: 'acme', name: 'platform', visibility: 'private', auto_init: true });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.full_name, 'acme/platform');

  // Default permission "read": members see private org repos, outsiders don't.
  assert.equal((await c.member.get('/api/repos/acme/platform')).body.permission, 'read');
  assert.equal((await c.outsider.get('/api/repos/acme/platform')).status, 404);
  assert.deepEqual((await c.outsider.get('/api/orgs/acme/repos')).body, []);
  assert.equal((await c.owner.get('/api/repos/acme/platform')).body.permission, 'admin', 'org owners administer every repository');

  await c.owner.patch('/api/orgs/acme', { default_repo_permission: 'none' });
  assert.equal((await c.member.get('/api/repos/acme/platform')).status, 404);
});

test('teams grant repository access; secret teams stay hidden', async () => {
  assert.equal((await c.owner.post('/api/orgs/acme/teams', { name: 'Core Devs', privacy: 'visible' })).body.slug, 'core-devs');
  assert.equal((await c.owner.post('/api/orgs/acme/teams', { name: 'Security', privacy: 'secret' })).status, 201);
  assert.equal((await c.owner.put('/api/orgs/acme/teams/core-devs/members/outsider')).status, 422, 'only org members can join teams');
  await c.owner.put('/api/orgs/acme/teams/core-devs/members/member');
  await c.owner.put('/api/orgs/acme/teams/core-devs/repos/platform', { permission: 'write' });
  assert.equal((await c.member.get('/api/repos/acme/platform')).body.permission, 'write');

  const dir = path.join(tmp, 'team');
  await sh(['clone', '-q', gitUrl('member', 'acme/platform'), dir]);
  fs.writeFileSync(path.join(dir, 'team.txt'), 'hi\n');
  await sh(['add', '.'], dir);
  await sh(['commit', '-qm', 'team change'], dir);
  await sh(['push', '-q', 'origin', 'main'], dir);

  const teams = await c.member.get('/api/orgs/acme/teams');
  assert.deepEqual(teams.body.map((x) => x.slug), ['core-devs']);
  assert.equal((await c.member.get('/api/orgs/acme/teams/security')).status, 404);
  assert.equal((await c.owner.get('/api/orgs/acme/teams/security')).status, 200);
});

test('organizations keep an owner and cannot be deleted while they own repositories', async () => {
  assert.equal((await c.owner.del('/api/orgs/acme/members/owner')).status, 422);
  assert.equal((await c.owner.request('DELETE', '/api/orgs/acme', { confirm: 'acme' })).status, 422);
  assert.equal((await c.member.del('/api/orgs/acme/members/member')).status, 200, 'members can leave');
  assert.equal((await c.member.get('/api/repos/acme/platform')).status, 404);
});

test('releases: tag creation, drafts, assets and downloads', async () => {
  assert.equal((await c.outsider.post('/api/repos/owner/tool/releases', { tag_name: 'v1' })).status, 403);
  assert.equal((await c.owner.post('/api/repos/owner/tool/releases', { tag_name: 'bad..tag' })).status, 422);
  const draft = await c.owner.post('/api/repos/owner/tool/releases', { tag_name: 'v1.0.0', name: 'First', body: 'Notes', draft: true });
  assert.equal(draft.status, 201, JSON.stringify(draft.body));
  assert.equal((await c.outsider.get('/api/repos/owner/tool/releases')).body.items.length, 0, 'drafts are hidden');
  const refs = await c.outsider.get('/api/repos/owner/tool/refs');
  assert.deepEqual(refs.body.tags.map((x) => x.name), ['v1.0.0']);

  const id = draft.body.id;
  const upload = await fetch(`${t.base}/api/repos/owner/tool/releases/${id}/assets?name=tool-linux.tar.gz`, {
    method: 'POST',
    headers: { cookie: c.owner.cookieHeader(), 'x-csrf-token': decodeURIComponent(c.owner.cookies.get('kex_csrf')), 'content-type': 'application/gzip' },
    body: Buffer.from('fake archive bytes'),
  });
  assert.equal(upload.status, 201);
  const asset = await upload.json();
  const bad = await fetch(`${t.base}/api/repos/owner/tool/releases/${id}/assets?name=..%2Fescape`, {
    method: 'POST', headers: { cookie: c.owner.cookieHeader(), 'x-csrf-token': decodeURIComponent(c.owner.cookies.get('kex_csrf')) }, body: 'x',
  });
  assert.equal(bad.status, 422);

  await c.outsider.put('/api/repos/owner/tool/subscription', { level: 'all' });
  assert.equal((await c.owner.patch(`/api/repos/owner/tool/releases/${id}`, { draft: false })).status, 200);
  await t.app.worker.drain();
  const notes = await c.outsider.get('/api/notifications');
  assert.equal(notes.body[0].subject_type, 'release');

  const dl = await fetch(`${t.base}/api/repos/owner/tool/releases/${id}/assets/${asset.id}`);
  assert.equal(dl.status, 200);
  assert.match(dl.headers.get('content-disposition'), /attachment/);
  assert.equal(await dl.text(), 'fake archive bytes');
  const list = await c.outsider.get('/api/repos/owner/tool/releases');
  assert.equal(list.body.latest_id, id);
  assert.equal(list.body.items[0].assets[0].download_count, 1);

  const stored = await t.db.one(`SELECT storage_key FROM release_assets WHERE id = $1`, [asset.id]);
  const file = path.join(t.dataDir, 'objects', ...stored.storage_key.split('/'));
  assert.ok(fs.existsSync(file));
  assert.equal((await c.owner.del(`/api/repos/owner/tool/releases/${id}`)).status, 200);
  assert.ok(!fs.existsSync(file), 'deleting a release removes its stored assets');
});

test('wiki: create, edit with conflict detection, rename, history and git clone', async () => {
  let wiki = await c.outsider.get('/api/repos/owner/tool/wiki');
  assert.deepEqual(wiki.body.pages, []);
  assert.equal((await c.outsider.put('/api/repos/owner/tool/wiki/pages/_new', { title: 'Home', content: 'x' })).status, 403);
  const home = await c.owner.put('/api/repos/owner/tool/wiki/pages/_new', { title: 'Home', content: '# Welcome', parent_sha: null });
  assert.equal(home.status, 201, JSON.stringify(home.body));
  wiki = await c.owner.get('/api/repos/owner/tool/wiki');
  const tip = wiki.body.tip;
  assert.equal((await c.owner.put('/api/repos/owner/tool/wiki/pages/_new', { title: 'Install guide', content: 'steps', parent_sha: null })).status, 409);
  assert.equal((await c.owner.put('/api/repos/owner/tool/wiki/pages/_new', { title: 'Install guide', content: 'steps', parent_sha: tip })).status, 201);
  const tip2 = (await c.owner.get('/api/repos/owner/tool/wiki')).body.tip;
  assert.equal((await c.owner.put('/api/repos/owner/tool/wiki/pages/Install-guide', { title: 'Installation', content: 'steps v2', parent_sha: tip2 })).status, 200);
  wiki = await c.outsider.get('/api/repos/owner/tool/wiki');
  assert.deepEqual(wiki.body.pages.map((p) => p.slug), ['Home', 'Installation']);
  assert.equal((await c.outsider.get('/api/repos/owner/tool/wiki/pages/Installation')).body.content, 'steps v2');
  assert.equal((await c.outsider.get('/api/repos/owner/tool/wiki/pages/..%2F..%2Fconfig')).status, 404);
  const history = await c.outsider.get('/api/repos/owner/tool/wiki/pages/Home/history');
  assert.equal(history.body.length, 1);

  const dir = path.join(tmp, 'wiki');
  await sh(['clone', '-q', `${t.base}/owner/tool.wiki.git`, dir]);
  assert.equal(fs.readFileSync(path.join(dir, 'Home.md'), 'utf8'), '# Welcome');
  await assert.rejects(sh(['clone', '-q', `${t.base}/owner/hidden.wiki.git`, path.join(tmp, 'w2')]));
});

test('projects: boards, cards, issue cards and permission checks', async () => {
  assert.equal((await c.outsider.post('/api/repos/owner/tool/projects', { name: 'x' })).status, 403);
  const p = await c.owner.post('/api/repos/owner/tool/projects', { name: 'Roadmap' });
  assert.equal(p.status, 201);
  let board = await c.outsider.get('/api/repos/owner/tool/projects/1');
  assert.deepEqual(board.body.columns.map((col) => col.name), ['To do', 'In progress', 'Done']);
  const [todo, , done] = board.body.columns;
  assert.equal((await c.owner.post('/api/repos/owner/tool/projects/1/cards', { column_id: todo.id, note: 'Write docs' })).status, 201);
  const issueCard = await c.owner.post('/api/repos/owner/tool/projects/1/cards', { column_id: todo.id, issue_number: 1 });
  assert.equal(issueCard.status, 201, JSON.stringify(issueCard.body));
  assert.equal((await c.owner.post('/api/repos/owner/tool/projects/1/cards', { column_id: todo.id, issue_number: 1 })).status, 422);
  assert.equal((await c.owner.post('/api/repos/owner/tool/projects/1/cards', { column_id: todo.id, issue_number: 99 })).status, 422);
  assert.equal((await c.owner.patch(`/api/repos/owner/tool/projects/1/cards/${issueCard.body.id}`, { column_id: done.id })).status, 200);

  // Columns from another project are rejected.
  await c.owner.post('/api/repos/owner/tool/projects', { name: 'Other' });
  const other = await c.owner.get('/api/repos/owner/tool/projects/2');
  assert.equal((await c.owner.patch(`/api/repos/owner/tool/projects/1/cards/${issueCard.body.id}`, { column_id: other.body.columns[0].id })).status, 404);

  board = await c.outsider.get('/api/repos/owner/tool/projects/1');
  assert.equal(board.body.columns[2].cards[0].issue.title, 'Public roadmap item');
  assert.equal(board.body.can_edit, false);
  assert.equal((await c.outsider.get('/api/repos/owner/hidden/projects')).status, 404);
  await c.owner.patch('/api/repos/owner/tool', { has_projects: false });
  assert.equal((await c.outsider.get('/api/repos/owner/tool/projects')).status, 404);
});
