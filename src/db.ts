export interface Db {
  query<T = any>(sql: string, params?: unknown[]): Promise<T[]>;
}

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
     id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL,
     name TEXT NOT NULL, address TEXT NOT NULL, lat DOUBLE PRECISION NOT NULL,
     lng DOUBLE PRECISION NOT NULL, profile JSONB NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS tokens (
     hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires_at BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS carts (
     user_id TEXT PRIMARY KEY REFERENCES users(id), share_code TEXT UNIQUE NOT NULL,
     lines JSONB NOT NULL, guests JSONB NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS confirmations (
     id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
     body JSONB NOT NULL, used BOOLEAN NOT NULL DEFAULT FALSE)`,
  `CREATE TABLE IF NOT EXISTS orders (
     id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
     restaurant_id TEXT NOT NULL, lines JSONB NOT NULL, total INTEGER NOT NULL,
     eta_min INTEGER NOT NULL, placed_at BIGINT NOT NULL, cancelled_at BIGINT)`,
  `CREATE INDEX IF NOT EXISTS orders_by_user ON orders (user_id, placed_at DESC)`,
];

/** Postgres when DATABASE_URL is set; an embedded Postgres (PGlite) for local runs and tests. */
export async function openDb(url = process.env.DATABASE_URL, dir = process.env.PGLITE_DIR): Promise<Db> {
  let db: Db;
  if (url) {
    const { default: pg } = await import('pg');
    const pool = new pg.Pool({ connectionString: url });
    pool.on('error', (e) => console.error('database connection error', e.message));
    db = { query: async (sql, params) => (await pool.query(sql, params)).rows };
  } else {
    const { PGlite } = await import('@electric-sql/pglite');
    const lite = new PGlite(dir);
    db = { query: async <T>(sql: string, params?: unknown[]) => (await lite.query<T>(sql, params)).rows };
  }
  for (const statement of SCHEMA) await db.query(statement);
  return db;
}
