import type { FastifyInstance } from 'fastify';
import { and, asc, eq, gt, gte, sql } from 'drizzle-orm';
import { ERROR_CODES, type SseEventPayload } from '@civicops/contracts';
import { assignments, reportEvents, reports } from '../../db/schema/index.js';
import { sseChannelForOrg } from '../../lib/audit.js';
import { AppError } from '../../lib/errors.js';
import { isStaffActor } from '../../lib/projection.js';
import type { ModuleDeps } from '../../lib/context.js';
import type { AuthActor } from '../../plugins/auth.js';

const MAX_REPLAY_EVENTS = 100;
const REPLAY_WINDOW_MS = 10 * 60 * 1000;
const HEARTBEAT_MS = 25_000;

async function canActorReceiveEvent(
  db: ModuleDeps['db'],
  actor: AuthActor,
  ev: { organisationId: string; reportId: string | null; isInternal: boolean },
): Promise<boolean> {
  if (!actor.orgId || actor.orgId !== ev.organisationId) return false;
  if (isStaffActor(actor)) return true;
  if (ev.isInternal !== false) return false;
  if (!ev.reportId) return false;

  if (actor.role === 'citizen') {
    const [r] = await db
      .select({ reporterId: reports.reporterId })
      .from(reports)
      .where(and(eq(reports.id, ev.reportId), eq(reports.organisationId, actor.orgId)))
      .limit(1);
    return Boolean(r && r.reporterId === actor.userId);
  }

  if (actor.role === 'worker') {
    const [a] = await db
      .select({ id: assignments.id })
      .from(assignments)
      .where(
        and(
          eq(assignments.organisationId, actor.orgId),
          eq(assignments.reportId, ev.reportId),
          eq(assignments.workerId, actor.userId),
        ),
      )
      .limit(1);
    return Boolean(a);
  }

  return false;
}

function writeSseFrame(
  raw: NodeJS.WritableStream,
  eventName: string,
  data: unknown,
  id?: number | string,
): void {
  if (id !== undefined) raw.write(`id: ${id}\n`);
  raw.write(`event: ${eventName}\n`);
  raw.write(`data: ${JSON.stringify(data)}\n\n`);
}

