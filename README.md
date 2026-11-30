# KEX

A self-hostable, open-source code hosting platform. Plain HTML, CSS and JavaScript
in the browser, a dependency-light Node.js server, PostgreSQL for data and real Git
repositories on disk.

> Status: **All eight roadmap phases are implemented.** Accounts, profiles (with avatar
> uploads), notifications, search; Git hosting over HTTPS; issues,
> merges, forks, branch protection; explore, organizations and teams, releases, wikis,
> project boards; tokens and REST API ([docs/API.md](docs/API.md)), webhooks, CI
> ([docs/CI.md](docs/CI.md)), packages, insights; and production readiness: structured
> logs, metrics, health checks, maintenance jobs, Docker/systemd/nginx deployment
> ([docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)), security policy ([SECURITY.md](SECURITY.md)).
> Not yet: SSH transport, two-factor authentication, CI secrets.

## Requirements

- Node.js 22.5 or newer
- Git 2.30 or newer on the PATH (KEX runs `git` and `git http-backend`)
- PostgreSQL 15+ for production. Development and tests use an embedded PGlite
  database, so nothing else needs installing.

## Run locally

```sh
npm install
npm start          # http://127.0.0.1:3000
```

Migrations run automatically at startup. Data lives in `./data` (git-ignored).

```sh
npm test           # 62 tests: API, git, permissions/security matrix, CI, frontend module checks
npm run loadtest   # self-contained load test (own temporary server and data)
npm run dev        # restart on server changes
npm run migrate    # apply migrations without starting the server
```

Local test account used during development: username `devuser`, password
`kex-dev-password-1` (only exists in your local `./data`).

## The kex command

`kex` links a folder to a KEX repository and pushes it, without opening the website.
Install it once from this folder with `npm link`, then in any project folder:

```sh
kex login http://localhost:3000                  # paste a token from Settings → Personal access tokens ("repo" scope)
kex connect http://localhost:3000/<owner>/<repo>.repo   # add --create to make the repository (private unless --public)
kex push                                         # commits every change and pushes; -m "message" for your own message
```

To get changes made elsewhere (another computer, or edits on the website), run `kex pull origin main`
(or just `kex pull`). If both sides changed the same lines, `kex pull` says which files conflict: fix them,
delete the `<<<<<<<` `=======` `>>>>>>>` markers, and `kex push` finishes the merge. A folder that was
started separately from the repository (for example, the repository was created on the website with a
README) is joined to it automatically on the first `kex pull`.
`kex push origin main` names the remote and branch explicitly.

Branches:

```sh
kex branch                 # list branches here and on the server (* marks the current one)
kex branch new demo        # create "demo" from the current branch and switch to it (--from main to pick another)
kex branch switch main     # switch; a branch that exists only on the server is downloaded first
kex branch delete demo     # delete from this folder only (--force if it has unmerged commits)
```

After `kex branch new demo`, `kex push` uploads `demo`, and `kex pull` follows it. Uncommitted changes
move with you to a new branch. A switch that would overwrite them stops and asks you to `kex push` first.

`kex status` shows where you're logged in, connected, and which branch you're on; `kex logout` removes the saved token.
`kex connect` refuses a folder that sits inside another Git repository, and `kex push` refuses files
that look like secrets (`.env`, `*.pem`, `id_rsa` …) unless they are in `.gitignore` or you pass `--allow-secrets`.
The token is stored in your user profile (`%APPDATA%\kex-repo\hosts.json` on Windows,
`~/.config/kex-repo/hosts.json` on Linux) and given to Git per push through environment variables, so it
never appears in `.git/config`, the remote URL or a command line. `KEX_TOKEN` overrides it for scripts.

## Free hosting (Render + Supabase)

To put KEX online for free, deployed from GitHub, follow [docs/HOSTING_RENDER.md](docs/HOSTING_RENDER.md). It uses
Supabase for the database and login, and backs repositories up to Supabase Storage
(`KEX_BACKUP=supabase`), because Render's free plan has no lasting disk.

## Sign-in with Supabase

