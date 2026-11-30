import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// Static checks for the no-build frontend: every import resolves to a real
// export, every route points at a page module with a default export, every
// icon name used exists, and no module writes HTML strings into the DOM.
const ROOT = path.resolve('public');
const files = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name.endsWith('.js')) files.push(p);
  }
})(path.join(ROOT, 'js'));

function exportsOf(file) {
  const src = fs.readFileSync(file, 'utf8');
  const names = new Set();
  for (const m of src.matchAll(/export\s+(?:async\s+)?(?:function\*?|const|let|class)\s+([A-Za-z_$][\w$]*)/g)) names.add(m[1]);
  for (const m of src.matchAll(/export\s*\{([^}]*)\}/g)) {
    for (const part of m[1].split(',')) { const n = part.trim().split(/\s+as\s+/).pop(); if (n) names.add(n); }
  }
  if (/export\s+default\b/.test(src)) names.add('default');
  return names;
}

function resolveImport(from, spec) {
  if (spec === '/vendor/marked.esm.js') return path.resolve('node_modules/marked/lib/marked.esm.js');
  if (spec.startsWith('/')) return path.join(ROOT, spec);
  return path.resolve(path.dirname(from), spec);
}

test('every static import resolves to an existing export', () => {
  const problems = [];
  for (const file of files) {
    const src = fs.readFileSync(file, 'utf8');
    for (const m of src.matchAll(/import\s+([\s\S]*?)\s+from\s+'([^']+)'/g)) {
      const target = resolveImport(file, m[2]);
      if (!fs.existsSync(target)) { problems.push(`${path.relative(ROOT, file)}: missing module ${m[2]}`); continue; }
      const available = exportsOf(target);
      const clause = m[1];
      const named = /\{([^}]*)\}/.exec(clause);
      if (named) {
        for (const part of named[1].split(',')) {
          const name = part.trim().split(/\s+as\s+/)[0];
          if (name && !available.has(name)) problems.push(`${path.relative(ROOT, file)}: ${m[2]} has no export "${name}"`);
        }
      }
      if (/^[A-Za-z_$][\w$]*\s*(,|$)/.test(clause.trim()) && !available.has('default')) problems.push(`${path.relative(ROOT, file)}: ${m[2]} has no default export`);
    }
  }
  assert.deepEqual(problems, []);
});

test('every route loads a page module with a default export', () => {
  const app = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
  const pages = [...app.matchAll(/page\('([^']+)'\)/g)].map((m) => m[1]);
  assert.ok(pages.length > 40);
  for (const p of new Set(pages)) {
    const file = path.join(ROOT, 'js/pages', `${p}.js`);
    assert.ok(fs.existsSync(file), `missing page ${p}`);
    assert.ok(exportsOf(file).has('default'), `page ${p} has no default export`);
  }
});

test('every icon name used is defined', () => {
  const iconsSrc = fs.readFileSync(path.join(ROOT, 'js/components/icons.js'), 'utf8');
  const defined = new Set([...iconsSrc.matchAll(/^\s{2}([A-Za-z]+):\s*\[/gm)].map((m) => m[1]));
  const missing = new Set();
  for (const file of files) {
    for (const m of fs.readFileSync(file, 'utf8').matchAll(/\bicon\('([A-Za-z]+)'/g)) if (!defined.has(m[1])) missing.add(`${m[1]} (${path.basename(file)})`);
  }
  assert.deepEqual([...missing], []);
});

test('no module writes HTML strings into the DOM', () => {
  for (const file of files) {
    const src = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(src, /\.(innerHTML|outerHTML)\s*=|insertAdjacentHTML|document\.write\(/, path.relative(ROOT, file));
  }
});

test('every stylesheet referenced by index.html exists', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  for (const m of html.matchAll(/href="(\/css\/[^"]+)"/g)) assert.ok(fs.existsSync(path.join(ROOT, m[1])), m[1]);
});
