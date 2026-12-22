import { loadDotEnvFile, loadEnv } from '@civicops/config';
import { createDb } from './db/client.js';
import { createRedisClient } from './lib/redis.js';
import { createS3Client } from './lib/s3.js';
import { buildApp } from './app.js';
import { registerCoreModules } from './core-modules.js';

loadDotEnvFile();
const env = loadEnv();

const { pool, db } = createDb(env.DATABASE_URL, env.DB_POOL_MAX);
const redis = createRedisClient(env.REDIS_URL);
const s3 = createS3Client(env);

const app = await buildApp({ env, db, redis, s3, registerCoreModules });

let closing = false;
async function shutdown(signal: string): Promise<void> {
  if (closing) return;
  closing = true;
  app.log.info({ signal }, 'shutting down api server');
  await app.close();
  redis.disconnect();
  await pool.end();
  process.exit(0);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

await app.listen({ port: env.PORT, host: env.HOST });
