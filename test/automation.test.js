import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startTestServer } from './helpers.js';
import { isPrivateAddress, validateHookUrl } from '../server/services/webhooks.js';
import { parseWorkflow, WorkflowError } from '../server/ci/workflows.js';

let t;
let tmp;
let receiver;
let received = [];
const PW = 'correct horse battery';
const RUNNER_TOKEN = 'test-runner-secret-0123456789';
const c = {};

const run = (cmd, args, opts = {}) => new Promise((resolve, reject) => {
  execFile(cmd, args, { windowsHide: true, timeout: 120_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, ...opts },
    (err, stdout, stderr) => (err ? reject(Object.assign(err, { stdout, stderr })) : resolve(stdout)));
});
const runner = () => run(process.execPath, ['runner/kex-runner.js', '--url', t.base, '--token', RUNNER_TOKEN, '--name', 'test-runner', '--unsafe-host-execution', '--once']);
const withToken = (token) => ({ headers: { authorization: `Bearer ${token}` }, csrf: false });
const tip = async (repo, branch = 'main') => (await c.owner.get(`/api/repos/${repo}/refs`)).body.branches.find((b) => b.name === branch)?.sha;

before(async () => {
  t = await startTestServer({ webhookAllowPrivate: true, runnerToken: RUNNER_TOKEN });
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kex-auto-'));
  receiver = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      received.push({ headers: req.headers, body });
      res.statusCode = req.url === '/fail' ? 500 : 200;
      res.end('ok');
    });
  });
  await new Promise((r) => receiver.listen(0, '127.0.0.1', r));
  for (const name of ['owner', 'other']) {
    c[name] = t.client();
    assert.equal((await c[name].post('/api/auth/register', { username: name, email: `${name}@example.test`, password: PW })).status, 201);
  }
  await c.owner.post('/api/repos', { name: 'app', auto_init: true });
  await c.owner.post('/api/repos', { name: 'secret', visibility: 'private', auto_init: true });
});
after(async () => {
  await new Promise((r) => receiver.close(r));
  await t.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('personal access tokens: scopes, session-only endpoints, git and revocation', async () => {
  const readOnly = await c.owner.post('/api/user/tokens', { name: 'reader', scopes: ['user'], expires_in_days: 7 });
  assert.equal(readOnly.status, 201);
  assert.match(readOnly.body.token, /^kex_/);
  const list = await c.owner.get('/api/user/tokens');
  assert.equal(list.body.tokens[0].token, undefined, 'tokens are never shown again');
  assert.equal(list.body.tokens[0].token_prefix, readOnly.body.token.slice(0, 10));

  const anon = t.client();
  assert.equal((await anon.get('/api/user/profile', withToken(readOnly.body.token))).body.username, 'owner');
  assert.equal((await anon.get('/api/repos/owner/secret', withToken(readOnly.body.token))).status, 404, 'no repo scope: private repos stay hidden');
  assert.equal((await anon.get('/api/users/owner/repos', withToken(readOnly.body.token))).body.length, 1);
  assert.equal((await anon.post('/api/user/tokens', { name: 'x', scopes: [] }, withToken(readOnly.body.token))).status, 403, 'tokens cannot mint tokens');
  assert.equal((await anon.get('/api/notifications', withToken(readOnly.body.token))).status, 403);
  assert.equal((await anon.get('/api/user/profile', withToken('kex_not-a-real-token'))).status, 401);

  const full = await c.owner.post('/api/user/tokens', { name: 'ci', scopes: ['repo'], expires_in_days: null });
  assert.equal((await anon.get('/api/repos/owner/secret', withToken(full.body.token))).status, 200);
  const issue = await anon.post('/api/repos/owner/app/issues', { title: 'Filed with a token' }, withToken(full.body.token));
  assert.equal(issue.status, 201, 'token requests need no CSRF token');
  assert.equal((await anon.request('DELETE', '/api/repos/owner/app', { confirm: 'owner/app' }, withToken(full.body.token))).status, 403, 'delete needs delete_repo');

  const dir = path.join(tmp, 'tok');
  await run('git', ['-c', 'credential.helper=', 'clone', '-q', `http://owner:${full.body.token}@${new URL(t.base).host}/owner/secret.git`, dir]);
  assert.ok(fs.existsSync(path.join(dir, 'README.md')));
  await assert.rejects(run('git', ['-c', 'credential.helper=', 'clone', '-q', `http://owner:${readOnly.body.token}@${new URL(t.base).host}/owner/secret.git`, path.join(tmp, 'tok2')]));

  await c.owner.del(`/api/user/tokens/${full.body.id}`);
  assert.equal((await anon.get('/api/repos/owner/secret', withToken(full.body.token))).status, 401);
});

test('SSRF guard rejects private and local webhook targets', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '::1', 'fd00::1', '::ffff:10.0.0.1', '0.0.0.0']) {
    assert.ok(isPrivateAddress(ip), ip);
  }
  for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700::1111']) assert.ok(!isPrivateAddress(ip), ip);
  assert.ok(validateHookUrl('http://127.0.0.1:9/x', false));
  assert.ok(validateHookUrl('http://localhost/x', false));
  assert.ok(validateHookUrl('ftp://example.com', false));
  assert.equal(validateHookUrl('https://hooks.example.com/kex', false), null);
});

