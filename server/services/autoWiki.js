// Auto wiki: builds a starter wiki from what is actually in the repository.
//
// Every line comes from real data: the README, files at the tip of the default branch,
// project manifests (package.json, go.mod, …), CI workflow files, commits, contributors
// and releases. Nothing is invented. Where a fact isn't available, the section is left
// out instead of being filled with placeholder text.
import { listFiles, readBlob, log, countCommits, shortlog, resolveCommit, cachedRefs } from '../git/git.js';
import { computeLanguages } from '../git/languages.js';
import { WORKFLOW_DIR } from '../ci/workflows.js';

const MAX_README = 256 * 1024;
const MAX_MANIFEST = 256 * 1024;

// Conventional meanings of common top-level names. Only used when that name exists.
const KNOWN_DIRS = {
  src: 'Source code', lib: 'Library code', app: 'Application code', server: 'Server code', client: 'Client code',
  api: 'API code', cmd: 'Command-line entry points', pkg: 'Go packages', internal: 'Internal packages',
  public: 'Static files served as they are', static: 'Static files', assets: 'Images, fonts and other assets',
  components: 'UI components', pages: 'Pages / routes', routes: 'Route handlers', views: 'Views / templates',
  templates: 'Templates', styles: 'Stylesheets', css: 'Stylesheets', js: 'JavaScript',
  test: 'Tests', tests: 'Tests', __tests__: 'Tests', spec: 'Tests', e2e: 'End-to-end tests',
  docs: 'Documentation', doc: 'Documentation', examples: 'Examples', example: 'Examples',
  scripts: 'Helper scripts', tools: 'Tooling', bin: 'Executables', build: 'Build output or build scripts', dist: 'Build output',
  config: 'Configuration', configs: 'Configuration', deploy: 'Deployment files', deployment: 'Deployment files',
  migrations: 'Database migrations', db: 'Database code', data: 'Data files', fixtures: 'Test fixtures',
  vendor: 'Vendored dependencies', third_party: 'Third-party code', '.github': 'GitHub configuration', '.kex': 'KEX configuration (CI workflows)',
  '.vscode': 'Editor settings', cli: 'Command-line tool', runner: 'CI runner', workers: 'Background workers', services: 'Services',
  models: 'Data models', controllers: 'Controllers', middleware: 'Middleware', utils: 'Utilities', helpers: 'Helpers', hooks: 'Hooks',
};
const KNOWN_FILES = {
  'package.json': 'Node.js package manifest (scripts, dependencies)', 'package-lock.json': 'npm lockfile', 'pnpm-lock.yaml': 'pnpm lockfile', 'yarn.lock': 'Yarn lockfile',
  'requirements.txt': 'Python dependencies', 'pyproject.toml': 'Python project settings', 'setup.py': 'Python package setup', 'Pipfile': 'Pipenv dependencies',
  'go.mod': 'Go module definition', 'go.sum': 'Go dependency checksums', 'Cargo.toml': 'Rust crate manifest', 'Cargo.lock': 'Rust lockfile',
  'pom.xml': 'Maven build', 'build.gradle': 'Gradle build', 'Gemfile': 'Ruby dependencies', 'composer.json': 'PHP dependencies',
  'Dockerfile': 'Container image build', 'docker-compose.yml': 'Docker Compose services', 'docker-compose.yaml': 'Docker Compose services', 'compose.yaml': 'Docker Compose services', 'compose.yml': 'Docker Compose services',
  'Makefile': 'Make targets', '.gitignore': 'Files Git ignores', '.env.example': 'Example environment variables', 'tsconfig.json': 'TypeScript settings',
  'README.md': 'Project overview', 'LICENSE': 'License', 'LICENSE.md': 'License', 'CONTRIBUTING.md': 'How to contribute', 'CHANGELOG.md': 'Change history', 'SECURITY.md': 'Security policy',
  'index.html': 'Web page entry point',
};

// ───────────── helpers ─────────────
const cell = (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ').replace(/</g, '&lt;').trim();
const code = (s) => `\`${String(s).replace(/`/g, "'")}\``;
const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '');
const enc = (p) => p.split('/').map(encodeURIComponent).join('/');

