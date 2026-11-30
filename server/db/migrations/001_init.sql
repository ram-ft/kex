-- KEX core schema. PostgreSQL 15+ (also runs on PGlite for dev/test).
-- Names are compared case-insensitively through lower() unique indexes.

-- ───────────── Namespaces (users and organizations share one) ─────────────
CREATE TABLE namespaces (
  id          bigserial PRIMARY KEY,
  name        text NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('user', 'org')),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX namespaces_name_lower_uq ON namespaces (lower(name));

-- ───────────── Users ─────────────
CREATE TABLE users (
  id             bigserial PRIMARY KEY,
  namespace_id   bigint NOT NULL UNIQUE REFERENCES namespaces(id) ON DELETE CASCADE,
  username       text NOT NULL,
  email          text NOT NULL,
  password_hash  text NOT NULL,
  display_name   text NOT NULL DEFAULT '',
  bio            text NOT NULL DEFAULT '',
  pronouns       text NOT NULL DEFAULT '',
  company        text NOT NULL DEFAULT '',
  location       text NOT NULL DEFAULT '',
  website        text NOT NULL DEFAULT '',
  avatar_key     text,
  theme          text NOT NULL DEFAULT 'system' CHECK (theme IN ('system', 'light', 'dark')),
  is_admin       boolean NOT NULL DEFAULT false,
  is_suspended   boolean NOT NULL DEFAULT false,
  totp_secret    text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  deleted_at     timestamptz
);
CREATE UNIQUE INDEX users_username_lower_uq ON users (lower(username));
CREATE UNIQUE INDEX users_email_lower_uq ON users (lower(email));

