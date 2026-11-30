#!/usr/bin/env node
// kex: connect a folder to a KEX repository and push it.
//
//   kex login [server]            sign in with a personal access token (repo scope)
//   kex connect <repo url>        link this folder to a repository (…/owner/name.repo)
//   kex push [-m "message"]       commit everything in the folder and push it
//   kex pull [remote] [branch]    bring the repository's latest commits into the folder
//
// The token is kept in your user profile (see configFile()) and handed to git through
// environment variables for each push, so it never appears in a command line, in
// .git/config, or in the remote URL.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Standalone builds (kex.exe) define __KEX_STANDALONE__ and __KEX_VERSION__ at build time;
// the npm package and `npm link` read the version from the nearest package.json.
const STANDALONE = typeof __KEX_STANDALONE__ !== 'undefined' && __KEX_STANDALONE__;
const VERSION = (() => {
  if (typeof __KEX_VERSION__ !== 'undefined') return __KEX_VERSION__;
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const p of [path.join(here, 'package.json'), path.join(here, '..', 'package.json')]) {
    try { return JSON.parse(fs.readFileSync(p, 'utf8')).version; } catch { /* try the next one */ }
  }
  return '0.0.0';
})();
const DEFAULT_SERVER = 'http://localhost:3000';
const REMOTE = 'origin';

// ───────── output ─────────
const color = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code) => (s) => (color ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const dim = paint('2'), bold = paint('1'), green = paint('32'), red = paint('31'), yellow = paint('33');
const say = (...m) => console.log(...m);
class CliError extends Error {
  constructor(message, hint) { super(message); this.hint = hint; }
}

// ───────── config (per user) ─────────
export function configDir(env = process.env) {
  if (env.KEX_CONFIG_DIR) return env.KEX_CONFIG_DIR;
  if (process.platform === 'win32') return path.join(env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'kex-repo');
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'kex-repo');
  return path.join(env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'kex-repo');
}
const configFile = () => path.join(configDir(), 'hosts.json');

function loadConfig() {
  try {
    const c = JSON.parse(fs.readFileSync(configFile(), 'utf8'));
    return { hosts: c.hosts && typeof c.hosts === 'object' ? c.hosts : {}, current: c.current ?? null };
  } catch {
    return { hosts: {}, current: null };
  }
}
function saveConfig(c) {
  fs.mkdirSync(configDir(), { recursive: true, mode: 0o700 });
  const tmp = `${configFile()}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(c, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, configFile());
}

// ───────── URLs ─────────
export function normalizeServer(input) {
  let s = String(input || '').trim();
  if (!s) throw new CliError('Give the server address, for example: kex login http://localhost:3000');
  if (!/^https?:\/\//i.test(s)) s = (/^(localhost|127\.|\[::1\])/i.test(s) ? 'http://' : 'https://') + s;
  let u;
  try { u = new URL(s); } catch { throw new CliError(`"${input}" is not a valid server address.`); }
  if (u.username || u.password) throw new CliError('Leave the user name and password out of the address. kex login asks for a token.');
  return u.origin;
}

/** Accepts …/owner/name.repo, …/owner/name.git, or the repository's web page address. */
export function parseRepoUrl(input) {
  let u;
  try { u = new URL(String(input || '').trim()); } catch { throw new CliError(`"${input}" is not a repository address.`, 'It looks like http://localhost:3000/owner/name.repo'); }
  if (!/^https?:$/.test(u.protocol)) throw new CliError('Only http:// and https:// repository addresses are supported.');
  if (u.username || u.password) throw new CliError('Leave the user name and password out of the address. kex uses the token from kex login.');
  const parts = u.pathname.split('/').filter(Boolean);
  if (parts.length < 2) throw new CliError(`"${input}" doesn't name a repository.`, 'It looks like http://localhost:3000/owner/name.repo');
  const owner = parts[0];
  const name = parts[1].replace(/\.(repo|git)$/i, '');
  const ok = /^[A-Za-z0-9_.-]{1,100}$/;
  if (!ok.test(owner) || !ok.test(name) || name.startsWith('.')) throw new CliError(`"${input}" doesn't name a repository.`);
  return { origin: u.origin, owner, name, url: `${u.origin}/${owner}/${name}.repo`, web: `${u.origin}/${owner}/${name}` };
}