async function text(gitDir, sha, path, max = MAX_MANIFEST) {
  try {
    const { content } = await readBlob(gitDir, sha, path, max);
    return content ? content.toString('utf8') : null;
  } catch { return null; }
}

/** Splits Markdown into sections by heading (ignores headings inside code fences). */
export function splitSections(md) {
  const out = [];
  let cur = { level: 0, title: '', lines: [] };
  let fence = null;
  for (const line of md.split(/\r?\n/)) {
    const f = /^\s*(```+|~~~+)/.exec(line);
    if (f) fence = fence ? (line.trim().startsWith(fence) ? null : fence) : f[1];
    const hd = !fence && !f && /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (hd) {
      out.push(cur);
      cur = { level: hd[1].length, title: hd[2].trim(), lines: [] };
    } else cur.lines.push(line);
  }
  out.push(cur);
  return out;
}

/** Points README-relative links and images at the repository, since the wiki lives elsewhere. */
export function rebaseLinks(md, { repoPath, branch, apiPath }) {
  return md.replace(/(!?)\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(\s+"[^"]*")?\s*\)/g, (m, bang, label, href, title = '') => {
    if (/^([a-z][a-z0-9+.-]*:|#|\/\/)/i.test(href)) return m;
    const clean = href.replace(/^\.\//, '');
    const abs = clean.startsWith('/') ? clean.slice(1) : clean;
    const url = bang ? `${apiPath}/raw?spec=${encodeURIComponent(`${branch}/${abs}`)}` : `${repoPath}/blob/${enc(branch)}/${enc(abs)}`;
    return `${bang}[${label}](${url}${title})`;
  });
}

function shiftHeadings(md, by) {
  let fence = null;
  return md.split('\n').map((line) => {
    const f = /^\s*(```+|~~~+)/.exec(line);
    if (f) fence = fence ? (line.trim().startsWith(fence) ? null : fence) : f[1];
    if (fence || f) return line;
    return line.replace(/^(#{1,6})(\s)/, (_m, h, s) => `${'#'.repeat(Math.min(6, h.length + by))}${s}`);
  }).join('\n');
}

function licenseName(t) {
  if (!t) return null;
  const head = t.slice(0, 600);
  const known = [
    [/GNU AFFERO GENERAL PUBLIC LICENSE/i, 'AGPL-3.0'], [/GNU LESSER GENERAL PUBLIC LICENSE/i, 'LGPL'], [/GNU GENERAL PUBLIC LICENSE/i, 'GPL'],
    [/MIT License|Permission is hereby granted, free of charge/i, 'MIT'], [/Apache License/i, 'Apache-2.0'], [/Mozilla Public License/i, 'MPL-2.0'],
    [/BSD 3-Clause|Redistribution and use in source and binary forms/i, 'BSD'], [/ISC License/i, 'ISC'], [/The Unlicense|This is free and unencumbered software/i, 'Unlicense'],
  ];
  return known.find(([re]) => re.test(head))?.[1] || 'See the license file';
}

// ───────────── collecting facts ─────────────
async function collect(db, repo) {
  const gitDir = repo.gitDir;
  const branch = repo.default_branch;
  const sha = await resolveCommit(gitDir, `refs/heads/${branch}`);
  if (!sha) return null;
  const [{ files }, commitCount, recent, people, langs, refs] = await Promise.all([
    listFiles(gitDir, sha, 50_000), countCommits(gitDir, sha), log(gitDir, sha, { limit: 20 }), shortlog(gitDir, sha),
    computeLanguages(gitDir, sha), cachedRefs(gitDir),
  ]);
  const has = new Set(files);
  const lower = new Map(files.filter((f) => !f.includes('/')).map((f) => [f.toLowerCase(), f]));
  const rootFile = (...names) => names.map((n) => lower.get(n.toLowerCase())).find(Boolean) || null;

  const readmePath = rootFile('README.md', 'README.markdown', 'README', 'README.txt', 'readme.md');
  const readme = readmePath ? await text(gitDir, sha, readmePath, MAX_README) : null;
  const pkgText = has.has('package.json') ? await text(gitDir, sha, 'package.json') : null;
  let pkg = null;
  try { pkg = pkgText ? JSON.parse(pkgText) : null; } catch { pkg = null; }
  const licensePath = rootFile('LICENSE', 'LICENSE.md', 'LICENSE.txt', 'COPYING');
  const contributingPath = rootFile('CONTRIBUTING.md');
  const releases = await db.many(
    `SELECT tag_name, name, is_prerelease, coalesce(published_at, created_at) AS at FROM releases
      WHERE repo_id = $1 AND NOT is_draft ORDER BY coalesce(published_at, created_at) DESC LIMIT 20`, [repo.id]);

  const pick = async (p) => (has.has(p) ? text(gitDir, sha, p) : null);
  const [goMod, cargo, pyproject, requirements, makefile, envExample, contributing, license] = await Promise.all([
    pick('go.mod'), pick('Cargo.toml'), pick('pyproject.toml'), pick('requirements.txt'), pick('Makefile'), pick('.env.example'),
    contributingPath ? text(gitDir, sha, contributingPath) : null, licensePath ? text(gitDir, sha, licensePath) : null,
  ]);

  return {
    sha, branch, files, has, readme, readmePath, pkg, goMod, cargo, pyproject, requirements, makefile, envExample,
    contributing, contributingPath, license: licenseName(license) && { name: licenseName(license), path: licensePath },
    commitCount, recent, people, langs, branches: refs.branches, tags: refs.tags, releases,
    workflows: files.filter((f) => f.startsWith(`${WORKFLOW_DIR}/`) && /\.ya?ml$/i.test(f)),
  };
}

// ───────────── pages ─────────────
function setupCommands(f) {
  const steps = [];
  const pm = f.has.has('pnpm-lock.yaml') ? 'pnpm' : f.has.has('yarn.lock') ? 'yarn' : f.pkg ? 'npm' : null;
  if (pm) {
    const run = (s) => (pm === 'npm' ? (s === 'start' || s === 'test' ? `npm ${s}` : `npm run ${s}`) : `${pm} ${s}`);
    steps.push({ what: 'Install dependencies', cmd: `${pm} install` });
    const scripts = f.pkg.scripts || {};
    for (const s of ['dev', 'start', 'build', 'test']) if (scripts[s]) steps.push({ what: { dev: 'Run in development', start: 'Start', build: 'Build', test: 'Run the tests' }[s], cmd: run(s) });
  }
  if (f.requirements) steps.push({ what: 'Install Python dependencies', cmd: 'pip install -r requirements.txt' });
  else if (f.pyproject) steps.push({ what: 'Install the Python project', cmd: 'pip install .' });
  if (f.goMod) steps.push({ what: 'Build', cmd: 'go build ./...' }, { what: 'Run the tests', cmd: 'go test ./...' });
  if (f.cargo) steps.push({ what: 'Build', cmd: 'cargo build' }, { what: 'Run the tests', cmd: 'cargo test' });
  if (['docker-compose.yml', 'docker-compose.yaml', 'compose.yaml', 'compose.yml'].some((n) => f.has.has(n))) steps.push({ what: 'Start with Docker Compose', cmd: 'docker compose up -d' });
  else if (f.has.has('Dockerfile')) steps.push({ what: 'Build the container image', cmd: 'docker build -t app .' });
  return steps;
}

function makeTargets(makefile) {
  if (!makefile) return [];
  const out = [];
  for (const m of makefile.matchAll(/^([A-Za-z0-9][A-Za-z0-9_.-]*)\s*:(?!=)/gm)) if (!out.includes(m[1]) && m[1] !== '.PHONY') out.push(m[1]);
  return out.slice(0, 20);
}

function readmeIntro(f, ctx) {
  if (!f.readme) return null;
  const sections = splitSections(f.readme);
  // Text before the second heading: the README's own introduction.
  const intro = [];
  for (const s of sections) {
    if (s.level >= 2) break;
    intro.push(s.lines.join('\n'));
  }
  const body = intro.join('\n').trim();
  if (!body) return null;
  return rebaseLinks(body.length > 3000 ? `${body.slice(0, 3000).replace(/\n[^\n]*$/, '')}\n\n…` : body, ctx);
}

function readmeSections(f, ctx, re) {
  if (!f.readme) return [];
  return splitSections(f.readme).filter((s) => s.level >= 2 && re.test(s.title))
    .map((s) => ({ title: s.title, body: rebaseLinks(shiftHeadings(s.lines.join('\n').trim(), 1), ctx) }))
    .filter((s) => s.body);
}

function footer(f, repo) {
  return `\n\n---\n_Generated by Auto wiki from ${code(f.branch)} at ${code(f.sha.slice(0, 7))} on ${day(Date.now())}. Edit this page freely; regenerating only replaces pages you choose to replace._\n`;
}

export async function buildAutoWiki(db, repo, { origin }) {
  const f = await collect(db, repo);
  if (!f) return null;
  const repoPath = `/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`;
  const ctx = { repoPath, branch: f.branch, apiPath: `/api/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}` };
  const cloneUrl = `${origin}/${repo.owner}/${repo.name}.repo`;
  const langEntries = Object.entries(f.langs.languages);
  const langTotal = langEntries.reduce((a, [, v]) => a + v, 0);
  const langList = langEntries.slice(0, 6).map(([n, v]) => `${n} ${Math.max(0.1, Math.round((v / langTotal) * 1000) / 10)}%`);
  const latestRelease = f.releases[0];
  const pages = [];

  // ── Home ──
  {
    const lines = [`# ${repo.name}`, ''];
    if (repo.description) lines.push(`> ${repo.description.replace(/\n/g, ' ')}`, '');
    const intro = readmeIntro(f, ctx);
    if (intro) lines.push(intro.replace(/^#\s+.*\n?/, '').trim(), '');
    lines.push('## At a glance', '', '| | |', '|---|---|');
    lines.push(`| Default branch | ${code(f.branch)} |`);
    lines.push(`| Commits | ${f.commitCount} |`);
    lines.push(`| Contributors | ${f.people.length} |`);
    lines.push(`| Branches | ${f.branches.length} |`);
    if (langList.length) lines.push(`| Languages | ${cell(langList.join(', '))} |`);
    if (f.license) lines.push(`| License | [${cell(f.license.name)}](${repoPath}/blob/${enc(f.branch)}/${enc(f.license.path)}) |`);
    if (latestRelease) lines.push(`| Latest release | [${cell(latestRelease.name || latestRelease.tag_name)}](${repoPath}/releases) (${day(latestRelease.at)}) |`);
    if (repo.website) lines.push(`| Website | ${cell(repo.website)} |`);
    lines.push(`| Last change | ${cell(f.recent[0]?.subject)} (${day(f.recent[0]?.author.date)}) |`);
    lines.push('', '## In this wiki', '',
      '- [[Getting Started]]: get the code and run it',
      '- [[Project Structure]]: what each folder holds',
      '- [[Development]]: branches, CI and how to contribute',
      '- [[Changelog]]: releases and recent changes');
    pages.push({ slug: 'Home', content: lines.join('\n') + footer(f, repo) });
  }

  // ── Getting Started ──
  {
    const lines = ['# Getting Started', '', '## Get the code', '', '```sh', `git clone ${cloneUrl}`, '```', '',
      'Or, to push an existing folder to this repository with the `kex` command:', '', '```sh',
      `kex login ${origin}`, `kex connect ${cloneUrl}`, 'kex push', '```', ''];
    const req = [];
    if (f.pkg?.engines?.node) req.push(`Node.js ${code(f.pkg.engines.node)}`);
    else if (f.pkg) req.push('Node.js');
    const py = f.pyproject && /requires-python\s*=\s*["']([^"']+)["']/.exec(f.pyproject);
    if (py) req.push(`Python ${code(py[1])}`); else if (f.requirements || f.pyproject) req.push('Python');
    const go = f.goMod && /^go\s+(\S+)/m.exec(f.goMod);
    if (go) req.push(`Go ${code(go[1])}`); else if (f.goMod) req.push('Go');
    if (f.cargo) req.push('Rust (cargo)');
    if (f.has.has('Dockerfile')) req.push('Docker (optional, for the container image)');
    if (req.length) lines.push('## Requirements', '', ...req.map((r) => `- ${r}`), '');
    const steps = setupCommands(f);
    if (steps.length) {
      lines.push('## Set up and run', '', 'Detected from the project files:', '');
      for (const s of steps) lines.push(`**${s.what}**`, '', '```sh', s.cmd, '```', '');
    }
    const scripts = Object.entries(f.pkg?.scripts || {});
    if (scripts.length) {
      lines.push('## Scripts', '', 'From `package.json`:', '', '| Script | Runs |', '|---|---|');
      for (const [k, v] of scripts.slice(0, 30)) lines.push(`| ${code(k)} | ${code(cell(v))} |`);
      lines.push('');
    }
    const targets = makeTargets(f.makefile);
    if (targets.length) lines.push('## Make targets', '', targets.map((t) => code(`make ${t}`)).join(' · '), '');
    if (f.envExample) {
      const vars = [...f.envExample.matchAll(/^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=/gm)].map((m) => m[1]);
      if (vars.length) lines.push('## Configuration', '', 'Environment variables listed in `.env.example` (copy it to `.env` and fill in your values):', '', ...vars.slice(0, 40).map((v) => `- ${code(v)}`), '');
    }
    const fromReadme = readmeSections(f, ctx, /install|getting started|quick ?start|set ?up|usage|requirements|prerequisites|running|build|configuration/i);
    if (fromReadme.length) {
      lines.push(`## From the README`, '');
      for (const s of fromReadme.slice(0, 6)) lines.push(`### ${s.title}`, '', s.body, '');
    }
    if (!steps.length && !fromReadme.length) lines.push('No build or install instructions were found in the repository. Add them to the README, or edit this page.', '');
    pages.push({ slug: 'Getting-Started', content: lines.join('\n').trimEnd() + footer(f, repo) });
  }

  // ── Project Structure ──
  {
    const dirs = new Map();
    const rootFiles = [];
    for (const p of f.files) {
      const i = p.indexOf('/');
      if (i < 0) { rootFiles.push(p); continue; }
      const top = p.slice(0, i);
      if (!dirs.has(top)) dirs.set(top, { count: 0, children: new Map() });
      const d = dirs.get(top);
      d.count++;
      const rest = p.slice(i + 1);
      const j = rest.indexOf('/');
      const child = j < 0 ? rest : `${rest.slice(0, j)}/`;
      d.children.set(child, (d.children.get(child) || 0) + 1);
    }
    const lines = ['# Project Structure', '', `${f.files.length} files at ${code(f.sha.slice(0, 7))} on ${code(f.branch)}.`, ''];
    if (dirs.size) {
      lines.push('## Folders', '', '| Folder | Files | What it holds |', '|---|---|---|');
      const sorted = [...dirs.entries()].sort((a, b) => b[1].count - a[1].count).slice(0, 40);
      for (const [name, d] of sorted) lines.push(`| [${cell(name)}/](${repoPath}/tree/${enc(f.branch)}/${enc(name)}) | ${d.count} | ${cell(KNOWN_DIRS[name] || KNOWN_DIRS[name.toLowerCase()] || '')} |`);
      lines.push('');
      lines.push('## Tree', '', '```text', `${repo.name}/`);
      for (const [name, d] of sorted.slice(0, 12)) {
        lines.push(`├── ${name}/`);
        const kids = [...d.children.entries()].sort((a, b) => (b[0].endsWith('/') - a[0].endsWith('/')) || a[0].localeCompare(b[0]));
        for (const [k] of kids.slice(0, 8)) lines.push(`│   ├── ${k}`);
        if (kids.length > 8) lines.push(`│   └── … ${kids.length - 8} more`);
      }
      for (const r of rootFiles.slice(0, 15)) lines.push(`├── ${r}`);
      lines.push('```', '');
    }
    if (rootFiles.length) {
      lines.push('## Files in the root', '', '| File | Purpose |', '|---|---|');
      for (const r of rootFiles.slice(0, 40)) lines.push(`| [${cell(r)}](${repoPath}/blob/${enc(f.branch)}/${enc(r)}) | ${cell(KNOWN_FILES[r] || '')} |`);
      lines.push('');
    }
    if (langEntries.length) {
      lines.push('## Languages', '', '| Language | Share |', '|---|---|');
      for (const [n, v] of langEntries.slice(0, 12)) lines.push(`| ${cell(n)} | ${Math.max(0.1, Math.round((v / langTotal) * 1000) / 10)}% |`);
      lines.push('');
    }
    if (f.pkg) {
      const deps = Object.keys(f.pkg.dependencies || {});
      const dev = Object.keys(f.pkg.devDependencies || {});
      if (deps.length || dev.length) {
        lines.push('## Dependencies', '', `From \`package.json\`: ${deps.length} runtime, ${dev.length} development.`, '');
        if (deps.length) lines.push(deps.slice(0, 30).map(code).join(' · '), '');
      }
    }
    pages.push({ slug: 'Project-Structure', content: lines.join('\n').trimEnd() + footer(f, repo) });
  }

  // ── Development ──
  {
    const lines = ['# Development', ''];
    lines.push('## Branches', '', `Default branch: ${code(f.branch)}.`, '');
    if (f.branches.length > 1) {
      lines.push('| Branch | Last commit |', '|---|---|');
      for (const b of [...f.branches].sort((a, b2) => (b2.date || 0) - (a.date || 0)).slice(0, 15)) lines.push(`| [${cell(b.name)}](${repoPath}/tree/${enc(b.name)}) | ${cell(b.subject)} (${day(b.date)}) |`);
      lines.push('');
    }
    if (f.workflows.length) {
      lines.push('## Continuous integration', '', 'Workflow files in this repository:', '');
      for (const w of f.workflows) lines.push(`- [${cell(w)}](${repoPath}/blob/${enc(f.branch)}/${enc(w)})`);
      lines.push('');
    } else {
      lines.push('## Continuous integration', '', `No workflows yet. Add a YAML file under ${code(WORKFLOW_DIR + '/')} to run checks on every push.`, '');
    }
    if (f.contributing) {
      const body = shiftHeadings(rebaseLinks(f.contributing.replace(/^#\s+.*\n?/, '').trim(), ctx), 1);
      lines.push('## Contributing', '', `From [${cell(f.contributingPath)}](${repoPath}/blob/${enc(f.branch)}/${enc(f.contributingPath)}):`, '', body.length > 4000 ? `${body.slice(0, 4000)}\n\n…` : body, '');
    } else {
      lines.push('## Contributing', '', 'A typical change:', '', '```sh',
        `git clone ${cloneUrl}`, 'git switch -c my-change', '# edit, then', 'git commit -am "Describe the change"', 'git push -u origin my-change', '```', '',
        `When it's ready, merge ${code('my-change')} into ${code(f.branch)} and push ${code(f.branch)}.`, '');
    }
    if (f.people.length) {
      lines.push('## Contributors', '', '| Name | Commits |', '|---|---|');
      for (const p of f.people.slice(0, 25)) lines.push(`| ${cell(p.name)} | ${p.commits} |`);
      lines.push('');
    }
    pages.push({ slug: 'Development', content: lines.join('\n').trimEnd() + footer(f, repo) });
  }

  // ── Changelog ──
  {
    const lines = ['# Changelog', ''];
    if (f.releases.length) {
      lines.push('## Releases', '', '| Release | Tag | Date |', '|---|---|---|');
      for (const r of f.releases) lines.push(`| ${cell(r.name || r.tag_name)}${r.is_prerelease ? ' (pre-release)' : ''} | ${code(r.tag_name)} | ${day(r.at)} |`);
      lines.push('', `Notes for each release are on the [Releases](${repoPath}/releases) page.`, '');
    } else if (f.tags.length) {
      lines.push('## Tags', '', ...f.tags.slice(0, 20).map((t) => `- ${code(t.name)} (${day(t.date)})`), '');
    }
    lines.push(`## Recent commits on ${code(f.branch)}`, '', '| Date | Change | Author |', '|---|---|---|');
    for (const c of f.recent) lines.push(`| ${day(c.author.date)} | [${cell(c.subject)}](${repoPath}/commit/${c.sha}) | ${cell(c.author.name)} |`);
    lines.push('', `Full history: [Commits](${repoPath}/commits).`);
    pages.push({ slug: 'Changelog', content: lines.join('\n') + footer(f, repo) });
  }

  return { sha: f.sha, branch: f.branch, pages };
}
