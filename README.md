# KEX

**A self-hosted, open-source code hosting platform.** Real Git repositories, issues, wikis,
releases, CI and a command-line tool, all on a server you control. The browser app is plain HTML,
CSS and JavaScript with no build step. The server is dependency-light Node.js, PostgreSQL holds the
data, and repositories are real bare Git repositories on disk.

**Live:** https://kex-0td1.onrender.com (free hosting: the first visit after a quiet period takes
about a minute while the server wakes up).

| | |
|---|---|
| **Git hosting** | Clone and push over HTTPS (`…/owner/repo.repo`), branch protection, forks, archives |
| **Collaboration** | Issues, labels, milestones, assignees, mentions, project boards, wikis (with **Auto wiki**) |
| **Releases & packages** | Releases with assets, package registry |
| **Automation** | Personal access tokens, REST API, signed webhooks, CI runner |
| **Live updates** | Pushes, issues and CI runs appear without reloading (Server-Sent Events) |
| **`kex` CLI** | `kex login`, `kex connect`, `kex push`, `kex pull`, `kex branch` |
| **Sign-in** | KEX accounts and/or **Supabase Auth** (email, password reset, Google, GitHub …) |
| **Hosting** | Docker, systemd + nginx, or **free on Render + Supabase** with automatic repository backups |

---

## Contents

