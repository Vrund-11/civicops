import { createHmac, createHash } from 'node:crypto';
import { loadDotEnvFile, loadEnv, QUEUES, type AppEnv } from '@civicops/config';
import { UnrecoverableError, Worker, type Job } from 'bullmq';
import { createPool } from './db.js';
import { extractOrganisationId, persistDeadLetterJob } from './dlq.js';
import { handleAnalyticsRollupJob } from './handlers/analytics.js';
import { handleCleanupJob } from './handlers/cleanup.js';
import { handleDeduplicationJob } from './handlers/deduplication.js';
import {
  createSmtpTransporter,
  handleNotificationJob,
  type NotificationJobPayload,
} from './handlers/notifications.js';
import { handleReportAiJob } from './handlers/report-ai.js';
import { handleSlaEscalationJob } from './handlers/sla.js';
import { createLogger } from './logger.js';
import { OutboxRelay } from './outbox-relay.js';
import { createQueues, QUEUE_CONCURRENCY, registerRepeatableJobs } from './queues.js';
import { createBullRedis, createPubSubRedis } from './redis.js';

loadDotEnvFile();
const env = loadEnv();
const logger = createLogger(env.LOG_LEVEL);

const pool = createPool(env.DATABASE_URL, env.DB_POOL_MAX);
const queueRedis = createBullRedis(env.REDIS_URL);
const workerRedis = createBullRedis(env.REDIS_URL);
const pubSubRedis = createPubSubRedis(env.REDIS_URL);
const transporter = createSmtpTransporter({
  host: env.SMTP_HOST,
  port: env.SMTP_PORT,
  user: env.SMTP_USER || undefined,
  pass: env.SMTP_PASS || undefined,
  from: env.SMTP_FROM,
});

const queues = createQueues(queueRedis);
const ollamaConfig = env.AI_ENABLED
  ? {
      baseUrl: env.OLLAMA_BASE_URL,
      model: env.OLLAMA_MODEL,
      timeoutMs: env.OLLAMA_TIMEOUT_MS,
    }
  : undefined;

