import type { FastifyInstance } from 'fastify';
import { and, desc, eq, isNull } from 'drizzle-orm';
import {
  ERROR_CODES,
  canTransition,
  reasonActionSchema,
  verifyReportSchema,
  type ReportPriority,
  type ReportStatus,
} from '@civicops/contracts';
import {
  assignments,
  departments,
  memberships,
  reports,
  users,
} from '../../db/schema/index.js';
import {
  appendReportEvent,
  computeDueAt,
  enqueueOutbox,
  getOrgSettings,
  publishSseEventBestEffort,
} from '../../lib/audit.js';
import { AppError } from '../../lib/errors.js';
import { withIdempotency } from '../../lib/idempotency.js';
import { assertStaffJurisdiction, isStaffActor } from '../../lib/projection.js';
import { parseUuidParam, type ModuleDeps } from '../../lib/context.js';

export async function registerVerificationRoutes(
  app: FastifyInstance,
  { db, redis, auth }: ModuleDeps,
): Promise<void> {
  app.post(
    '/reports/:reportId/verify',
    { preHandler: [auth.requireRoles('supervisor', 'org_admin')] },
    async (req, reply) => {
      const actor = req.actor!;
      const orgId = actor.orgId!;
      const reportId = parseUuidParam((req.params as { reportId?: string }).reportId, 'reportId');
      const body = verifyReportSchema.parse(req.body);

      const outcome = await withIdempotency<{
        id: string;
        status: string;
        verifiedAt?: string | null;
        version: number;
      }>(db, req, reply, body, async (tx) => {
        const [report] = await tx
          .select()
          .from(reports)
          .where(and(eq(reports.id, reportId), eq(reports.organisationId, orgId), isNull(reports.deletedAt)))
          .for('update');
        if (!report) {
          throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Report not found.');
        }
        assertStaffJurisdiction(actor, report);
        if (report.version !== body.expectedVersion) {
          throw new AppError(409, ERROR_CODES.VERSION_CONFLICT, 'Report version has changed.', {
            reportId,
            expectedVersion: body.expectedVersion,
            currentVersion: report.version,
          });
        }

        const [latestCompleted] = await tx
          .select()
          .from(assignments)
          .where(
            and(
              eq(assignments.organisationId, orgId),
              eq(assignments.reportId, reportId),
              eq(assignments.status, 'completed'),
            ),
          )
          .orderBy(desc(assignments.completedAt), desc(assignments.createdAt))
          .limit(1);

        const now = new Date();

        if (body.decision === 'verify') {
          const transition = canTransition(
            report.status as ReportStatus,
            'verified',
            actor.role!,
            {
              actorUserId: actor.userId,
              lastWorkerId: latestCompleted?.workerId ?? null,
              reason: body.reason ?? null,
            },
          );
          if (!transition.allowed) {
            throw new AppError(
              transition.code === 'FORBIDDEN' ? 403 : 409,
              transition.code ?? ERROR_CODES.INVALID_TRANSITION,
              transition.message ?? 'Report cannot be verified.',
            );
          }

          const [updated] = await tx
            .update(reports)
            .set({
              status: 'verified',
              verifiedAt: now,
              version: report.version + 1,
              updatedAt: now,
            })
            .where(and(eq(reports.id, reportId), eq(reports.version, report.version)))
            .returning();

          const ev = await appendReportEvent(tx, {
            organisationId: orgId,
            reportId,
            actorId: actor.userId,
            eventType: 'report.verified',
            fromStatus: report.status,
            toStatus: 'verified',
            reason: body.reason ?? null,
            isInternal: false,
          });

          await enqueueOutbox(tx, {
            organisationId: orgId,
            aggregateType: 'report',
            aggregateId: reportId,
            eventType: 'report.verified',
            payload: {
              reportId,
              reportNumber: updated!.reportNumber,
              verifiedAt: now.toISOString(),
              sourceEventId: ev.id,
            },
          });

          return {
            statusCode: 200,
            body: {
              id: updated!.id,
              status: updated!.status,
              verifiedAt: updated!.verifiedAt?.toISOString() ?? null,
              version: updated!.version,
            },
            afterCommit: () =>
              publishSseEventBestEffort(redis, {
                seq: ev.seq,
                eventType: 'report.verified',
                reportId,
                organisationId: orgId,
                status: 'verified',
                isInternal: false,
                createdAt: ev.createdAt.toISOString(),
              }),
          };
        }

        // decision === 'reject_fix'
        const transition = canTransition(
          report.status as ReportStatus,
          'in_progress',
          actor.role!,
          { reason: body.reason ?? null },
        );
        if (!transition.allowed) {
          throw new AppError(
            transition.code === 'VALIDATION_ERROR'
              ? 400
              : transition.code === 'FORBIDDEN'
                ? 403
                : 409,
            transition.code ?? ERROR_CODES.INVALID_TRANSITION,
            transition.message ?? 'Cannot reject fix in current state.',
          );
        }

        let targetStatus: 'in_progress' | 'reassignment_requested' = 'reassignment_requested';
        if (latestCompleted) {
          const [activeWorker] = await tx
            .select({ id: memberships.id })
            .from(memberships)
            .innerJoin(users, eq(memberships.userId, users.id))
            .where(
              and(
                eq(memberships.organisationId, orgId),
                eq(memberships.userId, latestCompleted.workerId),
                eq(memberships.role, 'worker'),
                eq(memberships.status, 'active'),
                eq(users.status, 'active'),
                isNull(memberships.deletedAt),
                isNull(users.deletedAt),
              ),
            )
            .limit(1);

          if (activeWorker) {
            targetStatus = 'in_progress';
            await tx
              .update(assignments)
              .set({ status: 'in_progress', completedAt: null, updatedAt: now })
              .where(eq(assignments.id, latestCompleted.id));
          }
        }

        const [updated] = await tx
          .update(reports)
          .set({
            status: targetStatus,
            resolvedAt: null,
            version: report.version + 1,
            updatedAt: now,
          })
          .where(and(eq(reports.id, reportId), eq(reports.version, report.version)))
          .returning();

        const ev = await appendReportEvent(tx, {
          organisationId: orgId,
          reportId,
          actorId: actor.userId,
          eventType: 'report.verification_rejected',
          fromStatus: report.status,
          toStatus: targetStatus,
          reason: body.reason ?? null,
          isInternal: false,
        });

        await enqueueOutbox(tx, {
          organisationId: orgId,
          aggregateType: 'report',
          aggregateId: reportId,
          eventType: 'report.verification_rejected',
          payload: {
            reportId,
            reportNumber: updated!.reportNumber,
            reason: body.reason ?? null,
            targetStatus,
            sourceEventId: ev.id,
          },
        });

        return {
          statusCode: 200,
          body: {
            id: updated!.id,
            status: updated!.status,
            version: updated!.version,
          },
          afterCommit: () =>
            publishSseEventBestEffort(redis, {
              seq: ev.seq,
              eventType: 'report.verification_rejected',
              reportId,
              organisationId: orgId,
              status: targetStatus,
              isInternal: false,
              createdAt: ev.createdAt.toISOString(),
            }),
        };
      });

      return reply.status(outcome.statusCode).send(outcome.body);
    },
  );

  app.post(
    '/reports/:reportId/reopen',
    { preHandler: [auth.requireRoles('citizen', 'supervisor', 'org_admin')] },
    async (req, reply) => {
      const actor = req.actor!;
      const orgId = actor.orgId!;
      const reportId = parseUuidParam((req.params as { reportId?: string }).reportId, 'reportId');
      const body = reasonActionSchema.parse(req.body);

      const outcome = await withIdempotency(db, req, reply, body, async (tx) => {
        const [report] = await tx
          .select()
          .from(reports)
          .where(and(eq(reports.id, reportId), eq(reports.organisationId, orgId), isNull(reports.deletedAt)))
          .for('update');
        if (!report) {
          throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Report not found.');
        }
        if (isStaffActor(actor)) {
          assertStaffJurisdiction(actor, report);
        }
        if (report.version !== body.expectedVersion) {
          throw new AppError(409, ERROR_CODES.VERSION_CONFLICT, 'Report version has changed.', {
            reportId,
            expectedVersion: body.expectedVersion,
            currentVersion: report.version,
          });
        }

        const settings = await getOrgSettings(tx, orgId);
        const now = new Date();
        const withinReopenWindow = report.verifiedAt
          ? now.getTime() <= report.verifiedAt.getTime() + settings.reopen_window_days * 86400 * 1000
          : false;
        const underMaxReopens = report.reopenCount < settings.max_reopens;

        const transition = canTransition(report.status as ReportStatus, 'reopened', actor.role!, {
          isOwner: report.reporterId === actor.userId,
          reason: body.reason,
          withinReopenWindow,
          underMaxReopens,
          overrideReopenPolicy: actor.role !== 'citizen',
        });
        if (!transition.allowed) {
          const status =
            transition.code === 'REOPEN_WINDOW_EXPIRED'
              ? 422
              : transition.code === 'FORBIDDEN'
                ? 403
                : transition.code === 'VALIDATION_ERROR'
                  ? 400
                  : 409;
          throw new AppError(
            status,
            transition.code ?? ERROR_CODES.INVALID_TRANSITION,
            transition.message ?? 'Cannot reopen report.',
          );
        }

        let dueAt: Date | null = report.dueAt;
        if (report.departmentId) {
          const [dept] = await tx
            .select({ slaRulesJson: departments.slaRulesJson })
            .from(departments)
            .where(eq(departments.id, report.departmentId))
            .limit(1);
          if (dept) {
            dueAt = computeDueAt(dept.slaRulesJson, report.priority as ReportPriority, now);
          }
        }

        const [updated] = await tx
          .update(reports)
          .set({
            status: 'reopened',
            reopenCount: report.reopenCount + 1,
            verifiedAt: null,
            resolvedAt: null,
            slaEscalatedAt: null,
            dueAt,
            version: report.version + 1,
            updatedAt: now,
          })
          .where(and(eq(reports.id, reportId), eq(reports.version, report.version)))
          .returning();

        const ev = await appendReportEvent(tx, {
          organisationId: orgId,
          reportId,
          actorId: actor.userId,
          eventType: 'report.reopened',
          fromStatus: report.status,
          toStatus: 'reopened',
          reason: body.reason.trim(),
          isInternal: false,
          metadata: {
            reopenCount: updated!.reopenCount,
            overridePolicy: actor.role !== 'citizen' && (!withinReopenWindow || !underMaxReopens),
          },
        });

        await enqueueOutbox(tx, {
          organisationId: orgId,
          aggregateType: 'report',
          aggregateId: reportId,
          eventType: 'report.reopened',
          payload: {
            reportId,
            reportNumber: updated!.reportNumber,
            reason: body.reason.trim(),
            reopenCount: updated!.reopenCount,
            sourceEventId: ev.id,
          },
        });

        return {
          statusCode: 200,
          body: {
            id: updated!.id,
            status: updated!.status,
            reopenCount: updated!.reopenCount,
            dueAt: updated!.dueAt?.toISOString() ?? null,
            version: updated!.version,
          },
          afterCommit: () =>
            publishSseEventBestEffort(redis, {
              seq: ev.seq,
              eventType: 'report.reopened',
              reportId,
              organisationId: orgId,
              status: 'reopened',
              isInternal: false,
              createdAt: ev.createdAt.toISOString(),
            }),
        };
      });

      return reply.status(outcome.statusCode).send(outcome.body);
    },
  );
}
