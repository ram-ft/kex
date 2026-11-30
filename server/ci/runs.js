import { repoDir } from '../git/storage.js';
import { loadWorkflows, triggers } from './workflows.js';
import { emitWebhook } from '../services/webhooks.js';
import { publish } from '../lib/live.js';

// Creates workflow runs for an event. Workflows are read from the commit being
// built, so a branch controls its own CI definition.
export async function scheduleRuns(db, dataDir, { repoId, event, ref, sha, pullNumber = null, actorId = null, only = null }) {
  const dir = repoDir(dataDir, repoId);
  const workflows = await loadWorkflows(dir, sha);
  const created = [];
  for (const wf of workflows) {
    if (only && wf.path !== only) continue;
    if (wf.error) {
      // Broken workflow files are reported as a failed run so authors notice.
      if (event === 'push' || only) created.push(await insertRun(db, { repoId, path: wf.path, name: wf.path.split('/').pop(), event, ref, sha, pullNumber, actorId, error: wf.error }));
      continue;
    }
    if (!triggers(wf.workflow, event, event === 'pull_request' ? null : ref)) continue;
    created.push(await insertRun(db, { repoId, path: wf.path, name: wf.workflow.name, event, ref, sha, pullNumber, actorId, jobs: wf.workflow.jobs }));
  }
  for (const run of created) publish(repoId, 'workflow_run', { action: run.error ? 'completed' : 'queued', number: run.number, conclusion: run.error ? 'error' : null });
  return created;
}

async function insertRun(db, { repoId, path, name, event, ref, sha, pullNumber, actorId, jobs = [], error = null }) {
  return db.tx(async (tx) => {
    const { n } = await tx.one(`SELECT coalesce(max(number), 0) + 1 AS n FROM workflow_runs WHERE repo_id = $1`, [repoId]);
    const run = await tx.one(
      `INSERT INTO workflow_runs (repo_id, number, workflow_path, name, event, ref, head_sha, pull_number, actor_id, status, conclusion, error, completed_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, CASE WHEN $12::text IS NULL THEN NULL ELSE now() END) RETURNING id, number, error`,
      [repoId, n, path, name, event, ref, sha, pullNumber, actorId, error ? 'completed' : 'queued', error ? 'error' : null, error]);
    for (const j of jobs) {
      await tx.query(
        `INSERT INTO workflow_jobs (run_id, key, name, runs_on, steps, needs, timeout_minutes, status) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [run.id, j.key, j.name, j.runs_on, JSON.stringify(j.steps), j.needs, j.timeout_minutes, j.needs.length ? 'waiting' : 'queued']);
    }
    return run;
  });
}

// After a job finishes: release dependants, skip ones whose needs failed, finish the run.
export async function advanceRun(db, runId, worker) {
  const jobs = await db.many(`SELECT id, key, needs, status, conclusion FROM workflow_jobs WHERE run_id = $1`, [runId]);
  const byKey = new Map(jobs.map((j) => [j.key, j]));
  let changed = true;
  while (changed) {
    changed = false;
    for (const j of jobs) {
      if (j.status !== 'waiting') continue;
      const deps = j.needs.map((k) => byKey.get(k));
      if (deps.some((d) => d.status === 'completed' && d.conclusion !== 'success')) {
        await db.query(`UPDATE workflow_jobs SET status = 'completed', conclusion = 'skipped', completed_at = now() WHERE id = $1`, [j.id]);
        Object.assign(j, { status: 'completed', conclusion: 'skipped' });
        changed = true;
      } else if (deps.every((d) => d.status === 'completed' && d.conclusion === 'success')) {
        await db.query(`UPDATE workflow_jobs SET status = 'queued' WHERE id = $1`, [j.id]);
        j.status = 'queued';
        changed = true;
      }
    }
  }
  if (jobs.every((j) => j.status === 'completed')) {
    const c = jobs.map((j) => j.conclusion);
    const conclusion = c.includes('cancelled') ? 'cancelled' : c.some((x) => x === 'failure' || x === 'error') ? 'failure' : 'success';
    const run = await db.one(
      `UPDATE workflow_runs SET status = 'completed', conclusion = $2, completed_at = now() WHERE id = $1 AND status <> 'completed'
       RETURNING repo_id, number, name, head_sha, ref, event`, [runId, conclusion]);
    if (run) await emitWebhook(db, run.repo_id, 'workflow_run', { action: 'completed', workflow_run: { number: run.number, name: run.name, head_sha: run.head_sha, ref: run.ref, event: run.event, conclusion } }, worker);
  }
}

// Combined CI state for a commit: latest run per workflow file.
export async function commitStatus(db, repoId, sha) {
  const runs = await db.many(
    `SELECT DISTINCT ON (workflow_path) id, number, name, workflow_path, status, conclusion, created_at
       FROM workflow_runs WHERE repo_id = $1 AND head_sha = $2 ORDER BY workflow_path, id DESC`, [repoId, sha]);
  let state = runs.length ? 'success' : 'none';
  if (runs.some((r) => r.status !== 'completed')) state = 'pending';
  if (runs.some((r) => r.status === 'completed' && r.conclusion !== 'success')) state = 'failure';
  return { state, runs };
}

// Marks jobs whose runner vanished (past their timeout) as errored.
export async function reapStaleJobs(db, worker) {
  const stale = await db.many(
    `UPDATE workflow_jobs SET status = 'completed', conclusion = 'error', token_hash = NULL, completed_at = now(),
            log = log || E'\\n[kex] The job exceeded its timeout or lost its runner.\\n'
      WHERE status = 'in_progress' AND started_at < now() - (timeout_minutes + 2) * interval '1 minute' RETURNING run_id`);
  for (const s of stale) await advanceRun(db, s.run_id, worker);
}
