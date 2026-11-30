# KEX — Analysis, Architecture and Roadmap

Status: All eight phases implemented. 62 automated tests pass: API and git integration,
a route-enumerating security/permission matrix, CI with the real runner, and static checks
of the frontend module graph. A load test (`npm run loadtest`) is part of the repository.
Open items: SSH transport, two-factor authentication/passkeys, CI secrets store, shared
rate-limit store for multi-process deployments, browser-automated end-to-end tests.

## 1. Starting point

| Item | Finding |
|---|---|
| Project folder | Empty — no existing code, framework or dependencies. |
| Requested stack | Plain **HTML, CSS and JavaScript** (user instruction). |
| Runtime available | Node.js 24, Git 2.56. No PostgreSQL server, no Docker installed locally. |
| Design references | Saved pages in the owner's Downloads folder (see §2). |

## 2. Design references

| File | Screen | What it defines |
|---|---|---|
| `GitHub.html` | Home / dashboard | Compact app header (menu button, breadcrumb "Dashboard", search button with `/` hint, create menu, issues, pull requests, notifications, avatar). Left sidebar: Home/Feed nav + "Top repositories" with filter. Centre: time-of-day greeting, Pull requests and Issues panels with empty states. Narrow right column. Small footer. |
| `ram-ft_ZerothOS.html` | Repository | Header breadcrumb `owner / repo` with repo switcher. Underline nav: Code, Issues, Pull requests, Actions, Projects, Wiki, Security, Insights, Settings (+ overflow "More"). Title row: repo name, `Public` label, Pin, Watch, Fork, Star (with counters). Two columns: branch selector + Branch/Tag counts, "Go to file", "Add file", green "Code" button; latest-commit bar; folders/files table (name, last commit message, date); README box with its own underline nav and Markdown body. Sidebar: About, Resources, Stars/Watchers/Forks, Releases, Packages, Contributors, Languages bar. |
| `ram-ft (ramm_frr).html` | Profile | Header + user underline nav (Overview, Repositories, Projects, Packages, Stars with counters). Left vcard column: large round avatar, display name, username · pronouns, bio, "Edit profile" that swaps into an inline form (name, bio, pronouns, company, location, local time, email, website, 4 social links). Right: profile README, pinned repositories grid, contribution graph with year selector, contribution activity timeline. |
| `KEX login and signup (1).html` | Sign in / sign up | Split screen: dark left panel (headline, sub-copy, animated contribution heatmap); right panel with segmented **Log in / Sign up** switch, labelled inputs with inline validation messages, show-password toggle, "Keep me signed in". |
| `kex.html` | (older concept) | Marketing landing page with a logo and hero. **Not used** — conflicts with the "no logo, no landing page, no hero" rules. |

Design rules derived: system font stack, 14px base, 6px radii, 1px muted borders,
underline tab navigation, counters as pills, a neutral canvas with inset/subtle
surfaces, green primary action, blue accent links, compact 48–64px header.
Implemented independently as KEX design tokens (`public/css/tokens.css`); no GitHub
CSS, icons, fonts or assets are copied.

## 3. Technology decisions

| Layer | Choice | Why |
|---|---|---|
| Frontend | Vanilla HTML + CSS + ES modules, no build step | User requirement; zero tooling to self-host. |
| Rendering | Small `h()` DOM helper (no `innerHTML` with user data) | XSS-safe by construction. |
| Routing | History-API router, server falls back to `index.html` | GitHub-style URLs (`/owner/repo`). |
| Backend | Node.js `node:http`, no web framework | Few dependencies, full control of security behaviour. |
| Database | PostgreSQL. Dev/test: **PGlite** (real Postgres compiled to WASM, embedded). Production: `pg` driver via `DATABASE_URL`. | Same SQL and migrations everywhere; zero-install dev. |
| Passwords | `scrypt` from `node:crypto` | Memory-hard, built in. |
| Git | System `git` binary via `execFile` (never a shell), bare repos on disk, `git http-backend` for smart HTTP | Real Git storage; no reimplementation of the protocol. |
| Object storage | `Storage` interface: local-disk driver now, S3-compatible driver later | Avatars, attachments, release assets. |
| Background jobs | Postgres `jobs` table + `FOR UPDATE SKIP LOCKED` worker | No extra infrastructure (Redis) to self-host. |
| Tests | `node:test` + in-memory PGlite | No test framework dependency. |

Runtime dependencies: `pg`, `@electric-sql/pglite`. Nothing else.

## 4. Project structure

