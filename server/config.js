import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const env = process.env.NODE_ENV || 'development';

function bool(value, fallback) {
  if (value === undefined || value === '') return fallback;
  return value === '1' || value === 'true';
}

export const config = Object.freeze({
  env,
  isProduction: env === 'production',
  host: process.env.HOST || '127.0.0.1',
  port: Number(process.env.PORT || 3000),
  root,
  publicDir: path.join(root, 'public'),
  dataDir: path.resolve(process.env.KEX_DATA_DIR || path.join(root, 'data')),
  // Set DATABASE_URL to use a real PostgreSQL server (required in production).
  // When unset, an embedded PGlite database is stored in <dataDir>/pgdata.
  databaseUrl: process.env.DATABASE_URL || '',
  // Only trust X-Forwarded-For when running behind a known reverse proxy.
  trustProxy: bool(process.env.KEX_TRUST_PROXY, false),
  secureCookies: bool(process.env.KEX_SECURE_COOKIES, env === 'production'),
  // Public origin used for Origin checks, e.g. https://kex.example.com
  // On Render, RENDER_EXTERNAL_URL (e.g. https://kex.onrender.com) is used when this isn't set.
  publicOrigin: process.env.KEX_PUBLIC_ORIGIN || process.env.RENDER_EXTERNAL_URL || '',
  session: { longDays: 30, shortHours: 24 },
  // Allow webhooks to private/loopback addresses (only for trusted, single-tenant installs).
  webhookAllowPrivate: bool(process.env.KEX_WEBHOOK_ALLOW_PRIVATE, false),
  // Shared secret CI runners use to register and claim jobs. Unset = CI runners disabled.
  runnerToken: process.env.KEX_RUNNER_TOKEN || '',
  // Bearer token for GET /metrics (Prometheus). Unset = endpoint disabled.
  metricsToken: process.env.KEX_METRICS_TOKEN || '',
  // Sign-in through Supabase Auth (optional). Both values come from your Supabase project
  // (Settings → API): the project URL and the anon / publishable key. Never put the
  // service_role key here. SUPABASE_PROVIDERS lists OAuth providers enabled in Supabase
  // (e.g. "google,github") to show as buttons.
  supabase: Object.freeze({
    url: (process.env.SUPABASE_URL || '').replace(/\/+$/, ''),
    anonKey: process.env.SUPABASE_ANON_KEY || '',
    providers: (process.env.SUPABASE_PROVIDERS || '').split(',').map((p) => p.trim().toLowerCase()).filter((p) => /^[a-z0-9_-]{2,30}$/.test(p)),
  }),
  // Backups of repositories and uploads to Supabase Storage, restored on startup. Needed on
  // hosts without a lasting disk (e.g. Render's free plan). SUPABASE_SERVICE_KEY is the
  // project's secret key: set it only on the server, never in the browser or in git.
  backup: Object.freeze({
    enabled: process.env.KEX_BACKUP === 'supabase',
    serviceKey: process.env.SUPABASE_SERVICE_KEY || '',
    bucket: /^[a-z0-9][a-z0-9-]{1,62}$/.test(process.env.KEX_BACKUP_BUCKET || '') ? process.env.KEX_BACKUP_BUCKET : 'kex-backup',
  }),
  // PostgreSQL TLS: KEX_DATABASE_CA holds the server's CA certificate (PEM text, or a path to
  // a .crt/.pem file) to verify the connection, e.g. Supabase's "SSL certificate".
  databaseCa: process.env.KEX_DATABASE_CA || '',
  databasePool: Math.min(Math.max(Number(process.env.KEX_DATABASE_POOL) || 10, 2), 50),
  // KEX's own username/password sign-in. Turn off to make Supabase the only way in.
  passwordLogin: bool(process.env.KEX_PASSWORD_LOGIN, true),
  logFormat: process.env.KEX_LOG_FORMAT || (env === 'production' ? 'json' : 'pretty'),
  logLevel: process.env.KEX_LOG_LEVEL || 'info',
});
