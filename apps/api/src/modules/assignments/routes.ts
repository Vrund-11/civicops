import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  ERROR_CODES,
  assignReportSchema,
  autoAssignSchema,
  canTransition,
  completeAssignmentSchema,
  type ReportPriority,
  type ReportStatus,
  type ScoreBreakdown,
} from '@civicops/contracts';
import {
  assignments,
  memberships,
  reportAttachments,
  reports,
  users,
  workerProfiles,
  zones,
} from '../../db/schema/index.js';
import {
  appendReportEvent,
  enqueueOutbox,
  getOrgSettings,
  publishSseEventBestEffort,
  type DbOrTx,
  type DbTx,
} from '../../lib/audit.js';
import { AppError, isPgErrorCode } from '../../lib/errors.js';
import { withIdempotency } from '../../lib/idempotency.js';
import {
  rankCandidates,
  type ScoringCandidate,
  type ScoringReport,
} from '../../lib/scoring.js';
import { parseUuidParam, type ModuleDeps } from '../../lib/context.js';
import type { AuthActor } from '../../plugins/auth.js';

const optionalVersionSchema = z.object({
  expectedReportVersion: z.number().int().min(1).optional(),
  reason: z.string().min(3).max(1000).optional(),
});

const reasonRequiredAssignmentSchema = z.object({
  expectedReportVersion: z.number().int().min(1).optional(),
  reason: z.string().min(5).max(1000),
});

async function loadScoringPool(
  dbOrTx: DbOrTx,
  orgId: string,
  departmentId: string,
): Promise<Array<ScoringCandidate & { fullName: string }>> {
  const rows = await dbOrTx
    .select({
      workerId: users.id,
      fullName: users.fullName,
      userStatus: users.status,
      organisationId: memberships.organisationId,
      departmentId: memberships.departmentId,
      membershipStatus: memberships.status,
      homeZoneId: workerProfiles.homeZoneId,
      skills: workerProfiles.skills,
      maxActiveTasks: workerProfiles.maxActiveTasks,
      available: workerProfiles.available,
      lastLat: workerProfiles.lastLat,
      lastLng: workerProfiles.lastLng,
      homeZoneCentroidLat: zones.centroidLat,
      homeZoneCentroidLng: zones.centroidLng,
      activeTasks: sql<number>`COALESCE((
        SELECT count(*)::int FROM ${assignments} a
        WHERE a.organisation_id = ${orgId}
          AND a.worker_id = ${users.id}
          AND a.status IN ('assigned','accepted','in_progress')
      ), 0)`,
      lastAssignedAt: sql<Date | string | null>`(
        SELECT max(a.created_at) FROM ${assignments} a
        WHERE a.organisation_id = ${orgId}
          AND a.worker_id = ${users.id}
      )`,
    })
    .from(memberships)
    .innerJoin(users, eq(memberships.userId, users.id))
    .innerJoin(workerProfiles, eq(workerProfiles.membershipId, memberships.id))
    .leftJoin(zones, eq(workerProfiles.homeZoneId, zones.id))
    .where(
      and(
        eq(memberships.organisationId, orgId),
        eq(memberships.role, 'worker'),
        eq(memberships.departmentId, departmentId),
        eq(memberships.status, 'active'),
        eq(users.status, 'active'),
        eq(workerProfiles.available, true),
        isNull(memberships.deletedAt),
        isNull(users.deletedAt),
      ),
    );

  return rows.map((r) => ({
    workerId: r.workerId,
    fullName: r.fullName,
    organisationId: r.organisationId,
    departmentId: r.departmentId,
    homeZoneId: r.homeZoneId,
    userStatus: r.userStatus,
    membershipStatus: r.membershipStatus,
    available: r.available,
    skills: r.skills ?? [],
    activeTasks: Number(r.activeTasks),
    maxActiveTasks: r.maxActiveTasks,
    lastLat: r.lastLat,
    lastLng: r.lastLng,
    homeZoneCentroidLat: r.homeZoneCentroidLat,
    homeZoneCentroidLng: r.homeZoneCentroidLng,
    lastAssignedAt:
      r.lastAssignedAt === null
        ? null
        : r.lastAssignedAt instanceof Date
          ? r.lastAssignedAt
          : new Date(r.lastAssignedAt),
  }));
}