- [Architecture](#architecture)
- [Quick start (local)](#quick-start-local)
- [The `kex` command](#the-kex-command)
- [Using plain Git](#using-plain-git)
- [Sign-in with Supabase](#sign-in-with-supabase)
- [Hosting](#hosting)
- [Configuration](#configuration)
- [Project layout](#project-layout)
- [Security](#security)
- [Testing](#testing)
- [License](#license)

---

## Architecture

### System map

Everything talks HTTPS to one Node.js process. The process serves the web app, the JSON API, Git's
smart HTTP protocol and live event streams, and runs a background job worker.

```mermaid
flowchart LR
  subgraph Clients
    B["Browser<br/>web app"]
    CLI["kex CLI"]
    G["git client"]
    R["CI runner<br/>kex-runner"]
  end

  subgraph KEX["KEX server · Node.js"]
    direction TB
    H["HTTP router<br/>security headers, CSRF, rate limits"]
    API["JSON API<br/>/api/..."]
    GIT["Git smart HTTP<br/>git http-backend"]
    SSE["Live events<br/>Server-Sent Events"]
    STATIC["Static web app<br/>public/"]
    W["Job worker<br/>refresh, webhooks, notify, backup"]
  end

  subgraph Storage["Data"]
    DB[("PostgreSQL<br/>or embedded PGlite")]
    REPOS[("Bare Git repositories<br/>data/repos")]
    OBJ[("Uploads<br/>data/objects")]
  end

  subgraph Supabase["Supabase (optional)"]
    AUTH["Auth<br/>sign-in, email"]
    BAK["Storage<br/>repository backups"]
  end

  B --> H
  CLI --> H
  G --> H
  R --> H
  H --> API
  H --> GIT
  H --> SSE
  H --> STATIC
  API --> DB
  API --> OBJ
  GIT --> REPOS
  W --> DB
  W --> REPOS
  API -. "sign-in" .-> AUTH
  W -. "backup" .-> BAK
```

### Inside the server

```mermaid
flowchart TB
  REQ["Request"] --> SEC["http/security.js<br/>CSP, HSTS, CSRF, Origin checks"]
  SEC --> ROUTE{"Path"}
  ROUTE -->|"/api/*"| AUTHN["auth/<br/>session cookie or Bearer token"]
  ROUTE -->|"/owner/repo.repo/*"| GITH["git/http.js<br/>permission check, then git http-backend"]
  ROUTE -->|"everything else"| APP["http/static.js<br/>the single-page app"]
  AUTHN --> RT["routes/<br/>repos, issues, wiki, releases, orgs, tokens, hooks, actions ..."]
  RT --> SVC["services/<br/>repos, issues, protection, webhooks, autoWiki, supabase, backup"]
  SVC --> DBL["db/<br/>pg or PGlite, migrations"]
  SVC --> GITL["git/git.js<br/>git subprocesses, capped concurrency"]
  GITH --> HOOK["pre-receive hook<br/>branch protection"]
  GITH --> Q["jobs queue<br/>FOR UPDATE SKIP LOCKED"]
  Q --> WK["workers/<br/>repo.refresh, notify, webhooks, backup.run"]
  WK --> LIVE["lib/live.js<br/>publish to open tabs"]
```

### What happens on a push

```mermaid
sequenceDiagram
  autonumber
  participant U as kex push / git push
  participant K as KEX server
  participant Git as git http-backend
  participant Hook as pre-receive hook
  participant Job as job worker
  participant Tab as open browser tabs
  participant SB as Supabase Storage

  U->>K: POST /owner/repo.repo/git-receive-pack (token)
  K->>K: check token and write permission
  K-->>Tab: live: push.started (thin progress bar)
  K->>Git: stream the push
  Git->>Hook: refs to update
  alt protected branch rule broken
    Hook-->>Git: reject (force push / deletion)
    K-->>Tab: live: push.rejected (error card with reason)
  else accepted
    Git-->>K: done
    K->>Job: queue repo.refresh
    Job->>Job: update branches, languages, default branch
    Job-->>Tab: live: repo.updated (new rows glow)
    Job->>Job: webhooks, CI runs, notifications
    Job->>SB: backup.run (git bundle of the repository)
  end
  K-->>U: result
```

### Sign-in with Supabase

The KEX server talks to Supabase. The browser never holds Supabase tokens, and every sign-in is
confirmed by asking Supabase directly.

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant K as KEX server
  participant S as Supabase Auth
  participant DB as KEX database

  B->>K: POST /api/auth/supabase/password (email, password)
  K->>S: POST /auth/v1/token (publishable key)
  S-->>K: access token
  K->>S: GET /auth/v1/user (who is this?)
  S-->>K: verified user id + email
  K->>DB: find linked identity
  alt already linked
    K-->>B: KEX session cookie (HttpOnly)
  else new person
    K-->>B: "choose a username"
    B->>K: POST /api/auth/supabase/finish (username)
    K->>DB: create account + identity
    K-->>B: KEX session cookie
  else email belongs to an existing KEX account
    K-->>B: "enter that account's KEX password once"
    B->>K: POST /api/auth/supabase/finish (password)
    K->>DB: link identity
    K-->>B: KEX session cookie
  end
```

Google, GitHub and other providers use the same flow through Supabase with **PKCE**: the one-time
code only works in the browser that started the sign-in.

### `kex` CLI workflow

```mermaid
flowchart LR
  T["Website: Settings → Personal access tokens<br/>scope: repo"] --> L["kex login &lt;server&gt;"]
  L --> C["kex connect &lt;server&gt;/owner/repo.repo<br/>--create to make it"]
  C --> P["kex push<br/>commit everything + push"]
  P --> PL["kex pull<br/>get changes from elsewhere"]
  PL --> P
  C --> BR["kex branch new demo<br/>kex branch switch main"]
  BR --> P
```

### Free hosting map

```mermaid
flowchart LR
  DEV["Your PC<br/>code + kex CLI"] -->|"git push"| GH["GitHub<br/>ram-ft/kex"]
  GH -->|"auto deploy (render.yaml)"| RD["Render free web service<br/>Docker, Singapore"]
  USERS["Visitors, kex CLI, git"] -->|"HTTPS"| RD
  RD -->|"SQL over TLS<br/>Session pooler"| PG[("Supabase PostgreSQL")]
  RD -->|"sign-in"| AU["Supabase Auth"]
  RD -->|"backup after every change<br/>restore on every start"| ST[("Supabase Storage<br/>kex-backup bucket")]
```

Render's free plan has no lasting disk, so KEX copies every repository, wiki and upload to Supabase
Storage, and rebuilds them before serving after a restart:

```mermaid
flowchart TB
  START["Server starts<br/>empty disk"] --> MIG["Run database migrations"]
  MIG --> LIST["List repositories in the database"]
  LIST --> EACH{"On disk?"}
  EACH -->|"no"| DL["Download repos/&lt;id&gt;.bundle<br/>and wikis/&lt;id&gt;.bundle"]
  DL --> REB["git init --bare + fetch from the bundle"]
  EACH -->|"yes"| NEXT["Next repository"]
  REB --> NEXT
  NEXT --> FILES["Restore missing uploads<br/>objects/..."]
  FILES --> SERVE["Start serving"]
```

### Data model (core)

```mermaid
erDiagram
  USERS ||--o{ SESSIONS : "signs in with"
  USERS ||--o{ API_TOKENS : owns
  USERS ||--o{ USER_IDENTITIES : "linked to (Supabase)"
  NAMESPACES ||--|| USERS : "user namespace"
  NAMESPACES ||--o| ORGANIZATIONS : "org namespace"
  NAMESPACES ||--o{ REPOSITORIES : owns
  REPOSITORIES ||--o{ BRANCHES : has
  REPOSITORIES ||--o{ ISSUES : has
  REPOSITORIES ||--o{ RELEASES : has
  REPOSITORIES ||--o{ WEBHOOKS : has
  REPOSITORIES ||--o{ WORKFLOW_RUNS : has
  REPOSITORIES ||--o{ BRANCH_PROTECTIONS : has
  REPOSITORIES ||--o{ REPOSITORY_COLLABORATORS : shares
  ISSUES ||--o{ COMMENTS : has
  ISSUES }o--o{ LABELS : tagged
  WORKFLOW_RUNS ||--o{ WORKFLOW_JOBS : runs
  RELEASES ||--o{ RELEASE_ASSETS : has
```

More detail: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

---

## Quick start (local)

**Requirements:** Node.js 22.5+, and Git 2.38+ on the `PATH` (KEX runs `git` and
`git http-backend`). No database to install: development uses an embedded PGlite database.

```sh
git clone https://github.com/ram-ft/kex.git
cd kex
npm install
npm start                # http://127.0.0.1:3000
```

Open http://127.0.0.1:3000/signup and create an account. Migrations run automatically, and all data
lives in `./data` (git-ignored).

| Command | What it does |
|---|---|
| `npm start` | Start the server |
| `npm run dev` | Start and restart on server changes |
| `npm test` | Run the test suite (76 tests) |
| `npm run migrate` | Apply database migrations without starting |
| `npm run loadtest` | Self-contained load test |
| `npm run backup` | Upload all repositories and files to the Supabase backup now |
| `npm run backup -- --restore` | Rebuild missing repositories and files from the backup |
| `npm run runner -- …` | Start a CI runner (see [docs/CI.md](docs/CI.md)) |
| `npm link` | Install the `kex` command on this computer |

---

## The `kex` command

`kex` links a folder to a KEX repository and pushes it, with no website or Git knowledge needed.
It needs **Git** installed.

### Install

**Windows (PowerShell), no Node.js needed:**

```powershell
irm https://raw.githubusercontent.com/ram-ft/kex/main/install.ps1 | iex
```

**macOS (Apple silicon) / Linux (x64), no Node.js needed:**

```sh
curl -fsSL https://raw.githubusercontent.com/ram-ft/kex/main/install.sh | sh
```

**With Node.js 18+:**

```sh
npm install -g kex-git-cli
```

The installers download a ready-made program from the
[latest release](https://github.com/ram-ft/kex/releases/latest) and verify its SHA-256 checksum.
To work on the CLI itself, run `npm link` in this repository instead.

**Every project:**

```sh
# 1. Sign in with a token (website → Settings → Personal access tokens → scope "repo")
kex login https://kex-0td1.onrender.com

# 2. Link this folder to a repository (--create makes it; private unless --public)
kex connect https://kex-0td1.onrender.com/<you>/<project>.repo --create

# 3. Upload everything
kex push -m "First version"
```

### Command reference

| Command | What it does |
|---|---|
| `kex login [server]` | Sign in with a personal access token (needs the `repo` scope) |
| `kex logout [server]` | Remove the saved token from this computer |
| `kex status` | Show where you're signed in, the connected repository and the current branch |
| `kex connect <url> [--create] [--public] [--force]` | Link this folder to a repository (`…/owner/repo.repo`) |
| `kex push [remote] [branch] [-m "message"]` | Commit every change in the folder and push it |
| `kex pull [remote] [branch] [--rebase]` | Bring the repository's latest commits into the folder |
| `kex branch` | List branches here and on the server (`*` marks the current one) |
| `kex branch new <name> [--from <branch>]` | Create a branch and switch to it |
| `kex branch switch <name>` | Switch branch (downloads it if it only exists on the server) |
| `kex branch delete <name> [--force]` | Delete a branch from this folder (not from the server) |
| `kex help` | Show all commands |

### Everyday examples

```sh
kex pull origin main              # get changes made on another computer or the website
kex branch new demo               # try something on a separate branch
kex push                          # uploads "demo"
kex branch switch main            # back to main (files switch with it)
kex push origin main -m "Fix"     # name the remote and branch explicitly
```

**How it keeps you safe:**
- **The token stays hidden.** It's stored in your user profile (`%APPDATA%\kex-repo\hosts.json` on
  Windows, `~/.config/kex-repo/hosts.json` on Linux and macOS) and handed to Git per command through
  environment variables. It never appears in `.git/config`, the remote URL or a command line.
  `KEX_TOKEN` overrides it for scripts.
- **Secrets aren't uploaded by accident.** `kex push` refuses files that look like secrets (`.env`,
  `*.pem`, `id_rsa` …) unless they're in `.gitignore` or you pass `--allow-secrets`. It also refuses
  files that still contain merge-conflict markers.
- **Pulls handle the awkward cases for you.** `kex pull` joins a folder that was started separately
  from the repository automatically, and names the files that conflict.
- **Switching branches won't lose work.** It stops if it would overwrite changes you haven't pushed.

---

## Using plain Git

Repositories are real Git repositories. Clone and push over HTTPS with your KEX username, using a
personal access token as the password:

```sh
git clone https://kex-0td1.onrender.com/<owner>/<repo>.repo
git push origin main
git clone https://kex-0td1.onrender.com/<owner>/<repo>.wiki.repo   # the wiki
```

Clone addresses end in `.repo`; `.git` and no suffix work too. Public repositories can be cloned
anonymously; pushing needs write access. Branch protection (Settings → Branches) blocks force pushes
and deletion on matching branches. SSH isn't available yet.

---

## Sign-in with Supabase

KEX can use [Supabase Auth](https://supabase.com/docs/guides/auth) for website sign-in: email and
password, sign-up with email confirmation, "forgot password" emails, and providers such as Google or
GitHub. Repositories, permissions, tokens, the CLI and Git access stay in KEX.

1. In Supabase: **Authentication → Sign In / Providers** → enable Email (and any providers).
2. **Authentication → URL Configuration**: set **Site URL** to your KEX address and add the
   **Redirect URLs**:
   ```
   https://<your-kex>/login?confirmed=1
   https://<your-kex>/login/reset
   https://<your-kex>/api/auth/supabase/callback
   ```
3. Set the environment variables (Supabase → Project Settings → API Keys). Use the **publishable**
   key, never a secret key, for sign-in:
   ```sh
   SUPABASE_URL=https://<project-ref>.supabase.co
   SUPABASE_ANON_KEY=sb_publishable_...
   SUPABASE_PROVIDERS=google,github   # optional: buttons to show
   ```

---

## Hosting

| Option | Cost | Guide |
|---|---|---|
| **Render + Supabase** (from GitHub, automatic deploys, backups) | Free | [docs/HOSTING_RENDER.md](docs/HOSTING_RENDER.md) |
| **Docker Compose** (KEX + PostgreSQL, behind nginx) | Your server | [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) |
| **systemd + nginx** (no Docker) | Your server | [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) |

### Free hosting in short

1. Push this repository to GitHub.
2. In Supabase, collect: the **Session pooler** connection string (with your database password), the
   **SSL certificate** (Project Settings → Database), and a **secret key** (Project Settings → API Keys).
3. In Render: **New → Blueprint** → pick the repository (it reads [`render.yaml`](render.yaml)) →
   paste `DATABASE_URL`, `KEX_DATABASE_CA` and `SUPABASE_SERVICE_KEY` → **Deploy Blueprint**.
4. In Supabase, add the Render address to **Authentication → URL Configuration**.

After that, every push to `main` on GitHub redeploys the site.

### Docker

```sh
cp deploy/.env.example .env        # set POSTGRES_PASSWORD and KEX_PUBLIC_ORIGIN
docker compose up -d --build
```

In production KEX refuses to start with unsafe settings: no PostgreSQL, a non-HTTPS public origin, short
secrets, or Supabase half-configured.

---

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `PORT` / `HOST` | `3000` / `127.0.0.1` | Listen address |
| `NODE_ENV` | `development` | `production` enables HSTS, secure cookies and startup checks |
| `DATABASE_URL` | *(unset → embedded PGlite)* | PostgreSQL connection string, **required in production** |
| `KEX_DATABASE_CA` | *(unset)* | PostgreSQL CA certificate (PEM text or file path) to verify TLS |
| `KEX_DATABASE_POOL` | `10` | Maximum PostgreSQL connections |
| `KEX_DATA_DIR` | `./data` | Embedded database, repositories, wikis and uploads |
| `KEX_PUBLIC_ORIGIN` | *(request host; on Render `RENDER_EXTERNAL_URL`)* | Public origin, e.g. `https://kex.example.com` |
| `KEX_SECURE_COOKIES` | `true` in production | Mark cookies `Secure` |
| `KEX_TRUST_PROXY` | `false` | Trust `X-Forwarded-For` behind a reverse proxy |
| `KEX_PASSWORD_LOGIN` | `true` | KEX username/password sign-in; `false` makes Supabase the only way in |
| `SUPABASE_URL` / `SUPABASE_ANON_KEY` | *(unset → off)* | Supabase sign-in: project URL and publishable key |
| `SUPABASE_PROVIDERS` | *(none)* | Provider buttons, e.g. `google,github` |
| `KEX_BACKUP` | *(unset → off)* | `supabase`: back up repositories and uploads, restore on start |
| `SUPABASE_SERVICE_KEY` | *(unset)* | Supabase **secret** key for backups, server only |
| `KEX_BACKUP_BUCKET` | `kex-backup` | Private Storage bucket (created automatically) |
| `KEX_RUNNER_TOKEN` | *(unset → CI off)* | Shared secret for CI runners (32+ characters in production) |
| `KEX_METRICS_TOKEN` | *(unset → off)* | Bearer token for `GET /metrics` (Prometheus) |
| `KEX_WEBHOOK_ALLOW_PRIVATE` | `false` | Allow webhooks to private addresses (trusted installs only) |
| `KEX_LOG_FORMAT` / `KEX_LOG_LEVEL` | `pretty`/`json` / `info` | Log output |
| `KEX_GIT_CONCURRENCY` | 2 × CPUs (min 4) | Maximum concurrent git processes |

---

## Project layout

```
cli/        kex command: login, connect, push, pull, branch
public/     browser app: index.html, landing.html, css/, js/core, js/components, js/pages
server/
  http/       security headers, CSRF, request parsing, static files
  auth/       passwords (scrypt), sessions, tokens, permissions
  db/         pg / PGlite driver and migrations (001 … 006)
  routes/     JSON API: repos, issues, wiki, releases, orgs, tokens, hooks, actions, auth, supabaseAuth …
  services/   repos, issues, protection, webhooks, autoWiki, supabase, backup …
  git/        git subprocesses, smart HTTP, pre-receive hook, languages
  workers/    background job queue
  lib/        live events, logging, metrics, errors, audit
runner/     CI runner (kex-runner.js)
deploy/     nginx, systemd and .env example
docs/       architecture, API, CI, deployment, free hosting
test/       integration tests (node:test)
render.yaml Render blueprint for free hosting
```

---

## Security

- **Passwords and secrets:** scrypt password hashes. Sessions and tokens are stored only as SHA-256
  hashes, in HttpOnly, SameSite cookies.
- **Requests:** CSRF double-submit token plus Origin and Fetch-Metadata checks on every
  state-changing request.
- **Browser:** strict CSP (`script-src 'self'`) with no inline scripts. The UI builds DOM nodes and
  never HTML strings; Markdown is sanitised by an allow-list.
- **Abuse:** per-address rate limits on sign-in, sign-up, password reset and search.
- **Private repositories:** one shared SQL visibility rule. They answer 404 to anyone without access,
  over the API and over Git.
- **Accounts:** a security log of account events, visible to the owner.
- **Supabase:** the publishable key is used for sign-in and the secret key only on the server. OAuth
  uses PKCE, and linking an existing account requires its KEX password.

Report vulnerabilities as described in [SECURITY.md](SECURITY.md).

---

## Testing

```sh
npm test
```

76 integration tests cover:
- the API and Git over HTTP;
- the permission and security matrix, including CSRF, private repositories, headers and input limits;
- issues, wikis, releases, organisations, webhooks and CI;
- Supabase sign-in, against a stand-in Supabase server;
- backup and restore, against a stand-in Supabase Storage.

---

## License

AGPL-3.0-or-later.

**Third-party credits**
- **Geist** and **Geist Mono** fonts (`public/fonts/`), © Vercel, SIL Open Font License 1.1.
- The widget grid, code-run, spoiler, tear-button and file-upload interactions are vanilla-JS
  adaptations of [kokonutui](https://github.com/kokonut-labs/kokonutui) components (MIT, © kokonut-labs).
