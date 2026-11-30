// Append-only security log. Failures are logged but never break the request.
export async function audit(db, ctx, action, { actorId, targetType, targetId, meta } = {}) {
  try {
    await db.query(
      `INSERT INTO audit_log (actor_id, action, target_type, target_id, ip, user_agent, meta)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [actorId ?? ctx.user?.id ?? null, action, targetType ?? null, targetId ?? null,
        ctx.ip, String(ctx.req.headers['user-agent'] || '').slice(0, 300), meta ?? {}],
    );
  } catch (err) {
    console.error('audit log write failed', err);
  }
}