async function performAtomicAssign(
  tx: DbTx,
  params: {
    actor: AuthActor;
    reportId: string;
    expectedVersion: number;
    workerId: string;
    mode: 'manual' | 'auto';
    reason?: string;
    scoreSnapshot?: ScoreBreakdown | null;
  },
) {
  const orgId = params.actor.orgId!;

  const [report] = await tx
    .select()
    .from(reports)
    .where(
      and(
        eq(reports.id, params.reportId),
        eq(reports.organisationId, orgId),
        isNull(reports.deletedAt),
      ),
    )
    .for('update');

  if (!report) {
    throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Report not found.');
  }

  if (report.version !== params.expectedVersion) {
    throw new AppError(409, ERROR_CODES.VERSION_CONFLICT, 'Report version has changed.', {
      reportId: report.id,
      expectedVersion: params.expectedVersion,
      currentVersion: report.version,
    });
  }

  const transition = canTransition(report.status as ReportStatus, 'assigned', params.actor.role!, {
    reason: params.reason ?? null,
  });
  if (!transition.allowed) {
    throw new AppError(
      transition.code === 'FORBIDDEN' ? 403 : 409,
      report.status === 'assigned' || report.status === 'accepted' || report.status === 'in_progress'
        ? ERROR_CODES.ASSIGNMENT_CONFLICT
        : (transition.code ?? ERROR_CODES.INVALID_TRANSITION),
      transition.message ?? 'Report cannot be assigned in its current state.',
    );
  }

  if (!report.departmentId) {
    throw new AppError(
      409,
      ERROR_CODES.INVALID_TRANSITION,
      'Report must be triaged with a department before assignment.',
    );
  }

  // Lock worker membership/profile to guard capacity check
  const [workerRow] = await tx
    .select({
      userId: users.id,
      membershipId: memberships.id,
      departmentId: memberships.departmentId,
      maxActiveTasks: workerProfiles.maxActiveTasks,
      available: workerProfiles.available,
    })
    .from(memberships)
    .innerJoin(users, eq(memberships.userId, users.id))
    .innerJoin(workerProfiles, eq(workerProfiles.membershipId, memberships.id))
    .where(
      and(
        eq(memberships.organisationId, orgId),
        eq(memberships.userId, params.workerId),
        eq(memberships.role, 'worker'),
        eq(memberships.status, 'active'),
        eq(users.status, 'active'),
        isNull(memberships.deletedAt),
        isNull(users.deletedAt),
      ),
    )
    .for('update');

  if (!workerRow || workerRow.departmentId !== report.departmentId || !workerRow.available) {
    throw new AppError(
      409,
      ERROR_CODES.NO_ELIGIBLE_WORKER,
      'Worker is not active, available, or in the report department.',
    );
  }

  const [countRow] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(assignments)
    .where(
      and(
        eq(assignments.organisationId, orgId),
        eq(assignments.workerId, params.workerId),
        inArray(assignments.status, ['assigned', 'accepted', 'in_progress']),
      ),
    );
  const activeCount = countRow?.count ?? 0;
  if (activeCount >= workerRow.maxActiveTasks) {
    throw new AppError(
      409,
      ERROR_CODES.WORKER_AT_CAPACITY,
      'Selected worker is already at maximum active task capacity.',
      { activeTasks: activeCount, maxActiveTasks: workerRow.maxActiveTasks },
    );
  }

  const assignmentId = randomUUID();
  try {
    await tx.insert(assignments).values({
      id: assignmentId,
      organisationId: orgId,
      reportId: report.id,
      workerId: params.workerId,
      assignedBy: params.actor.userId,
      status: 'assigned',
      assignmentMode: params.mode,
      scoreSnapshotJson: params.scoreSnapshot ?? null,
    });
  } catch (err) {
    if (isPgErrorCode(err, '23505')) {
      throw new AppError(
        409,
        ERROR_CODES.ASSIGNMENT_CONFLICT,
        'Report already has an active exclusive assignment.',
      );
    }
    throw err;
  }

  const [updatedReport] = await tx
    .update(reports)
    .set({
      status: 'assigned',
      version: report.version + 1,
      updatedAt: new Date(),
    })
    .where(and(eq(reports.id, report.id), eq(reports.version, report.version)))
    .returning();

  if (!updatedReport) {
    throw new AppError(409, ERROR_CODES.ASSIGNMENT_CONFLICT, 'Report was modified concurrently.');
  }

  const ev = await appendReportEvent(tx, {
    organisationId: orgId,
    reportId: report.id,
    actorId: params.actor.userId,
    eventType: 'assignment.created',
    fromStatus: report.status,
    toStatus: 'assigned',
    reason: params.reason ?? null,
    isInternal: false,
    metadata: {
      assignmentId,
      workerId: params.workerId,
      assignmentMode: params.mode,
      scoreSnapshot: params.scoreSnapshot ?? null,
    },
  });

  await enqueueOutbox(tx, {
    organisationId: orgId,
    aggregateType: 'assignment',
    aggregateId: assignmentId,
    eventType: 'assignment.created',
    payload: {
      assignmentId,
      reportId: report.id,
      reportNumber: updatedReport.reportNumber,
      workerId: params.workerId,
      assignmentMode: params.mode,
      sourceEventId: ev.id,
    },
  });

  return {
    body: {
      assignmentId,
      reportId: report.id,
      workerId: params.workerId,
      status: 'assigned' as const,
      reportStatus: 'assigned' as const,
      reportVersion: updatedReport.version,
      assignmentMode: params.mode,
      scoreSnapshot: params.scoreSnapshot ?? null,
    },
    ev,
  };
}

