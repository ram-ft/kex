// Postgres-backed job queue. Jobs survive restarts; workers claim jobs with
// FOR UPDATE SKIP LOCKED so several processes can share one queue.
export async function enqueue(db, queue, payload, { runAt } = {}) {
  const row = await db.one(
    `INSERT INTO jobs (queue, payload, run_at) VALUES ($1, $2, COALESCE($3, now())) RETURNING id`,
    [queue, payload, runAt ?? null],
  );
  return row.id;
}

export function createWorker(db, handlers, { log = console, pollMs = 1000, id = `worker-${process.pid}` } = {}) {
  let timer = null;
  let current = null;
  let stopped = false;

  async function claim() {
    return db.one(
      `UPDATE jobs SET status = 'running', locked_at = now(), locked_by = $1, attempts = attempts + 1
        WHERE id = (SELECT id FROM jobs WHERE status = 'queued' AND run_at <= now()
                     ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 1)
        RETURNING id, queue, payload, attempts, max_attempts`,
      [id],
    );
  }

  async function runOne() {
    const job = await claim();
    if (!job) return false;
    const handler = handlers[job.queue];
    try {
      if (!handler) throw new Error(`no handler for queue ${job.queue}`);
      await handler(job.payload, job);
      await db.query(`UPDATE jobs SET status = 'done', finished_at = now(), last_error = NULL WHERE id = $1`, [job.id]);
    } catch (err) {
      const final = job.attempts >= job.max_attempts;
      log.error(`[jobs] ${job.queue}#${job.id} failed (attempt ${job.attempts}):`, err.message);
      await db.query(
        `UPDATE jobs SET status = $2, last_error = $3, locked_at = NULL,
                run_at = now() + ($4 || ' seconds')::interval, finished_at = CASE WHEN $2 = 'failed' THEN now() END
          WHERE id = $1`,
        [job.id, final ? 'failed' : 'queued', String(err.stack || err).slice(0, 4000), String(2 ** job.attempts * 5)],
      );
    }
    return true;
  }

  // Process jobs until none are ready. Concurrent callers wait for the active
  // run, then check again so work queued meanwhile is not missed.
  async function drain() {
    while (current) await current;
    current = (async () => {
      try {
        while (!stopped && (await runOne()));
      } finally {
        current = null;
      }
    })();
    return current;
  }

  function schedule() {
    if (stopped) return;
    timer = setTimeout(async () => {
      try { await drain(); } catch (err) { log.error('[jobs] worker error', err); }
      schedule();
    }, pollMs);
    timer.unref?.();
  }

  return {
    start() { schedule(); return this; },
    stop() { stopped = true; clearTimeout(timer); },
    drain,
    // Ask the worker to look for work now instead of at the next poll.
    kick() { if (!stopped) setImmediate(() => drain().catch((err) => log.error('[jobs] worker error', err))); },
  };
}
