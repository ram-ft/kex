import { git } from './git.js';

// Language statistics by bytes per file extension in the default branch.
const EXT = {
  js: 'JavaScript', mjs: 'JavaScript', cjs: 'JavaScript', jsx: 'JavaScript', ts: 'TypeScript', tsx: 'TypeScript',
  py: 'Python', rb: 'Ruby', go: 'Go', rs: 'Rust', c: 'C', h: 'C', cc: 'C++', cpp: 'C++', cxx: 'C++', hpp: 'C++',
  java: 'Java', kt: 'Kotlin', kts: 'Kotlin', swift: 'Swift', m: 'Objective-C', cs: 'C#', fs: 'F#', php: 'PHP',
  sh: 'Shell', bash: 'Shell', zsh: 'Shell', ps1: 'PowerShell', psm1: 'PowerShell', bat: 'Batchfile', cmd: 'Batchfile',
  html: 'HTML', htm: 'HTML', css: 'CSS', scss: 'SCSS', sass: 'Sass', less: 'Less', vue: 'Vue', svelte: 'Svelte',
  lua: 'Lua', pl: 'Perl', r: 'R', dart: 'Dart', ex: 'Elixir', exs: 'Elixir', erl: 'Erlang', hs: 'Haskell',
  scala: 'Scala', clj: 'Clojure', zig: 'Zig', nim: 'Nim', sql: 'SQL', asm: 'Assembly', s: 'Assembly',
  dockerfile: 'Dockerfile', makefile: 'Makefile', cmake: 'CMake', tf: 'HCL', nix: 'Nix', ml: 'OCaml', jl: 'Julia',
};
const SKIP_DIRS = /(^|\/)(node_modules|vendor|third_party|dist|build|\.yarn)\//;

export async function computeLanguages(gitDir, sha) {
  const out = await git(gitDir, ['ls-tree', '-r', '-l', '-z', '--end-of-options', sha]);
  const totals = {};
  for (const line of out.split('\0')) {
    if (!line) continue;
    const tab = line.indexOf('\t');
    const [, type, , size] = line.slice(0, tab).split(/\s+/);
    const file = line.slice(tab + 1);
    if (type !== 'blob' || SKIP_DIRS.test(file)) continue;
    const base = file.split('/').pop().toLowerCase();
    const lang = EXT[base] || EXT[base.includes('.') ? base.split('.').pop() : ''];
    if (!lang) continue;
    totals[lang] = (totals[lang] || 0) + Number(size);
  }
  const sum = Object.values(totals).reduce((a, b) => a + b, 0);
  const languages = Object.fromEntries(Object.entries(totals).sort((a, b) => b[1] - a[1]));
  const primary = sum ? Object.keys(languages)[0] : null;
  return { languages, primary };
}
