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
const tip = async (who, repo, branch = 'main') =>
  (await c[who].get(`/api/repos/${repo}/refs`)).body.branches.find((b) => b.name === branch).sha;
const commitFile = (who, repo, { branch = 'main', newBranch, path: p, content, parent }) =>
  c[who].post(`/api/repos/${repo}/contents`, { branch, new_branch: newBranch, path: p, content, parent_sha: parent });

before(async () => {
  t = await startTestServer();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kex-collab-'));
  for (const name of ['owner', 'alice', 'bob', 'carol']) {
    c[name] = t.client();
    assert.equal((await c[name].post('/api/auth/register', { username: name, email: `${name}@example.test`, password: PW })).status, 201);
  }
  assert.equal((await c.owner.post('/api/repos', { name: 'app', auto_init: true })).status, 201);
  assert.equal((await c.owner.put('/api/repos/owner/app/collaborators/bob', { permission: 'write' })).status, 200);
});
after(async () => {
  await t.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('new repositories get default labels', async () => {
  const labels = await c.alice.get('/api/repos/owner/app/labels');
  assert.ok(labels.body.some((l) => l.name === 'bug'));
});

test('issues: create, triage permissions, comments, mentions, close', async () => {
  const created = await c.alice.post('/api/repos/owner/app/issues', { title: 'Crash on start', body: 'Steps…', labels: ['bug'] });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.number, 1);
  assert.deepEqual(created.body.labels, [], 'read-only users cannot set labels');
  assert.equal((await c.alice.post('/api/repos/owner/app/issues', { title: '' })).status, 422);

  const triaged = await c.owner.patch('/api/repos/owner/app/issues/1', { labels: ['bug'], assignees: ['bob'] });
  assert.equal(triaged.status, 200, JSON.stringify(triaged.body));
  assert.deepEqual(triaged.body.labels.map((l) => l.name), ['bug']);
  assert.deepEqual(triaged.body.assignees, ['bob']);
  assert.equal((await c.owner.patch('/api/repos/owner/app/issues/1', { assignees: ['carol'] })).status, 422, 'assignees need triage access');
  assert.equal((await c.alice.patch('/api/repos/owner/app/issues/1', { labels: [] })).status, 403);

  const comment = await c.alice.post('/api/repos/owner/app/issues/1/comments', { body: 'cc @owner and `@bob` (code span)' });
  assert.equal(comment.status, 201);
  assert.equal((await c.carol.patch(`/api/repos/owner/app/issues/comments/${comment.body.id}`, { body: 'hijack' })).status, 403);
  await t.app.worker.drain();
  const ownerNotes = await c.owner.get('/api/notifications');
  assert.equal(ownerNotes.body[0].reason, 'mention');
  assert.equal(ownerNotes.body[0].url, '/owner/app/issues/1');
  const bobNotes = await c.bob.get('/api/notifications');
  assert.equal(bobNotes.body[0].reason, 'assign');
  // Alice hears about the owner's triage as the author, but not about her own comment.
  const aliceNotes = await c.alice.get('/api/notifications');
  assert.deepEqual(aliceNotes.body.map((n) => n.reason), ['author']);
  await c.alice.post('/api/notifications/mark-all-read');
  await c.alice.post('/api/repos/owner/app/issues/1/comments', { body: 'One more thing' });
  await t.app.worker.drain();
  assert.equal((await c.alice.get('/api/notifications?filter=unread')).body.length, 0, 'actors are not notified of their own activity');

  assert.equal((await c.carol.patch('/api/repos/owner/app/issues/1', { state: 'closed' })).status, 403);
  const closed = await c.alice.patch('/api/repos/owner/app/issues/1', { state: 'closed', state_reason: 'not_planned' });
  assert.equal(closed.body.state, 'closed');
  assert.equal(closed.body.state_reason, 'not_planned');
  const kinds = closed.body.timeline.map((x) => (x.type === 'event' ? x.kind : x.type));
  assert.deepEqual(kinds, ['labeled', 'assigned', 'comment', 'comment', 'closed']);
  const repo = await c.owner.get('/api/repos/owner/app');
  assert.equal(repo.body.open_issues_count, 0);
});

test('issue lists filter by state, label, search and milestone', async () => {
  const m = await c.owner.post('/api/repos/owner/app/milestones', { title: 'v1', due_on: '2027-01-31' });
  assert.equal(m.status, 201);
  const second = await c.bob.post('/api/repos/owner/app/issues', { title: 'Add dark mode', labels: ['enhancement'], milestone_id: m.body.id });
  assert.equal(second.body.milestone.title, 'v1');
  const open = await c.carol.get('/api/repos/owner/app/issues?state=open');
  assert.deepEqual(open.body.items.map((i) => i.number), [2]);
  assert.deepEqual(open.body.counts, { open: 1, closed: 1 });
  assert.equal((await c.carol.get('/api/repos/owner/app/issues?state=all&labels=bug')).body.items[0].number, 1);
  assert.equal((await c.carol.get('/api/repos/owner/app/issues?state=all&q=dark')).body.items[0].number, 2);
  assert.equal((await c.carol.get(`/api/repos/owner/app/issues?milestone=${m.body.id}`)).body.items.length, 1);
  const ms = await c.carol.get('/api/repos/owner/app/milestones');
  assert.equal(ms.body[0].open_issues, 1);
  assert.equal((await c.carol.post('/api/repos/owner/app/labels', { name: 'x', color: '#000000' })).status, 403);
});

test('private repository issues are hidden from outsiders', async () => {
  await c.owner.post('/api/repos', { name: 'secret', visibility: 'private', auto_init: true });
  await c.owner.post('/api/repos/owner/secret/issues', { title: 'Hidden' });
  assert.equal((await c.carol.get('/api/repos/owner/secret/issues')).status, 404);
  assert.equal((await c.carol.get('/api/repos/owner/secret/issues/1')).status, 404);
  assert.equal((await c.carol.post('/api/repos/owner/secret/issues/1/comments', { body: 'x' })).status, 404);
});

test('pull requests are gone: their endpoints answer 404', async () => {
  for (const p of ['/api/repos/owner/app/pulls', '/api/repos/owner/app/pulls/1', '/api/repos/owner/app/compare?base=main&head=main']) {
    assert.equal((await c.owner.get(p)).status, 404, p);
  }
  assert.equal((await c.owner.post('/api/repos/owner/app/pulls', { base: 'main', head: 'main', title: 'x' })).status, 404);
  const repo = await c.owner.get('/api/repos/owner/app');
  assert.equal('open_pulls_count' in repo.body, false);
});

test('protected branches block force pushes and deletion; direct pushes are allowed', async () => {
  const rule = await c.owner.post('/api/repos/owner/app/branch-protections', { pattern: 'release/*' });
  assert.equal(rule.status, 201, JSON.stringify(rule.body));
  assert.deepEqual(Object.keys(rule.body).sort(), ['block_deletion', 'block_force_push', 'created_at', 'id', 'pattern'], 'no pull request options');
  assert.equal(rule.body.block_force_push, true);
  await c.owner.post('/api/repos/owner/app/branch-protections', { pattern: 'main', block_force_push: true, block_deletion: true });
  const dir = path.join(tmp, 'push');
  await sh(['clone', '-q', gitUrl('bob', 'owner/app'), dir]);
  fs.writeFileSync(path.join(dir, 'p.txt'), 'p\n');
  await sh(['add', '.'], dir);
  await sh(['commit', '-qm', 'direct'], dir);
  await sh(['push', '-q', 'origin', 'main'], dir); // no pull request required any more
  await sh(['push', '-q', 'origin', 'HEAD:refs/heads/release/1'], dir);
  await sh(['reset', '-q', '--hard', 'HEAD~1'], dir);
  fs.writeFileSync(path.join(dir, 'q.txt'), 'q\n');
  await sh(['add', '.'], dir);
  await sh(['commit', '-qm', 'rewrite'], dir);
  const force = await sh(['push', '-q', '-f', 'origin', 'HEAD:refs/heads/release/1'], dir).then(() => null, (e) => e);
  assert.ok(force, 'force push to release/* must fail');
  assert.match(force.stderr, /force-push/);
  const del = await sh(['push', '-q', 'origin', ':refs/heads/release/1'], dir).then(() => null, (e) => e);
  assert.ok(del, 'deleting a protected branch must fail');
  assert.match(del.stderr, /Cannot delete protected branch/);
});

test('forks: fork, then push to the fork', async () => {
  const fork = await c.alice.post('/api/repos/owner/app/forks', {});
  assert.equal(fork.status, 201, JSON.stringify(fork.body));
  assert.equal((await c.owner.post('/api/repos/owner/app/forks', {})).status, 422, 'cannot fork your own repository');
  const forkRepo = await c.alice.get('/api/repos/alice/app');
  assert.equal(forkRepo.body.parent.full_name, 'owner/app');
  assert.equal((await c.alice.get('/api/repos/owner/app')).body.forks_count, 1);

  const dir = path.join(tmp, 'fork');
  await sh(['clone', '-q', gitUrl('alice', 'alice/app'), dir]);
  await sh(['checkout', '-qb', 'fix'], dir);
  fs.writeFileSync(path.join(dir, 'fix.txt'), 'fix\n');
  await sh(['add', '.'], dir);
  await sh(['commit', '-qm', 'Fix from fork'], dir);
  await sh(['push', '-q', 'origin', 'fix'], dir);
  await t.app.worker.drain();
  assert.equal((await c.alice.get('/api/repos/alice/app/contents?spec=fix/fix.txt')).body.content, 'fix\n');
  assert.equal((await c.owner.get('/api/repos/owner/app/contents?spec=main/fix.txt')).status, 404, 'the parent is unchanged');
});
