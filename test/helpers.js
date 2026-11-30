import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDb } from '../server/db/index.js';
import { migrate } from '../server/db/migrate.js';
import { createApp } from '../server/app.js';
import { config as baseConfig } from '../server/config.js';

// Starts an app on an ephemeral port with a fresh in-memory database.
export async function startTestServer(overrides = {}) {
  const db = await createDb({ memory: true });
  await migrate(db);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kex-data-'));
  const config = { ...baseConfig, dataDir, secureCookies: false, publicOrigin: '', ...overrides };
  const app = createApp({ db, config, log: { error() {} } });
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    db, base, app, dataDir,
    client: () => new Client(base),
    async close() {
      await new Promise((r) => server.close(r));
      await db.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

// A cookie-keeping client that behaves like the KEX frontend.
export class Client {
  constructor(base) {
    this.base = base;
    this.cookies = new Map();
  }
  cookieHeader() { return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '); }
  store(res) {
    for (const c of res.headers.getSetCookie()) {
      const [pair, ...attrs] = c.split(';');
      const i = pair.indexOf('=');
      const name = pair.slice(0, i);
      const value = pair.slice(i + 1);
      if (attrs.some((a) => a.trim().toLowerCase() === 'max-age=0')) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }
  async request(method, path, body, { csrf = true, headers = {} } = {}) {
    if (!this.cookies.has('kex_csrf')) this.store(await fetch(this.base + '/api/health'));
    const h = { cookie: this.cookieHeader(), ...headers };
    if (csrf) h['x-csrf-token'] = decodeURIComponent(this.cookies.get('kex_csrf') || '');
    if (body !== undefined) h['content-type'] = 'application/json';
    const res = await fetch(this.base + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    this.store(res);
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null, headers: res.headers };
  }
  get(p, o) { return this.request('GET', p, undefined, o); }
  post(p, b = {}, o) { return this.request('POST', p, b, o); }
  patch(p, b = {}, o) { return this.request('PATCH', p, b, o); }
  put(p, b = {}, o) { return this.request('PUT', p, b, o); }
  del(p, o) { return this.request('DELETE', p, undefined, o); }
}