```
kex2/
├── docs/                    ARCHITECTURE.md, decisions
├── public/                  everything the browser loads (static)
│   ├── index.html           SPA shell
│   ├── css/                 tokens.css, base.css, layout.css, components.css, pages/*.css
│   └── js/
│       ├── app.js           bootstrap
│       ├── core/            dom, router, api client, session store, theme, format
│       ├── components/      GlobalHeader, UserMenu, SearchDialog, Dropdown, Modal, Toast,
│       │                    UnderlineNav, EmptyState, Skeleton, Pagination, Avatar,
│       │                    ContributionGraph, SettingsLayout, icons …
│       └── pages/           auth, dashboard, profile, settings/*, notifications, search …
├── server/
│   ├── index.js             entry point (http server, wiring)
│   ├── config.js            env configuration
│   ├── http/                router, request/response helpers, cookies, static files, security
│   ├── auth/                passwords, sessions, permissions
│   ├── db/                  adapter (pg | PGlite), migration runner, migrations/*.sql
│   ├── routes/              one module per API area (auth, users, notifications, search …)
│   ├── services/            domain logic (later: git/, repos/, issues/, pulls/ …)
│   ├── workers/             job queue + handlers (later phases)
│   └── lib/                 validation, errors, ids
├── test/                    integration tests (API + permissions)
└── data/                    runtime data (pgdata, repos, objects) — git-ignored
```

## 5. System architecture

```mermaid
flowchart LR
  B[Browser<br/>HTML/CSS/JS SPA] -- HTTPS JSON /api --> APP
  G[git client] -- HTTPS smart HTTP / SSH --> APP
  subgraph APP[KEX application server - Node.js]
    R[HTTP router + security middleware<br/>headers, CSRF, rate limit, sessions]
    API[API route modules]
    SVC[Domain services<br/>repos, issues, pulls, orgs, notifications]
    PERM[Permission resolver]
    GITS[Git service<br/>execFile git, no shell]
    R --> API --> SVC --> PERM
    SVC --> GITS
  end
  SVC --> PG[(PostgreSQL)]
  GITS --> GS[(Git storage<br/>bare repos on disk / volume)]
  SVC --> OS[(Object storage<br/>local disk or S3)]
  SVC -- enqueue --> Q[(jobs table)]
  W[Background workers<br/>webhooks, indexing, stats, notifications] -- SKIP LOCKED --> Q
  W --> PG & GS & OS
  W -- signed POST --> WH[External webhook receivers]
```

Git storage is addressed by repository **id**, not name (`repos/ab/cd/<id>.git`), so
renames and transfers never move directories and user input never forms a path.

### Pull requests (removed)

Pull requests, code review, compare and merge were removed. Old pull request rows stay in the
database (`issues.is_pull = true`, `pull_requests`, `reviews`, `review_comments`) but no API or page
exposes them, and issue queries filter them out. Branch protection now covers force pushes and branch
deletion only; its old pull request columns are written as off. CI runs on `push` and manual dispatch.

### Live updates

`server/lib/live.js` is an in-memory event bus. Pushes (start, rejection, completion), issue and pull
request activity, releases and CI run state changes are published there, and
`GET /api/repos/:owner/:repo/events` streams them to open tabs as Server-Sent Events. An in-process bus is
enough because KEX runs as one process (Git storage is on local disk; the job worker runs in-process).
Running several app instances would need a shared channel, such as PostgreSQL `LISTEN/NOTIFY`.
Events carry identifiers only, so clients refetch through the normal, permission-checked API. Streams
re-check access every 60 s, are capped at 20 per client address, send a heartbeat every 25 s, and are
closed on shutdown. nginx must not buffer them; the endpoint sends `X-Accel-Buffering: no`.

## 6. Database relationships (core)

```mermaid
erDiagram
  namespaces ||--o| users : "kind=user"
  namespaces ||--o| organizations : "kind=org"
  namespaces ||--o{ repositories : owns
  users ||--o{ sessions : has
  users ||--o{ user_emails : has
  users ||--o{ ssh_keys : has
  users ||--o{ api_tokens : has
  users ||--o{ follows : follower
  users ||--o{ stars : gives
  repositories ||--o{ stars : receives
  repositories ||--o{ repository_collaborators : grants
  users ||--o{ repository_collaborators : member
  repositories ||--o{ branches : caches
  repositories ||--o{ branch_protections : has
  repositories ||--o{ commits : indexes
  repositories ||--o| repositories : "fork_parent"
  repositories ||--o{ issues : has
  issues ||--o| pull_requests : "is_pull"
  issues ||--o{ comments : has
  issues ||--o{ issue_events : history
  issues }o--o{ labels : issue_labels
  issues }o--o{ users : issue_assignees
  milestones ||--o{ issues : groups
  pull_requests ||--o{ reviews : has
  reviews ||--o{ review_comments : has
  organizations ||--o{ org_members : has
  organizations ||--o{ teams : has
  teams ||--o{ team_members : has
  teams ||--o{ team_repositories : grants
  repositories ||--o{ releases : has
  releases ||--o{ release_assets : has
  repositories ||--o{ webhooks : has
  webhooks ||--o{ webhook_deliveries : logs
  users ||--o{ notifications : receives
  users ||--o{ events : acts
  users ||--o{ audit_log : acts
```

