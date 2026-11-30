#!/usr/bin/env node
// KEX CI runner. Runs separately from the KEX server (ideally on another machine).
//
//   node runner/kex-runner.js --url https://kex.example.com --token $KEX_RUNNER_TOKEN \
//        --name build-1 --docker            # run jobs in throwaway containers (recommended)
//   node runner/kex-runner.js ... --unsafe-host-execution   # run "runs-on: host" jobs directly
//
// Host execution runs repository code with this user's privileges and is only
// appropriate for trusted repositories on a dedicated machine.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
const flag = (name) => args.includes(`--${name}`);

const BASE = (opt('url', process.env.KEX_URL) || '').replace(/\/$/, '');
const TOKEN = opt('token', process.env.KEX_RUNNER_TOKEN);
const NAME = opt('name', `${os.hostname()}-runner`);
const ONCE = flag('once');
const labels = [];
if (flag('unsafe-host-execution')) labels.push('host');
if (flag('docker')) labels.push('docker');
if (!BASE || !TOKEN || !labels.length) {
  console.error('Usage: kex-runner --url <KEX url> --token <runner token> [--name n] (--docker | --unsafe-host-execution) [--once]');
  process.exit(2);
}

const log = (...m) => console.log(`[kex-runner ${new Date().toISOString()}]`, ...m);

async function call(pathname, { token = TOKEN, body } = {}) {
  const res = await fetch(BASE + pathname, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { status: res.status });
  return data;
}

// Prefer bash (also Git Bash on Windows), then sh, then cmd.exe.
function shell() {
  for (const sh of ['bash', 'sh']) {
    if (spawnSync(sh, ['-c', 'exit 0'], { stdio: 'ignore', windowsHide: true }).status === 0) return (cmd) => [sh, ['-e', '-c', cmd]];
  }
  return (cmd) => ['cmd.exe', ['/d', '/s', '/c', cmd]];
}
const hostShell = labels.includes('host') ? shell() : null;

// Buffers output and ships it to KEX about once a second.
function logShipper(jobId, token) {
  let buf = '';
  let stopped = false;
  let cancelled = false;
  const flush = async () => {
    if (!buf || stopped) return;
    const text = buf;
    buf = '';
    try { await call(`/api/runner/jobs/${jobId}/log`, { token, body: { text } }); }
    catch (err) { if (err.status === 409 || err.status === 401) cancelled = true; }
  };
  const timer = setInterval(flush, 1000);
  return {
    write: (s) => { buf += s; if (buf.length > 256 * 1024) flush(); },
    flush,
    get cancelled() { return cancelled; },
    stop: async () => { clearInterval(timer); await flush(); stopped = true; },
  };
}

function redact(text, secrets) {
  return secrets.reduce((t, s) => (s ? t.split(s).join('***') : t), text);
}

function runCommand(command, argv, { cwd, env, timeoutMs, out, isCancelled, secrets }) {
  return new Promise((resolve) => {
    const child = spawn(command, argv, { cwd, env, windowsHide: true });
    const killTimer = setTimeout(() => { out.write('\n[kex-runner] Step timed out.\n'); child.kill('SIGKILL'); }, timeoutMs);
    const cancelTimer = setInterval(() => { if (isCancelled()) { out.write('\n[kex-runner] Job cancelled.\n'); child.kill('SIGKILL'); } }, 1000);
    child.stdout.on('data', (d) => out.write(redact(d.toString(), secrets)));
    child.stderr.on('data', (d) => out.write(redact(d.toString(), secrets)));
    child.on('error', (err) => out.write(`\n[kex-runner] ${err.message}\n`));
    child.on('close', (code) => { clearTimeout(killTimer); clearInterval(cancelTimer); resolve(code ?? 1); });
  });
}

