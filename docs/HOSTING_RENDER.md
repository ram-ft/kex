# Hosting KEX for free: Render + Supabase

This puts KEX on the internet without a credit card and without keeping your own computer on.

| Part | Where | Free plan |
|---|---|---|
| KEX server (website, API, Git) | Render, deployed from GitHub | Yes. Sleeps after ~15 minutes without visitors; the next visit takes about a minute to wake it |
| Database (accounts, issues, tokens) | Supabase PostgreSQL | Yes |
| Login | Supabase Auth | Yes |
| Repositories, wikis, uploads | Supabase Storage (backup), restored on every start | Yes, 1 GB |

Render's free servers have **no lasting disk**: each restart starts empty. KEX therefore keeps a copy
of every repository, wiki and uploaded file in a private Supabase Storage bucket (`kex-backup`) and
rebuilds them before it starts serving. A copy is made after every push, web edit and wiki change.

## 1. Collect three secrets from Supabase

Keep these out of chat, email and git; you paste them into Render only.

1. **Database connection string.** Supabase → your project → **Connect** → choose **Session pooler**
   (Render can't reach the IPv6-only "Direct connection"). Copy the URI and put your database password
   in it (Project Settings → Database → *Reset database password* if you don't know it). It looks like
   `postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres`.
2. **SSL certificate.** Project Settings → Database → **SSL Configuration** → *Download certificate*.
   Open the file in Notepad and copy everything, including the `-----BEGIN CERTIFICATE-----` lines.
3. **Secret key.** Project Settings → **API Keys** → create a **secret** key (`sb_secret_…`). It lets
   the server write backups. Never use it in the browser.

## 2. Create the service on Render

1. Sign up at render.com with your GitHub account (no card needed for the free plan).
2. **New → Blueprint**, pick the `kex` repository. Render reads `render.yaml`.
3. Fill in the three secret values:
   - `DATABASE_URL`: the Session pooler string from step 1.1
   - `KEX_DATABASE_CA`: the certificate text from step 1.2
   - `SUPABASE_SERVICE_KEY`: the secret key from step 1.3
4. Click **Apply**. The first build takes a few minutes. Your site will be at
   `https://kex-xxxx.onrender.com` (shown at the top of the service page). KEX uses that address
   automatically.

## 3. Point Supabase at the new address

Supabase → **Authentication → URL Configuration**:

- **Site URL**: `https://kex-xxxx.onrender.com`
- **Redirect URLs**: add
  `https://kex-xxxx.onrender.com/login?confirmed=1`,
  `https://kex-xxxx.onrender.com/login/reset`,
  `https://kex-xxxx.onrender.com/api/auth/supabase/callback`

## 4. Use it

Sign up on the site, then create a personal access token (Settings → Personal access tokens, scope
**repo**) and use the CLI as usual:

```sh
kex login https://kex-xxxx.onrender.com
kex connect https://kex-xxxx.onrender.com/<you>/<repo>.repo --create
kex push
```

If the site was asleep, the first command may wait about a minute; run it again if it times out.

## Notes

- Every push to the `main` branch on GitHub redeploys the site automatically.
- The hosted site starts with an empty database. Accounts and repositories from your own computer
  are not copied over automatically.
- Supabase Storage on the free plan allows files up to 50 MB; a repository whose backup is larger
  isn't backed up (the server log says so). Keep large binaries out of Git.
- Restoring takes longer as you add repositories, because it runs on every start.