Issues and pull requests share one per-repository number sequence
(`repositories.next_issue_number`, allocated inside the creating transaction).

## 7. Roadmap

| Phase | Scope | Exit criteria |
|---|---|---|
| **1 Foundation** | Design tokens, global layout, header, router, API client, reusable components, server skeleton, security middleware, full schema + migrations, **session auth** (pulled forward: the header needs a real signed-in user) | Server boots, migrations apply, auth tests pass, screens render in light/dark at phone and desktop widths |
| 2 Core UI | Dashboard, profile, settings screens bound to real endpoints | Each visible control works or is absent |
| 3 Users | Profile editing, password change, sessions, security log, appearance | Integration tests |
| 4 Repository engine | Create repo + `git init --bare`, smart-HTTP clone/push with auth, tree/blob/commit/branch/tag browsing, README Markdown (sanitised), upload/edit files via commits, zip download | Clone/push round-trip test; private repo denial tests |
| 5 Collaboration | Issues, comments, labels, milestones, assignees, PRs (compare, diff, reviews, inline comments, merge with protection rules), stars, forks, collaborators | Permission matrix tests |
| 6 Platform | Notifications fan-out, explore, code/repo/user search, organizations & teams, releases, wiki (git-backed), projects | |
| 7 Advanced | Actions-style CI (isolated runners), packages, webhooks (HMAC-signed), insights, REST API + tokens | |
| 8 Production | E2E tests, load tests, security review, Dockerfile, deployment docs, logging/metrics | |

## 8. Technical risks and mitigations

| Risk | Mitigation |
|---|---|
| **Command injection via git** | Only `execFile('git', [...args])`, never a shell. Ref names validated (`git check-ref-format` rules) and passed after `--`. Paths are repository-relative and validated. |
| **Path traversal** | Repos stored by numeric id; static file server resolves and checks the path stays inside `public/`; uploaded file paths normalised and rejected if they contain `..`, NUL, or absolute segments. |
| **Private repository exposure** | Single `repoVisibilitySql()` / `getRepoPermission()` used by *every* query that lists or loads repos; returns 404 (not 403) for invisible repos; dedicated permission tests per endpoint. |
| **Git hooks / config abuse** | Bare repos created by KEX with `core.hooksPath` pointed at a KEX-owned directory; users cannot write repo config; `protocol.allow` restricted; `uploadpack.allowFilter` controlled. |
| **Large pushes / resource exhaustion** | Body size limits, per-request timeouts on git processes, repository size quotas, rate limits. |
| **CI/CD isolation (Phase 7)** | Never run workflows in the app process or host; separate runner service with containers/VMs. Deferred until isolation exists. |
| **Webhook SSRF** | Resolve target, reject private/loopback ranges (configurable), signed payloads (HMAC-SHA256), timeouts, delivery log. |
| **Markdown XSS** | marked output is parsed inertly and rebuilt from an element/attribute allow-list into DOM nodes; strict CSP (`script-src 'self'`); raw files served sandboxed. |
| **Session theft / CSRF** | HttpOnly + SameSite cookies, Secure in production, token stored hashed, CSRF double-submit header + Origin check on every state-changing request. |
| **Brute force** | Per-IP rate limits on login/register, uniform login errors, constant-work password check for unknown users. |
| **PGlite in production** | PGlite is dev/test only and single-process. Production sets `DATABASE_URL` to a real PostgreSQL server. |

## 9. Decisions log

1. **No framework, no build step** — user asked for HTML/CSS/JS; keeps self-hosting trivial.
2. **Unified namespace table** — users and organizations share one name space (`/name`), enforced by one unique index.
3. **Hashed session tokens** — DB leak does not yield usable cookies.
4. **Only working controls are shown** — features from later phases are absent from the UI until they are implemented, rather than shown as dead buttons.
5. **Web commits use git plumbing** — `read-tree`/`update-index` into a temporary index,
   `write-tree`, `commit-tree`, then `update-ref <new> <expected-old>`. No working tree,
   and the compare-and-swap means a concurrent push makes the edit fail (409) instead of
   being overwritten.