function encodeS3Path(path: string): string {
  return path
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

async function deleteS3Object(env: AppEnv, objectKey: string): Promise<void> {
  const endpoint = new URL(env.S3_ENDPOINT);
  const cleanKey = objectKey.replace(/^\/+/, '');
  const rawPath = env.S3_FORCE_PATH_STYLE
    ? `/${env.S3_BUCKET}/${cleanKey}`
    : `/${cleanKey}`;
  const canonicalUri = encodeS3Path(rawPath);
  const host = env.S3_FORCE_PATH_STYLE ? endpoint.host : `${env.S3_BUCKET}.${endpoint.host}`;
  const targetUrl = `${endpoint.origin}${canonicalUri}`;

  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = createHash('sha256').update('').digest('hex');

  const canonicalHeaders = `host:${host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
  const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';
  const canonicalRequest = [
    'DELETE',
    canonicalUri,
    '',
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const scope = `${dateStamp}/${env.S3_REGION}/s3/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    scope,
    createHash('sha256').update(canonicalRequest).digest('hex'),
  ].join('\n');

  const hmac = (key: Buffer | string, data: string) =>
    createHmac('sha256', key).update(data).digest();
  const kDate = hmac(`AWS4${env.S3_SECRET_KEY}`, dateStamp);
  const kRegion = hmac(kDate, env.S3_REGION);
  const kService = hmac(kRegion, 's3');
  const kSigning = hmac(kService, 'aws4_request');
  const signature = createHmac('sha256', kSigning).update(stringToSign).digest('hex');

  const authorization = `AWS4-HMAC-SHA256 Credential=${env.S3_ACCESS_KEY}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  const res = await fetch(targetUrl, {
    method: 'DELETE',
    headers: {
      Host: host,
      'x-amz-date': amzDate,
      'x-amz-content-sha256': payloadHash,
      Authorization: authorization,
    },
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok && res.status !== 404) {
    throw new Error(`S3 DELETE ${res.status}`);
  }
}

function assertReportJobPayload(
  job: Job,
): { outboxId?: string; organisationId: string; reportId: string; eventType?: string } {
  const data = (job.data ?? {}) as Record<string, unknown>;
  const organisationId = data.organisationId;
  const reportId =
    typeof data.reportId === 'string'
      ? data.reportId
      : data.aggregateType === 'report' && typeof data.aggregateId === 'string'
        ? data.aggregateId
        : undefined;

  if (typeof organisationId !== 'string' || !reportId) {
    throw new UnrecoverableError(
      `Malformed ${job.queueName} payload: missing organisationId or reportId`,
    );
  }
  return {
    outboxId: typeof data.outboxId === 'string' ? data.outboxId : undefined,
    organisationId,
    reportId,
    eventType:
      typeof data.eventType === 'string'
        ? data.eventType
        : typeof job.name === 'string'
          ? job.name
          : undefined,
  };
}

function attachDlqHandler(worker: Worker): void {
  worker.on('failed', (job, err) => {
    if (!job) {
      logger.error({ queue: worker.name, error: err.message }, 'worker job failed without metadata');
      return;
    }

    const maxAttempts = job.opts.attempts ?? 1;
    const isTerminal = err instanceof UnrecoverableError || job.attemptsMade >= maxAttempts;

    if (!isTerminal) {
      logger.warn(
        {
          queue: worker.name,
          jobId: job.id,
          jobName: job.name,
          attemptsMade: job.attemptsMade,
          maxAttempts,
          error: err.message,
        },
        'job failed; will retry with backoff',
      );
      return;
    }

    void persistDeadLetterJob(pool, logger, {
      queueName: worker.name,
      jobId: job.id ?? 'unknown',
      jobName: job.name,
      organisationId: extractOrganisationId(job.data),
      payload: job.data,
      error: err,
      attemptsMade: job.attemptsMade,
    }).catch((dlqErr) => {
      logger.error(
        { queue: worker.name, jobId: job.id, error: dlqErr instanceof Error ? dlqErr.message : String(dlqErr) },
        'failed to record dead letter job',
      );
    });
  });

  worker.on('error', (err) => {
    logger.error({ queue: worker.name, error: err.message }, 'bullmq worker error');
  });
}

const workers: Worker[] = [
  new Worker(
    QUEUES.REPORT_AI,
    async (job) => {
      const payload = assertReportJobPayload(job);
      return handleReportAiJob(payload, {
        pool,
        logger,
        aiEnabled: env.AI_ENABLED,
        ollama: ollamaConfig,
      });
    },
    { connection: workerRedis, concurrency: QUEUE_CONCURRENCY[QUEUES.REPORT_AI] },
  ),
  new Worker(
    QUEUES.DEDUPLICATION,
    async (job) => {
      const payload = assertReportJobPayload(job);
      return handleDeduplicationJob(payload, pool, logger);
    },
    { connection: workerRedis, concurrency: QUEUE_CONCURRENCY[QUEUES.DEDUPLICATION] },
  ),
  new Worker(
    QUEUES.NOTIFICATIONS,
    async (job) => {
      const data = (job.data ?? {}) as Partial<NotificationJobPayload>;
      if (
        typeof data.organisationId !== 'string' ||
        typeof data.outboxId !== 'string' ||
        typeof data.eventType !== 'string'
      ) {
        throw new UnrecoverableError(
          'Malformed notifications payload: missing outboxId/organisationId/eventType',
        );
      }
      return handleNotificationJob(data as NotificationJobPayload, {
        pool,
        transporter,
        smtpFrom: env.SMTP_FROM,
        appOrigin: env.APP_ORIGIN,
        logger,
      });
    },
    { connection: workerRedis, concurrency: QUEUE_CONCURRENCY[QUEUES.NOTIFICATIONS] },
  ),
  new Worker(
    QUEUES.SLA,
    async () => handleSlaEscalationJob(pool, logger),
    { connection: workerRedis, concurrency: QUEUE_CONCURRENCY[QUEUES.SLA] },
  ),
  new Worker(
    QUEUES.ANALYTICS,
    async (job) => {
      const data = (job.data ?? {}) as { previousDay?: boolean; targetDate?: string };
      let targetDate = data.targetDate;
      if (!targetDate && data.previousDay) {
        const yesterday = new Date(Date.now() - 86_400_000);
        targetDate = yesterday.toISOString().slice(0, 10);
      }
      return handleAnalyticsRollupJob(pool, logger, targetDate);
    },
    { connection: workerRedis, concurrency: QUEUE_CONCURRENCY[QUEUES.ANALYTICS] },
  ),
  new Worker(
    QUEUES.CLEANUP,
    async () =>
      handleCleanupJob(pool, logger, {
        deleteObject: (objectKey) => deleteS3Object(env, objectKey),
      }),
    { connection: workerRedis, concurrency: QUEUE_CONCURRENCY[QUEUES.CLEANUP] },
  ),
];

for (const w of workers) {
  attachDlqHandler(w);
}

const relay = new OutboxRelay({
  pool,
  redisPub: pubSubRedis,
  queues,
  logger,
});

async function start(): Promise<void> {
  await registerRepeatableJobs(queues);
  relay.start();
  logger.info(
    {
      nodeEnv: env.NODE_ENV,
      aiEnabled: env.AI_ENABLED,
      ollamaModel: env.AI_ENABLED ? env.OLLAMA_MODEL : 'disabled (keyword-rules-v1)',
      smtpHost: env.SMTP_HOST,
      smtpPort: env.SMTP_PORT,
      queues: Object.keys(queues),
    },
    'civicops worker started',
  );
}

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'worker shutting down gracefully');

  const steps: Array<Promise<unknown>> = [relay.stop()];
  for (const w of workers) steps.push(w.close());
  await Promise.allSettled(steps);

  await Promise.allSettled(Object.values(queues).map((q) => q.close()));
  transporter.close();
  await Promise.allSettled([queueRedis.quit(), workerRedis.quit(), pubSubRedis.quit(), pool.end()]);
  logger.info('worker shutdown complete');
  process.exit(0);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

start().catch(async (err) => {
  logger.fatal(
    { error: err instanceof Error ? err.message : String(err) },
    'worker failed to start',
  );
  await shutdown('startup-error');
});
