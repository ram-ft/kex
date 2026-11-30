import { parse as parseYaml } from 'yaml';
import { git, readBlob } from '../git/git.js';
import { globToRegex } from '../services/protection.js';

// Workflow files live in .kex/workflows/*.yml in the repository itself.
//
//   name: CI
//   on:
//     push: { branches: [main, 'release/*'] }
//     pull_request: {}
//     manual: {}
//   jobs:
//     test:
//       name: Tests
//       runs-on: host            # or docker:node:22
//       needs: [build]
//       timeout-minutes: 15
//       steps:
//         - name: Install
//           run: npm ci
export const WORKFLOW_DIR = '.kex/workflows';
const KEY_RE = /^[A-Za-z0-9_-]{1,64}$/;
const RUNS_ON_RE = /^(host|docker:[a-z0-9][a-z0-9._/-]*(:[A-Za-z0-9._-]+)?)$/;

export class WorkflowError extends Error {}

export async function listWorkflowFiles(gitDir, sha) {
  let out;
  try {
    out = await git(gitDir, ['ls-tree', '--name-only', '-z', '--end-of-options', `${sha}:${WORKFLOW_DIR}`]);
  } catch {
    return [];
  }
  return out.split('\0').filter((f) => /\.ya?ml$/i.test(f)).sort().slice(0, 20).map((f) => `${WORKFLOW_DIR}/${f}`);
}

function normalizeOn(on) {
  if (typeof on === 'string') return { [on]: {} };
  if (Array.isArray(on)) return Object.fromEntries(on.map((e) => [String(e), {}]));
  if (on && typeof on === 'object') return Object.fromEntries(Object.entries(on).map(([k, v]) => [k, v || {}]));
  throw new WorkflowError('"on" must name at least one event (push or manual).');
}

// Parses and validates one workflow file. Throws WorkflowError with a readable message.
export function parseWorkflow(text, path) {
  let doc;
  try { doc = parseYaml(text, { maxAliasCount: 50 }); } catch (err) { throw new WorkflowError(`Invalid YAML: ${err.message.split('\n')[0]}`); }
  if (!doc || typeof doc !== 'object') throw new WorkflowError('The workflow file is empty.');
  const on = normalizeOn(doc.on ?? doc.true); // YAML 1.1 parses a bare `on` key as true
  for (const ev of Object.keys(on)) {
    if (!['push', 'pull_request', 'manual'].includes(ev)) throw new WorkflowError(`Unsupported event "${ev}".`);
    const branches = on[ev].branches;
    if (branches !== undefined && (!Array.isArray(branches) || !branches.every((b) => typeof b === 'string'))) {
      throw new WorkflowError(`"on.${ev}.branches" must be a list of branch patterns.`);
    }
  }
  if (!doc.jobs || typeof doc.jobs !== 'object' || !Object.keys(doc.jobs).length) throw new WorkflowError('Define at least one job under "jobs".');
  const keys = Object.keys(doc.jobs);
  if (keys.length > 20) throw new WorkflowError('A workflow can have at most 20 jobs.');
  const jobs = keys.map((key) => {
    const j = doc.jobs[key];
    if (!KEY_RE.test(key)) throw new WorkflowError(`Job id "${key}" may only use letters, numbers, "-" and "_".`);
    if (!j || typeof j !== 'object') throw new WorkflowError(`Job "${key}" must be a mapping.`);
    const runsOn = String(j['runs-on'] ?? 'host');
    if (!RUNS_ON_RE.test(runsOn)) throw new WorkflowError(`Job "${key}": runs-on must be "host" or "docker:<image>".`);
    const needs = j.needs === undefined ? [] : [].concat(j.needs).map(String);
    for (const n of needs) if (!keys.includes(n)) throw new WorkflowError(`Job "${key}" needs unknown job "${n}".`);
    if (!Array.isArray(j.steps) || !j.steps.length) throw new WorkflowError(`Job "${key}" needs a list of steps.`);
    if (j.steps.length > 50) throw new WorkflowError(`Job "${key}" has more than 50 steps.`);
    const steps = j.steps.map((s, i) => {
      if (!s || typeof s.run !== 'string' || !s.run.trim()) throw new WorkflowError(`Job "${key}", step ${i + 1}: "run" is required.`);
      if (s.run.length > 10_000) throw new WorkflowError(`Job "${key}", step ${i + 1}: the command is too long.`);
      return { name: String(s.name || s.run.split('\n')[0]).slice(0, 200), run: s.run, continue_on_error: s['continue-on-error'] === true };
    });
    const timeout = Math.min(Math.max(Number(j['timeout-minutes']) || 30, 1), 360);
    return { key, name: String(j.name || key).slice(0, 200), runs_on: runsOn, needs, steps, timeout_minutes: timeout };
  });
  // Reject dependency cycles.
  const state = new Map();
  const visit = (k) => {
    if (state.get(k) === 1) throw new WorkflowError(`Jobs have a circular dependency involving "${k}".`);
    if (state.get(k) === 2) return;
    state.set(k, 1);
    for (const n of jobs.find((x) => x.key === k).needs) visit(n);
    state.set(k, 2);
  };
  keys.forEach(visit);
  return { name: String(doc.name || path.split('/').pop().replace(/\.ya?ml$/i, '')).slice(0, 200), on, jobs };
}

export function triggers(workflow, event, ref) {
  const cfg = workflow.on[event];
  if (!cfg) return false;
  if (!cfg.branches || !ref) return true;
  return cfg.branches.some((p) => globToRegex(p).test(ref));
}

export async function loadWorkflows(gitDir, sha) {
  const files = await listWorkflowFiles(gitDir, sha);
  const out = [];
  for (const path of files) {
    const { content } = await readBlob(gitDir, sha, path, 256 * 1024);
    try {
      out.push({ path, workflow: parseWorkflow(content ? content.toString('utf8') : '', path) });
    } catch (err) {
      if (!(err instanceof WorkflowError)) throw err;
      out.push({ path, error: err.message });
    }
  }
  return out;
}