export async function registerSseRoutes(
  app: FastifyInstance,
  { db, redis, auth }: ModuleDeps,
): Promise<void> {
  app.get('/stream/events', { preHandler: [auth.requireAuth] }, async (req, reply) => {
    const actor = req.actor!;
    if (!actor.orgId) {
      throw new AppError(404, ERROR_CODES.NOT_FOUND, 'No active organisation.');
    }
    const orgId = actor.orgId;
    if (actor.exp !== undefined && actor.exp * 1000 <= Date.now()) {
      throw new AppError(401, ERROR_CODES.UNAUTHENTICATED, 'Access token expired.');
    }
    const rawLastId =
      (req.headers['last-event-id'] as string | undefined) ??
      (req.query as { lastEventId?: string } | undefined)?.lastEventId;

    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      'X-Request-Id': req.id,
    });
    res.write(': connected\n\n');

    let closed = false;
    const cleanupFns: Array<() => void> = [];

    const closeStream = () => {
      if (closed) return;
      closed = true;
      for (const fn of cleanupFns) {
        try {
          fn();
        } catch {
          // ignore cleanup failures
        }
      }
      if (!res.writableEnded) {
        res.end();
      }
    };

    req.raw.on('close', closeStream);
    req.raw.on('error', closeStream);

    if (actor.exp !== undefined) {
      const remainingMs = Math.min(Math.max(actor.exp * 1000 - Date.now(), 0), 2_147_483_647);
      const expTimer = setTimeout(() => {
        if (!closed && !res.writableEnded) {
          writeSseFrame(res, 'auth_expired', { reason: 'token_expired' });
        }
        closeStream();
      }, remainingMs);
      expTimer.unref?.();
      cleanupFns.push(() => clearTimeout(expTimer));
    }

    // Handle Last-Event-ID replay (capped at 100 events / 10 minutes)
    if (rawLastId !== undefined && rawLastId !== '') {
      const parsedSeq = /^\d+$/.test(rawLastId.trim()) ? Number(rawLastId.trim()) : NaN;
      if (!Number.isSafeInteger(parsedSeq) || parsedSeq < 0) {
        writeSseFrame(res, 'snapshot_required', { reason: 'invalid_last_event_id' });
      } else {
        try {
          const cutoff = new Date(Date.now() - REPLAY_WINDOW_MS);
          const replayRows = await db
            .select({
              seq: reportEvents.seq,
              eventType: reportEvents.eventType,
              reportId: reportEvents.reportId,
              organisationId: reportEvents.organisationId,
              toStatus: reportEvents.toStatus,
              isInternal: reportEvents.isInternal,
              createdAt: reportEvents.createdAt,
            })
            .from(reportEvents)
            .where(
              and(
                eq(reportEvents.organisationId, orgId),
                gt(reportEvents.seq, parsedSeq),
                gte(reportEvents.createdAt, cutoff),
              ),
            )
            .orderBy(asc(reportEvents.seq))
            .limit(MAX_REPLAY_EVENTS + 1);

          // Check if there are missed events older than 10 minutes
          const [olderMissed] = await db
            .select({ count: sql<number>`count(*)::int` })
            .from(reportEvents)
            .where(
              and(
                eq(reportEvents.organisationId, orgId),
                gt(reportEvents.seq, parsedSeq),
                sql`${reportEvents.createdAt} < ${cutoff}`,
              ),
            );

          if ((olderMissed?.count ?? 0) > 0 || replayRows.length > MAX_REPLAY_EVENTS) {
            writeSseFrame(res, 'snapshot_required', {
              reason: replayRows.length > MAX_REPLAY_EVENTS ? 'overflow' : 'window_expired',
            });
          } else {
            for (const row of replayRows) {
              if (closed) break;
              const allowed = await canActorReceiveEvent(db, actor, row);
              if (!allowed) continue;
              const payload: SseEventPayload = {
                seq: row.seq,
                eventType: row.eventType,
                reportId: row.reportId,
                organisationId: row.organisationId,
                status: row.toStatus as SseEventPayload['status'],
                isInternal: row.isInternal,
                createdAt: row.createdAt.toISOString(),
              };
              writeSseFrame(res, row.eventType, payload, row.seq);
            }
          }
        } catch {
          writeSseFrame(res, 'snapshot_required', { reason: 'replay_error' });
        }
      }
    }

    // Heartbeat every 25s
    const heartbeat = setInterval(() => {
      if (!closed && !res.writableEnded) {
        res.write(': ping\n\n');
      }
    }, HEARTBEAT_MS);
    cleanupFns.push(() => clearInterval(heartbeat));

    // Subscribe to Redis Pub/Sub channel for live org events (gracefully degrades if Redis down)
    try {
      const sub = redis.duplicate({
        lazyConnect: true,
        maxRetriesPerRequest: 1,
        enableOfflineQueue: false,
      });
      sub.on('error', () => {
        // Non-fatal: clients still get heartbeats and can reconnect with Last-Event-ID.
      });
      cleanupFns.push(() => {
        sub.disconnect();
      });

      const channel = sseChannelForOrg(orgId);
      sub.on('message', (msgChannel: string, message: string) => {
        if (closed || msgChannel !== channel) return;
        void (async () => {
          try {
            const parsed = JSON.parse(message) as SseEventPayload;
            const allowed = await canActorReceiveEvent(db, actor, parsed);
            if (!allowed || closed || res.writableEnded) return;
            writeSseFrame(res, parsed.eventType, parsed, parsed.seq);
          } catch {
            // ignore malformed pub/sub message
          }
        })();
      });

      await Promise.race([
        sub.connect(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 1000)),
      ]);
      if (!closed) {
        await sub.subscribe(channel);
      }
    } catch {
      // Redis unavailable; SSE stream remains open with heartbeats
    }
  });
}
