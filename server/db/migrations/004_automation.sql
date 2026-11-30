-- Phase 7: API tokens, webhooks, CI workflows, packages.

-- Personal access tokens: show the prefix in the UI so users can recognise them.
ALTER TABLE api_tokens ADD COLUMN token_prefix text NOT NULL DEFAULT '';

-- Webhook delivery bookkeeping.
ALTER TABLE webhooks ADD COLUMN last_status integer;
ALTER TABLE webhooks ADD COLUMN last_delivery_at timestamptz;
ALTER TABLE webhook_deliveries ADD COLUMN request_headers jsonb NOT NULL DEFAULT '{}';

-- Branch protection: require the latest CI run for the head commit to pass.
ALTER TABLE branch_protections ADD COLUMN require_status_checks boolean NOT NULL DEFAULT false;

-- ───────────── CI/CD ─────────────
-- One run per (workflow file, trigger event, commit).
CREATE TABLE workflow_runs (
  id            bigserial PRIMARY KEY,
  repo_id       bigint NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  number        integer NOT NULL,
  workflow_path text NOT NULL,
  name          text NOT NULL,
  event         text NOT NULL CHECK (event IN ('push', 'pull_request', 'manual')),
  ref           text NOT NULL,
  head_sha      text NOT NULL,
  pull_number   integer,
  actor_id      bigint REFERENCES users(id) ON DELETE SET NULL,
  status        text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'in_progress', 'completed')),
  conclusion    text CHECK (conclusion IN ('success', 'failure', 'cancelled', 'error')),
  error         text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  started_at    timestamptz,
  completed_at  timestamptz,
  UNIQUE (repo_id, number)
);
CREATE INDEX workflow_runs_repo_idx ON workflow_runs (repo_id, created_at DESC);
CREATE INDEX workflow_runs_sha_idx ON workflow_runs (repo_id, head_sha);

CREATE TABLE workflow_jobs (
  id            bigserial PRIMARY KEY,
  run_id        bigint NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  key           text NOT NULL,
  name          text NOT NULL,
  runs_on       text NOT NULL,
  steps         jsonb NOT NULL,
  needs         text[] NOT NULL DEFAULT '{}',
  timeout_minutes integer NOT NULL DEFAULT 30,
  status        text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'waiting', 'in_progress', 'completed')),
  conclusion    text CHECK (conclusion IN ('success', 'failure', 'cancelled', 'skipped', 'error')),
  runner_id     bigint,
  token_hash    text,
  step_results  jsonb NOT NULL DEFAULT '[]',
  log           text NOT NULL DEFAULT '',
  started_at    timestamptz,
  completed_at  timestamptz,
  UNIQUE (run_id, key)
);
CREATE INDEX workflow_jobs_queue_idx ON workflow_jobs (status, id) WHERE status = 'queued';

CREATE TABLE runners (
  id            bigserial PRIMARY KEY,
  name          text NOT NULL,
  labels        text[] NOT NULL DEFAULT '{}',
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (name)
);

-- ───────────── Packages (generic registry) ─────────────
CREATE TABLE packages (
  id            bigserial PRIMARY KEY,
  namespace_id  bigint NOT NULL REFERENCES namespaces(id) ON DELETE CASCADE,
  name          text NOT NULL,
  description   text NOT NULL DEFAULT '',
  visibility    text NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'private')),
  repo_id       bigint REFERENCES repositories(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX packages_ns_name_uq ON packages (namespace_id, lower(name));

CREATE TABLE package_versions (
  id            bigserial PRIMARY KEY,
  package_id    bigint NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
  version       text NOT NULL,
  publisher_id  bigint REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (package_id, version)
);

CREATE TABLE package_files (
  id            bigserial PRIMARY KEY,
  version_id    bigint NOT NULL REFERENCES package_versions(id) ON DELETE CASCADE,
  filename      text NOT NULL,
  content_type  text NOT NULL,
  size_bytes    bigint NOT NULL,
  sha256        text NOT NULL,
  storage_key   text NOT NULL,
  download_count integer NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (version_id, filename)
);
