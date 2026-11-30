-- Phase 6: explore, organizations/teams, releases, wiki, projects.

-- Explore filters.
CREATE INDEX repositories_topics_idx ON repositories USING gin (topics);
CREATE INDEX repositories_public_stars_idx ON repositories (stars_count DESC) WHERE visibility = 'public';
CREATE INDEX stars_created_idx ON stars (created_at);

-- Organizations: contact email and whether members may create repositories.
ALTER TABLE organizations ADD COLUMN email text NOT NULL DEFAULT '';
ALTER TABLE organizations ADD COLUMN members_can_create_repos boolean NOT NULL DEFAULT true;

-- Releases: who published and a per-release download total is computed from assets.
CREATE INDEX releases_repo_idx ON releases (repo_id, created_at DESC);

-- Repository project boards.
CREATE TABLE projects (
  id           bigserial PRIMARY KEY,
  repo_id      bigint NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  number       integer NOT NULL,
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 140),
  description  text NOT NULL DEFAULT '',
  state        text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'closed')),
  creator_id   bigint REFERENCES users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (repo_id, number)
);

CREATE TABLE project_columns (
  id          bigserial PRIMARY KEY,
  project_id  bigint NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 140),
  position    double precision NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX project_columns_project_idx ON project_columns (project_id, position);

CREATE TABLE project_cards (
  id          bigserial PRIMARY KEY,
  column_id   bigint NOT NULL REFERENCES project_columns(id) ON DELETE CASCADE,
  position    double precision NOT NULL,
  note        text NOT NULL DEFAULT '',
  issue_id    bigint REFERENCES issues(id) ON DELETE CASCADE,
  creator_id  bigint REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (issue_id IS NOT NULL OR length(note) > 0)
);
CREATE INDEX project_cards_column_idx ON project_cards (column_id, position);
