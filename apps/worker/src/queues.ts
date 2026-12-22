import { QUEUES } from '@civicops/config';
import { Queue, type DefaultJobOptions } from 'bullmq';
import type { Redis } from 'ioredis';
import type { QueueName } from './routing.js';

export const QUEUE_DEFAULT_JOB_OPTIONS: Readonly<Record<QueueName, DefaultJobOptions>> = {
  [QUEUES.REPORT_AI]: {
    attempts: 3,
    backoff: { type: 'exponential', delay: 2_000 },
    removeOnComplete: { age: 3_600, count: 500 },
    removeOnFail: { age: 86_400, count: 1_000 },
  },
  [QUEUES.DEDUPLICATION]: {
    attempts: 2,
    backoff: { type: 'exponential', delay: 3_000 },
    removeOnComplete: { age: 3_600, count: 500 },
    removeOnFail: { age: 86_400, count: 1_000 },
  },
  [QUEUES.NOTIFICATIONS]: {
    attempts: 5,
    backoff: { type: 'exponential', delay: 2_000 },
    removeOnComplete: { age: 3_600, count: 1_000 },
    removeOnFail: { age: 86_400, count: 2_000 },
  },
  [QUEUES.SLA]: {
    attempts: 2,
    backoff: { type: 'fixed', delay: 10_000 },
    removeOnComplete: { age: 3_600, count: 100 },
    removeOnFail: { age: 86_400, count: 200 },
  },
  [QUEUES.ANALYTICS]: {
    attempts: 3,
    backoff: { type: 'exponential', delay: 5_000 },
    removeOnComplete: { age: 3_600, count: 200 },
    removeOnFail: { age: 86_400, count: 200 },
  },
  [QUEUES.CLEANUP]: {
    attempts: 2,
    backoff: { type: 'fixed', delay: 30_000 },
    removeOnComplete: { age: 3_600, count: 100 },
    removeOnFail: { age: 86_400, count: 200 },
  },
};

export const QUEUE_CONCURRENCY: Readonly<Record<QueueName, number>> = {
  [QUEUES.REPORT_AI]: 4,
  [QUEUES.DEDUPLICATION]: 4,
  [QUEUES.NOTIFICATIONS]: 8,
  [QUEUES.SLA]: 1,
  [QUEUES.ANALYTICS]: 1,
  [QUEUES.CLEANUP]: 1,
};

export function createQueues(connection: Redis): Record<QueueName, Queue> {
  return {
    [QUEUES.REPORT_AI]: new Queue(QUEUES.REPORT_AI, {
      connection,
      defaultJobOptions: QUEUE_DEFAULT_JOB_OPTIONS[QUEUES.REPORT_AI],
    }),
    [QUEUES.DEDUPLICATION]: new Queue(QUEUES.DEDUPLICATION, {
      connection,
      defaultJobOptions: QUEUE_DEFAULT_JOB_OPTIONS[QUEUES.DEDUPLICATION],
    }),
    [QUEUES.NOTIFICATIONS]: new Queue(QUEUES.NOTIFICATIONS, {
      connection,
      defaultJobOptions: QUEUE_DEFAULT_JOB_OPTIONS[QUEUES.NOTIFICATIONS],
    }),
    [QUEUES.SLA]: new Queue(QUEUES.SLA, {
      connection,
      defaultJobOptions: QUEUE_DEFAULT_JOB_OPTIONS[QUEUES.SLA],
    }),
    [QUEUES.ANALYTICS]: new Queue(QUEUES.ANALYTICS, {
      connection,
      defaultJobOptions: QUEUE_DEFAULT_JOB_OPTIONS[QUEUES.ANALYTICS],
    }),
    [QUEUES.CLEANUP]: new Queue(QUEUES.CLEANUP, {
      connection,
      defaultJobOptions: QUEUE_DEFAULT_JOB_OPTIONS[QUEUES.CLEANUP],
    }),
  };
}

export async function registerRepeatableJobs(
  queues: Readonly<Record<QueueName, Queue>>,
): Promise<void> {
  await Promise.all([
    queues[QUEUES.SLA].upsertJobScheduler(
      'sla-sweep-1m',
      { pattern: '* * * * *' },
      { name: 'sla.sweep', data: {} },
    ),
    queues[QUEUES.ANALYTICS].upsertJobScheduler(
      'analytics-rollup-15m',
      { pattern: '*/15 * * * *' },
      { name: 'analytics.rollup', data: {} },
    ),
    queues[QUEUES.ANALYTICS].upsertJobScheduler(
      'analytics-nightly-2am',
      { pattern: '0 2 * * *' },
      { name: 'analytics.nightly', data: { previousDay: true } },
    ),
    queues[QUEUES.CLEANUP].upsertJobScheduler(
      'cleanup-hourly',
      { pattern: '0 * * * *' },
      { name: 'cleanup.retention', data: {} },
    ),
  ]);
}