export async function registerAssignmentRoutes(
  app: FastifyInstance,
  { db, redis, auth }: ModuleDeps,
): Promise<void> {
  app.get(
    '/reports/:reportId/assign/preview',
    { preHandler: [auth.requireRoles('officer', 'supervisor', 'org_admin')] },
    async (req, reply) => {
      const actor = req.actor!;
      const orgId = actor.orgId!;
      const reportId = parseUuidParam((req.params as { reportId?: string }).reportId, 'reportId');

      const [report] = await db
        .select()
        .from(reports)
        .where(and(eq(reports.id, reportId), eq(reports.organisationId, orgId), isNull(reports.deletedAt)))
        .limit(1);

      if (!report) {
        throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Report not found.');
      }

      if (!report.departmentId) {
        return reply.send({ candidates: [], minScoreThreshold: 30 });
      }

      const settings = await getOrgSettings(db, orgId);
      const pool = await loadScoringPool(db, orgId, report.departmentId);
      const metaById = new Map(pool.map((p) => [p.workerId, p]));

      const scoringReport: ScoringReport = {
        organisationId: report.organisationId,
        departmentId: report.departmentId,
        zoneId: report.zoneId,
        priority: report.priority as ReportPriority,
        safetyCritical: report.safetyCritical,
        requiredSkill: report.requiredSkill,
        latitude: report.latitude,
        longitude: report.longitude,
      };

      const ranked = rankCandidates(scoringReport, pool, 0).slice(0, 5);
      return reply.send({
        minScoreThreshold: settings.auto_assign_min_score,
        candidates: ranked.map((r) => ({
          workerId: r.workerId,
          fullName: metaById.get(r.workerId)?.fullName ?? 'Worker',
          maxActiveTasks: metaById.get(r.workerId)?.maxActiveTasks ?? 0,
          score: r.score,
          meetsMinScore: r.score.total >= settings.auto_assign_min_score,
          lastAssignedAt: r.lastAssignedAt?.toISOString() ?? null,
        })),
      });
    },
  );

  app.post(
    '/reports/:reportId/assign',
    { preHandler: [auth.requireRoles('officer', 'supervisor', 'org_admin')] },
    async (req, reply) => {
      const actor = req.actor!;
      const orgId = actor.orgId!;
      const reportId = parseUuidParam((req.params as { reportId?: string }).reportId, 'reportId');
      const body = assignReportSchema.parse(req.body);

      const outcome = await withIdempotency(db, req, reply, body, async (tx) => {
        const res = await performAtomicAssign(tx, {
          actor,
          reportId,
          expectedVersion: body.expectedVersion,
          workerId: body.workerId,
          mode: 'manual',
          reason: body.reason,
          scoreSnapshot: null,
        });

        return {
          statusCode: 201,
          body: res.body,
          afterCommit: () =>
            publishSseEventBestEffort(redis, {
              seq: res.ev.seq,
              eventType: 'assignment.created',
              reportId,
              organisationId: orgId,
              status: 'assigned',
              isInternal: false,
              createdAt: res.ev.createdAt.toISOString(),
            }),
        };
      });

      return reply.status(outcome.statusCode).send(outcome.body);
    },
  );

  app.post(
    '/reports/:reportId/auto-assign',
    { preHandler: [auth.requireRoles('officer', 'supervisor', 'org_admin')] },
    async (req, reply) => {
      const actor = req.actor!;
      const orgId = actor.orgId!;
      const reportId = parseUuidParam((req.params as { reportId?: string }).reportId, 'reportId');
      const body = autoAssignSchema.parse(req.body);

      const outcome = await withIdempotency(db, req, reply, body, async (tx) => {
        // Lock report first to inspect dept/version/status safely
        const [report] = await tx
          .select()
          .from(reports)
          .where(and(eq(reports.id, reportId), eq(reports.organisationId, orgId), isNull(reports.deletedAt)))
          .for('update');
        if (!report) {
          throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Report not found.');
        }
        if (report.version !== body.expectedVersion) {
          throw new AppError(409, ERROR_CODES.VERSION_CONFLICT, 'Report version has changed.', {
            reportId,
            expectedVersion: body.expectedVersion,
            currentVersion: report.version,
          });
        }
        if (!report.departmentId) {
          throw new AppError(
            409,
            ERROR_CODES.INVALID_TRANSITION,
            'Report must be triaged with a department before auto-assignment.',
          );
        }

        const settings = await getOrgSettings(tx, orgId);
        const pool = await loadScoringPool(tx, orgId, report.departmentId);
        const scoringReport: ScoringReport = {
          organisationId: report.organisationId,
          departmentId: report.departmentId,
          zoneId: report.zoneId,
          priority: report.priority as ReportPriority,
          safetyCritical: report.safetyCritical,
          requiredSkill: report.requiredSkill,
          latitude: report.latitude,
          longitude: report.longitude,
        };
        const ranked = rankCandidates(scoringReport, pool, settings.auto_assign_min_score);
        const winner = ranked[0];
        if (!winner) {
          throw new AppError(
            409,
            ERROR_CODES.NO_ELIGIBLE_WORKER,
            'No eligible field worker meets assignment criteria and minimum score threshold.',
          );
        }

        const res = await performAtomicAssign(tx, {
          actor,
          reportId,
          expectedVersion: body.expectedVersion,
          workerId: winner.workerId,
          mode: 'auto',
          reason: body.reason,
          scoreSnapshot: winner.score,
        });

        return {
          statusCode: 201,
          body: res.body,
          afterCommit: () =>
            publishSseEventBestEffort(redis, {
              seq: res.ev.seq,
              eventType: 'assignment.created',
              reportId,
              organisationId: orgId,
              status: 'assigned',
              isInternal: false,
              createdAt: res.ev.createdAt.toISOString(),
            }),
        };
      });

      return reply.status(outcome.statusCode).send(outcome.body);
    },
  );

  app.get(
    '/assignments/mine',
    { preHandler: [auth.requireRoles('worker')] },
    async (req, reply) => {
      const actor = req.actor!;
      const orgId = actor.orgId!;

      const rows = await db
        .select({
          id: assignments.id,
          reportId: assignments.reportId,
          status: assignments.status,
          assignmentMode: assignments.assignmentMode,
          scoreSnapshot: assignments.scoreSnapshotJson,
          acceptedAt: assignments.acceptedAt,
          startedAt: assignments.startedAt,
          completedAt: assignments.completedAt,
          createdAt: assignments.createdAt,
          reportNumber: reports.reportNumber,
          title: reports.title,
          category: reports.category,
          priority: reports.priority,
          safetyCritical: reports.safetyCritical,
          reportStatus: reports.status,
          reportVersion: reports.version,
          locationText: reports.locationText,
          latitude: reports.latitude,
          longitude: reports.longitude,
          dueAt: reports.dueAt,
        })
        .from(assignments)
        .innerJoin(reports, eq(assignments.reportId, reports.id))
        .where(
          and(
            eq(assignments.organisationId, orgId),
            eq(assignments.workerId, actor.userId),
            isNull(reports.deletedAt),
          ),
        )
        .orderBy(desc(assignments.createdAt))
        .limit(100);

      return reply.send({
        data: rows.map((r) => ({
          ...r,
          acceptedAt: r.acceptedAt?.toISOString() ?? null,
          startedAt: r.startedAt?.toISOString() ?? null,
          completedAt: r.completedAt?.toISOString() ?? null,
          createdAt: r.createdAt.toISOString(),
          dueAt: r.dueAt?.toISOString() ?? null,
        })),
      });
    },
  );

  app.post(
    '/assignments/:assignmentId/accept',
    { preHandler: [auth.requireRoles('worker')] },
    async (req, reply) => {
      const actor = req.actor!;
      const orgId = actor.orgId!;
      const assignmentId = parseUuidParam(
        (req.params as { assignmentId?: string }).assignmentId,
        'assignmentId',
      );
      const body = optionalVersionSchema.parse(req.body ?? {});

      const res = await db.transaction(async (tx) => {
        const [peek] = await tx
          .select({ reportId: assignments.reportId, workerId: assignments.workerId })
          .from(assignments)
          .where(and(eq(assignments.id, assignmentId), eq(assignments.organisationId, orgId)))
          .limit(1);
        if (!peek) {
          throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Assignment not found.');
        }

        const [report] = await tx
          .select()
          .from(reports)
          .where(and(eq(reports.id, peek.reportId), eq(reports.organisationId, orgId)))
          .for('update');
        const [assign] = await tx
          .select()
          .from(assignments)
          .where(and(eq(assignments.id, assignmentId), eq(assignments.organisationId, orgId)))
          .for('update');

        if (!report || !assign) {
          throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Assignment not found.');
        }
        if (assign.workerId !== actor.userId) {
          throw new AppError(403, ERROR_CODES.FORBIDDEN, 'Only the assigned worker may accept.');
        }
        if (body.expectedReportVersion !== undefined && report.version !== body.expectedReportVersion) {
          throw new AppError(409, ERROR_CODES.VERSION_CONFLICT, 'Report version has changed.');
        }
        if (assign.status !== 'assigned' || report.status !== 'assigned') {
          throw new AppError(
            409,
            ERROR_CODES.ASSIGNMENT_CONFLICT,
            'Assignment is no longer in assignable state.',
          );
        }

        const now = new Date();
        await tx
          .update(assignments)
          .set({ status: 'accepted', acceptedAt: now, updatedAt: now })
          .where(eq(assignments.id, assign.id));
        const [updatedReport] = await tx
          .update(reports)
          .set({ status: 'accepted', version: report.version + 1, updatedAt: now })
          .where(eq(reports.id, report.id))
          .returning();

        const ev = await appendReportEvent(tx, {
          organisationId: orgId,
          reportId: report.id,
          actorId: actor.userId,
          eventType: 'assignment.accepted',
          fromStatus: report.status,
          toStatus: 'accepted',
          metadata: { assignmentId: assign.id },
        });
        await enqueueOutbox(tx, {
          organisationId: orgId,
          aggregateType: 'assignment',
          aggregateId: assign.id,
          eventType: 'assignment.accepted',
          payload: {
            assignmentId: assign.id,
            reportId: report.id,
            reportNumber: updatedReport!.reportNumber,
            sourceEventId: ev.id,
          },
        });
        return { updatedReport: updatedReport!, ev };
      });

      await publishSseEventBestEffort(redis, {
        seq: res.ev.seq,
        eventType: 'assignment.accepted',
        reportId: res.updatedReport.id,
        organisationId: orgId,
        status: 'accepted',
        isInternal: false,
        createdAt: res.ev.createdAt.toISOString(),
      });

      return reply.send({
        assignmentId,
        status: 'accepted',
        reportId: res.updatedReport.id,
        reportStatus: res.updatedReport.status,
        reportVersion: res.updatedReport.version,
      });
    },
  );

  app.post(
    '/assignments/:assignmentId/reject',
    { preHandler: [auth.requireRoles('worker')] },
    async (req, reply) => {
      const actor = req.actor!;
      const orgId = actor.orgId!;
      const assignmentId = parseUuidParam(
        (req.params as { assignmentId?: string }).assignmentId,
        'assignmentId',
      );
      const body = reasonRequiredAssignmentSchema.parse(req.body);

      const res = await db.transaction(async (tx) => {
        const [peek] = await tx
          .select({ reportId: assignments.reportId })
          .from(assignments)
          .where(and(eq(assignments.id, assignmentId), eq(assignments.organisationId, orgId)))
          .limit(1);
        if (!peek) throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Assignment not found.');

        const [report] = await tx
          .select()
          .from(reports)
          .where(and(eq(reports.id, peek.reportId), eq(reports.organisationId, orgId)))
          .for('update');
        const [assign] = await tx
          .select()
          .from(assignments)
          .where(and(eq(assignments.id, assignmentId), eq(assignments.organisationId, orgId)))
          .for('update');

        if (!report || !assign) throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Assignment not found.');
        if (assign.workerId !== actor.userId) {
          throw new AppError(403, ERROR_CODES.FORBIDDEN, 'Only the assigned worker may reject.');
        }
        if (body.expectedReportVersion !== undefined && report.version !== body.expectedReportVersion) {
          throw new AppError(409, ERROR_CODES.VERSION_CONFLICT, 'Report version has changed.');
        }
        if (!['assigned', 'accepted'].includes(assign.status)) {
          throw new AppError(
            409,
            ERROR_CODES.ASSIGNMENT_CONFLICT,
            'Assignment cannot be rejected in its current state.',
          );
        }

        const transition = canTransition(
          report.status as ReportStatus,
          'reassignment_requested',
          'worker',
          { isAssignedWorker: true, reason: body.reason },
        );
        if (!transition.allowed) {
          throw new AppError(
            409,
            transition.code ?? ERROR_CODES.INVALID_TRANSITION,
            transition.message ?? 'Invalid transition.',
          );
        }

        const now = new Date();
        await tx
          .update(assignments)
          .set({ status: 'rejected', rejectionReason: body.reason.trim(), updatedAt: now })
          .where(eq(assignments.id, assign.id));
        const [updatedReport] = await tx
          .update(reports)
          .set({ status: 'reassignment_requested', version: report.version + 1, updatedAt: now })
          .where(eq(reports.id, report.id))
          .returning();

        const ev = await appendReportEvent(tx, {
          organisationId: orgId,
          reportId: report.id,
          actorId: actor.userId,
          eventType: 'assignment.reassignment_requested',
          fromStatus: report.status,
          toStatus: 'reassignment_requested',
          reason: body.reason.trim(),
          metadata: { assignmentId: assign.id, rejectedByWorker: true },
        });
        await enqueueOutbox(tx, {
          organisationId: orgId,
          aggregateType: 'assignment',
          aggregateId: assign.id,
          eventType: 'assignment.reassignment_requested',
          payload: {
            assignmentId: assign.id,
            reportId: report.id,
            reportNumber: updatedReport!.reportNumber,
            reason: body.reason.trim(),
            sourceEventId: ev.id,
          },
        });
        return { updatedReport: updatedReport!, ev };
      });

      await publishSseEventBestEffort(redis, {
        seq: res.ev.seq,
        eventType: 'assignment.reassignment_requested',
        reportId: res.updatedReport.id,
        organisationId: orgId,
        status: 'reassignment_requested',
        isInternal: false,
        createdAt: res.ev.createdAt.toISOString(),
      });

      return reply.send({
        assignmentId,
        status: 'rejected',
        reportId: res.updatedReport.id,
        reportStatus: res.updatedReport.status,
        reportVersion: res.updatedReport.version,
      });
    },
  );

  app.post(
    '/assignments/:assignmentId/start',
    { preHandler: [auth.requireRoles('worker')] },
    async (req, reply) => {
      const actor = req.actor!;
      const orgId = actor.orgId!;
      const assignmentId = parseUuidParam(
        (req.params as { assignmentId?: string }).assignmentId,
        'assignmentId',
      );
      const body = optionalVersionSchema.parse(req.body ?? {});

      const res = await db.transaction(async (tx) => {
        const [peek] = await tx
          .select({ reportId: assignments.reportId })
          .from(assignments)
          .where(and(eq(assignments.id, assignmentId), eq(assignments.organisationId, orgId)))
          .limit(1);
        if (!peek) throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Assignment not found.');

        const [report] = await tx
          .select()
          .from(reports)
          .where(and(eq(reports.id, peek.reportId), eq(reports.organisationId, orgId)))
          .for('update');
        const [assign] = await tx
          .select()
          .from(assignments)
          .where(and(eq(assignments.id, assignmentId), eq(assignments.organisationId, orgId)))
          .for('update');

        if (!report || !assign) throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Assignment not found.');
        if (assign.workerId !== actor.userId) {
          throw new AppError(403, ERROR_CODES.FORBIDDEN, 'Only the assigned worker may start work.');
        }
        if (body.expectedReportVersion !== undefined && report.version !== body.expectedReportVersion) {
          throw new AppError(409, ERROR_CODES.VERSION_CONFLICT, 'Report version has changed.');
        }
        const transition = canTransition(report.status as ReportStatus, 'in_progress', 'worker', {
          isAssignedWorker: true,
        });
        if (!transition.allowed || assign.status !== 'accepted') {
          throw new AppError(
            409,
            ERROR_CODES.INVALID_TRANSITION,
            'Assignment must be accepted before starting work.',
          );
        }

        const now = new Date();
        await tx
          .update(assignments)
          .set({ status: 'in_progress', startedAt: now, updatedAt: now })
          .where(eq(assignments.id, assign.id));
        const [updatedReport] = await tx
          .update(reports)
          .set({ status: 'in_progress', version: report.version + 1, updatedAt: now })
          .where(eq(reports.id, report.id))
          .returning();

        const ev = await appendReportEvent(tx, {
          organisationId: orgId,
          reportId: report.id,
          actorId: actor.userId,
          eventType: 'report.in_progress',
          fromStatus: report.status,
          toStatus: 'in_progress',
          metadata: { assignmentId: assign.id },
        });
        await enqueueOutbox(tx, {
          organisationId: orgId,
          aggregateType: 'assignment',
          aggregateId: assign.id,
          eventType: 'report.in_progress',
          payload: {
            assignmentId: assign.id,
            reportId: report.id,
            reportNumber: updatedReport!.reportNumber,
            sourceEventId: ev.id,
          },
        });
        return { updatedReport: updatedReport!, ev };
      });

      await publishSseEventBestEffort(redis, {
        seq: res.ev.seq,
        eventType: 'report.in_progress',
        reportId: res.updatedReport.id,
        organisationId: orgId,
        status: 'in_progress',
        isInternal: false,
        createdAt: res.ev.createdAt.toISOString(),
      });

      return reply.send({
        assignmentId,
        status: 'in_progress',
        reportId: res.updatedReport.id,
        reportStatus: res.updatedReport.status,
        reportVersion: res.updatedReport.version,
      });
    },
  );

  app.post(
    '/assignments/:assignmentId/block',
    { preHandler: [auth.requireRoles('worker')] },
    async (req, reply) => {
      const actor = req.actor!;
      const orgId = actor.orgId!;
      const assignmentId = parseUuidParam(
        (req.params as { assignmentId?: string }).assignmentId,
        'assignmentId',
      );
      const body = reasonRequiredAssignmentSchema.parse(req.body);

      const res = await db.transaction(async (tx) => {
        const [peek] = await tx
          .select({ reportId: assignments.reportId })
          .from(assignments)
          .where(and(eq(assignments.id, assignmentId), eq(assignments.organisationId, orgId)))
          .limit(1);
        if (!peek) throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Assignment not found.');

        const [report] = await tx
          .select()
          .from(reports)
          .where(and(eq(reports.id, peek.reportId), eq(reports.organisationId, orgId)))
          .for('update');
        const [assign] = await tx
          .select()
          .from(assignments)
          .where(and(eq(assignments.id, assignmentId), eq(assignments.organisationId, orgId)))
          .for('update');

        if (!report || !assign) throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Assignment not found.');
        if (assign.workerId !== actor.userId) {
          throw new AppError(403, ERROR_CODES.FORBIDDEN, 'Only the assigned worker may block work.');
        }
        if (body.expectedReportVersion !== undefined && report.version !== body.expectedReportVersion) {
          throw new AppError(409, ERROR_CODES.VERSION_CONFLICT, 'Report version has changed.');
        }
        const transition = canTransition(report.status as ReportStatus, 'blocked', 'worker', {
          isAssignedWorker: true,
          reason: body.reason,
        });
        if (!transition.allowed || assign.status !== 'in_progress') {
          throw new AppError(
            409,
            ERROR_CODES.INVALID_TRANSITION,
            transition.message ?? 'Only in-progress tasks can be blocked.',
          );
        }

        const now = new Date();
        const [updatedReport] = await tx
          .update(reports)
          .set({ status: 'blocked', version: report.version + 1, updatedAt: now })
          .where(eq(reports.id, report.id))
          .returning();

        const ev = await appendReportEvent(tx, {
          organisationId: orgId,
          reportId: report.id,
          actorId: actor.userId,
          eventType: 'report.blocked',
          fromStatus: report.status,
          toStatus: 'blocked',
          reason: body.reason.trim(),
          metadata: { assignmentId: assign.id },
        });
        await enqueueOutbox(tx, {
          organisationId: orgId,
          aggregateType: 'assignment',
          aggregateId: assign.id,
          eventType: 'report.blocked',
          payload: {
            assignmentId: assign.id,
            reportId: report.id,
            reportNumber: updatedReport!.reportNumber,
            reason: body.reason.trim(),
            sourceEventId: ev.id,
          },
        });
        return { updatedReport: updatedReport!, ev };
      });

      await publishSseEventBestEffort(redis, {
        seq: res.ev.seq,
        eventType: 'report.blocked',
        reportId: res.updatedReport.id,
        organisationId: orgId,
        status: 'blocked',
        isInternal: false,
        createdAt: res.ev.createdAt.toISOString(),
      });

      return reply.send({
        assignmentId,
        status: 'in_progress',
        reportId: res.updatedReport.id,
        reportStatus: res.updatedReport.status,
        reportVersion: res.updatedReport.version,
      });
    },
  );

  app.post(
    '/assignments/:assignmentId/unblock',
    { preHandler: [auth.requireRoles('worker', 'officer', 'supervisor', 'org_admin')] },
    async (req, reply) => {
      const actor = req.actor!;
      const orgId = actor.orgId!;
      const assignmentId = parseUuidParam(
        (req.params as { assignmentId?: string }).assignmentId,
        'assignmentId',
      );
      const body = optionalVersionSchema.parse(req.body ?? {});

      const res = await db.transaction(async (tx) => {
        const [peek] = await tx
          .select({ reportId: assignments.reportId })
          .from(assignments)
          .where(and(eq(assignments.id, assignmentId), eq(assignments.organisationId, orgId)))
          .limit(1);
        if (!peek) throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Assignment not found.');

        const [report] = await tx
          .select()
          .from(reports)
          .where(and(eq(reports.id, peek.reportId), eq(reports.organisationId, orgId)))
          .for('update');
        const [assign] = await tx
          .select()
          .from(assignments)
          .where(and(eq(assignments.id, assignmentId), eq(assignments.organisationId, orgId)))
          .for('update');

        if (!report || !assign) throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Assignment not found.');
        if (body.expectedReportVersion !== undefined && report.version !== body.expectedReportVersion) {
          throw new AppError(409, ERROR_CODES.VERSION_CONFLICT, 'Report version has changed.');
        }

        const transition = canTransition(
          report.status as ReportStatus,
          'in_progress',
          actor.role!,
          { isAssignedWorker: assign.workerId === actor.userId },
        );
        if (!transition.allowed || assign.status !== 'in_progress') {
          throw new AppError(
            transition.code === 'FORBIDDEN' ? 403 : 409,
            transition.code ?? ERROR_CODES.INVALID_TRANSITION,
            transition.message ?? 'Only blocked tasks can be unblocked.',
          );
        }

        const now = new Date();
        const [updatedReport] = await tx
          .update(reports)
          .set({ status: 'in_progress', version: report.version + 1, updatedAt: now })
          .where(eq(reports.id, report.id))
          .returning();

        const ev = await appendReportEvent(tx, {
          organisationId: orgId,
          reportId: report.id,
          actorId: actor.userId,
          eventType: 'report.unblocked',
          fromStatus: report.status,
          toStatus: 'in_progress',
          reason: body.reason ?? null,
          metadata: { assignmentId: assign.id },
        });
        await enqueueOutbox(tx, {
          organisationId: orgId,
          aggregateType: 'assignment',
          aggregateId: assign.id,
          eventType: 'report.unblocked',
          payload: {
            assignmentId: assign.id,
            reportId: report.id,
            reportNumber: updatedReport!.reportNumber,
            sourceEventId: ev.id,
          },
        });
        return { updatedReport: updatedReport!, ev };
      });

      await publishSseEventBestEffort(redis, {
        seq: res.ev.seq,
        eventType: 'report.unblocked',
        reportId: res.updatedReport.id,
        organisationId: orgId,
        status: 'in_progress',
        isInternal: false,
        createdAt: res.ev.createdAt.toISOString(),
      });

      return reply.send({
        assignmentId,
        status: 'in_progress',
        reportId: res.updatedReport.id,
        reportStatus: res.updatedReport.status,
        reportVersion: res.updatedReport.version,
      });
    },
  );

  app.post(
    '/assignments/:assignmentId/request-reassignment',
    { preHandler: [auth.requireRoles('worker', 'officer', 'supervisor', 'org_admin')] },
    async (req, reply) => {
      const actor = req.actor!;
      const orgId = actor.orgId!;
      const assignmentId = parseUuidParam(
        (req.params as { assignmentId?: string }).assignmentId,
        'assignmentId',
      );
      const body = reasonRequiredAssignmentSchema.parse(req.body);

      const res = await db.transaction(async (tx) => {
        const [peek] = await tx
          .select({ reportId: assignments.reportId })
          .from(assignments)
          .where(and(eq(assignments.id, assignmentId), eq(assignments.organisationId, orgId)))
          .limit(1);
        if (!peek) throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Assignment not found.');

        const [report] = await tx
          .select()
          .from(reports)
          .where(and(eq(reports.id, peek.reportId), eq(reports.organisationId, orgId)))
          .for('update');
        const [assign] = await tx
          .select()
          .from(assignments)
          .where(and(eq(assignments.id, assignmentId), eq(assignments.organisationId, orgId)))
          .for('update');

        if (!report || !assign) throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Assignment not found.');
        if (body.expectedReportVersion !== undefined && report.version !== body.expectedReportVersion) {
          throw new AppError(409, ERROR_CODES.VERSION_CONFLICT, 'Report version has changed.');
        }

        if (!['assigned', 'accepted', 'in_progress'].includes(assign.status)) {
          throw new AppError(
            409,
            ERROR_CODES.ASSIGNMENT_CONFLICT,
            'Assignment is no longer active.',
          );
        }

        const transition = canTransition(
          report.status as ReportStatus,
          'reassignment_requested',
          actor.role!,
          { isAssignedWorker: assign.workerId === actor.userId, reason: body.reason },
        );
        if (!transition.allowed) {
          throw new AppError(
            transition.code === 'FORBIDDEN' ? 403 : 409,
            transition.code ?? ERROR_CODES.INVALID_TRANSITION,
            transition.message ?? 'Cannot request reassignment in current state.',
          );
        }

        const now = new Date();
        await tx
          .update(assignments)
          .set({ status: 'reassigned', rejectionReason: body.reason.trim(), updatedAt: now })
          .where(eq(assignments.id, assign.id));
        const [updatedReport] = await tx
          .update(reports)
          .set({ status: 'reassignment_requested', version: report.version + 1, updatedAt: now })
          .where(eq(reports.id, report.id))
          .returning();

        const ev = await appendReportEvent(tx, {
          organisationId: orgId,
          reportId: report.id,
          actorId: actor.userId,
          eventType: 'assignment.reassignment_requested',
          fromStatus: report.status,
          toStatus: 'reassignment_requested',
          reason: body.reason.trim(),
          metadata: { assignmentId: assign.id },
        });
        await enqueueOutbox(tx, {
          organisationId: orgId,
          aggregateType: 'assignment',
          aggregateId: assign.id,
          eventType: 'assignment.reassignment_requested',
          payload: {
            assignmentId: assign.id,
            reportId: report.id,
            reportNumber: updatedReport!.reportNumber,
            reason: body.reason.trim(),
            sourceEventId: ev.id,
          },
        });
        return { updatedReport: updatedReport!, ev };
      });

      await publishSseEventBestEffort(redis, {
        seq: res.ev.seq,
        eventType: 'assignment.reassignment_requested',
        reportId: res.updatedReport.id,
        organisationId: orgId,
        status: 'reassignment_requested',
        isInternal: false,
        createdAt: res.ev.createdAt.toISOString(),
      });

      return reply.send({
        assignmentId,
        status: 'reassigned',
        reportId: res.updatedReport.id,
        reportStatus: res.updatedReport.status,
        reportVersion: res.updatedReport.version,
      });
    },
  );

  app.post(
    '/assignments/:assignmentId/complete',
    { preHandler: [auth.requireRoles('worker')] },
    async (req, reply) => {
      const actor = req.actor!;
      const orgId = actor.orgId!;
      const assignmentId = parseUuidParam(
        (req.params as { assignmentId?: string }).assignmentId,
        'assignmentId',
      );
      const body = completeAssignmentSchema.parse(req.body);

      const res = await db.transaction(async (tx) => {
        const [peek] = await tx
          .select({ reportId: assignments.reportId })
          .from(assignments)
          .where(and(eq(assignments.id, assignmentId), eq(assignments.organisationId, orgId)))
          .limit(1);
        if (!peek) throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Assignment not found.');

        const [report] = await tx
          .select()
          .from(reports)
          .where(and(eq(reports.id, peek.reportId), eq(reports.organisationId, orgId)))
          .for('update');
        const [assign] = await tx
          .select()
          .from(assignments)
          .where(and(eq(assignments.id, assignmentId), eq(assignments.organisationId, orgId)))
          .for('update');

        if (!report || !assign) throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Assignment not found.');
        if (assign.workerId !== actor.userId) {
          throw new AppError(403, ERROR_CODES.FORBIDDEN, 'Only the assigned worker may complete work.');
        }
        if (report.version !== body.expectedReportVersion) {
          throw new AppError(409, ERROR_CODES.VERSION_CONFLICT, 'Report version has changed.', {
            reportId: report.id,
            expectedVersion: body.expectedReportVersion,
            currentVersion: report.version,
          });
        }
        if (assign.status !== 'in_progress') {
          throw new AppError(
            409,
            ERROR_CODES.INVALID_TRANSITION,
            'Assignment must be in progress before completion.',
          );
        }

        const settings = await getOrgSettings(tx, orgId);
        let hasCompletionEvidence = false;

        if (body.completionAttachmentIds.length > 0) {
          const verified = await tx
            .select({ id: reportAttachments.id })
            .from(reportAttachments)
            .where(
              and(
                eq(reportAttachments.organisationId, orgId),
                eq(reportAttachments.reportId, report.id),
                eq(reportAttachments.evidenceStage, 'completion'),
                eq(reportAttachments.uploadStatus, 'verified'),
                inArray(reportAttachments.id, body.completionAttachmentIds),
                isNull(reportAttachments.deletedAt),
              ),
            );
          hasCompletionEvidence = verified.length > 0;
        } else {
          const existingEvidence = await tx
            .select({ id: reportAttachments.id })
            .from(reportAttachments)
            .where(
              and(
                eq(reportAttachments.organisationId, orgId),
                eq(reportAttachments.reportId, report.id),
                eq(reportAttachments.evidenceStage, 'completion'),
                eq(reportAttachments.uploadStatus, 'verified'),
                isNull(reportAttachments.deletedAt),
              ),
            )
            .limit(1);
          hasCompletionEvidence = existingEvidence.length > 0;
        }

        const transition = canTransition(
          report.status as ReportStatus,
          'resolved_pending_verification',
          'worker',
          {
            isAssignedWorker: true,
            hasCompletionNotes: body.completionNotes.trim().length >= 5,
            hasCompletionEvidence,
            requireCompletionEvidence: settings.require_completion_evidence,
          },
        );
        if (!transition.allowed) {
          const status =
            transition.code === 'EVIDENCE_REQUIRED'
              ? 422
              : transition.code === 'VALIDATION_ERROR'
                ? 400
                : transition.code === 'FORBIDDEN'
                  ? 403
                  : 409;
          throw new AppError(
            status,
            transition.code ?? ERROR_CODES.INVALID_TRANSITION,
            transition.message ?? 'Cannot complete assignment.',
          );
        }

        const now = new Date();
        await tx
          .update(assignments)
          .set({ status: 'completed', completedAt: now, updatedAt: now })
          .where(eq(assignments.id, assign.id));
        const [updatedReport] = await tx
          .update(reports)
          .set({
            status: 'resolved_pending_verification',
            completionNotes: body.completionNotes.trim(),
            resolvedAt: now,
            version: report.version + 1,
            updatedAt: now,
          })
          .where(eq(reports.id, report.id))
          .returning();

        const ev = await appendReportEvent(tx, {
          organisationId: orgId,
          reportId: report.id,
          actorId: actor.userId,
          eventType: 'report.resolved_pending_verification',
          fromStatus: report.status,
          toStatus: 'resolved_pending_verification',
          reason: body.completionNotes.trim(),
          metadata: {
            assignmentId: assign.id,
            completionAttachmentIds: body.completionAttachmentIds,
          },
        });
        await enqueueOutbox(tx, {
          organisationId: orgId,
          aggregateType: 'report',
          aggregateId: report.id,
          eventType: 'report.resolved_pending_verification',
          payload: {
            reportId: report.id,
            reportNumber: updatedReport!.reportNumber,
            assignmentId: assign.id,
            workerId: actor.userId,
            sourceEventId: ev.id,
          },
        });
        return { updatedReport: updatedReport!, ev };
      });

      await publishSseEventBestEffort(redis, {
        seq: res.ev.seq,
        eventType: 'report.resolved_pending_verification',
        reportId: res.updatedReport.id,
        organisationId: orgId,
        status: 'resolved_pending_verification',
        isInternal: false,
        createdAt: res.ev.createdAt.toISOString(),
      });

      return reply.send({
        assignmentId,
        status: 'completed',
        reportId: res.updatedReport.id,
        reportStatus: res.updatedReport.status,
        reportVersion: res.updatedReport.version,
      });
    },
  );
}