// ───────── HTTP ─────────
async function api(origin, token, method, pathname, body) {
  let res;
  try {
    res = await fetch(origin + pathname, {
      method,
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...(body && { 'Content-Type': 'application/json' }) },
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error',
    });
  } catch (err) {
    throw new CliError(`Can't reach ${origin} (${err.cause?.code || err.message}).`, 'Check the address and that the KEX server is running.');
  }
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}
const apiMessage = (r) => {
  const fields = r.data?.fields || r.data?.errors;
  const detail = fields && typeof fields === 'object' ? Object.values(fields).join(' ') : '';
  return [r.data?.error || r.data?.message || `HTTP ${r.status}`, detail].filter(Boolean).join(': ');
};

// ───────── git ─────────
function git(args, opts = {}) {
  const r = spawnSync('git', args, { cwd: opts.cwd ?? process.cwd(), encoding: 'utf8', env: opts.env ?? process.env, stdio: opts.inherit ? 'inherit' : 'pipe', windowsHide: true });
  if (r.error) {
    if (r.error.code === 'ENOENT') throw new CliError('Git is not installed (or not on PATH).', 'Install it from https://git-scm.com and open a new terminal.');
    throw r.error;
  }
  return { code: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}
const gitOk = (args, opts) => {
  const r = git(args, opts);
  if (r.code !== 0) throw new CliError(`git ${args[0]} failed: ${r.err || r.out || `exit ${r.code}`}`);
  return r.out;
};
const samePath = (a, b) => {
  const n = (p) => path.resolve(p).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? n(a).toLowerCase() === n(b).toLowerCase() : n(a) === n(b);
};
function topLevel() {
  const r = git(['rev-parse', '--show-toplevel']);
  return r.code === 0 ? path.resolve(r.out) : null;
}

/** Env that makes git send the token to this server only, without writing it anywhere. */
export function authEnv(origin, username, token, base = process.env) {
  const env = { ...base, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' };
  let n = Number.parseInt(base.GIT_CONFIG_COUNT || '0', 10) || 0;
  const add = (k, v) => { env[`GIT_CONFIG_KEY_${n}`] = k; env[`GIT_CONFIG_VALUE_${n}`] = v; n++; };
  add(`http.${origin}/.extraHeader`, `Authorization: Basic ${Buffer.from(`${username}:${token}`).toString('base64')}`);
  add('credential.helper', ''); // don't ask (or store into) the system credential manager for this push
  env.GIT_CONFIG_COUNT = String(n);
  return env;
}

// Files that usually hold secrets; kex push refuses to upload them unless they're ignored.
const SECRET = [/^\.env(\..+)?$/i, /^\.npmrc$/i, /^\.netrc$/i, /^\.pgpass$/i, /^id_(rsa|dsa|ecdsa|ed25519)$/i, /\.(pem|key|p12|pfx|keystore|jks)$/i, /^credentials(\.json)?$/i, /^client_secret.*\.json$/i];
export function looksSecret(file) {
  const base = file.split(/[\\/]/).pop();
  if (/^\.env\.(example|sample|template)$/i.test(base)) return false;
  return SECRET.some((re) => re.test(base));
}

// ───────── prompts ─────────
function ask(question, { hidden = false } = {}) {
  return new Promise((resolve, reject) => {
    const { stdin, stdout } = process;
    if (!stdin.isTTY) {
      // Piped input: read the first line.
      let buf = '';
      stdin.setEncoding('utf8');
      stdin.on('data', (d) => { buf += d; });
      stdin.on('end', () => resolve(buf.split(/\r?\n/)[0].trim()));
      stdin.on('error', reject);
      return;
    }
    stdout.write(question);
    let value = '';
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    const done = (v, err) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off('data', onData);
      stdout.write('\n');
      err ? reject(err) : resolve(v.trim());
    };
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') return done(value);
        if (ch === '\u0003') return done('', new CliError('Cancelled.'));
        if (ch === '\u007f' || ch === '\b') {
          if (value) { value = value.slice(0, -1); if (!hidden) stdout.write('\b \b'); }
          continue;
        }
        if (ch < ' ') continue;
        value += ch;
        stdout.write(hidden ? '' : ch);
      }
    };
    stdin.on('data', onData);
  });
}

