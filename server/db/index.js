import path from 'node:path';
import fs from 'node:fs';

// A minimal, driver-agnostic database interface:
//   query(sql, params) -> { rows, rowCount }
//   one(sql, params)   -> first row or null
//   many(sql, params)  -> rows
//   exec(sql)          -> run multiple statements (migrations only, no params)
//   tx(fn)             -> run fn(txDb) in a transaction; always use txDb inside.
function wrap(runner) {
  const db = {
    async query(text, params = []) {
      const r = await runner.query(text, params);
      return { rows: r.rows, rowCount: r.rowCount ?? r.affectedRows ?? r.rows.length };
    },
    async one(text, params) { return (await db.query(text, params)).rows[0] ?? null; },
    async many(text, params) { return (await db.query(text, params)).rows; },
    exec: (text) => runner.exec(text),
  };
  return db;
}

async function createPglite({ dataDir, memory }) {
  const { PGlite } = await import('@electric-sql/pglite');
  const opts = { parsers: { 20: Number } }; // int8 -> number (ids stay below 2^53)
  let pg;
  if (memory) {
    pg = new PGlite(opts);
  } else {
    const dir = path.join(dataDir, 'pgdata');
    fs.mkdirSync(dir, { recursive: true });
    pg = new PGlite(dir, opts);
  }
  await pg.waitReady;
  const db = wrap({ query: (t, p) => pg.query(t, p), exec: (t) => pg.exec(t) });
  db.tx = (fn) => pg.transaction((tx) => fn(wrap({
    query: (t, p) => tx.query(t, p),
    exec: (t) => tx.exec(t),
  })));
  db.close = () => pg.close();
  db.driver = 'pglite';
  return db;
}

// TLS for PostgreSQL: with a CA certificate the server is verified; without one, a
// connection string's own sslmode setting applies.
function sslOptions(ca) {
  if (!ca) return undefined;
  const pem = ca.includes('BEGIN CERTIFICATE') ? ca : fs.readFileSync(ca, 'utf8');
  return { ca: pem, rejectUnauthorized: true };
}

async function createPg({ url, ca, pool: max = 10 }) {
  const { default: pg } = await import('pg');
  pg.types.setTypeParser(20, (v) => Number(v));
  const ssl = sslOptions(ca);
  // A CA certificate replaces any sslmode in the URL (pg would otherwise override our options).
  const connectionString = ssl ? url.replace(/([?&])sslmode=[^&]*&?/, '$1').replace(/[?&]$/, '') : url;
  const pool = new pg.Pool({ connectionString, max, ...(ssl ? { ssl } : {}) });
  const db = wrap({ query: (t, p) => pool.query(t, p), exec: (t) => pool.query(t) });
  db.tx = async (fn) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(wrap({ query: (t, p) => client.query(t, p), exec: (t) => client.query(t) }));
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  };
  db.close = () => pool.end();
  db.driver = 'pg';
  return db;
}

export async function createDb({ url, dataDir, memory = false, ca = '', pool = 10 }) {
  return url ? createPg({ url, ca, pool }) : createPglite({ dataDir, memory });
}

export const isUniqueViolation = (err) => err?.code === '23505';
