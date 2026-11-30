// Periodic housekeeping. Every statement is bounded by age, so it is safe to
// run repeatedly (and from several processes at once).
export async function runMaintenance(db, { auditRetentionDays = 365 } = {}) {
  const run = async (sql, params = []) => (await db.query(sql, params)).rowCount;
  return {
    sessions: await run(`DELETE FROM sessions WHERE expires_at < now()`),
    jobs: await run(`DELETE FROM jobs WHERE (status = 'done' AND finished_at < now() - interval '7 days')
                       OR (status = 'failed' AND finished_at < now() - interval '30 days')`),
    deliveries: await run(`DELETE FROM webhook_deliveries WHERE delivered_at < now() - interval '30 days'`),
    audit: await run(`DELETE FROM audit_log WHERE created_at < now() - ($1::int * interval '1 day')`, [auditRetentionDays]),
    runners: await run(`DELETE FROM runners WHERE last_seen_at < now() - interval '30 days'`),
    tokens: await run(`DELETE FROM api_tokens WHERE expires_at < now() - interval '30 days'`),
    notifications: await run(`DELETE FROM notifications WHERE is_done AND updated_at < now() - interval '90 days'`),
  };
}