// ───────── commands ─────────
function requireHost(origin) {
  const cfg = loadConfig();
  const envToken = process.env.KEX_TOKEN;
  const host = cfg.hosts[origin];
  if (envToken) return { username: host?.username || 'kex', token: envToken };
  if (!host?.token) throw new CliError(`You're not logged in to ${origin}.`, `Run: kex login ${origin}`);
  return host;
}

async function login(args) {
  const cfg = loadConfig();
  const origin = normalizeServer(args._[0] || (process.stdin.isTTY ? (await ask(`Server ${dim(`(${cfg.current || DEFAULT_SERVER})`)}: `)) : '') || cfg.current || DEFAULT_SERVER);
  say(dim(`Create a token at ${origin}/settings/tokens with the "repo" scope.`));
  const token = args.token ?? await ask('Access token (hidden): ', { hidden: true });
  if (!token) throw new CliError('No token entered.');
  if (!/^kex_\S+$/.test(token)) throw new CliError('That is not a KEX access token. Tokens start with "kex_".');
  const r = await api(origin, token, 'GET', '/api/user');
  if (r.status === 401) throw new CliError('The server rejected this token. It may be wrong, revoked or expired.');
  if (r.status === 404) throw new CliError(`${origin} doesn't look like a KEX server (or it's an older version without /api/user).`);
  if (r.status !== 200) throw new CliError(`Login failed: ${apiMessage(r)}`);
  const { username, scopes } = r.data;
  if (Array.isArray(scopes) && !scopes.includes('repo')) {
    throw new CliError(`This token doesn't have the "repo" scope (it has: ${scopes.join(', ') || 'none'}).`, `Create one with "repo" checked at ${origin}/settings/tokens.`);
  }
  cfg.hosts[origin] = { username, token, saved_at: new Date().toISOString() };
  cfg.current = origin;
  saveConfig(cfg);
  say(green('✔'), `Logged in to ${bold(origin)} as ${bold(username)}.`);
  say(dim(`Token saved in ${configFile()}`));
  say(`Next: ${bold('kex connect')} ${origin}/${username}/<repo>.repo`);
}

async function logout(args) {
  const cfg = loadConfig();
  const origin = args._[0] ? normalizeServer(args._[0]) : cfg.current;
  if (!origin || !cfg.hosts[origin]) return say(`Not logged in${origin ? ` to ${origin}` : ''}.`);
  delete cfg.hosts[origin];
  if (cfg.current === origin) cfg.current = Object.keys(cfg.hosts)[0] ?? null;
  saveConfig(cfg);
  say(green('✔'), `Logged out of ${origin}. The token was removed from this computer.`);
  say(dim(`To revoke the token itself, delete it at ${origin}/settings/tokens.`));
}

async function status() {
  const cfg = loadConfig();
  const hosts = Object.entries(cfg.hosts);
  if (!hosts.length) say('Not logged in. Run: kex login');
  for (const [origin, h] of hosts) say(`${origin === cfg.current ? '●' : '○'} ${origin}  ${bold(h.username)}`);
  const top = topLevel();
  if (top) {
    const remote = git(['remote', 'get-url', REMOTE]);
    say(`\nFolder: ${top}`);
    say(remote.code === 0 ? `Connected to: ${remote.out}` : 'Not connected to a repository. Run: kex connect <url>');
    const b = currentBranch(top);
    if (b) say(`Branch: ${bold(b)}`);
  }
}