async function runJob(job) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'kex-job-'));
  const out = logShipper(job.job_id, job.token);
  const deadline = Date.now() + job.timeout_minutes * 60_000;
  const stepResults = [];
  let conclusion = 'success';
  const secrets = [job.token];
  const env = {
    PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT, HOME: work, USERPROFILE: work, TMPDIR: work, TEMP: work, TMP: work,
    LANG: 'C.UTF-8', GIT_TERMINAL_PROMPT: '0', ...job.env,
  };
  try {
    out.write(`[kex-runner] ${NAME}: ${job.repository}@${job.sha.slice(0, 7)} — job "${job.name}" on ${job.runs_on}\n`);
    // Fetch exactly the commit being built, authenticated with the job's read-only token.
    const url = new URL(job.clone_url);
    url.username = 'kex-ci';
    url.password = job.token;
    const src = path.join(work, 'src');
    const gitEnv = { ...env, GIT_CONFIG_NOSYSTEM: '1' };
    for (const argv of [['init', '-q', src], ['-C', src, 'fetch', '-q', '--depth=1', url.toString(), job.sha], ['-C', src, 'checkout', '-q', job.sha]]) {
      const code = await runCommand('git', ['-c', 'credential.helper=', ...argv], { cwd: work, env: gitEnv, timeoutMs: 300_000, out, isCancelled: () => out.cancelled, secrets });
      if (code !== 0) throw new Error('Checking out the repository failed.');
    }
    for (let i = 0; i < job.steps.length; i++) {
      const step = job.steps[i];
      if (conclusion !== 'success' || out.cancelled) { stepResults.push({ conclusion: out.cancelled ? 'cancelled' : 'skipped' }); continue; }
      out.write(`\n##[step] ${step.name}\n$ ${step.run}\n`);
      const started = Date.now();
      let command;
      let argv;
      if (job.runs_on === 'host') [command, argv] = hostShell(step.run);
      else {
        const image = job.runs_on.slice('docker:'.length);
        command = 'docker';
        argv = ['run', '--rm', '--network', 'bridge', '--memory', '2g', '--cpus', '2', '--pids-limit', '512', '--security-opt', 'no-new-privileges',
          '-v', `${src}:/workspace`, '-w', '/workspace', ...Object.entries(job.env).flatMap(([k, v]) => ['-e', `${k}=${v}`]), image, 'sh', '-e', '-c', step.run];
      }
      const code = await runCommand(command, argv, { cwd: src, env, timeoutMs: Math.max(deadline - Date.now(), 1000), out, isCancelled: () => out.cancelled, secrets });
      const ok = code === 0;
      out.write(`\n##[end] ${step.name}: exit code ${code} (${((Date.now() - started) / 1000).toFixed(1)}s)\n`);
      stepResults.push({ conclusion: ok ? 'success' : 'failure', exit_code: code, duration_ms: Date.now() - started });
      if (!ok && !step.continue_on_error) conclusion = 'failure';
      if (Date.now() > deadline) { out.write('\n[kex-runner] Job timed out.\n'); conclusion = 'failure'; }
    }
  } catch (err) {
    out.write(`\n[kex-runner] ${err.message}\n`);
    conclusion = 'error';
  } finally {
    await out.stop();
    fs.rmSync(work, { recursive: true, force: true });
  }
  if (out.cancelled) return log(`job ${job.job_id} cancelled`);
  try {
    await call(`/api/runner/jobs/${job.job_id}/complete`, { token: job.token, body: { conclusion, steps: stepResults } });
  } catch (err) { log(`could not report job ${job.job_id}: ${err.message}`); }
  log(`job ${job.job_id} finished: ${conclusion}`);
}

async function main() {
  const { id } = await call('/api/runner/register', { body: { name: NAME, labels } });
  log(`registered as "${NAME}" (id ${id}) with labels: ${labels.join(', ')}`);
  for (;;) {
    let job = null;
    try { job = await call('/api/runner/jobs/claim', { body: { runner_id: id } }); } catch (err) { log(`claim failed: ${err.message}`); }
    if (job) {
      await runJob(job);
      if (ONCE) return;
    } else if (ONCE) {
      return;
    } else {
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}

main().catch((err) => { console.error(err); process.exit(1); });