test('webhooks: signed ping, push and issue events, delivery log', async () => {
  const url = `http://127.0.0.1:${receiver.address().port}/hook`;
  assert.equal((await c.other.post('/api/repos/owner/app/hooks', { url })).status, 403);
  const hook = await c.owner.post('/api/repos/owner/app/hooks', { url, secret: 's3cret', events: ['push', 'issues'] });
  assert.equal(hook.status, 201, JSON.stringify(hook.body));
  assert.equal(hook.body.has_secret, true);
  assert.equal(hook.body.secret, undefined, 'secrets are never returned');
  await t.app.worker.drain();
  const ping = received.find((r) => r.headers['x-kex-event'] === 'ping');
  assert.ok(ping, 'ping delivered');
  const expected = `sha256=${crypto.createHmac('sha256', 's3cret').update(ping.body).digest('hex')}`;
  assert.equal(ping.headers['x-kex-signature-256'], expected);

  received = [];
  await c.owner.post('/api/repos/owner/app/contents', { branch: 'main', path: 'hook.txt', content: 'x', parent_sha: await tip('owner/app') });
  await c.owner.post('/api/repos/owner/app/issues', { title: 'Hooked issue' });
  await t.app.worker.drain();
  const push = received.find((r) => r.headers['x-kex-event'] === 'push');
  assert.ok(push, 'push event delivered for a web commit');
  assert.equal(JSON.parse(push.body).ref, 'refs/heads/main');
  const issueEv = received.find((r) => r.headers['x-kex-event'] === 'issues');
  assert.equal(JSON.parse(issueEv.body).action, 'opened');
  assert.equal(JSON.parse(issueEv.body).repository.full_name, 'owner/app');

  const deliveries = await c.owner.get(`/api/repos/owner/app/hooks/${hook.body.id}/deliveries`);
  assert.ok(deliveries.body.length >= 3);
  assert.equal(deliveries.body[0].status_code, 200);
  assert.equal(deliveries.body[0].request_headers['X-KEX-Signature-256'], '(signed)');
});

const WORKFLOW = `name: CI
on: [push, manual]
jobs:
  build:
    runs-on: host
    steps:
      - name: Greet
        run: node -e "console.log('hello from ci')"
  test:
    runs-on: host
    needs: [build]
    steps:
      - name: Fail on purpose
        run: node -e "process.exit(3)"
      - name: Never runs
        run: node -e "console.log('unreachable')"
`;

test('workflow files are validated', () => {
  assert.throws(() => parseWorkflow('on: push\njobs: {}', 'x.yml'), WorkflowError);
  assert.throws(() => parseWorkflow('on: push\njobs:\n  a:\n    needs: [b]\n    steps: [{run: x}]\n  b:\n    needs: [a]\n    steps: [{run: y}]', 'x.yml'), /circular/);
  assert.throws(() => parseWorkflow('on: push\njobs:\n  a:\n    runs-on: "docker:x; rm -rf /"\n    steps: [{run: x}]', 'x.yml'), /runs-on/);
  const wf = parseWorkflow(WORKFLOW, '.kex/workflows/ci.yml');
  assert.deepEqual(wf.jobs.map((j) => j.key), ['build', 'test']);
});