async function connect(args) {
  const target = args._[0];
  if (!target) throw new CliError('Usage: kex connect <repo url>', 'Example: kex connect http://localhost:3000/ram/kex.repo');
  const repo = parseRepoUrl(target);
  const host = requireHost(repo.origin);

  // Does the repository exist (and can this token see it)?
  let r = await api(repo.origin, host.token, 'GET', `/api/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`);
  if (r.status === 401) throw new CliError('Your saved token no longer works.', `Run: kex login ${repo.origin}`);
  if (r.status === 404) {
    if (!args.create) {
      throw new CliError(`${repo.owner}/${repo.name} doesn't exist on ${repo.origin}, or your token can't see it.`,
        `To create it, run: kex connect ${repo.url} --create${args.public ? '' : '   (add --public for a public repository)'}`);
    }
    const body = { name: repo.name, visibility: args.public ? 'public' : 'private' };
    if (repo.owner.toLowerCase() !== host.username.toLowerCase()) body.owner = repo.owner;
    r = await api(repo.origin, host.token, 'POST', '/api/repos', body);
    if (r.status !== 201 && r.status !== 200) throw new CliError(`Couldn't create the repository: ${apiMessage(r)}`);
    say(green('✔'), `Created ${body.visibility} repository ${bold(`${repo.owner}/${repo.name}`)}.`);
  } else if (r.status !== 200) {
    throw new CliError(`Couldn't open the repository: ${apiMessage(r)}`);
  }
  const info = r.data;
  const defaultBranch = info.default_branch || 'main';
  if (info.permission && !['write', 'maintain', 'admin'].includes(info.permission)) say(yellow('!'), `You have ${info.permission} access, so you can't push to this repository.`);

  // Make this folder a Git repository (only this folder, never a parent).
  const cwd = process.cwd();
  const top = topLevel();
  if (top && !samePath(top, cwd)) {
    throw new CliError(`This folder is inside another Git repository (${top}).`, `Run kex connect from ${top}, or move this folder out of it.`);
  }
  if (!top) {
    gitOk(['init', '-q', '-b', defaultBranch]);
    say(green('✔'), `Started a Git repository in ${cwd}`);
  }

  const existing = git(['remote', 'get-url', REMOTE]);
  if (existing.code === 0) {
    if (existing.out === repo.url) {
      say(green('✔'), `Already connected to ${repo.url}`);
    } else if (!args.force) {
      throw new CliError(`This folder is already connected to ${existing.out}.`, `To switch it to ${repo.url}, run: kex connect ${repo.url} --force`);
    } else {
      gitOk(['remote', 'set-url', REMOTE, repo.url]);
      say(green('✔'), `Switched from ${existing.out} to ${bold(repo.url)}`);
    }
  } else {
    gitOk(['remote', 'add', REMOTE, repo.url]);
    say(green('✔'), `Connected to ${bold(repo.url)}`);
  }
  say(`Next: ${bold('kex push')}`);
}

/** The KEX repository a remote of this folder points at, plus the saved login for it. */
function connected(remoteName) {
  const top = topLevel();
  if (!top) throw new CliError('This folder is not connected to a repository.', 'Run: kex connect <repo url>');
  const remote = git(['remote', 'get-url', remoteName], { cwd: top });
  if (remote.code !== 0) {
    if (remoteName === REMOTE) throw new CliError('This folder is not connected to a repository.', 'Run: kex connect <repo url>');
    const names = git(['remote'], { cwd: top }).out.split(/\s+/).filter(Boolean);
    throw new CliError(`There is no remote called "${remoteName}".`, `Remotes here: ${names.join(', ') || 'none'}`);
  }
  const repo = parseRepoUrl(remote.out);
  return { top, repo, host: requireHost(repo.origin) };
}

function identityArgs(cwd, host, origin) {
  const id = [];
  if (git(['config', 'user.name'], { cwd }).code !== 0) id.push('-c', `user.name=${host.username}`);
  if (git(['config', 'user.email'], { cwd }).code !== 0) id.push('-c', `user.email=${host.username}@users.noreply.${new URL(origin).hostname}`);
  return id;
}

const scrub = (s) => s.replace(/Authorization: Basic \S+/g, 'Authorization: Basic ***');
const authFailed = (err) => /\b401\b|Authentication failed|Invalid username or password|could not read Username/i.test(err);

