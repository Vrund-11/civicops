import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { and, desc, eq, lt, or } from 'drizzle-orm';
import { ERROR_CODES, dlqQuerySchema } from '@civicops/contracts';
import { deadLetterJobs, outboxEvents } from '../../db/schema/index.js';
import { AppError } from '../../lib/errors.js';
import {
  buildTimePage,
  parseTimeCursor,
  parseUuidParam,
  type ModuleDeps,
} from '../../lib/context.js';
import type { AuthActor } from '../../plugins/auth.js';

const REDACTED_KEYS = new Set([
  'token',
  'invitetoken',
  'invite_token',
  'refreshtoken',
  'refresh_token',
  'tokenhash',
  'token_hash',
  'password',
  'passwordhash',
  'password_hash',
  'secret',
  'authorization',
  'cookie',
  'set-cookie',
]);

export function redactDlqPayload(value: unknown, depth = 0): unknown {
  if (depth > 12 || value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactDlqPayload(item, depth + 1));
  }
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (REDACTED_KEYS.has(key.toLowerCase())) {
      out[key] = '[REDACTED]';
    } else {
      out[key] = redactDlqPayload(val, depth + 1);
    }
  }
  return out;
}

export function sanitizeDlqErrorMessage(message: string, isPlatformAdmin: boolean): string {
  if (isPlatformAdmin) return message;
  const firstLine = message.split(/\r?\n/)[0] ?? message;
  return firstLine
    .replace(
      /\b(postgres(?:ql)?|redis(?:s)?|amqps?|smtp(?:s)?|https?):\/\/[^\s'")]+/gi,
      '[INTERNAL_URL]',
    )
    .replace(/(?:\/[\w.-]+){2,}|[A-Za-z]:\\[^\s'")]+/g, '[PATH]')
    .slice(0, 500);
}

function assertDlqAdmin(actor: AuthActor): void {
  if (actor.platformRole === 'platform_admin') return;
  if (actor.orgId && actor.role === 'org_admin') return;
  throw new AppError(403, ERROR_CODES.FORBIDDEN, 'Admin access required.');
}

export async function registerAdminDlqRoutes(
  app: FastifyInstance,
  { db, auth }: ModuleDeps,
): Promise<void> {
  app.get('/admin/dlq', { preHandler: [auth.requireAuth] }, async (req, reply) => {
    const actor = req.actor!;
    assertDlqAdmin(actor);
    const query = dlqQuerySchema.parse(req.query);
    const cursor = parseTimeCursor(query.cursor);

    const conditions = [];
    if (actor.platformRole !== 'platform_admin') {
      conditions.push(eq(deadLetterJobs.organisationId, actor.orgId!));
    }
    if (query.status) {
      conditions.push(eq(deadLetterJobs.status, query.status));
    }
    if (query.queueName) {
      conditions.push(eq(deadLetterJobs.queueName, query.queueName));
    }
    if (cursor) {
      const cursorDate = new Date(cursor.t);
      conditions.push(
        or(
          lt(deadLetterJobs.failedAt, cursorDate),
          and(eq(deadLetterJobs.failedAt, cursorDate), lt(deadLetterJobs.id, cursor.id)),
        )!,
      );
    }

    const rows = await db
      .select({
        id: deadLetterJobs.id,
        queueName: deadLetterJobs.queueName,
        jobId: deadLetterJobs.jobId,
        jobName: deadLetterJobs.jobName,
        organisationId: deadLetterJobs.organisationId,
        payloadJson: deadLetterJobs.payloadJson,
        errorMessage: deadLetterJobs.errorMessage,
        attemptsMade: deadLetterJobs.attemptsMade,
        status: deadLetterJobs.status,
        failedAt: deadLetterJobs.failedAt,
        replayedAt: deadLetterJobs.replayedAt,
        replayedBy: deadLetterJobs.replayedBy,
      })
      .from(deadLetterJobs)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(deadLetterJobs.failedAt), desc(deadLetterJobs.id))
      .limit(query.limit + 1);

    const normalized = rows.map((r) => ({ ...r, createdAt: r.failedAt }));
    const paged = buildTimePage(normalized, query.limit);

    const isPlatformAdmin = actor.platformRole === 'platform_admin';
    return reply.send({
      data: paged.data.map((r) => ({
        id: r.id,
        queueName: r.queueName,
        jobId: r.jobId,
        jobName: r.jobName,
        organisationId: r.organisationId,
        payload: redactDlqPayload(r.payloadJson),
        errorMessage: sanitizeDlqErrorMessage(r.errorMessage, isPlatformAdmin),
        attemptsMade: r.attemptsMade,
        status: r.status,
        failedAt: r.failedAt.toISOString(),
        replayedAt: r.replayedAt?.toISOString() ?? null,
        replayedBy: r.replayedBy,
      })),
      page: paged.page,
    });
  });

  app.post(
    '/admin/dlq/:jobId/replay',
    { preHandler: [auth.requireAuth] },
    async (req, reply) => {
      const actor = req.actor!;
      assertDlqAdmin(actor);
      const jobId = parseUuidParam((req.params as { jobId?: string }).jobId, 'jobId');

      const result = await db.transaction(async (tx) => {
        const whereCond =
          actor.platformRole === 'platform_admin'
            ? eq(deadLetterJobs.id, jobId)
            : and(eq(deadLetterJobs.id, jobId), eq(deadLetterJobs.organisationId, actor.orgId!));

        const [job] = await tx.select().from(deadLetterJobs).where(whereCond).for('update');
        if (!job) {
          throw new AppError(404, ERROR_CODES.NOT_FOUND, 'DLQ job not found.');
        }
        if (job.status !== 'open') {
          throw new AppError(
            409,
            ERROR_CODES.INVALID_TRANSITION,
            `DLQ job with status '${job.status}' cannot be replayed.`,
          );
        }

        const now = new Date();
        const [updated] = await tx
          .update(deadLetterJobs)
          .set({ status: 'replayed', replayedAt: now, replayedBy: actor.userId })
          .where(and(eq(deadLetterJobs.id, job.id), eq(deadLetterJobs.status, 'open')))
          .returning();

        if (!updated) {
          throw new AppError(409, ERROR_CODES.INVALID_TRANSITION, 'DLQ job is no longer open.');
        }

        const rawPayload =
          job.payloadJson && typeof job.payloadJson === 'object' && !Array.isArray(job.payloadJson)
            ? (job.payloadJson as Record<string, unknown>)
            : {};
        const innerPayload =
          job.queueName !== 'outbox-relay' &&
          rawPayload.payload &&
          typeof rawPayload.payload === 'object' &&
          !Array.isArray(rawPayload.payload)
            ? (rawPayload.payload as Record<string, unknown>)
            : rawPayload;

        const targetOrgId = job.organisationId ?? actor.orgId;
        if (targetOrgId) {
          await tx.insert(outboxEvents).values({
            id: randomUUID(),
            organisationId: targetOrgId,
            aggregateType: 'dlq_replay',
            aggregateId: job.id,
            eventType: job.jobName,
            payloadJson: {
              targetQueue: job.queueName,
              originalJobName: job.jobName,
              originalJobId: job.jobId,
              dlqId: job.id,
              replayedBy: actor.userId,
              isInternal: true,
              payload: innerPayload,
            },
            status: 'pending',
            attempts: 0,
            availableAt: now,
          });
        }

        return { job: updated };
      });

      return reply.send({
        id: result.job.id,
        status: result.job.status,
        replayedAt: result.job.replayedAt?.toISOString() ?? null,
      });
    },
  );

  app.post(
    '/admin/dlq/:jobId/discard',
    { preHandler: [auth.requireAuth] },
    async (req, reply) => {
      const actor = req.actor!;
      assertDlqAdmin(actor);
      const jobId = parseUuidParam((req.params as { jobId?: string }).jobId, 'jobId');

      const whereCond =
        actor.platformRole === 'platform_admin'
          ? eq(deadLetterJobs.id, jobId)
          : and(eq(deadLetterJobs.id, jobId), eq(deadLetterJobs.organisationId, actor.orgId!));

      const updated = await db.transaction(async (tx) => {
        const [job] = await tx
          .select({ id: deadLetterJobs.id, status: deadLetterJobs.status })
          .from(deadLetterJobs)
          .where(whereCond)
          .for('update');

        if (!job) {
          throw new AppError(404, ERROR_CODES.NOT_FOUND, 'DLQ job not found.');
        }
        if (job.status !== 'open') {
          throw new AppError(
            409,
            ERROR_CODES.INVALID_TRANSITION,
            `DLQ job with status '${job.status}' cannot be discarded.`,
          );
        }

        const [row] = await tx
          .update(deadLetterJobs)
          .set({ status: 'discarded' })
          .where(and(eq(deadLetterJobs.id, job.id), eq(deadLetterJobs.status, 'open')))
          .returning({ id: deadLetterJobs.id, status: deadLetterJobs.status });

        if (!row) {
          throw new AppError(409, ERROR_CODES.INVALID_TRANSITION, 'DLQ job is no longer open.');
        }
        return row;
      });

      return reply.send({ id: updated.id, status: updated.status });
    },
  );
}
