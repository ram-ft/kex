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

async function createPg({ url }) {
  const { default: pg } = await import('pg');
  pg.types.setTypeParser(20, (v) => Number(v));
  const pool = new pg.Pool({ connectionString: url, max: 20 });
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

export async function createDb({ url, dataDir, memory = false }) {
  return url ? createPg({ url }) : createPglite({ dataDir, memory });
}

export const isUniqueViolation = (err) => err?.code === '23505';