/** Run an authenticated git command. Its normal output is shown (unless quiet); `all` holds stdout+stderr for diagnosis. */
function gitRemote(args, { top, repo, host }, { quiet = false } = {}) {
  const r = spawnSync('git', args, { cwd: top, env: authEnv(repo.origin, host.username, host.token), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  if (r.error) throw r.error;
  if (r.stdout && !quiet) process.stdout.write(scrub(r.stdout));
  return { code: r.status, out: r.stdout || '', err: r.stderr || '', all: `${r.stdout || ''}\n${r.stderr || ''}` };
}

/** Branch names on the server, or null when it can't be reached. */
function serverBranches(ctx) {
  const r = gitRemote(['ls-remote', '--heads', REMOTE], ctx, { quiet: true });
  if (r.code !== 0) return null;
  return r.out.split('\n').map((l) => l.split('\t')[1]).filter(Boolean).map((ref) => ref.replace(/^refs\/heads\//, ''));
}

function validBranchName(name, cwd) {
  if (!name || name.startsWith('-')) return false;
  return git(['check-ref-format', '--branch', name], { cwd }).code === 0;
}

// kex branch                 list branches (here and on the server)
// kex branch new <name>      create a branch from the current one and switch to it
// kex branch switch <name>   switch to a branch (fetching it from the server if needed)
// kex branch delete <name>   delete a branch from this folder (not from the server)
async function branch(args) {
  const [sub = 'list', name] = args._;
  const action = { ls: 'list', list: 'list', new: 'new', create: 'new', switch: 'switch', use: 'switch', checkout: 'switch', delete: 'delete', remove: 'delete', rm: 'delete' }[sub];
  if (!action) throw new CliError(`Unknown branch command "${sub}".`, 'Use: kex branch, kex branch new <name>, kex branch switch <name>, kex branch delete <name>');
  const top = topLevel();
  if (!top) throw new CliError('This folder is not a Git repository yet.', 'Run: kex connect <repo url>');
  const opts = { cwd: top };
  const current = currentBranch(top);
  const local = git(['for-each-ref', '--format=%(refname:short)', 'refs/heads'], opts).out.split('\n').filter(Boolean);
  const hasRemote = git(['remote', 'get-url', REMOTE], opts).code === 0;
  const remoteCtx = () => (hasRemote ? connected(REMOTE) : null);

  if (action === 'list') {
    const ctx = remoteCtx();
    const onServer = ctx ? serverBranches(ctx) : null;
    const names = [...new Set([...local, ...(current && !local.includes(current) ? [current] : [])])].sort((a, b) => (a === current ? -1 : b === current ? 1 : a.localeCompare(b)));
    say(bold('Branches in this folder'));
    if (!names.length) say(dim('  none yet'));
    const width = Math.max(8, ...names.map((n) => n.length));
    for (const n of names) {
      const where = !onServer ? '' : onServer.includes(n) ? dim('on the server') : yellow('not on the server yet (kex push uploads it)');
      say(`${n === current ? green('*') : ' '} ${n === current ? bold(n.padEnd(width)) : n.padEnd(width)}  ${where}`);
    }
    if (onServer) {
      const only = onServer.filter((n) => !names.includes(n));
      if (only.length) {
        say(`\n${bold('Only on the server')}`);
        for (const n of only) say(`  ${n.padEnd(width)}  ${dim(`kex branch switch ${n}`)}`);
      }
    } else if (hasRemote) say(dim('\n(Could not reach the server to list its branches.)'));
    return;
  }

  if (!name) throw new CliError(`Name the branch: kex branch ${sub} <name>`);

  if (action === 'new') {
    if (!validBranchName(name, top)) throw new CliError(`"${name}" isn't a valid branch name.`, 'Use letters, numbers, "-", "_", "." and "/" (no spaces), e.g. kex branch new demo');
    if (local.includes(name) || name === current) throw new CliError(`A branch called "${name}" already exists.`, `Switch to it with: kex branch switch ${name}`);
    const from = args.from || current;
    if (git(['rev-parse', '--verify', '-q', 'HEAD'], opts).code !== 0) {
      // No commits yet: just rename the branch you're on.
      gitOk(['symbolic-ref', 'HEAD', `refs/heads/${name}`], opts);
    } else {
      const r = git(['switch', '-c', name, ...(args.from ? [args.from] : [])], opts);
      if (r.code !== 0) throw new CliError(`Couldn't create "${name}": ${r.err || r.out}`);
    }
    say(green('✔'), `Created branch ${bold(name)}${from ? ` from ${from}` : ''} and switched to it.`);
    say(dim('Your uncommitted changes (if any) came with you.'));
    say(`Next: ${bold('kex push')} uploads ${name} to the repository.`);
    return;
  }

  if (action === 'switch') {
    if (name === current) return say(`Already on ${bold(name)}.`);
    if (local.includes(name)) {
      const r = git(['switch', name], opts);
      if (r.code !== 0) {
        if (/would be overwritten|commit your changes or stash/i.test(r.err)) {
          throw new CliError(`Your uncommitted changes clash with files on "${name}".`, `Save them first with kex push (on ${current}), then switch again.`);
        }
        throw new CliError(`Couldn't switch to "${name}": ${r.err || r.out}`);
      }
      return say(green('✔'), `Switched to ${bold(name)}.`);
    }
    // Not here: maybe it exists on the server.
    const ctx = remoteCtx();
    if (!ctx) throw new CliError(`There is no branch called "${name}".`, `Create it with: kex branch new ${name}`);
    if (!validBranchName(name, top)) throw new CliError(`"${name}" isn't a valid branch name.`);
    const f = gitRemote(['fetch', '--quiet', REMOTE, `+refs/heads/${name}:refs/remotes/${REMOTE}/${name}`], ctx, { quiet: true });
    if (f.code !== 0) {
      if (authFailed(f.all)) throw new CliError('The server rejected your token.', `Run: kex login ${ctx.repo.origin}`);
      if (/couldn't find remote ref/i.test(f.all)) throw new CliError(`There is no branch called "${name}" here or on the server.`, `Create it with: kex branch new ${name}`);
      throw new CliError(`Couldn't get "${name}" from the server: ${scrub(f.err).trim()}`);
    }
    const r = git(['switch', '-c', name, '--track', `${REMOTE}/${name}`], opts);
    if (r.code !== 0) {
      if (/would be overwritten|untracked working tree files/i.test(r.err)) {
        throw new CliError(`Your uncommitted changes clash with files on "${name}".`, `Save them first with kex push (on ${current}), then switch again.`);
      }
      throw new CliError(`Couldn't switch to "${name}": ${r.err || r.out}`);
    }
    return say(green('✔'), `Switched to ${bold(name)} (downloaded from the server).`);
  }

  if (action === 'delete') {
    if (name === current) throw new CliError(`You're on "${name}", so it can't be deleted.`, 'Switch to another branch first, e.g. kex branch switch main');
    if (!local.includes(name)) throw new CliError(`There is no branch called "${name}" in this folder.`);
    const r = git(['branch', args.force ? '-D' : '-d', name], opts);
    if (r.code !== 0) {
      if (/not fully merged/i.test(r.err)) throw new CliError(`"${name}" has commits that aren't on any other branch, so deleting it would lose them.`, `If you're sure, run: kex branch delete ${name} --force`);
      throw new CliError(`Couldn't delete "${name}": ${r.err || r.out}`);
    }
    say(green('✔'), `Deleted ${bold(name)} from this folder.`);
    const ctx = remoteCtx();
    if (ctx && serverBranches(ctx)?.includes(name)) say(dim(`It still exists on the server (${ctx.repo.web}).`));
  }
}

function currentBranch(top) {
  const b = git(['symbolic-ref', '--short', 'HEAD'], { cwd: top });
  return b.code === 0 ? b.out : null;
}

async function pull(args) {
  const remoteName = args._[0] || REMOTE;
  const ctx = connected(remoteName);
  const { top, repo, host } = ctx;
  const hasCommits = git(['rev-parse', '--verify', '-q', 'HEAD'], { cwd: top }).code === 0;
  const branch = args._[1] || currentBranch(top);
  if (!branch) throw new CliError('You are not on a branch (detached HEAD).', `Name the branch: kex pull ${remoteName} main`);

  say(dim(`Pulling ${branch} from ${repo.url} …`));
  const pullArgs = [...identityArgs(top, host, repo.origin), 'pull', args.rebase ? '--rebase' : '--no-rebase'];
  if (args['allow-unrelated-histories']) pullArgs.push('--allow-unrelated-histories');
  let r = gitRemote([...pullArgs, remoteName, branch], ctx);
  if (r.code !== 0 && /unrelated histories/i.test(r.all) && !args['allow-unrelated-histories']) {
    // This folder and the repository were started separately (e.g. the repo was created with a README on
    // the website). Join them: nothing is overwritten, and files changed on both sides still stop as conflicts.
    say(yellow('!'), 'This folder and the repository were started separately. Joining their histories…');
    r = gitRemote([...pullArgs, '--allow-unrelated-histories', remoteName, branch], ctx);
  }
  if (r.code !== 0) {
    const err = r.all;
    process.stderr.write(scrub(r.err));
    if (authFailed(err)) throw new CliError('The server rejected your token.', `Run: kex login ${repo.origin}`);
    if (/couldn't find remote ref/i.test(err)) {
      throw new CliError(`The repository has no branch called "${branch}" yet.`,
        hasCommits ? 'Nothing to pull. Run kex push to upload this folder.' : 'The repository is empty, so there is nothing to pull yet.');
    }
    if (/would be overwritten/i.test(err)) {
      throw new CliError('Your local changes would be overwritten by the pull.', 'Run kex push first to save them (it commits them), then kex pull again.');
    }
    if (/CONFLICT|Automatic merge failed/i.test(err)) {
      throw new CliError('Some files changed both here and on the server (merge conflict).',
        'Open the files listed above, keep the lines you want, delete the <<<<<<< ======= >>>>>>> markers, then run kex push.');
    }
    throw new CliError('Pull failed (see the message from git above).');
  }
  if (r.err) process.stderr.write(dim(scrub(r.err)));
  // First pull into a fresh folder: track the remote branch so a plain "kex pull" works next time.
  if (!hasCommits) git(['branch', '--set-upstream-to', `${remoteName}/${branch}`], { cwd: top });
  // Pulling can leave this folder ahead of the server (a merge, or commits a rejected push left behind).
  const ahead = Number(git(['rev-list', '--count', `${remoteName}/${branch}..HEAD`], { cwd: top }).out) || 0;
  if (ahead) {
    say(green('✔'), `Got the latest from ${bold(repo.web)} (${branch}).`);
    say(yellow('!'), `Your folder has ${ahead} ${ahead === 1 ? 'commit' : 'commits'} the repository doesn't have yet. Run ${bold('kex push')} to upload ${ahead === 1 ? 'it' : 'them'}.`);
  } else {
    say(green('✔'), `This folder matches ${bold(repo.web)} (${branch}).`);
  }
}

async function push(args) {
  const remoteName = args._[0] || REMOTE;
  const ctx = connected(remoteName);
  const { top, repo, host } = ctx;
  const opts = { cwd: top };

  // Unfinished merge from kex pull: refuse files that still carry conflict markers.
  const unmerged = git(['diff', '--name-only', '--diff-filter=U'], opts).out.split(/\r?\n/).filter(Boolean);
  const marked = unmerged.filter((f) => {
    try { return /^(<{7}|>{7}) /m.test(fs.readFileSync(path.join(top, f), 'utf8')); } catch { return false; }
  });
  if (marked.length) {
    throw new CliError(`Not pushing: these files still have merge conflicts:\n${marked.map((f) => `  ${f}`).join('\n')}`,
      'Open them, keep the lines you want, delete the <<<<<<< ======= >>>>>>> markers, then run kex push again.');
  }

  // What would be added? Refuse secret-looking files that aren't ignored.
  const changes = git(['status', '--porcelain=v1', '-z', '--untracked-files=all'], opts).out
    .split('\0').filter(Boolean).map((l) => l.slice(3));
  const secrets = changes.filter(looksSecret);
  if (secrets.length && !args['allow-secrets']) {
    throw new CliError(`Not pushing: these files look like they hold secrets:\n${secrets.map((f) => `  ${f}`).join('\n')}`,
      'Add them to .gitignore (recommended), or run kex push --allow-secrets if you really mean to upload them.');
  }

  const merging = fs.existsSync(path.join(top, '.git', 'MERGE_HEAD'));
  if (changes.length || merging) {
    gitOk(['add', '-A'], opts);
    const message = args.m || args.message || (merging ? 'Merge changes from the server' : `Update from kex push (${new Date().toISOString().slice(0, 16).replace('T', ' ')})`);
    gitOk([...identityArgs(top, host, repo.origin), 'commit', '-q', '-m', message], opts);
    const count = gitOk(['show', '--name-only', '--format=', 'HEAD'], opts).split('\n').filter(Boolean).length || changes.length;
    say(green('✔'), `Committed ${count} ${count === 1 ? 'file' : 'files'}: ${dim(message)}`);
  } else if (git(['rev-parse', '--verify', '-q', 'HEAD'], opts).code !== 0) {
    throw new CliError('Nothing to push: this folder has no files yet.');
  } else {
    say(dim('No new changes to commit.'));
  }

  const branch = args._[1] || currentBranch(top);
  if (!branch) throw new CliError('You are not on a branch (detached HEAD).', 'Check out a branch first, for example: git switch main');
  say(dim(`Pushing ${branch} to ${repo.url} …`));
  const r = gitRemote(['push', '-u', remoteName, branch], ctx);
  if (r.code !== 0) {
    process.stderr.write(scrub(r.err));
    if (authFailed(r.all)) throw new CliError('The server rejected your token.', `Run: kex login ${repo.origin}`);
    if (/fetch first|non-fast-forward|\[rejected\]/i.test(r.err) && !/pre-receive|protected/i.test(r.err)) {
      throw new CliError('The repository has commits this folder doesn\'t have yet.', `Get them first: kex pull ${remoteName} ${branch}   then run kex push again.`);
    }
    throw new CliError('Push failed (see the message from the server above).');
  }
  if (r.err) process.stderr.write(dim(scrub(r.err)));
  say(green('✔'), `Pushed to ${bold(repo.web)}`);
}

function help() {
  say(`${bold('kex')} ${dim(VERSION)}  connect a folder to a KEX repository and push it

${bold('Usage')}
  kex login [server]                 sign in with an access token (needs the "repo" scope)
  kex connect <repo url> [--create] [--public] [--force]
                                     link this folder to a repository, e.g.
                                     kex connect http://localhost:3000/ram/kex.repo
  kex push [remote] [branch] [-m "message"]
                                     commit every change in this folder and push it
  kex pull [remote] [branch] [--rebase] [--allow-unrelated-histories]
                                     bring the repository's latest commits into
                                     this folder, e.g. kex pull origin main
  kex branch                         list branches here and on the server
  kex branch new <name> [--from <branch>]
                                     create a branch and switch to it, e.g.
                                     kex branch new demo
  kex branch switch <name>           switch branch (downloads it if it's only
                                     on the server)
  kex branch delete <name> [--force] delete a branch from this folder
  kex status                         show where you're logged in and connected
  kex logout [server]                remove the saved token from this computer

${bold('Notes')}
  --create   creates the repository if it doesn't exist (private unless --public)
  Files listed in .gitignore are never pushed. Files that look like secrets
  (.env, *.pem, id_rsa …) are refused unless you pass --allow-secrets.
  KEX_TOKEN overrides the saved token, for scripts and CI.`);
}

// ───────── main ─────────
export function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-m' || a === '--message' || a === '--token' || a === '--from') { out[a.replace(/^-+/, '')] = argv[++i]; continue; }
    if (a.startsWith('--')) { const [k, v] = a.slice(2).split('=', 2); out[k] = v ?? true; continue; }
    out._.push(a);
  }
  return out;
}

const COMMANDS = { login, logout, connect, push, pull, branch, status, whoami: status };

async function main(argv) {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') return help();
  if (cmd === '--version' || cmd === '-v') return say(VERSION);
  const run = COMMANDS[cmd];
  if (!run) throw new CliError(`Unknown command "${cmd}".`, 'Run kex help to see the commands.');
  await run(parseArgs(rest));
}

const isMain = () => {
  if (STANDALONE) return true;
  try { return Boolean(process.argv[1]) && samePath(fs.realpathSync(process.argv[1]), fileURLToPath(import.meta.url)); } catch { return false; }
};
if (isMain()) {
  // In a standalone build the program path may appear once or twice at the start of argv.
  let args = process.argv.slice(1);
  if (STANDALONE) { while (args.length && samePath(args[0], process.execPath)) args = args.slice(1); } else args = args.slice(1);
  main(args).catch((err) => {
    if (err instanceof CliError) {
      console.error(red('✖'), err.message);
      if (err.hint) console.error(dim(err.hint));
    } else {
      console.error(red('✖'), err?.stack || err);
    }
    process.exitCode = 1;
  });
}
