import { loadRepo } from '../services/repos.js';
import { resolveCommit, git } from '../git/git.js';
import { gitCache } from '../lib/cache.js';

const WEEK = 7 * 86400_000;

// Weekly commit activity and per-author totals from the default branch (cached by tip SHA).
async function commitStats(gitDir, sha) {
  return gitCache.wrap(`stats:${gitDir}:${sha}`, async () => {
    const out = await git(gitDir, ['log', '--no-merges', '-n', '20000', '--format=%at%x1f%an%x1f%ae', '--end-of-options', sha], { timeout: 30_000 });
    const now = Date.now();
    const weeks = new Array(52).fill(0);
    const authors = new Map();
    for (const line of out.split('\n')) {
      if (!line) continue;
      const [at, name, email] = line.split('\x1f');
      const t = Number(at) * 1000;
      const idx = 51 - Math.floor((now - t) / WEEK);
      if (idx >= 0 && idx < 52) weeks[idx]++;
      const key = email.toLowerCase();
      const a = authors.get(key) || { name, email: key, commits: 0, weeks: new Array(52).fill(0), first: t, last: t };
      a.commits++;
      if (idx >= 0 && idx < 52) a.weeks[idx]++;
      a.first = Math.min(a.first, t);
      a.last = Math.max(a.last, t);
      authors.set(key, a);
    }
    return { weeks, authors: [...authors.values()].sort((x, y) => y.commits - x.commits).slice(0, 50) };
  });
}

export function register(router) {
  router.get('/api/repos/:owner/:repo/insights', async (ctx) => {
    const repo = await loadRepo(ctx);
    const days = [1, 7, 30].includes(Number(ctx.query.get('days'))) ? Number(ctx.query.get('days')) : 7;
    const since = new Date(Date.now() - days * 86400_000);
    const pulse = await ctx.db.one(
      `SELECT
         count(*) FILTER (WHERE NOT is_pull AND created_at >= $2) AS issues_opened,
         count(*) FILTER (WHERE NOT is_pull AND closed_at >= $2) AS issues_closed,
         0 AS pulls_opened, 0 AS pulls_merged
       FROM issues WHERE repo_id = $1`, [repo.id, since]);
    const releases = await ctx.db.one(`SELECT count(*) AS c FROM releases WHERE repo_id = $1 AND published_at >= $2`, [repo.id, since]);
    const runs = await ctx.db.one(
      `SELECT count(*) AS total, count(*) FILTER (WHERE conclusion = 'success') AS succeeded FROM workflow_runs WHERE repo_id = $1 AND created_at >= $2`, [repo.id, since]);
    let activity = { weeks: new Array(52).fill(0), authors: [] };
    let recent = { commits: 0, authors: 0 };
    const sha = repo.is_empty ? null : await resolveCommit(repo.gitDir, `refs/heads/${repo.default_branch}`);
    if (sha) {
      activity = await commitStats(repo.gitDir, sha);
      const out = await git(repo.gitDir, ['log', '--no-merges', `--since=${Math.floor(since.getTime() / 1000)}`, '--format=%ae', '--end-of-options', sha]);
      const lines = out.split('\n').filter(Boolean);
      recent = { commits: lines.length, authors: new Set(lines.map((l) => l.toLowerCase())).size };
    }
    const userFor = async (email) => {
      const m = /^([a-z0-9-]+)@users\.noreply\.kex$/i.exec(email);
      if (m) return m[1];
      return (await ctx.db.one(`SELECT u.username FROM user_emails e JOIN users u ON u.id = e.user_id WHERE lower(e.email) = $1`, [email]))?.username || null;
    };
    const contributors = [];
    for (const a of activity.authors.slice(0, 20)) contributors.push({ username: await userFor(a.email), name: a.name, commits: a.commits, weeks: a.weeks, first: new Date(a.first), last: new Date(a.last) });
    return {
      days,
      default_branch: repo.default_branch,
      pulse: { ...pulse, releases: releases.c, commits: recent.commits, commit_authors: recent.authors, workflow_runs: runs.total, workflow_success: runs.succeeded },
      commit_activity: activity.weeks,
      contributors,
    };
  });
}
