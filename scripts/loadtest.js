#!/usr/bin/env node
// Self-contained load test: starts KEX on a throwaway data directory, seeds a
// user, repository (with history), issues and a release, then drives the main
// read paths with concurrent clients and reports throughput and latency.
//
//   npm run loadtest -- --duration 15 --concurrency 20
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? Number(process.argv[i + 1]) : d; };
const DURATION = arg('duration', 10);
const CONCURRENCY = arg('concurrency', 16);
const PORT = arg('port', 3101);
const BASE = `http://127.0.0.1:${PORT}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kex-load-'));

const server = spawn(process.execPath, ['server/index.js'], {
  env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', KEX_DATA_DIR: dataDir, KEX_DISABLE_RATE_LIMITS: '1', NODE_ENV: 'development', KEX_LOG_LEVEL: 'warn' },
  stdio: ['ignore', 'ignore', 'inherit'],
});
const stop = () => { server.kill(); try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* best effort */ } };
process.on('exit', stop);

async function waitUp() {
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`${BASE}/api/health`)).ok) return; } catch { /* not yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('server did not start');
}

// Minimal cookie client for seeding.
const jar = new Map();
async function call(method, p, body) {
  const headers = { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '), 'x-csrf-token': decodeURIComponent(jar.get('kex_csrf') || '') };
  if (body) headers['content-type'] = 'application/json';
  const res = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  for (const c of res.headers.getSetCookie()) { const [pair] = c.split(';'); const i = pair.indexOf('='); jar.set(pair.slice(0, i), pair.slice(i + 1)); }
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${p}: ${res.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

async function seed() {
  await call('GET', '/api/health');
  await call('POST', '/api/auth/register', { username: 'load', email: 'load@example.test', password: 'load test password' });
  await call('POST', '/api/repos', { name: 'big', description: 'Load test repository', auto_init: true });
  let parent = (await call('GET', '/api/repos/load/big/refs')).branches[0].sha;
  const files = [];
  for (let i = 0; i < 40; i++) files.push({ path: `src/module${i}.js`, content: Buffer.from(`export const value${i} = ${i};\n`.repeat(50)).toString('base64') });
  for (let i = 0; i < 20; i++) files.push({ path: `docs/page${i}.md`, content: Buffer.from(`# Page ${i}\n\nText.\n`).toString('base64') });
  parent = (await call('POST', '/api/repos/load/big/upload', { branch: 'main', dir: '', files, parent_sha: parent, message: 'Add sources' })).commit;
  for (let i = 0; i < 30; i++) {
    parent = (await call('POST', '/api/repos/load/big/contents', { branch: 'main', path: `src/module${i % 40}.js`, content: `export const v = ${i};\n`, old_path: `src/module${i % 40}.js`, parent_sha: parent })).commit;
  }
  for (let i = 0; i < 50; i++) await call('POST', '/api/repos/load/big/issues', { title: `Issue ${i}`, body: 'Body text' });
}

const SCENARIOS = [
  ['health', '/api/health'],
  ['repo', '/api/repos/load/big'],
  ['tree (root)', '/api/repos/load/big/contents?spec='],
  ['tree (src)', '/api/repos/load/big/contents?spec=main/src'],
  ['file', '/api/repos/load/big/contents?spec=main/src/module3.js'],
  ['commits', '/api/repos/load/big/commits?spec=main'],
  ['issues', '/api/repos/load/big/issues?state=open'],
  ['explore', '/api/explore/repos?sort=stars'],
  ['avatar', '/api/avatars/load'],
  ['SPA html', '/load/big'],
];

async function runScenario(url) {
  const latencies = [];
  let errors = 0;
  const end = Date.now() + DURATION * 1000;
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (Date.now() < end) {
      const t0 = performance.now();
      try {
        const res = await fetch(BASE + url);
        await res.arrayBuffer();
        if (!res.ok) errors++;
      } catch { errors++; }
      latencies.push(performance.now() - t0);
    }
  }));
  latencies.sort((a, b) => a - b);
  const q = (p) => latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * p))].toFixed(1);
  return { requests: latencies.length, rps: (latencies.length / DURATION).toFixed(0), p50: q(0.5), p95: q(0.95), p99: q(0.99), errors };
}

try {
  await waitUp();
  process.stdout.write('Seeding… ');
  await seed();
  console.log('done.');
  console.log(`Each scenario: ${DURATION}s, ${CONCURRENCY} concurrent clients, ${os.cpus().length} CPUs, Node ${process.version}\n`);
  console.log('scenario        requests   req/s    p50 ms   p95 ms   p99 ms   errors');
  for (const [name, url] of SCENARIOS) {
    const r = await runScenario(url);
    console.log(`${name.padEnd(15)} ${String(r.requests).padStart(8)} ${r.rps.padStart(7)} ${r.p50.padStart(9)} ${r.p95.padStart(8)} ${r.p99.padStart(8)} ${String(r.errors).padStart(8)}`);
  }
} catch (err) {
  console.error(err);
  process.exitCode = 1;
} finally {
  stop();
}
