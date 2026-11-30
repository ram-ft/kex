import { HttpError, notFound, unauthorized, unprocessable, badRequest } from '../lib/errors.js';
import { Validator } from '../lib/validate.js';
import { safeEqual, randomToken, sha256 } from '../http/security.js';
import { bearerFrom } from '../auth/tokens.js';
import { loadRepo, assertWritable } from '../services/repos.js';
import { resolveCommit, isValidBranchName } from '../git/git.js';
import { scheduleRuns, advanceRun, commitStatus, reapStaleJobs } from '../ci/runs.js';
import { listWorkflowFiles, loadWorkflows } from '../ci/workflows.js';
import { audit } from '../lib/audit.js';
import { publish } from '../lib/live.js';

const MAX_LOG = 2 * 1024 * 1024;
const RUN_COLUMNS = `r.id, r.number, r.workflow_path, r.name, r.event, r.ref, r.head_sha, r.pull_number, r.status, r.conclusion,
  r.error, r.created_at, r.started_at, r.completed_at, u.username AS actor`;

export function register(router, { worker, onPushHooks, onIssueHooks, db: appDb, config: appConfig }) {
  // ───────── Triggers ─────────
  onPushHooks.push(async ({ repoId, actorId }, pushes) => {
    const db = appDb;
    for (const p of pushes) {
      await scheduleRuns(db, appConfig.dataDir, { repoId, event: 'push', ref: p.ref, sha: p.after, actorId });
    }
  });

  // ───────── User-facing ─────────
  router.get('/api/repos/:owner/:repo/actions/runs', async (ctx) => {
    const repo = await loadRepo(ctx);
    const page = Math.max(Number(ctx.query.get('page')) || 1, 1);
    const workflow = ctx.query.get('workflow');
    const rows = await ctx.db.many(
      `SELECT ${RUN_COLUMNS} FROM workflow_runs r LEFT JOIN users u ON u.id = r.actor_id
        WHERE r.repo_id = $1 AND ($2::text IS NULL OR r.workflow_path = $2) ORDER BY r.id DESC LIMIT 26 OFFSET $3`,
      [repo.id, workflow || null, (page - 1) * 25]);
    const workflows = repo.is_empty ? [] : await workflowList(repo);
    return { runs: rows.slice(0, 25), has_next: rows.length > 25, page, workflows };
  });

  async function workflowList(repo) {
    const sha = await resolveCommit(repo.gitDir, `refs/heads/${repo.default_branch}`);
    if (!sha) return [];
    return (await loadWorkflows(repo.gitDir, sha)).map((w) => ({
      path: w.path, name: w.workflow?.name || w.path.split('/').pop(), error: w.error || null, manual: Boolean(w.workflow?.on.manual),
    }));
  }

  async function findRun(ctx, repo) {
    const run = await ctx.db.one(`SELECT ${RUN_COLUMNS} FROM workflow_runs r LEFT JOIN users u ON u.id = r.actor_id WHERE r.repo_id = $1 AND r.number = $2`,
      [repo.id, Number(ctx.params.run) || 0]);
    if (!run) throw notFound('Workflow run not found');
    return run;
  }

  router.get('/api/repos/:owner/:repo/actions/runs/:run', async (ctx) => {
    const repo = await loadRepo(ctx);
    const run = await findRun(ctx, repo);
    const jobs = await ctx.db.many(
      `SELECT id, key, name, runs_on, needs, status, conclusion, steps, step_results, started_at, completed_at, length(log) AS log_size
         FROM workflow_jobs WHERE run_id = $1 ORDER BY id`, [run.id]);
    return { ...run, jobs: jobs.map((j) => ({ ...j, steps: j.steps.map((s) => ({ name: s.name, run: typeof s.run === 'string' ? s.run.slice(0, 2000) : null })) })) };
  });

  router.get('/api/repos/:owner/:repo/actions/runs/:run/jobs/:job/log', async (ctx) => {
    const repo = await loadRepo(ctx);
    const run = await findRun(ctx, repo);
    const job = await ctx.db.one(`SELECT log, status, conclusion FROM workflow_jobs WHERE id = $1 AND run_id = $2`, [Number(ctx.params.job) || 0, run.id]);
    if (!job) throw notFound('Job not found');
    return job;
  });

  router.post('/api/repos/:owner/:repo/actions/runs/:run/cancel', async (ctx) => {
    ctx.requireUser();
    const repo = await loadRepo(ctx, 'write');
    const run = await findRun(ctx, repo);
    if (run.status === 'completed') throw unprocessable('This run has already finished.');
    // Clearing the job token makes the runner's next call fail, so it stops.
    await ctx.db.query(
      `UPDATE workflow_jobs SET status = 'completed', conclusion = 'cancelled', token_hash = NULL, completed_at = now()
        WHERE run_id = $1 AND status <> 'completed'`, [run.id]);
    await advanceRun(ctx.db, run.id, worker);
    await audit(ctx.db, ctx, 'actions.cancel', { targetType: 'repository', targetId: repo.id, meta: { run: run.number } });
    return { ok: true };
  });

  router.post('/api/repos/:owner/:repo/actions/runs/:run/rerun', async (ctx) => {
    const me = ctx.requireUser();
    const repo = await loadRepo(ctx, 'write');
    assertWritable(repo);
    const run = await findRun(ctx, repo);
    const [created] = await scheduleRuns(ctx.db, ctx.config.dataDir, {
      repoId: repo.id, event: run.event, ref: run.ref, sha: run.head_sha, pullNumber: run.pull_number, actorId: me.id, only: run.workflow_path,
    });
    if (!created) throw unprocessable('The workflow no longer exists or no longer runs for this event.');
    ctx.status = 201;
    return { number: created.number };
  });

  // Manually run a workflow that declares `on: manual`.
  router.post('/api/repos/:owner/:repo/actions/dispatch', async (ctx) => {
    const me = ctx.requireUser();
    const repo = await loadRepo(ctx, 'write');
    assertWritable(repo);
    const body = await ctx.body();
    const ref = typeof body.ref === 'string' && body.ref ? body.ref : repo.default_branch;
    if (!isValidBranchName(ref)) throw unprocessable('Validation failed', { ref: 'Invalid branch.' });
    const sha = await resolveCommit(repo.gitDir, `refs/heads/${ref}`);
    if (!sha) throw unprocessable('Validation failed', { ref: 'Branch not found.' });
    if (!(await listWorkflowFiles(repo.gitDir, sha)).includes(body.workflow)) throw unprocessable('Validation failed', { workflow: 'Workflow not found on that branch.' });
    const [created] = await scheduleRuns(ctx.db, ctx.config.dataDir, { repoId: repo.id, event: 'manual', ref, sha, actorId: me.id, only: body.workflow });
    if (!created) throw unprocessable('This workflow does not declare "on: manual".');
    ctx.status = 201;
    return { number: created.number };
  });

  router.get('/api/repos/:owner/:repo/commits/:sha/status', async (ctx) => {
    const repo = await loadRepo(ctx);
    const sha = await resolveCommit(repo.gitDir, ctx.params.sha);
    if (!sha) throw notFound('Commit not found');
    return commitStatus(ctx.db, repo.id, sha);
  });

  // ───────── Runner API (machine-authenticated, no cookies) ─────────
  function requireRunner(ctx) {
    if (!ctx.config.runnerToken) throw new HttpError(503, 'CI runners are not enabled on this server (set KEX_RUNNER_TOKEN).');
    if (!safeEqual(bearerFrom(ctx.req) || '', ctx.config.runnerToken)) throw unauthorized('Invalid runner token');
  }

  async function requireJob(ctx) {
    const token = bearerFrom(ctx.req);
    if (!token || !token.startsWith('kexjob_')) throw unauthorized('Job token required');
    const job = await ctx.db.one(`SELECT * FROM workflow_jobs WHERE id = $1 AND token_hash = $2 AND status = 'in_progress'`,
      [Number(ctx.params.job) || 0, sha256(token)]);
    // A cleared token means the job was cancelled or timed out.
    if (!job) throw new HttpError(409, 'This job is no longer running (cancelled or timed out).');
    return job;
  }

  router.post('/api/runner/register', async (ctx) => {
    requireRunner(ctx);
    const body = await ctx.body();
    const v = new Validator();
    const name = v.text('name', body.name, 100);
    if (!name) v.add('name', 'A runner name is required.');
    const labels = Array.isArray(body.labels) ? body.labels.filter((l) => ['host', 'docker'].includes(l)) : [];
    if (!labels.length) v.add('labels', 'Choose at least one of: host, docker.');
    v.assert();
    const row = await ctx.db.one(
      `INSERT INTO runners (name, labels) VALUES ($1, $2) ON CONFLICT (name) DO UPDATE SET labels = EXCLUDED.labels, last_seen_at = now() RETURNING id`,
      [name, labels]);
    return { id: row.id };
  }, { machine: true });

  router.post('/api/runner/jobs/claim', async (ctx) => {
    requireRunner(ctx);
    const body = await ctx.body();
    const runner = await ctx.db.one(`UPDATE runners SET last_seen_at = now() WHERE id = $1 RETURNING id, labels`, [Number(body.runner_id) || 0]);
    if (!runner) throw notFound('Unknown runner; register again.');
    await reapStaleJobs(ctx.db, worker);
    const token = `kexjob_${randomToken(30)}`;
    const job = await ctx.db.one(
      `UPDATE workflow_jobs SET status = 'in_progress', runner_id = $1, token_hash = $2, started_at = now()
        WHERE id = (SELECT id FROM workflow_jobs WHERE status = 'queued'
                      AND ((runs_on = 'host' AND 'host' = ANY($3::text[])) OR (runs_on LIKE 'docker:%' AND 'docker' = ANY($3::text[])))
                    ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 1)
        RETURNING id, run_id, key, name, runs_on, steps, timeout_minutes`, [runner.id, sha256(token), runner.labels]);
    if (!job) { ctx.status = 204; return undefined; }
    const run = await ctx.db.one(
      `UPDATE workflow_runs r SET status = 'in_progress', started_at = coalesce(r.started_at, now()) FROM repositories repo, namespaces n
        WHERE r.id = $1 AND repo.id = r.repo_id AND n.id = repo.namespace_id
        RETURNING r.repo_id, r.number, r.event, r.ref, r.head_sha, r.workflow_path, n.name AS owner, repo.name AS repo`, [job.run_id]);
    publish(run.repo_id, 'workflow_run', { action: 'in_progress', number: run.number, conclusion: null });
    const origin = ctx.config.publicOrigin || `http://${ctx.req.headers.host}`;
    return {
      job_id: job.id, token, name: job.name, runs_on: job.runs_on, steps: job.steps, timeout_minutes: job.timeout_minutes,
      repository: `${run.owner}/${run.repo}`, clone_url: `${origin}/${run.owner}/${run.repo}.repo`, sha: run.head_sha,
      env: { CI: 'true', KEX_REPOSITORY: `${run.owner}/${run.repo}`, KEX_SHA: run.head_sha, KEX_REF: run.ref, KEX_EVENT: run.event, KEX_RUN_NUMBER: String(run.number), KEX_WORKFLOW: run.workflow_path, KEX_JOB: job.key },
    };
  }, { machine: true });

  router.post('/api/runner/jobs/:job/log', async (ctx) => {
    const job = await requireJob(ctx);
    const body = await ctx.body({ limit: 512 * 1024 });
    if (typeof body.text !== 'string') throw badRequest('text is required');
    await ctx.db.query(`UPDATE workflow_jobs SET log = right(log || $2, ${MAX_LOG}) WHERE id = $1`, [job.id, body.text]);
    return { ok: true };
  }, { machine: true });

  router.post('/api/runner/jobs/:job/complete', async (ctx) => {
    const job = await requireJob(ctx);
    const body = await ctx.body();
    const conclusion = ['success', 'failure', 'cancelled', 'error'].includes(body.conclusion) ? body.conclusion : 'error';
    const steps = Array.isArray(body.steps) ? body.steps.slice(0, 50).map((s) => ({
      conclusion: ['success', 'failure', 'skipped', 'cancelled'].includes(s?.conclusion) ? s.conclusion : 'failure',
      duration_ms: Number.isFinite(s?.duration_ms) ? Math.max(0, Math.round(s.duration_ms)) : null,
      exit_code: Number.isInteger(s?.exit_code) ? s.exit_code : null,
    })) : [];
    await ctx.db.query(
      `UPDATE workflow_jobs SET status = 'completed', conclusion = $2, step_results = $3, token_hash = NULL, completed_at = now() WHERE id = $1`,
      [job.id, conclusion, JSON.stringify(steps)]);
    await advanceRun(ctx.db, job.run_id, worker);
    return { ok: true };
  }, { machine: true });
}
