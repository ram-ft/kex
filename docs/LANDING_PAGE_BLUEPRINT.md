# KEX landing page — blueprint

A plan for a public website that introduces KEX: what it is, why someone would run it,
and how to get it running in a few minutes. This document covers goals, page
structure, copy drafts, visual rules, components, technical requirements and a build
checklist.

> **Scope note.** The KEX *application* deliberately has no marketing landing page:
> signed-out visitors go straight to sign-in, Explore or Search. This blueprint is for a
> **separate project website** (for example `kex.dev` or the repository's GitHub Pages),
> not a page inside a KEX installation.

---

## 1. Goals

| Goal | How the page serves it | Measured by |
|---|---|---|
| Explain KEX in one glance | One-sentence promise + real product screenshot above the fold | Scroll depth past hero |
| Win self-hosters | Copy-paste Docker Compose quick start, honest requirements | Clicks on "Copy" in quick start |
| Build trust | Real security controls, real test/load numbers, open source licence, known limitations listed openly | Clicks to SECURITY.md / docs |
| Send people onward | Two clear paths: **Self-host it** and **Read the docs** (plus source code) | Click-through on primary CTAs |

**Non-goals:** sign-up forms, pricing, newsletters, live chat, tracking pixels.

## 2. Audience

1. **Self-hosting developers and small teams** who want their code on their own server.
2. **Platform / DevOps engineers** evaluating it for an organisation (care about
   security, backups, monitoring, upgrades).
3. **Contributors** curious about the code (plain HTML/CSS/JS front end, small Node server).

## 3. Message

- **One-line promise:** *Your code, your server. A complete, self-hosted code platform
  that runs as one Node.js process and PostgreSQL.*
- **Supporting line:** *Git hosting, pull requests, issues, CI, packages and wikis —
  open source, security-first, and light enough to run on a small VPS.*
- **Tone:** calm, precise, technical. Short sentences. No superlatives we can't prove,
  no comparisons naming other products.

### Claims we can make (all true today)

- Real Git repositories on disk, clone and push over HTTPS (tokens supported).
- Issues, pull requests with reviews and inline comments, three merge methods, forks,
  branch protection enforced on web edits, merges and `git push`.
- Organisations and teams, releases with assets, wikis (as Git repositories), project
  boards, insights.
- Personal access tokens with scopes, a REST API, signed webhooks.
- Built-in CI: workflow files in `.kex/workflows/`, runs on separate runner machines
  (Docker or host), per-job read-only tokens.
- Package registry for release artifacts.
- Production features: structured JSON logs with request ids, Prometheus `/metrics`,
  `/api/health`, scheduled maintenance, refusal to start with unsafe production settings.
- Plain HTML/CSS/JS front end with no build step; light and dark themes.
- 62 automated tests including a route-by-route permission matrix.
- Measured locally: ~900–1,100 req/s with p95 under 25 ms on repository, tree, file
  and history pages (8 CPUs, 16 clients). *Always shown with this context.*
- Licence: **AGPL-3.0-or-later**.

### Claims we must NOT make (not built yet)

- SSH clone/push — **HTTPS only for now**.
- Two-factor authentication or passkeys.
- A CI secrets store.
- Horizontal scaling across several processes.

These go in a visible "What's not there yet" block (§5.9) — honesty is a selling point
for self-hosters.

## 4. Page structure (top to bottom)

```
┌───────────────────────────────────────────────────────────┐
│ Header: KEX · Features · Self-host · Docs · Source   [CTA] │
├───────────────────────────────────────────────────────────┤
│ 1  Hero: promise, two CTAs, product screenshot            │
│ 2  Proof strip: open source · 1 process · tests · licence │
│ 3  Feature tour (4 alternating rows with real screens)    │
│ 4  Everything included (compact grid of 12 features)      │
│ 5  CI in action (animated, real log replay)               │
│ 6  Self-host in 3 steps (copyable Docker Compose)         │
│ 7  Security by default (controls table)                   │
│ 8  Operations (logs, metrics, health, backups)            │
│ 9  What's not there yet (honest roadmap)                  │
│ 10 FAQ                                                    │
│ 11 Final CTA                                              │
├───────────────────────────────────────────────────────────┤
│ Footer: docs · security · licence · source · status       │
└───────────────────────────────────────────────────────────┘
```

## 5. Section details

### 5.1 Header

- Left: text wordmark **KEX** (same Geist semibold as the app; no logo mark).
- Centre/right links: **Features**, **Self-host**, **Docs**, **Security**, **Source**.
- Right: primary button **Self-host KEX** (scrolls to §5.6) and an icon button for the
  theme (system / light / dark).
- Sticky, translucent with backdrop blur — same treatment as the app header, no bottom line.
- Mobile: links collapse into a single "Menu" sheet; the primary button stays visible.

### 5.2 Hero

- Eyebrow: `Open source · Self-hosted · AGPL-3.0`
- H1: **Your code, your server.**
- Sub: *A complete code platform — Git hosting, reviews, CI and packages — that runs as
  one Node.js process with PostgreSQL.*
- CTAs: **Self-host in 5 minutes** (primary, scrolls to §5.6) · **Read the docs** (secondary).
- Small line under CTAs: `Node.js 22.5+ · Git 2.38+ · PostgreSQL 15+`
- Visual: a real screenshot of a repository page in the app (light) that swaps to the
  dark screenshot in dark mode, inside a "shell" card (tinted frame, white surface).
  Height capped so the next section peeks above the fold — **no full-screen hero**.

### 5.3 Proof strip

Four quiet stat items in one row (two by two on phones):

| Value | Label |
|---|---|
| 1 process | Node.js + PostgreSQL + a data folder |
| 62 tests | including a permission matrix over every route |
| ~1,000 req/s | repository pages, measured locally* |
| AGPL-3.0 | free and open source |

\* links to the load-test notes in `docs/DEPLOYMENT.md`.

### 5.4 Feature tour (alternating rows)

Each row: short heading, 2–3 sentence copy, 3 bullet facts, real screenshot or short
looping capture (≤ 8 s, muted, no autoplay when `prefers-reduced-motion`).

1. **Real Git, on your disk** — bare repositories stored by id, HTTPS clone/push with
   tokens, branch protection enforced even on `git push`. *Screen: code page + clone menu.*
2. **Reviews that keep up** — pull requests with diffs, inline review threads, approvals,
   three merge methods, required status checks. *Screen: PR conversation + files.*
3. **CI built in** — workflows in `.kex/workflows/*.yml`, separate runners, live logs,
   time-per-step chart. *Screen: the CI "code run" view.*
4. **A home for the whole team** — organisations, teams, wikis, project boards, releases,
   packages, a rearrangeable dashboard. *Screen: dashboard widget grid.*

### 5.5 Everything included (grid)

12 compact cards (icon, title, one line), 4 × 3 on desktop, 2 columns on phones:
Repositories · Pull requests · Code review · Branch protection · CI/CD · Packages ·
Releases · Wikis · Project boards · Organisations & teams · REST API & tokens · Webhooks.

### 5.6 Self-host in 3 steps

Three numbered steps, each with a copy button (show "Copied" feedback):

```sh
# 1. Configure
cp deploy/.env.example .env      # set POSTGRES_PASSWORD and KEX_PUBLIC_ORIGIN

# 2. Start
docker compose up -d --build

# 3. Put HTTPS in front
#    see deploy/nginx.conf — KEX listens on 127.0.0.1:3000
```

- Side note: "Prefer systemd? Bare-metal guide →" (`docs/DEPLOYMENT.md`).
- Side note: "Want CI? Add a runner on a separate machine →" (`docs/CI.md`).
- Mention: migrations run automatically; KEX refuses to start with unsafe production
  settings (no database URL, non-HTTPS origin, short secrets).

### 5.7 Security by default

Two-column table (control → what it means), taken from `SECURITY.md`:
password hashing (scrypt), hashed session tokens, CSRF protection, scoped API tokens,
one permission resolver for every repository query (private = 404), argument-safe Git
execution, strict CSP with no inline scripts, signed webhooks with SSRF protection, CI
jobs on separate runners with short-lived tokens, rate limits, audit log.
CTA link: **Read the security policy**.

### 5.8 Operations

Four small cards: **Health check** (`/api/health`) · **Metrics** (Prometheus `/metrics`) ·
**Logs** (JSON lines with request ids) · **Backups & upgrades** (pg_dump + data folder,
migrations in order). Link to `docs/DEPLOYMENT.md`.

### 5.9 What's not there yet

A plain list in a muted box: SSH transport · Two-factor authentication / passkeys ·
CI secrets store · Multi-process scaling. Line: *"Follow progress in the repository."*

### 5.10 FAQ (accordion, all collapsed)

1. **What do I need to run it?** Node.js 22.5+, Git 2.38+, PostgreSQL 15+ and a folder for
   repositories. Docker Compose bundles the database for you.
2. **Can I clone over SSH?** Not yet — use HTTPS with a personal access token.
3. **Does it phone home or track users?** No. There is no telemetry.
4. **How do I back it up?** Dump PostgreSQL and archive the data folder at the same time.
5. **Can it run CI?** Yes — connect one or more runners on separate machines; Docker mode
   recommended.
6. **What licence is it under?** AGPL-3.0-or-later.

### 5.11 Final CTA

Centered, short: **Run your own code platform today.** Buttons: **Self-host KEX** ·
**View source**.

### 5.12 Footer

Docs · API · CI · Deployment · Security · Licence · Source · Status. Small print:
"© KEX contributors". No social widgets.

## 6. Visual design (match the app)

- **Type:** Geist (sans) and Geist Mono, self-hosted (`public/fonts`, OFL licence).
  H1 44–56 px, −0.03 em tracking; body 15–16 px, line-height 1.6.
- **Colour:** zinc neutrals with one violet accent (`--accent`: `#7c3aed` light,
  `#a78bfa` dark). Reuse `public/css/tokens.css` directly.
- **Surfaces:** "shell" cards — tinted frame (`--shell`) holding a white surface
  (`--surface`), radius 22 px / 18 px. No heavy borders, no drop-shadow stacks.
- **Layout:** max content width 1200 px, 24 px gutters (16 px on phones), generous
  vertical rhythm (96 px between sections desktop, 64 px mobile).
- **Imagery:** only real screenshots of KEX (light and dark pairs). No stock photos,
  no illustrations of people, no third-party logos.
- **Motion:** subtle and purposeful (fade/rise on scroll, CI replay). Everything respects
  `prefers-reduced-motion`.
- **Themes:** light, dark and system, same switch as the app.

## 7. Components to reuse from the app

| Landing need | Existing piece |
|---|---|
| Colours, radii, fonts | `public/css/tokens.css`, `public/fonts/` |
| Buttons | `.btn`, `.btn-primary` from `public/css/components.css` |
| "Copy" buttons with feedback | `particleButton` (`public/js/components/particleButton.js`) |
| CI demo (§5.4 / §5) | `codeRun` (`public/js/components/codeRun.js`) fed a recorded job log |
| Dashboard teaser | `widgetGrid` (`public/js/components/widgetGrid.js`) with sample widgets |
| Tabs (e.g. Docker / systemd) | `underlineNav(…, { variant: 'underline' })` from `ui.js` |
| Safe DOM building | `h()` from `public/js/core/dom.js` (no `innerHTML`) |

Any demo that shows sample data must be labelled as a demo; nothing pretends to be live.

## 8. Technical requirements

- **Stack:** static HTML, CSS and ES modules — no framework, no build step (same as KEX).
- **Hosting:** any static host (GitHub Pages, a CDN bucket, or nginx).
- **Performance budget:** ≤ 150 KB of HTML+CSS+JS (gzip) before images; LCP < 2.0 s on
  a mid-range phone; CLS < 0.05; screenshots as AVIF/WebP with explicit width/height
  and `loading="lazy"` below the fold.
- **Accessibility:** WCAG 2.2 AA; semantic landmarks (`header`, `main`, `footer`), one
  H1, visible focus rings, skip link, alt text on every screenshot, copy buttons
  announce "Copied" through a live region, FAQ built with `<details>/<summary>`.
- **Security:** strict CSP (`script-src 'self'`, no inline scripts or styles), no
  third-party scripts, no cookies.
- **Privacy:** no analytics by default. If ever added: self-hosted, cookieless,
  aggregate-only, and disclosed in the footer.
- **SEO / sharing:** `<title>KEX — self-hosted code platform</title>`, meta description
  (≤ 155 chars), canonical URL, Open Graph/Twitter card with a 1200×630 screenshot,
  `sitemap.xml`, `robots.txt`.
- **Responsive breakpoints:** 1100 px (desktop), 768 px (tablet), 375 px (phone) — no
  horizontal scrolling at any width.

## 9. Content & assets checklist

- [ ] Final copy for every section (§5) reviewed against the "must not claim" list (§3).
- [ ] Screenshots, light + dark: repository page, pull request, CI run, dashboard,
      settings → tokens. Seed a clean demo dataset first (no personal data).
- [ ] Social card image 1200×630.
- [ ] Short looping captures (optional): CI run, dashboard rearranging.
- [ ] Links verified: docs, security policy, licence, source.
- [ ] Fix the README Git version to **2.38+** (merges need `git merge-tree --write-tree`;
      `docs/DEPLOYMENT.md` already says 2.38).

## 10. Build plan

| Step | Work | Done when |
|---|---|---|
| 1 | Skeleton page with header, sections, footer using `tokens.css` | Renders in light/dark, no layout shift |
| 2 | Hero + proof strip with real screenshots | Above-the-fold content within budget |
| 3 | Feature tour and grid | All claims checked against §3 |
| 4 | Quick start with copy buttons, tabs for Docker / systemd | Copy works with keyboard and screen reader |
| 5 | CI demo using `codeRun` with a recorded log | Labelled as a demo, reduced-motion safe |
| 6 | Security, operations, roadmap, FAQ | Links resolve to the right docs |
| 7 | SEO, social card, sitemap, robots | Validates in a card preview tool |
| 8 | QA: Lighthouse ≥ 95 in all categories, axe clean, 375 px check | Ready to publish |

## 11. Success after launch

- Visitors reaching §5.6 (quick start) and copying a command.
- Clicks to docs and the source repository.
- Issues opened that reference the landing page (questions it failed to answer → FAQ).
