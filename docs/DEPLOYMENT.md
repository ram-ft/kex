# Deploying KEX

KEX is one Node.js process plus PostgreSQL and a data directory. It needs:

- Node.js 22.5+ and **git 2.38+** (for `merge-tree --write-tree`) on the PATH, plus `node`
  on the PATH of the git hooks (branch protection runs as a pre-receive hook).
- PostgreSQL 15+.
- A persistent data directory (`KEX_DATA_DIR`) for bare git repositories (`repos/`), wikis,
  uploaded objects (`objects/`: avatars, release assets, packages) and git hooks.
- A TLS-terminating reverse proxy (nginx, Caddy, Traefik…).

## Option A — Docker Compose (single host)

```sh
cp deploy/.env.example .env        # set POSTGRES_PASSWORD, KEX_PUBLIC_ORIGIN, optional tokens
docker compose up -d --build
docker compose logs -f kex
```

Then put the proxy from [deploy/nginx.conf](../deploy/nginx.conf) in front of `127.0.0.1:3000`.
Migrations run automatically at start-up.

## Option B — bare metal (systemd)

```sh
sudo useradd --system --home /var/lib/kex --shell /usr/sbin/nologin kex
sudo mkdir -p /opt/kex /var/lib/kex /etc/kex && sudo chown kex:kex /var/lib/kex
sudo cp -r package.json package-lock.json server public runner /opt/kex/
cd /opt/kex && sudo npm ci --omit=dev
sudo tee /etc/kex/kex.env >/dev/null <<'EOF'
DATABASE_URL=postgres://kex:PASSWORD@localhost:5432/kex
KEX_PUBLIC_ORIGIN=https://kex.example.com
KEX_TRUST_PROXY=1
EOF
sudo chmod 600 /etc/kex/kex.env
sudo cp deploy/kex.service /etc/systemd/system/ && sudo systemctl enable --now kex
```

## Configuration

| Variable | Required | Notes |
|---|---|---|
| `NODE_ENV=production` | yes | Enables production checks, JSON logs, HSTS, secure cookies. |
| `DATABASE_URL` | yes | PostgreSQL connection string. KEX refuses to start in production without it. |
| `KEX_PUBLIC_ORIGIN` | yes | `https://…` origin users visit; used for CSRF origin checks and clone URLs. |
| `KEX_DATA_DIR` | recommended | Defaults to `./data`. |
| `KEX_TRUST_PROXY=1` | behind a proxy | Take the client IP from `X-Forwarded-For` (the proxy must overwrite it). |
| `KEX_RUNNER_TOKEN` | for CI | ≥ 32 characters. Unset = CI runners disabled. |
| `KEX_METRICS_TOKEN` | for monitoring | ≥ 24 characters. Unset = `/metrics` disabled. |
| `KEX_LOG_FORMAT` / `KEX_LOG_LEVEL` | no | `json`/`pretty`; `debug`…`error`. |
| `KEX_AUDIT_RETENTION_DAYS` | no | Default 365. |
| `KEX_GIT_CONCURRENCY` | no | Max concurrent git processes (default 2 × CPUs, min 4). |
| `KEX_WEBHOOK_ALLOW_PRIVATE=1` | no | Lets webhooks reach private networks. Trusted single-tenant installs only. |

KEX exits at start-up with a clear message if a production setting is unsafe (missing
database URL, non-HTTPS origin, short tokens, rate limits disabled).

## Monitoring

- `GET /api/health` — database round-trip, latest migration, git version, uptime. Use it for
  load-balancer and container health checks.
- `GET /metrics` with `Authorization: Bearer $KEX_METRICS_TOKEN` — Prometheus format: request
  counts and latency by route group, background-job queue depth, CI jobs, online runners,
  cache hit rates, memory.
- Logs are JSON lines on stdout/stderr with `request_id`, `route`, `status`, `ms`, `user_id`.
  The same id is returned in the `X-Request-Id` header and in `500` responses, so a user's
  error report can be matched to the log line.

## Backups

Back up **both** PostgreSQL and the data directory, taken close together:

```sh
pg_dump --format=custom --file=kex-$(date +%F).dump "$DATABASE_URL"
tar -C /var/lib/kex -czf kex-data-$(date +%F).tgz repos objects
```

Git repositories are crash-consistent on their own; for a perfectly matching pair, stop
KEX (or snapshot the volume) while copying. Restore by loading the dump with `pg_restore`
and extracting the archive into an empty `KEX_DATA_DIR` (KEX recreates `git-hooks/`).
Test restores regularly.

## Upgrades

1. Back up (above).
2. Deploy the new version and restart. Migrations in `server/db/migrations/` apply in order,
   each in a transaction; the `schema_migrations` table records what ran.
3. Check `/api/health` reports the new migration.

## Scaling notes and limits

- Run **one** KEX process per data directory. Rate limits, the branch/tag cache and
  in-flight request de-duplication are in memory; the background worker is in-process
  (it uses `FOR UPDATE SKIP LOCKED`, so the database side is already multi-process safe).
  Horizontal scaling needs a shared rate-limit store and shared git storage first.
- Git operations run as child processes, capped by `KEX_GIT_CONCURRENCY`; results derived
  from immutable commits are cached in memory.
- Measured locally with `npm run loadtest` (8 CPUs, embedded database, 16 clients):
  ~900–1,100 req/s with p95 < 25 ms for repository, tree, file and history pages after
  warm-up; issue lists ~290 req/s on the embedded database. Re-measure on your hardware
  against PostgreSQL.
- SSH git transport is not available yet; use HTTPS with tokens.
