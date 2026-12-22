import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema/index.js';

const { Pool } = pg;

export type DbClient = ReturnType<typeof createDb>['db'];

export function createDb(connectionString: string, maxPool = 10) {
  const pool = new Pool({
    connectionString,
    max: maxPool,
    connectionTimeoutMillis: 3000,
    idleTimeoutMillis: 30000,
  });
  const db = drizzle(pool, { schema });
  return { pool, db };
}
