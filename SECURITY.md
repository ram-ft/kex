# Security

## Reporting a vulnerability

Please report security issues privately to the maintainers of your KEX installation (or the
project maintainers) rather than in public issues. Include steps to reproduce and the
affected version. We aim to acknowledge reports within 3 working days.

## How KEX protects users

| Area | Control |
|---|---|
| Passwords | scrypt (N=2^15, r=8, p=1), per-user salt; constant-work login for unknown users; per-IP login rate limit. |
| Sessions | 256-bit random tokens stored as SHA-256; `HttpOnly`, `SameSite=Lax`, `Secure` in production; password change revokes other sessions; revocable from Settings. |
| CSRF | Double-submit token (`SameSite=Strict` cookie + header) plus `Origin`/`Sec-Fetch-Site` checks on every state-changing request. |
| API tokens | `kex_…` tokens stored hashed, scoped per API area, optional expiry; cannot manage tokens, passwords or sessions. |
| Authorization | One permission resolver (`getRepoPermission`) and one SQL visibility rule (`repoVisibleSql`) used by every repository query; private resources answer `404`. A test enumerates every repository route as anonymous and outside users. |
| Git | `execFile` with argument arrays (never a shell); revisions after `--end-of-options`, paths after `--`; ref names and paths validated; repositories stored by numeric id; KEX-owned hooks directory; `receive.fsckObjects`; process concurrency cap. |
| Branch protection | Enforced on web commits, merges, branch deletion and `git push` (pre-receive hook). |
| Web content | No HTML strings in the DOM (tested); Markdown rebuilt from an allow-list; strict CSP (`script-src 'self'`, `frame-ancestors 'none'`); raw files, assets and avatars served with `nosniff` and a sandbox CSP; uploads typed by their bytes (no SVG avatars). |
| Webhooks | HMAC-SHA256 signatures; private/loopback/link-local targets refused at DNS-resolution time (no rebinding window); timeouts and response caps. |
| CI | Runs on separate runner processes; per-job read-only tokens, redacted from logs, revoked on completion; host execution requires an explicit unsafe flag. |
| Limits | Request body limits, per-IP and per-token rate limits, upload size limits, git process cap. |
| Audit | Security log of sign-ins, failures, password/token/session changes, repository and organization administration. |

## Known limitations

- No two-factor authentication or passkeys yet.
- No secrets store for CI; runners must not be given credentials through workflow files.
- Rate limits are per process (in memory).
- SSH transport is not implemented.
- Webhook secrets are stored in plaintext in the database (they are needed to sign
  payloads); protect database backups accordingly.
