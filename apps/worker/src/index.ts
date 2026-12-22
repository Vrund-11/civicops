import { loadDotEnvFile, loadEnv } from '@civicops/config';
import pino from 'pino';

loadDotEnvFile();
const env = loadEnv();
const logger = pino({ level: env.LOG_LEVEL, name: 'civicops-worker' });

logger.info({ nodeEnv: env.NODE_ENV, aiEnabled: env.AI_ENABLED }, 'worker stub ready');

function shutdown(signal: string): void {
  logger.info({ signal }, 'worker shutting down');
  process.exit(0);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
