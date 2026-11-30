import http from 'node:http';
import { config } from './config.js';
import { createDb } from './db/index.js';
import { migrate } from './db/migrate.js';
import { createApp } from './app.js';
import { createLogger } from './lib/logger.js';
import { runMaintenance } from './services/maintenance.js';
import { closeAllStreams } from './lib/live.js';

const log = createLogger({ format: config.logFormat, level: config.logLevel });

// Refuse unsafe production configurations instead of starting half-secure.
function checkProductionConfig() {
  if (!config.isProduction) return;
  const problems = [];
  if (!config.databaseUrl && process.env.KEX_ALLOW_EMBEDDED_DB !== '1') problems.push('DATABASE_URL must point to PostgreSQL (the embedded PGlite database is for development).');
  if (!/^https:\/\//.test(config.publicOrigin)) problems.push('KEX_PUBLIC_ORIGIN must be the public https:// origin, e.g. https://kex.example.com.');
  if (!config.secureCookies) problems.push('KEX_SECURE_COOKIES must not be disabled in production.');
  if (process.env.KEX_DISABLE_RATE_LIMITS === '1') problems.push('KEX_DISABLE_RATE_LIMITS is for load testing only.');
  if (config.webhookAllowPrivate) log.warn('KEX_WEBHOOK_ALLOW_PRIVATE is on: webhooks may reach internal network addresses.');
  if (config.runnerToken && config.runnerToken.length < 32) problems.push('KEX_RUNNER_TOKEN must be at least 32 characters.');
  if (config.metricsToken && config.metricsToken.length < 24) problems.push('KEX_METRICS_TOKEN must be at least 24 characters.');
  if (config.supabase.url && !/^https:\/\//.test(config.supabase.url)) problems.push('SUPABASE_URL must be an https:// URL.');
  if (Boolean(config.supabase.url) !== Boolean(config.supabase.anonKey)) problems.push('Set both SUPABASE_URL and SUPABASE_ANON_KEY, or neither.');
  if (!config.passwordLogin && !config.supabase.url) problems.push('KEX_PASSWORD_LOGIN=false needs Supabase sign-in configured, or nobody could sign in.');
  if (config.backup.enabled && !(config.supabase.url && config.backup.serviceKey)) problems.push('KEX_BACKUP=supabase needs SUPABASE_URL and SUPABASE_SERVICE_KEY.');
  if (problems.length) {
    for (const p of problems) log.error(`config: ${p}`);
    process.exit(1);
  }
}
checkProductionConfig();

const db = await createDb({ url: config.databaseUrl, dataDir: config.dataDir, ca: config.databaseCa, pool: config.databasePool });
await migrate(db, (m) => log.info(`db: ${m}`));

const app = createApp({ db, config, log });
// Hosts without a lasting disk start empty: rebuild repositories from the backup first.
if (app.backup) await app.backup.restore();
app.worker.start();
const server = http.createServer(app);
server.requestTimeout = 15 * 60_000; // large git pushes; slow bodies are still bounded by headersTimeout
server.headersTimeout = 20_000;
server.keepAliveTimeout = 65_000;

const maintenance = async () => {
  try {
    const removed = await runMaintenance(db, { auditRetentionDays: Number(process.env.KEX_AUDIT_RETENTION_DAYS) || 365 });
    log.info('maintenance completed', removed);
  } catch (err) { log.error('maintenance failed', { err }); }
};
const maintenanceTimer = setInterval(maintenance, 60 * 60_000);
maintenanceTimer.unref();
setTimeout(maintenance, 30_000).unref();

server.listen(config.port, config.host, () => {
  log.info(`KEX listening on http://${config.host}:${config.port}`, { db: db.driver, env: config.env });
});

let stopping = false;
async function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  log.info(`${signal} received, shutting down`);
  app.worker.stop();
  clearInterval(maintenanceTimer);
  // Stop accepting connections; give in-flight requests (e.g. pushes) time to finish.
  const force = setTimeout(() => { log.warn('forcing exit after 25s'); process.exit(1); }, 25_000);
  force.unref();
  server.close(async () => {
    await db.close().catch(() => {});
    process.exit(0);
  });
  server.closeIdleConnections?.();
  closeAllStreams();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('unhandledRejection', (err) => log.error('unhandled promise rejection', { err }));