6. **Push side effects run as jobs** — after `git-receive-pack` succeeds a `repo.refresh`
   job (Postgres queue) updates the branch cache, languages, size and push events.
7. **Markdown is rendered in the browser** with `marked`, then rebuilt from an allow-list
   of elements and attributes into DOM nodes; raw HTML never reaches `innerHTML`.
   Raw file downloads are served with `Content-Security-Policy: sandbox` and `nosniff`.
8. **SSH transport is deferred** — HTTPS covers clone/push today; SSH needs its own
   server process and key management (keys table already exists).
9. **Pull requests live in the base repository** — `refs/pull/<n>/head` points at the head
   commit (fetched from the fork for cross-repository PRs), so diffs, reviews and merges
   only touch one repository. Pushes to a head branch update open PRs via the refresh job.
10. **Merges without a working tree** — `git merge-tree --write-tree` (git ≥ 2.38) gives the
    merged tree or the conflicting paths; `commit-tree` + compare-and-swap `update-ref`
    create the merge or squash commit. Mergeability is computed on demand.
11. **Branch protection on push via a pre-receive hook** — KEX passes the matching rules to
    `git http-backend` in `KEX_PROTECTION`; the hook (`server/git/hooks/pre-receive.js`)
    rejects direct pushes, force pushes and deletions without database access. Web commits,
    branch deletion and merges check the same rules in the API. Rules apply to admins too.
12. **Forks are full bare clones** (hard-linked objects on the same disk), so deleting a
    parent never breaks a fork.
13. **Notifications fan out in a background job** — watchers, participants, assignees,
    requested reviewers and @mentions; every recipient's read access is re-checked.
14. **Organizations share the namespace table with users** — `/name` resolves through
    `/api/namespaces/:name`. Org owners are admins on every org repository; members get the
    org's base permission; teams and collaborators add more. All of this lives in
    `getRepoPermission` / `repoVisibleSql`, so every endpoint inherits it.
15. **Release assets go to object storage** (`server/storage/objects.js`, local-disk driver,
    keys generated server-side) and are streamed with a size limit; downloads are always
    attachments with `nosniff` and a sandbox CSP.
16. **Wikis are separate bare repositories** (`<id>.wiki.git`) edited through the same
    temp-index commit path as web edits, and served over smart HTTP at `<repo>.wiki.git`.
17. **Web deletes/renames use `update-index --index-info`** with mode 0 entries; the earlier
    `--force-remove` needs a work tree and failed in bare repositories (caught by tests).
18. **Personal access tokens** (`kex_…`, SHA-256 at rest) authenticate the API and git. Scopes
    are checked per API area; without `repo` a token sees only public repositories
    (`ctx.repoViewer`). Account-security endpoints accept browser sessions only. Token
    requests skip CSRF because no cookies are involved.
19. **Webhook SSRF defence**: target URLs are validated, and the socket's DNS lookup refuses
    private, loopback, link-local and multicast addresses, so the checked address is the one
    connected to (no DNS-rebinding gap). Payloads are signed with HMAC-SHA256.
20. **CI runs outside the server.** The server parses `.kex/workflows/*.yml`, schedules runs
    and jobs (with `needs` ordering) in Postgres; runners claim jobs with
    `FOR UPDATE SKIP LOCKED`, fetch the commit with a per-job read-only token, run steps in
    Docker (or on the host only with an explicit unsafe flag) and stream logs back.
21. **Push handling is unified** (`refreshAndReact`): git pushes, web commits and merges all
    update branch caches, pull requests, push webhooks and CI triggers the same way.
22. **Immutable git data is cached by commit SHA** (`server/lib/cache.js`) — per-folder last
    commits, commit counts and insights — so no invalidation is ever needed.
23. **Observability without dependencies**: JSON logs with request ids (also returned in
    `X-Request-Id` and in 500 responses), Prometheus metrics labelled by route *pattern*
    (bounded cardinality), and `/api/health` with database/git/migration status.
24. **Git performance**: branch/tag lists are cached per repository and invalidated by every
    write path; whole tree/file/history payloads are cached by commit SHA; concurrent
    requests for the same cold payload share one computation; git processes are capped.
    Load test before → after on the repository, tree, file and history pages:
    10 / 2 / 4 / 6 req/s → ~900 / ~1,100 / ~1,100 / ~1,100 req/s.
25. **Production guard rails**: start-up refuses unsafe production settings; hourly
    maintenance prunes expired sessions, old jobs, deliveries, tokens and audit entries.
26. **Avatars** are typed by their bytes (PNG/JPEG/GIF/WebP; never SVG uploads), stored in
    object storage, and served from one URL per account with ETag revalidation; accounts
    without a picture get a server-generated pattern.