test('CI: push triggers a run, the runner executes jobs in order, results are recorded', async () => {
  const commit = await c.owner.post('/api/repos/owner/app/contents', {
    branch: 'main', path: '.kex/workflows/ci.yml', content: WORKFLOW, parent_sha: await tip('owner/app'),
  });
  assert.equal(commit.status, 201, JSON.stringify(commit.body));
  let runs = await c.other.get('/api/repos/owner/app/actions/runs');
  assert.equal(runs.body.runs.length, 1);
  const number = runs.body.runs[0].number;
  let detail = await c.other.get(`/api/repos/owner/app/actions/runs/${number}`);
  assert.deepEqual(detail.body.jobs.map((j) => j.status), ['queued', 'waiting']);

  // Runner endpoints need the runner secret.
  const bad = await fetch(`${t.base}/api/runner/jobs/claim`, { method: 'POST', headers: { authorization: 'Bearer nope', 'content-type': 'application/json' }, body: '{}' });
  assert.equal(bad.status, 401);

  await runner(); // build
  await runner(); // test (released after build succeeded)
  detail = await c.other.get(`/api/repos/owner/app/actions/runs/${number}`);
  assert.equal(detail.body.status, 'completed');
  assert.equal(detail.body.conclusion, 'failure');
  const [build, testJob] = detail.body.jobs;
  assert.equal(build.conclusion, 'success');
  assert.equal(testJob.conclusion, 'failure');
  assert.deepEqual(testJob.step_results.map((s) => s.conclusion), ['failure', 'skipped']);
  assert.equal(testJob.step_results[0].exit_code, 3);
  const log = await c.other.get(`/api/repos/owner/app/actions/runs/${number}/jobs/${build.id}/log`);
  assert.match(log.body.log, /hello from ci/);
  assert.doesNotMatch(log.body.log, /kexjob_/, 'job tokens are redacted from logs');

  const status = await c.other.get(`/api/repos/owner/app/commits/${commit.body.commit}/status`);
  assert.equal(status.body.state, 'failure');
});

test('CI: manual dispatch and cancellation', async () => {
  assert.equal((await c.other.post('/api/repos/owner/app/actions/dispatch', { workflow: '.kex/workflows/ci.yml' })).status, 403);
  const d = await c.owner.post('/api/repos/owner/app/actions/dispatch', { workflow: '.kex/workflows/ci.yml', ref: 'main' });
  assert.equal(d.status, 201, JSON.stringify(d.body));
  assert.equal((await c.owner.post(`/api/repos/owner/app/actions/runs/${d.body.number}/cancel`)).status, 200);
  const cancelled = await c.owner.get(`/api/repos/owner/app/actions/runs/${d.body.number}`);
  assert.equal(cancelled.body.conclusion, 'cancelled');

});

test('packages: publish with a token, immutable files, private visibility', async () => {
  const tok = (await c.owner.post('/api/user/tokens', { name: 'publish', scopes: ['packages'] })).body.token;
  const put = (pathname, body, token) => fetch(`${t.base}${pathname}`, { method: 'PUT', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/gzip' }, body });
  const r1 = await put('/api/packages/owner/toolkit/1.0.0/toolkit-1.0.0.tgz?repo=app', 'tarball-bytes', tok);
  assert.equal(r1.status, 201);
  const meta = await r1.json();
  assert.equal(meta.sha256, crypto.createHash('sha256').update('tarball-bytes').digest('hex'));
  assert.equal((await put('/api/packages/owner/toolkit/1.0.0/toolkit-1.0.0.tgz', 'other', tok)).status, 409, 'published files are immutable');
  assert.equal((await put('/api/packages/other/toolkit/1.0.0/x.tgz', 'x', tok)).status, 403, 'cannot publish for someone else');
  const dl = await fetch(`${t.base}/api/packages/owner/toolkit/1.0.0/toolkit-1.0.0.tgz`);
  assert.equal(await dl.text(), 'tarball-bytes');
  assert.match(dl.headers.get('content-disposition'), /attachment/);
  const pkg = await c.other.get('/api/packages/owner/toolkit');
  assert.equal(pkg.body.repo, 'app');
  assert.equal(pkg.body.versions[0].files[0].download_count, 1);

  assert.equal((await put('/api/packages/owner/internal/0.1.0/a.bin?visibility=private', 'secret', tok)).status, 201);
  assert.equal((await c.other.get('/api/packages/owner/internal')).status, 404);
  assert.equal((await fetch(`${t.base}/api/packages/owner/internal/0.1.0/a.bin`)).status, 404);
  assert.deepEqual((await c.other.get('/api/packages/owner')).body.map((p) => p.name), ['toolkit']);
});

test('insights summarise recent activity', async () => {
  const r = await c.other.get('/api/repos/owner/app/insights?days=7');
  assert.equal(r.status, 200);
  assert.equal(r.body.commit_activity.length, 52);
  assert.ok(r.body.pulse.commits >= 3);
  assert.ok(r.body.pulse.issues_opened >= 2);
  assert.ok(r.body.pulse.workflow_runs >= 1);
  assert.equal(r.body.contributors[0].username, 'owner');
  assert.equal((await c.other.get('/api/repos/owner/secret/insights')).status, 404);
});