KEX can use [Supabase Auth](https://supabase.com/docs/guides/auth) for website sign-in: email and
password, sign-up with email confirmation, "forgot password" emails, and OAuth providers such as Google or
GitHub. Repositories, permissions, personal access tokens, the `kex` CLI and Git access stay in KEX.

1. Create a project at supabase.com. In **Authentication → Sign In / Providers**, enable Email, plus any
   providers you want (Google, GitHub …). Each provider needs its own client ID and secret, entered in Supabase.
2. In **Authentication → URL Configuration**, set **Site URL** to your KEX address and add these
   **Redirect URLs** (use your own origin):
   `http://localhost:3000/api/auth/supabase/callback`, `http://localhost:3000/login/reset`,
   `http://localhost:3000/login?confirmed=1`.
3. Set the environment variables (from **Settings → API**). Use the **anon / publishable** key, never the
   `service_role` key:

   ```sh
   SUPABASE_URL=https://<project-ref>.supabase.co
   SUPABASE_ANON_KEY=<anon key>
   SUPABASE_PROVIDERS=google,github   # optional
   ```

How it works: the KEX server exchanges the credentials with Supabase and confirms the user by asking
Supabase directly (`GET /auth/v1/user`). The browser never holds Supabase tokens. OAuth uses PKCE, so a
sign-in code only works in the browser that started it. The first time someone signs in, they choose a
KEX username. If a KEX account already uses that email, they must enter its KEX password once to link it,
so registering someone else's email in Supabase can't take over their KEX account. After signing in,
create a personal access token (Settings → Personal access tokens) and use it with `kex login` as usual.

## Using Git with KEX

Repositories are real bare Git repositories under `data/repos/`. Clone and push over
HTTP(S) with your KEX username and password (or a personal access token as the password).
Clone addresses end in `.repo`; `.git` and no suffix are accepted too, so older remotes keep working:

```sh
git clone http://localhost:3000/<owner>/<repo>.repo
git push origin main
```

Public repositories can be cloned anonymously; pushing always needs write access
(owner, or a collaborator with write/maintain/admin). Archived repositories reject
pushes. Branch protection rules (Settings → Branches) are enforced on pushes by a
KEX-managed `pre-receive` hook, so `node` must be on the PATH of the server process.
Wikis are separate repositories: `git clone http://localhost:3000/<owner>/<repo>.wiki.repo`.
SSH access is not available yet.

## CI runner (development)

`.claude/launch.json` starts the dev server with `KEX_RUNNER_TOKEN=dev-runner-token-not-for-production`.
Process queued jobs on this machine with:

```sh
node runner/kex-runner.js --url http://localhost:3000 --token dev-runner-token-not-for-production --name dev --unsafe-host-execution
```

Use `--docker` instead of `--unsafe-host-execution` wherever Docker is available. See [docs/CI.md](docs/CI.md).

## Deployment

Docker Compose, systemd and nginx setups, backups, upgrades and monitoring are described in
[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md). In production KEX refuses to start with unsafe
settings (no PostgreSQL, non-HTTPS origin, short secrets).

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `PORT` / `HOST` | `3000` / `127.0.0.1` | Listen address |
| `DATABASE_URL` | *(unset → embedded PGlite)* | PostgreSQL connection string; **required in production** |
| `KEX_DATA_DIR` | `./data` | Embedded DB, Git repositories (`repos/`), wikis, uploaded objects (`objects/`) |
| `KEX_PUBLIC_ORIGIN` | *(request host)* | Public origin, e.g. `https://kex.example.com`, used for Origin checks |
| `KEX_SECURE_COOKIES` | `true` in production | Mark cookies `Secure` (serve over HTTPS) |
| `KEX_TRUST_PROXY` | `false` | Trust `X-Forwarded-For` behind a reverse proxy |
| `NODE_ENV` | `development` | `production` enables HSTS and secure cookies |
| `KEX_RUNNER_TOKEN` | *(unset → CI runners disabled)* | Shared secret runners use to register and claim jobs |
| `KEX_WEBHOOK_ALLOW_PRIVATE` | `false` | Allow webhooks to private/loopback addresses (trusted single-tenant installs only) |
| `KEX_METRICS_TOKEN` | *(unset → disabled)* | Bearer token for `GET /metrics` (Prometheus) |
| `KEX_LOG_FORMAT` / `KEX_LOG_LEVEL` | `pretty` (dev), `json` (prod) / `info` | Log output |
| `KEX_GIT_CONCURRENCY` | 2 × CPUs (min 4) | Maximum concurrent git processes |
| `SUPABASE_URL` / `SUPABASE_ANON_KEY` | *(unset → off)* | Sign-in with Supabase Auth: project URL and anon/publishable key |
| `SUPABASE_PROVIDERS` | *(none)* | OAuth providers enabled in Supabase to show as buttons, e.g. `google,github` |
| `KEX_PASSWORD_LOGIN` | `true` | KEX's own username/password sign-in; `false` makes Supabase the only way in |
| `KEX_BACKUP` | *(unset → off)* | `supabase`: back up repositories, wikis and uploads to Supabase Storage and restore them on start |
| `SUPABASE_SERVICE_KEY` | *(unset)* | Supabase **secret** key, server-side only, used for backups |
| `KEX_BACKUP_BUCKET` | `kex-backup` | Private Storage bucket for backups (created automatically) |
| `KEX_DATABASE_CA` | *(unset)* | PostgreSQL CA certificate (PEM text or file path) to verify TLS, e.g. Supabase's |
| `KEX_DATABASE_POOL` | `10` | Maximum PostgreSQL connections |

## Layout

```
cli/      the kex command (login, connect, push)
public/   browser app (index.html, css/, js/core, js/components, js/pages)
server/   http/, auth/, db/ (+ migrations), routes/, lib/
test/     integration tests (node:test)
docs/     architecture and decisions
```

## Security model (summary)

- scrypt password hashing; session tokens stored as SHA-256 hashes; HttpOnly SameSite cookies
- CSRF double-submit token + Origin / Fetch-Metadata checks on every state-changing request
- Strict CSP (`script-src 'self'`), no inline scripts; UI builds DOM nodes, never HTML strings
- Per-IP rate limits on login, registration, password change and search
- One shared SQL visibility rule (`repoVisibleSql`) for every repository query; private
  repositories return 404 to anyone without access
- Security log of account events, visible to the account owner

## Interface

The interface uses zinc neutrals with one violet accent, the Geist typeface, and "shell"
cards (a tinted frame holding a white surface), in light and dark themes. The dashboard
is a grid of live cards that you can drag by the handle (or by pressing and holding) and
resize from the corner. Keyboard users pick a card up with Space and move it with the
arrow keys. Each browser remembers its own layout.

Repository pages update live. While a push arrives (from `kex push`, `git push` or the web editor) a
small status card says so and a thin bar runs along the top; when it lands, the file list re-renders and new
or changed rows glow briefly. Issue lists, Actions runs and tab counters update the same
way. Errors stay on screen until dismissed: a push rejected by branch protection shows the server's reason,
and a failed CI run links to its log. A page with an unsent comment is never re-rendered under you; it shows
"New activity · Show" instead. This uses one Server-Sent Events stream per open repository
(`GET /api/repos/:owner/:repo/events`), which carries only numbers and refs and re-checks access every minute.

CI runs are shown as a script being executed: a marker follows the running step, then
the page shows the output, a chart of time per step and a one-line summary. New access
tokens are hidden until clicked, so they don't leak on a shared screen.

## License

AGPL-3.0-or-later

### Third-party credits

- **Geist** and **Geist Mono** fonts (`public/fonts/`), © Vercel, SIL Open Font License 1.1
  (`public/fonts/OFL-Geist.txt`).
- The widget grid, code-run, spoiler, tear-button and file-upload interactions are
  vanilla-JS adaptations of [kokonutui](https://github.com/kokonut-labs/kokonutui)
  components (MIT License, © kokonut-labs).
