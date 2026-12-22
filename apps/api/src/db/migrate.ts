import { resolve } from 'node:path';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { loadDotEnvFile, loadEnv } from '@civicops/config';
import { createDb } from './client.js';

loadDotEnvFile();
const env = loadEnv();
const { pool, db } = createDb(env.DATABASE_URL, 2);

const migrationsFolder = resolve(import.meta.dirname, '../../drizzle');

try {
  await migrate(db, { migrationsFolder });
  console.log(`Migrations applied cleanly from ${migrationsFolder}`);
} finally {
  await pool.end();
}