CREATE TABLE user_emails (
  id           bigserial PRIMARY KEY,
  user_id      bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email        text NOT NULL,
  is_primary   boolean NOT NULL DEFAULT false,
  is_public    boolean NOT NULL DEFAULT false,
  verified_at  timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX user_emails_email_lower_uq ON user_emails (lower(email));
CREATE INDEX user_emails_user_idx ON user_emails (user_id);

CREATE TABLE user_social_links (
  id        bigserial PRIMARY KEY,
  user_id   bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  position  smallint NOT NULL CHECK (position BETWEEN 0 AND 3),
  url       text NOT NULL,
  UNIQUE (user_id, position)
);

CREATE TABLE sessions (
  id            text PRIMARY KEY,               -- sha256(token), never the raw token
  user_id       bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_agent    text NOT NULL DEFAULT '',
  ip            text NOT NULL DEFAULT '',
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL
);
CREATE INDEX sessions_user_idx ON sessions (user_id);
CREATE INDEX sessions_expires_idx ON sessions (expires_at);

CREATE TABLE ssh_keys (
  id            bigserial PRIMARY KEY,
  user_id       bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title         text NOT NULL,
  public_key    text NOT NULL,
  fingerprint   text NOT NULL UNIQUE,
  last_used_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ssh_keys_user_idx ON ssh_keys (user_id);

CREATE TABLE gpg_keys (
  id          bigserial PRIMARY KEY,
  user_id     bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key_id      text NOT NULL UNIQUE,
  public_key  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE api_tokens (
  id            bigserial PRIMARY KEY,
  user_id       bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name          text NOT NULL,
  token_hash    text NOT NULL UNIQUE,
  scopes        text[] NOT NULL DEFAULT '{}',
  expires_at    timestamptz,
  last_used_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX api_tokens_user_idx ON api_tokens (user_id);

CREATE TABLE follows (
  follower_id  bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  followee_id  bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (follower_id, followee_id),
  CHECK (follower_id <> followee_id)
);
CREATE INDEX follows_followee_idx ON follows (followee_id);

CREATE TABLE blocked_users (
  blocker_id  bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blocked_id  bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (blocker_id, blocked_id),
  CHECK (blocker_id <> blocked_id)
);

-- ───────────── Organizations ─────────────
CREATE TABLE organizations (
  id            bigserial PRIMARY KEY,
  namespace_id  bigint NOT NULL UNIQUE REFERENCES namespaces(id) ON DELETE CASCADE,
  login         text NOT NULL,
  display_name  text NOT NULL DEFAULT '',
  description   text NOT NULL DEFAULT '',
  website       text NOT NULL DEFAULT '',
  location      text NOT NULL DEFAULT '',
  avatar_key    text,
  default_repo_permission text NOT NULL DEFAULT 'read'
    CHECK (default_repo_permission IN ('none', 'read', 'write', 'admin')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX organizations_login_lower_uq ON organizations (lower(login));

CREATE TABLE org_members (
  org_id      bigint NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id     bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role        text NOT NULL CHECK (role IN ('owner', 'member')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, user_id)
);
CREATE INDEX org_members_user_idx ON org_members (user_id);

CREATE TABLE teams (
  id           bigserial PRIMARY KEY,
  org_id       bigint NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name         text NOT NULL,
  slug         text NOT NULL,
  description  text NOT NULL DEFAULT '',
  privacy      text NOT NULL DEFAULT 'visible' CHECK (privacy IN ('visible', 'secret')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, slug)
);

CREATE TABLE team_members (
  team_id     bigint NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  user_id     bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role        text NOT NULL DEFAULT 'member' CHECK (role IN ('maintainer', 'member')),
  PRIMARY KEY (team_id, user_id)
);
CREATE INDEX team_members_user_idx ON team_members (user_id);

-- ───────────── Repositories ─────────────
CREATE TABLE repositories (
  id                 bigserial PRIMARY KEY,
  namespace_id       bigint NOT NULL REFERENCES namespaces(id) ON DELETE CASCADE,
  name               text NOT NULL,
  description        text NOT NULL DEFAULT '',
  website            text NOT NULL DEFAULT '',
  topics             text[] NOT NULL DEFAULT '{}',
  visibility         text NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'private')),
  default_branch     text NOT NULL DEFAULT 'main',
  is_archived        boolean NOT NULL DEFAULT false,
  is_empty           boolean NOT NULL DEFAULT true,
  fork_parent_id     bigint REFERENCES repositories(id) ON DELETE SET NULL,
  has_issues         boolean NOT NULL DEFAULT true,
  has_wiki           boolean NOT NULL DEFAULT true,
  has_projects       boolean NOT NULL DEFAULT true,
  next_issue_number  integer NOT NULL DEFAULT 1,
  stars_count        integer NOT NULL DEFAULT 0,
  forks_count        integer NOT NULL DEFAULT 0,
  watchers_count     integer NOT NULL DEFAULT 0,
  open_issues_count  integer NOT NULL DEFAULT 0,
  open_pulls_count   integer NOT NULL DEFAULT 0,
  size_kb            bigint NOT NULL DEFAULT 0,
  primary_language   text,
  languages          jsonb NOT NULL DEFAULT '{}',
  pushed_at          timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX repositories_ns_name_lower_uq ON repositories (namespace_id, lower(name));
CREATE INDEX repositories_fork_parent_idx ON repositories (fork_parent_id);
CREATE INDEX repositories_public_updated_idx ON repositories (updated_at DESC) WHERE visibility = 'public';

CREATE TABLE repository_collaborators (
  repo_id     bigint NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  user_id     bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permission  text NOT NULL CHECK (permission IN ('read', 'triage', 'write', 'maintain', 'admin')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (repo_id, user_id)
);
CREATE INDEX repository_collaborators_user_idx ON repository_collaborators (user_id);

CREATE TABLE team_repositories (
  team_id     bigint NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  repo_id     bigint NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  permission  text NOT NULL CHECK (permission IN ('read', 'triage', 'write', 'maintain', 'admin')),
  PRIMARY KEY (team_id, repo_id)
);
CREATE INDEX team_repositories_repo_idx ON team_repositories (repo_id);

CREATE TABLE branches (
  repo_id     bigint NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  name        text NOT NULL,
  head_sha    text NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (repo_id, name)
);

CREATE TABLE branch_protections (
  id                      bigserial PRIMARY KEY,
  repo_id                 bigint NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  pattern                 text NOT NULL,
  require_pull_request    boolean NOT NULL DEFAULT true,
  required_approvals      smallint NOT NULL DEFAULT 1 CHECK (required_approvals BETWEEN 0 AND 10),
  dismiss_stale_reviews   boolean NOT NULL DEFAULT false,
  block_force_push        boolean NOT NULL DEFAULT true,
  block_deletion          boolean NOT NULL DEFAULT true,
  created_at              timestamptz NOT NULL DEFAULT now(),
  UNIQUE (repo_id, pattern)
);

CREATE TABLE commits (
  repo_id          bigint NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  sha              text NOT NULL,
  author_name      text NOT NULL,
  author_email     text NOT NULL,
  author_user_id   bigint REFERENCES users(id) ON DELETE SET NULL,
  authored_at      timestamptz NOT NULL,
  committed_at     timestamptz NOT NULL,
  subject          text NOT NULL,
  PRIMARY KEY (repo_id, sha)
);
CREATE INDEX commits_author_user_idx ON commits (author_user_id, committed_at DESC);

CREATE TABLE stars (
  user_id     bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  repo_id     bigint NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, repo_id)
);
CREATE INDEX stars_repo_idx ON stars (repo_id);

CREATE TABLE watches (
  user_id     bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  repo_id     bigint NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  level       text NOT NULL CHECK (level IN ('participating', 'all', 'ignore')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, repo_id)
);
CREATE INDEX watches_repo_idx ON watches (repo_id);

CREATE TABLE pinned_repositories (
  user_id   bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  repo_id   bigint NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  position  smallint NOT NULL CHECK (position BETWEEN 0 AND 5),
  PRIMARY KEY (user_id, repo_id),
  UNIQUE (user_id, position)
);

CREATE TABLE deploy_keys (
  id           bigserial PRIMARY KEY,
  repo_id      bigint NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  title        text NOT NULL,
  public_key   text NOT NULL,
  fingerprint  text NOT NULL,
  read_only    boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (repo_id, fingerprint)
);

-- ───────────── Issues and pull requests ─────────────
CREATE TABLE labels (
  id           bigserial PRIMARY KEY,
  repo_id      bigint NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  name         text NOT NULL,
  color        text NOT NULL CHECK (color ~ '^[0-9a-f]{6}$'),
  description  text NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX labels_repo_name_lower_uq ON labels (repo_id, lower(name));

CREATE TABLE milestones (
  id           bigserial PRIMARY KEY,
  repo_id      bigint NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  title        text NOT NULL,
  description  text NOT NULL DEFAULT '',
  due_on       date,
  state        text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'closed')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  closed_at    timestamptz,
  UNIQUE (repo_id, title)
);

CREATE TABLE issues (
  id              bigserial PRIMARY KEY,
  repo_id         bigint NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  number          integer NOT NULL,
  is_pull         boolean NOT NULL DEFAULT false,
  author_id       bigint REFERENCES users(id) ON DELETE SET NULL,
  title           text NOT NULL CHECK (length(title) BETWEEN 1 AND 256),
  body            text NOT NULL DEFAULT '',
  state           text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'closed')),
  state_reason    text CHECK (state_reason IN ('completed', 'not_planned', 'reopened', 'merged')),
  milestone_id    bigint REFERENCES milestones(id) ON DELETE SET NULL,
  is_locked       boolean NOT NULL DEFAULT false,
  comments_count  integer NOT NULL DEFAULT 0,
  closed_at       timestamptz,
  closed_by_id    bigint REFERENCES users(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (repo_id, number)
);
CREATE INDEX issues_repo_state_idx ON issues (repo_id, is_pull, state, updated_at DESC);
CREATE INDEX issues_author_idx ON issues (author_id);

CREATE TABLE issue_labels (
  issue_id  bigint NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  label_id  bigint NOT NULL REFERENCES labels(id) ON DELETE CASCADE,
  PRIMARY KEY (issue_id, label_id)
);
CREATE INDEX issue_labels_label_idx ON issue_labels (label_id);

CREATE TABLE issue_assignees (
  issue_id  bigint NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  user_id   bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (issue_id, user_id)
);
CREATE INDEX issue_assignees_user_idx ON issue_assignees (user_id);

CREATE TABLE comments (
  id          bigserial PRIMARY KEY,
  issue_id    bigint NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  author_id   bigint REFERENCES users(id) ON DELETE SET NULL,
  body        text NOT NULL CHECK (length(body) BETWEEN 1 AND 65536),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz
);
CREATE INDEX comments_issue_idx ON comments (issue_id, created_at);

CREATE TABLE issue_events (
  id          bigserial PRIMARY KEY,
  issue_id    bigint NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  actor_id    bigint REFERENCES users(id) ON DELETE SET NULL,
  kind        text NOT NULL,
  data        jsonb NOT NULL DEFAULT '{}',
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX issue_events_issue_idx ON issue_events (issue_id, created_at);

CREATE TABLE pull_requests (
  issue_id          bigint PRIMARY KEY REFERENCES issues(id) ON DELETE CASCADE,
  head_repo_id      bigint REFERENCES repositories(id) ON DELETE SET NULL,
  head_ref          text NOT NULL,
  base_ref          text NOT NULL,
  head_sha          text NOT NULL,
  base_sha          text NOT NULL,
  merge_base_sha    text,
  is_draft          boolean NOT NULL DEFAULT false,
  mergeable         text NOT NULL DEFAULT 'unknown' CHECK (mergeable IN ('unknown', 'clean', 'conflict')),
  merged_at         timestamptz,
  merged_by_id      bigint REFERENCES users(id) ON DELETE SET NULL,
  merge_commit_sha  text,
  merge_method      text CHECK (merge_method IN ('merge', 'squash', 'rebase'))
);

CREATE TABLE review_requests (
  id         bigserial PRIMARY KEY,
  issue_id   bigint NOT NULL REFERENCES pull_requests(issue_id) ON DELETE CASCADE,
  user_id    bigint REFERENCES users(id) ON DELETE CASCADE,
  team_id    bigint REFERENCES teams(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((user_id IS NULL) <> (team_id IS NULL))
);
CREATE UNIQUE INDEX review_requests_user_uq ON review_requests (issue_id, user_id) WHERE user_id IS NOT NULL;
CREATE UNIQUE INDEX review_requests_team_uq ON review_requests (issue_id, team_id) WHERE team_id IS NOT NULL;

CREATE TABLE reviews (
  id            bigserial PRIMARY KEY,
  issue_id      bigint NOT NULL REFERENCES pull_requests(issue_id) ON DELETE CASCADE,
  reviewer_id   bigint REFERENCES users(id) ON DELETE SET NULL,
  state         text NOT NULL CHECK (state IN ('pending', 'commented', 'approved', 'changes_requested', 'dismissed')),
  body          text NOT NULL DEFAULT '',
  commit_sha    text NOT NULL,
  submitted_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reviews_issue_idx ON reviews (issue_id, created_at);

CREATE TABLE review_comments (
  id             bigserial PRIMARY KEY,
  review_id      bigint NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
  issue_id       bigint NOT NULL REFERENCES pull_requests(issue_id) ON DELETE CASCADE,
  author_id      bigint REFERENCES users(id) ON DELETE SET NULL,
  path           text NOT NULL,
  line           integer NOT NULL,
  side           text NOT NULL CHECK (side IN ('LEFT', 'RIGHT')),
  commit_sha     text NOT NULL,
  in_reply_to    bigint REFERENCES review_comments(id) ON DELETE CASCADE,
  body           text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX review_comments_issue_idx ON review_comments (issue_id, path, line);

-- ───────────── Releases ─────────────
CREATE TABLE releases (
  id             bigserial PRIMARY KEY,
  repo_id        bigint NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  tag_name       text NOT NULL,
  target         text NOT NULL,
  name           text NOT NULL DEFAULT '',
  body           text NOT NULL DEFAULT '',
  is_draft       boolean NOT NULL DEFAULT false,
  is_prerelease  boolean NOT NULL DEFAULT false,
  author_id      bigint REFERENCES users(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  published_at   timestamptz,
  UNIQUE (repo_id, tag_name)
);

CREATE TABLE release_assets (
  id              bigserial PRIMARY KEY,
  release_id      bigint NOT NULL REFERENCES releases(id) ON DELETE CASCADE,
  name            text NOT NULL,
  content_type    text NOT NULL,
  size_bytes      bigint NOT NULL,
  storage_key     text NOT NULL,
  download_count  integer NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (release_id, name)
);

-- ───────────── Webhooks ─────────────
CREATE TABLE webhooks (
  id            bigserial PRIMARY KEY,
  repo_id       bigint REFERENCES repositories(id) ON DELETE CASCADE,
  org_id        bigint REFERENCES organizations(id) ON DELETE CASCADE,
  url           text NOT NULL,
  secret        text NOT NULL DEFAULT '',
  content_type  text NOT NULL DEFAULT 'json' CHECK (content_type IN ('json', 'form')),
  events        text[] NOT NULL DEFAULT '{push}',
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK ((repo_id IS NULL) <> (org_id IS NULL))
);
CREATE INDEX webhooks_repo_idx ON webhooks (repo_id);

CREATE TABLE webhook_deliveries (
  id             bigserial PRIMARY KEY,
  webhook_id     bigint NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
  event          text NOT NULL,
  guid           uuid NOT NULL,
  request_body   text NOT NULL,
  status_code    integer,
  response_body  text,
  duration_ms    integer,
  error          text,
  delivered_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX webhook_deliveries_hook_idx ON webhook_deliveries (webhook_id, delivered_at DESC);

-- ───────────── Notifications, activity, audit ─────────────
CREATE TABLE notifications (
  id            bigserial PRIMARY KEY,
  user_id       bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  repo_id       bigint REFERENCES repositories(id) ON DELETE CASCADE,
  subject_type  text NOT NULL CHECK (subject_type IN ('issue', 'pull_request', 'release', 'repository', 'commit')),
  subject_id    bigint,
  reason        text NOT NULL CHECK (reason IN ('subscribed', 'mention', 'author', 'assign', 'review_requested', 'comment', 'state_change', 'invitation', 'security')),
  title         text NOT NULL,
  url           text NOT NULL DEFAULT '',
  is_unread     boolean NOT NULL DEFAULT true,
  is_done       boolean NOT NULL DEFAULT false,
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notifications_user_idx ON notifications (user_id, is_done, updated_at DESC);
CREATE INDEX notifications_user_unread_idx ON notifications (user_id) WHERE is_unread AND NOT is_done;

CREATE TABLE notification_preferences (
  user_id          bigint PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  watch_on_create  boolean NOT NULL DEFAULT true,
  email_mentions   boolean NOT NULL DEFAULT true,
  email_reviews    boolean NOT NULL DEFAULT true,
  email_activity   boolean NOT NULL DEFAULT false
);

-- Public/private activity used for feeds and the contribution graph.
CREATE TABLE events (
  id          bigserial PRIMARY KEY,
  actor_id    bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  repo_id     bigint REFERENCES repositories(id) ON DELETE CASCADE,
  kind        text NOT NULL,
  payload     jsonb NOT NULL DEFAULT '{}',
  is_public   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX events_actor_idx ON events (actor_id, created_at DESC);
CREATE INDEX events_repo_idx ON events (repo_id, created_at DESC);

CREATE TABLE audit_log (
  id           bigserial PRIMARY KEY,
  actor_id     bigint REFERENCES users(id) ON DELETE SET NULL,
  action       text NOT NULL,
  target_type  text,
  target_id    bigint,
  ip           text NOT NULL DEFAULT '',
  user_agent   text NOT NULL DEFAULT '',
  meta         jsonb NOT NULL DEFAULT '{}',
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_actor_idx ON audit_log (actor_id, created_at DESC);

-- ───────────── Uploads and background jobs ─────────────
CREATE TABLE uploads (
  id            bigserial PRIMARY KEY,
  uploader_id   bigint REFERENCES users(id) ON DELETE SET NULL,
  repo_id       bigint REFERENCES repositories(id) ON DELETE CASCADE,
  storage_key   text NOT NULL UNIQUE,
  filename      text NOT NULL,
  content_type  text NOT NULL,
  size_bytes    bigint NOT NULL,
  sha256        text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE jobs (
  id            bigserial PRIMARY KEY,
  queue         text NOT NULL,
  payload       jsonb NOT NULL DEFAULT '{}',
  status        text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed')),
  attempts      integer NOT NULL DEFAULT 0,
  max_attempts  integer NOT NULL DEFAULT 5,
  run_at        timestamptz NOT NULL DEFAULT now(),
  locked_at     timestamptz,
  locked_by     text,
  last_error    text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  finished_at   timestamptz
);
CREATE INDEX jobs_ready_idx ON jobs (queue, run_at) WHERE status = 'queued';
