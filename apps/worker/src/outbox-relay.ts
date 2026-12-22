import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Pool } from 'pg';
import type { Logger } from 'pino';
import { persistDeadLetterJob } from './dlq.js';
import {
  buildSsePayload,
  calculateOutboxBackoffMs,
  formatDlqError,
  getSseChannel,
  resolveQueuesForEvent,
  resolveReplayDispatch,
  shouldPublishSse,
  type OutboxRow,
  type QueueName,
} from './routing.js';

export interface OutboxRelayOptions {
  pool: Pool;
  redisPub: Redis;
  queues: Readonly<Record<QueueName, Queue>>;
  logger: Logger;
  pollIntervalMs?: number;
  batchSize?: number;
  staleLockSeconds?: number;
  maxRelayAttempts?: number;
}

export class OutboxRelay {
  private readonly pollIntervalMs: number;
  private readonly batchSize: number;
  private readonly staleLockSeconds: number;
  private readonly maxRelayAttempts: number;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private inFlight: Promise<void> | null = null;

  constructor(private readonly opts: OutboxRelayOptions) {
    this.pollIntervalMs = opts.pollIntervalMs ?? 500;
    this.batchSize = opts.batchSize ?? 50;
    this.staleLockSeconds = opts.staleLockSeconds ?? 60;
    this.maxRelayAttempts = opts.maxRelayAttempts ?? 10;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.scheduleNext(0);
    this.opts.logger.info(
      { pollIntervalMs: this.pollIntervalMs, batchSize: this.batchSize },
      'outbox relay started',
    );
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.inFlight) {
      await this.inFlight;
    }
    this.opts.logger.info('outbox relay stopped');
  }

  private scheduleNext(delayMs: number): void {
    if (!this.running) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.inFlight = this.pollOnce()
        .then(() => undefined)
        .catch((err) => {
          this.opts.logger.error(
            { error: formatDlqError(err) },
            'outbox relay poll cycle failed',
          );
        })
        .finally(() => {
          this.inFlight = null;
          this.scheduleNext(this.pollIntervalMs);
        });
    }, delayMs);
    this.timer.unref?.();
  }

  async pollOnce(): Promise<number> {
    const claimed = await this.opts.pool.query<OutboxRow>(
      `WITH claimed AS (
         SELECT id
         FROM outbox_events
         WHERE (
           (status = 'pending' AND available_at <= now())
           OR (status = 'processing' AND locked_at < now() - make_interval(secs => $2::int))
         )
         ORDER BY available_at ASC, created_at ASC
         LIMIT $1
         FOR UPDATE SKIP LOCKED
       )
       UPDATE outbox_events o
       SET status = 'processing',
           locked_at = now(),
           attempts = o.attempts + 1
       FROM claimed
       WHERE o.id = claimed.id
       RETURNING o.*`,
      [this.batchSize, this.staleLockSeconds],
    );

    if (claimed.rows.length === 0) return 0;

    let publishedCount = 0;
    for (const row of claimed.rows) {
      try {
        await this.dispatchRow(row);
        await this.opts.pool.query(
          `UPDATE outbox_events
           SET status = 'published',
               processed_at = now(),
               locked_at = NULL,
               last_error = NULL
           WHERE id = $1`,
          [row.id],
        );
        publishedCount += 1;
      } catch (err) {
        const errorMessage = formatDlqError(err);
        if (row.attempts >= this.maxRelayAttempts) {
          await this.opts.pool.query(
            `UPDATE outbox_events
             SET status = 'failed',
                 locked_at = NULL,
                 last_error = $2
             WHERE id = $1`,
            [row.id, errorMessage],
          );
          await persistDeadLetterJob(this.opts.pool, this.opts.logger, {
            queueName: 'outbox-relay',
            jobId: row.id,
            jobName: row.event_type,
            organisationId: row.organisation_id,
            payload: row.payload_json,
            error: err,
            attemptsMade: row.attempts,
          }).catch((dlqErr) => {
            this.opts.logger.error(
              { outboxId: row.id, error: formatDlqError(dlqErr) },
              'failed to persist outbox failure to dead_letter_jobs',
            );
          });
        } else {
          const backoffMs = calculateOutboxBackoffMs(row.attempts);
          await this.opts.pool.query(
            `UPDATE outbox_events
             SET status = 'pending',
                 locked_at = NULL,
                 available_at = now() + make_interval(secs => $2::double precision),
                 last_error = $3
             WHERE id = $1`,
            [row.id, backoffMs / 1000, errorMessage],
          );
        }
        this.opts.logger.warn(
          {
            outboxId: row.id,
            eventType: row.event_type,
            attempts: row.attempts,
            error: errorMessage,
          },
          'outbox dispatch failed',
        );
      }
    }

    return publishedCount;
  }

  private async dispatchRow(row: OutboxRow): Promise<void> {
    if (row.aggregate_type === 'dlq_replay') {
      const replay = resolveReplayDispatch(row);
      for (const queueName of replay.targetQueues) {
        const queue = this.opts.queues[queueName];
        await queue.add(replay.jobName, replay.jobData, {
          jobId: row.id,
        });
      }
      return;
    }

    const targetQueues = resolveQueuesForEvent(row.event_type);
    const payload = row.payload_json ?? {};
    const reportId =
      row.aggregate_type === 'report'
        ? row.aggregate_id
        : typeof payload.reportId === 'string'
          ? payload.reportId
          : null;

    const jobData = {
      outboxId: row.id,
      organisationId: row.organisation_id,
      aggregateType: row.aggregate_type,
      aggregateId: row.aggregate_id,
      eventType: row.event_type,
      reportId,
      payload,
    };

    for (const queueName of targetQueues) {
      const queue = this.opts.queues[queueName];
      await queue.add(row.event_type, jobData, {
        jobId: row.id,
      });
    }

    if (shouldPublishSse(row)) {
      const sseMessage = buildSsePayload(row);
      await this.opts.redisPub.publish(
        getSseChannel(row.organisation_id),
        JSON.stringify(sseMessage),
      );
    }
  }
}
