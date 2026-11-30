# KEX REST API

All endpoints are under `/api` and speak JSON (`Content-Type: application/json`), except
file uploads and downloads, which use raw bodies.

## Authentication

| Method | Use |
|---|---|
| Browser session | Cookie set by `/api/auth/login`. State-changing requests also need the `X-CSRF-Token` header (value of the `kex_csrf` cookie). |
| Personal access token | `Authorization: Bearer kex_…` (or `token kex_…`). No CSRF header needed. Create tokens in **Settings → Developer settings**. |
| Git over HTTPS | Username + password, or any username + a token with the `repo` scope as the password. |

Token scopes:

| Scope | Grants |
|---|---|
| *(none)* | Read public data only. |
| `repo` | Private repositories you can access; write operations on repositories (issues, contents, releases, wiki, projects, webhooks, actions). |
| `delete_repo` | `DELETE /api/repos/:owner/:repo`. |
| `user` | `/api/user/*` profile and account data (not password, tokens or sessions). |
| `notifications` | `/api/notifications*`. |
| `org` | `/api/orgs/*` management. |
| `packages` | Publishing and deleting packages. |

Password changes, token management, sessions and sign-in always require a browser session.
Responses for things you cannot see are `404`, not `403`.

## Errors and limits

Errors are `{ "error": "message", "fields": { "field": "message" } }` with a 4xx/5xx status.
`422` means validation failed (see `fields`). Rate limits: 600 requests/minute per IP,
5,000 requests/hour per token, plus tighter limits on login, sign-up, search and uploads
(`429` when exceeded).

## Endpoints (summary)

```
GET    /api/session                                    current user (or null)
GET    /api/users/:username                            profile;  /repos /stars /followers /following /contributions
GET    /api/namespaces/:name                           { kind: "user" | "org" }
GET    /api/search?type=repositories|users|issues&q=   search (respects visibility)
GET    /api/explore/repos?sort=&language=&topic=&q=    public discovery;  /topics /languages /people

GET    /api/user/profile          PATCH /api/user/profile
GET    /api/user/repos            GET /api/user/orgs           GET /api/user/feed
GET    /api/user/tokens           POST /api/user/tokens        DELETE /api/user/tokens/:id   (session only)
GET    /api/notifications?filter=unread|all|done      PATCH /api/notifications/:id   POST /api/notifications/mark-all-read

POST   /api/repos                                      { name, owner?, description, visibility, auto_init }
GET    /api/repos/:owner/:repo                         PATCH (admin)   DELETE (admin, { confirm: "owner/repo" })
GET    /api/repos/:owner/:repo/contents?spec=<ref>/<path>       tree or file
POST   /api/repos/:owner/:repo/contents                { branch, path, content, encoding?, message?, parent_sha, old_path?, new_branch? }
DELETE /api/repos/:owner/:repo/contents                { branch, path, parent_sha }
POST   /api/repos/:owner/:repo/upload                  { branch, dir, files: [{ path, content(base64) }], parent_sha }
GET    /api/repos/:owner/:repo/raw?spec=               raw file (sandboxed)
GET    /api/repos/:owner/:repo/archive?ref=            zip
GET    /api/repos/:owner/:repo/refs                    branches and tags
POST   /api/repos/:owner/:repo/branches                { name, from }      DELETE ?name=
GET    /api/repos/:owner/:repo/commits?spec=&page=     GET /commits/:sha   GET /commits/:sha/status
PUT|DELETE /api/repos/:owner/:repo/star                PUT /subscription { level }
POST   /api/repos/:owner/:repo/forks

GET|POST   /api/repos/:owner/:repo/issues              GET|PATCH /issues/:number   POST /issues/:number/comments
GET|POST   /api/repos/:owner/:repo/labels              /milestones
GET|POST|PUT|DELETE /api/repos/:owner/:repo/branch-protections[/:id]

GET|POST   /api/repos/:owner/:repo/releases            PATCH|DELETE /releases/:id
POST   /api/repos/:owner/:repo/releases/:id/assets?name=<file>   raw body, ≤ 100 MB
GET    /api/repos/:owner/:repo/releases/:id/assets/:asset
GET    /api/repos/:owner/:repo/wiki                    GET|PUT|DELETE /wiki/pages/:slug   GET /wiki/pages/:slug/history
GET|POST   /api/repos/:owner/:repo/projects            /projects/:number  /columns  /cards

GET|POST   /api/repos/:owner/:repo/hooks               PATCH|DELETE /hooks/:id   GET /hooks/:id/deliveries
POST   /api/repos/:owner/:repo/hooks/:id/pings         POST /hooks/:id/deliveries/:d/redeliver
GET    /api/repos/:owner/:repo/actions/runs            GET /actions/runs/:n   /jobs/:job/log
POST   /api/repos/:owner/:repo/actions/runs/:n/cancel  /rerun
POST   /api/repos/:owner/:repo/actions/dispatch        { workflow: ".kex/workflows/x.yml", ref }
GET    /api/repos/:owner/:repo/insights?days=1|7|30

POST   /api/orgs                                       { login, display_name?, email? }
GET|PATCH|DELETE /api/orgs/:org     /repos  /members[/:username]  /teams[/:team[/members|/repos]]

GET    /api/packages/:owner                            GET /api/packages/:owner/:name
PUT    /api/packages/:owner/:name/:version/:filename   raw body, ≤ 500 MB  (?visibility=private&repo=name on first publish)
GET    /api/packages/:owner/:name/:version/:filename   DELETE /api/packages/:owner/:name/versions/:version
```

### Examples

```sh
TOKEN=kex_...
curl -H "Authorization: Bearer $TOKEN" https://kex.example.com/api/repos/acme/app/issues?state=open
curl -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
     -d '{"title":"Bug: crash on start"}' https://kex.example.com/api/repos/acme/app/issues
curl -X PUT -H "Authorization: Bearer $TOKEN" --data-binary @dist/tool-1.2.0.tgz \
     https://kex.example.com/api/packages/acme/tool/1.2.0/tool-1.2.0.tgz
```

## Webhooks

Each delivery is a `POST` with JSON body and headers `X-KEX-Event`, `X-KEX-Delivery` (UUID),
`X-KEX-Hook-ID` and, when a secret is set, `X-KEX-Signature-256: sha256=<hex HMAC-SHA256 of the raw body>`.
Events: `ping`, `push`, `issues`, `issue_comment`,
`release`, `workflow_run`. Failed deliveries are retried with exponential backoff (5 attempts).
Targets on private, loopback or link-local addresses are refused unless the server sets
`KEX_WEBHOOK_ALLOW_PRIVATE=1`.

Verify a signature (Node):

```js
const expected = 'sha256=' + crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
const ok = crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(req.headers['x-kex-signature-256']));
```
