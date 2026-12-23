import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  lt,
  lte,
  or,
  sql,
} from 'drizzle-orm';
import {
  ERROR_CODES,
  STAFF_ROLES,
  createReportSchema,
  cursorQuerySchema,
  listReportsQuerySchema,
  reasonActionSchema,
  triageReportSchema,
  updateReportSchema,
  type OrgRole,
  type OrgSettings,
  type ReportStatus,
} from '@civicops/contracts';
import { canTransition } from '@civicops/contracts';
import {
  aiSuggestions,
  assignments,
  departments,
  memberships,
  reportAttachments,
  reportEvents,
  reportMerges,
  reports,
  users,
  zones,
} from '../../db/schema/index.js';
import {
  appendReportEvent,
  computeDueAt,
  enqueueOutbox,
  getOrgSettings,
  isWorkerAssignedToReport,
  nextReportNumber,
  publishSseEventBestEffort,
} from '../../lib/audit.js';
import { AppError } from '../../lib/errors.js';
import {
  computeBoundingBox,
  haversineDistanceMeters,
  isPointInGeometry,
} from '../../lib/geo.js';
import { withIdempotency } from '../../lib/idempotency.js';
import {
  PUBLIC_FEED_STATUSES,
  assertStaffJurisdiction,
  canActorViewReport,
  isStaffActor,
  projectReportForActor,
  sanitizeEventMetadataForViewer,
} from '../../lib/projection.js';
import {
  buildSeqPage,
  buildTimePage,
  parseSeqCursor,
  parseTimeCursor,
  parseUuidParam,
  type ModuleDeps,
} from '../../lib/context.js';
import type { AuthActor } from '../../plugins/auth.js';

async function findMatchingZoneId(
  db: ModuleDeps['db'] | Parameters<Parameters<ModuleDeps['db']['transaction']>[0]>[0],
  orgId: string,
  lat: number,
  lng: number,
): Promise<string | null> {
  const candidates = await db
    .select({
      id: zones.id,
      boundaryGeometry: zones.boundaryGeometry,
      minLat: zones.minLat,
      maxLat: zones.maxLat,
      minLng: zones.minLng,
      maxLng: zones.maxLng,
    })
    .from(zones)
    .where(
      and(
        eq(zones.organisationId, orgId),
        eq(zones.active, true),
        isNull(zones.deletedAt),
        lte(zones.minLat, lat),
        gte(zones.maxLat, lat),
        lte(zones.minLng, lng),
        gte(zones.maxLng, lng),
      ),
    );

  for (const z of candidates) {
    const geom =
      z.boundaryGeometry && typeof z.boundaryGeometry === 'object'
        ? (z.boundaryGeometry as Record<string, unknown>)
        : {};
    if (
      isPointInGeometry(lat, lng, geom, {
        minLat: z.minLat,
        maxLat: z.maxLat,
        minLng: z.minLng,
        maxLng: z.maxLng,
      })
    ) {
      return z.id;
    }
  }
  return null;
}

async function findMatchingDepartmentId(
  db: ModuleDeps['db'] | Parameters<Parameters<ModuleDeps['db']['transaction']>[0]>[0],
  orgId: string,
  category: string,
): Promise<string | null> {
  const depts = await db
    .select({
      id: departments.id,
      categoryRulesJson: departments.categoryRulesJson,
    })
    .from(departments)
    .where(
      and(
        eq(departments.organisationId, orgId),
        eq(departments.active, true),
        isNull(departments.deletedAt),
      ),
    );

  for (const d of depts) {
    const rules = d.categoryRulesJson as { categories?: string[] } | null;
    if (Array.isArray(rules?.categories) && rules.categories.includes(category)) {
      return d.id;
    }
  }
  return null;
}

async function checkMergedSourceCitizenAccess(
  db: ModuleDeps['db'],
  orgId: string,
  canonicalReportId: string,
  actor: AuthActor,
): Promise<boolean> {
  if (actor.role !== 'citizen') return false;
  const rows = await db
    .select({ reporterId: reports.reporterId })
    .from(reportMerges)
    .innerJoin(reports, eq(reportMerges.sourceReportId, reports.id))
    .where(
      and(
        eq(reportMerges.organisationId, orgId),
        eq(reportMerges.canonicalReportId, canonicalReportId),
        eq(reports.reporterId, actor.userId),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

async function assertCanViewReportRow(
  db: ModuleDeps['db'],
  orgId: string,
  report: { id: string; organisationId: string; reporterId: string; status: string },
  actor: AuthActor,
): Promise<{
  staff: boolean;
  isAssignedWorker: boolean;
  publicFeedEnabled: boolean;
  mergedSourceCitizenViewingCanonical: boolean;
}> {
  const staff = isStaffActor(actor);
  const isAssignedWorker =
    actor.role === 'worker'
      ? await isWorkerAssignedToReport(db, orgId, report.id, actor.userId)
      : false;
  const settings = actor.role === 'citizen' ? await getOrgSettings(db, orgId) : null;
  const mergedSourceCitizenViewingCanonical =
    actor.role === 'citizen' && report.reporterId !== actor.userId
      ? await checkMergedSourceCitizenAccess(db, orgId, report.id, actor)
      : false;

  const publicFeedEnabled = Boolean(settings?.public_report_feed_enabled);
  const publicFeedAllowedForReport =
    publicFeedEnabled && (PUBLIC_FEED_STATUSES as readonly string[]).includes(report.status);
  if (
    !canActorViewReport(report, actor, {
      isAssignedWorker,
      publicFeedEnabled: publicFeedAllowedForReport,
      allowMergedSourceLink: mergedSourceCitizenViewingCanonical,
    })
  ) {
    throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Report not found.');
  }
  return {
    staff,
    isAssignedWorker,
    publicFeedEnabled,
    mergedSourceCitizenViewingCanonical,
  };
}

export async function registerReportRoutes(
  app: FastifyInstance,
  { db, redis, auth }: ModuleDeps,
): Promise<void> {
  app.post(
    '/reports',
    { preHandler: [auth.requireRoles('citizen', 'officer', 'org_admin')] },
    async (req, reply) => {
      const actor = req.actor!;
      const orgId = actor.orgId!;
      const body = createReportSchema.parse(req.body);

      const outcome = await withIdempotency(db, req, reply, body, async (tx) => {
        const reportId = randomUUID();
        const reportNumber = await nextReportNumber(tx, orgId);
        const zoneId =
          body.latitude !== undefined && body.longitude !== undefined
            ? await findMatchingZoneId(tx, orgId, body.latitude, body.longitude)
            : null;
        const departmentId = await findMatchingDepartmentId(tx, orgId, body.category);

        const [created] = await tx
          .insert(reports)
          .values({
            id: reportId,
            organisationId: orgId,
            reportNumber,
            reporterId: actor.userId,
            departmentId,
            zoneId,
            category: body.category,
            requiredSkill: body.requiredSkill?.trim() ?? null,
            title: body.title.trim(),
            description: body.description.trim(),
            priority: 'medium',
            safetyCritical: false,
            status: 'submitted',
            latitude: body.latitude ?? null,
            longitude: body.longitude ?? null,
            locationText: body.locationText.trim(),
            version: 1,
          })
          .returning();

        const ev = await appendReportEvent(tx, {
          organisationId: orgId,
          reportId,
          actorId: actor.userId,
          eventType: 'report.created',
          fromStatus: null,
          toStatus: 'submitted',
          isInternal: false,
          metadata: {
            reportNumber,
            category: body.category,
            zoneId,
            departmentId,
          },
        });

        await enqueueOutbox(tx, {
          organisationId: orgId,
          aggregateType: 'report',
          aggregateId: reportId,
          eventType: 'report.created',
          payload: {
            reportId,
            reportNumber,
            organisationId: orgId,
            category: body.category,
            title: body.title.trim(),
            description: body.description.trim(),
            locationText: body.locationText.trim(),
            latitude: body.latitude ?? null,
            longitude: body.longitude ?? null,
            zoneId,
            departmentId,
            sourceEventId: ev.id,
          },
        });

        return {
          statusCode: 201,
          body: {
            id: created!.id,
            reportNumber: created!.reportNumber,
            status: created!.status,
            priority: created!.priority,
            safetyCritical: created!.safetyCritical,
            category: created!.category,
            departmentId: created!.departmentId,
            zoneId: created!.zoneId,
            version: created!.version,
            dueAt: null,
            createdAt: created!.createdAt.toISOString(),
          },
          afterCommit: () =>
            publishSseEventBestEffort(redis, {
              seq: ev.seq,
              eventType: 'report.created',
              reportId,
              organisationId: orgId,
              status: 'submitted',
              isInternal: false,
              createdAt: ev.createdAt.toISOString(),
            }),
        };
      });

      return reply.status(outcome.statusCode).send(outcome.body);
    },
  );

  app.get('/reports', { preHandler: [auth.requireAuth] }, async (req, reply) => {
    const actor = req.actor!;
    if (!actor.orgId) {
      throw new AppError(404, ERROR_CODES.NOT_FOUND, 'No active organisation.');
    }
    const orgId = actor.orgId;
    const query = listReportsQuerySchema.parse(req.query);
    const cursor = parseTimeCursor(query.cursor);

    let settings: OrgSettings | null = null;
    if (actor.role === 'citizen') {
      settings = await getOrgSettings(db, orgId);
    }

    const conditions = [eq(reports.organisationId, orgId), isNull(reports.deletedAt)];

    if (actor.role === 'citizen') {
      if (query.mine || !settings?.public_report_feed_enabled) {
        conditions.push(eq(reports.reporterId, actor.userId));
      } else {
        conditions.push(
          or(
            eq(reports.reporterId, actor.userId),
            inArray(reports.status, [...PUBLIC_FEED_STATUSES]),
          )!,
        );
      }
    } else if (actor.role === 'worker') {
      conditions.push(
        sql`EXISTS (
          SELECT 1 FROM ${assignments} a
          WHERE a.organisation_id = ${orgId}
            AND a.report_id = ${reports.id}
            AND a.worker_id = ${actor.userId}
        )`,
      );
    } else if (actor.role === 'officer' || actor.role === 'supervisor') {
      if (actor.deptId) {
        conditions.push(
          or(eq(reports.departmentId, actor.deptId), isNull(reports.departmentId))!,
        );
      }
      if (actor.zoneId) {
        conditions.push(or(eq(reports.zoneId, actor.zoneId), isNull(reports.zoneId))!);
      }
    }

    if (query.status) conditions.push(eq(reports.status, query.status));
    if (query.category) conditions.push(eq(reports.category, query.category));
    if (query.priority) conditions.push(eq(reports.priority, query.priority));
    if (query.departmentId) conditions.push(eq(reports.departmentId, query.departmentId));
    if (query.zoneId) conditions.push(eq(reports.zoneId, query.zoneId));
    if (query.safetyCritical !== undefined) {
      conditions.push(eq(reports.safetyCritical, query.safetyCritical));
    }
    if (query.from) conditions.push(gte(reports.createdAt, new Date(query.from)));
    if (query.to) conditions.push(lte(reports.createdAt, new Date(query.to)));
    if (query.q && query.q.trim().length > 0) {
      const q = query.q.trim();
      conditions.push(sql`search_tsv @@ plainto_tsquery('english', ${q})`);
    }

    const hasNearFilter =
      query.nearLat !== undefined &&
      query.nearLng !== undefined &&
      query.radiusMeters !== undefined;
    if (hasNearFilter) {
      const bbox = computeBoundingBox(query.nearLat!, query.nearLng!, query.radiusMeters!);
      conditions.push(
        sql`${reports.latitude} IS NOT NULL AND ${reports.latitude} BETWEEN ${bbox.minLat} AND ${bbox.maxLat} AND ${reports.longitude} BETWEEN ${bbox.minLng} AND ${bbox.maxLng}`,
      );
    }

    if (cursor) {
      const cursorDate = new Date(cursor.t);
      conditions.push(
        or(
          lt(reports.createdAt, cursorDate),
          and(eq(reports.createdAt, cursorDate), lt(reports.id, cursor.id)),
        )!,
      );
    }

    const fetchLimit = hasNearFilter ? Math.min(query.limit * 3 + 1, 300) : query.limit + 1;
    const rows = await db
      .select()
      .from(reports)
      .where(and(...conditions))
      .orderBy(desc(reports.createdAt), desc(reports.id))
      .limit(fetchLimit);

    const filtered = hasNearFilter
      ? rows.filter((r) => {
          if (r.latitude === null || r.longitude === null) return false;
          return (
            haversineDistanceMeters(
              query.nearLat!,
              query.nearLng!,
              r.latitude,
              r.longitude,
            ) <= query.radiusMeters!
          );
        })
      : rows;

    const paged = buildTimePage(filtered, query.limit);

    // Batch-load canonical pointers for merged reports
    const canonicalIds = [
      ...new Set(
        paged.data
          .map((r) => r.canonicalReportId)
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    const canonicalMap = new Map<
      string,
      { id: string; reportNumber: string; status: string; reporterId: string }
    >();
    if (canonicalIds.length > 0) {
      const canonRows = await db
        .select({
          id: reports.id,
          reportNumber: reports.reportNumber,
          status: reports.status,
          reporterId: reports.reporterId,
        })
        .from(reports)
        .where(and(eq(reports.organisationId, orgId), inArray(reports.id, canonicalIds)));
      for (const c of canonRows) {
        canonicalMap.set(c.id, c);
      }
    }

    const projected = paged.data
      .map((r) =>
        projectReportForActor(r, actor, {
          canonicalReport: r.canonicalReportId ? canonicalMap.get(r.canonicalReportId) ?? null : null,
          isAssignedWorker: actor.role === 'worker',
          publicFeedEnabled: Boolean(settings?.public_report_feed_enabled),
        }),
      )
      .filter((x): x is Record<string, unknown> => x !== null);

    return reply.send({ data: projected, page: paged.page });
  });

  app.get('/reports/:reportId', { preHandler: [auth.requireAuth] }, async (req, reply) => {
    const actor = req.actor!;
    if (!actor.orgId) {
      throw new AppError(404, ERROR_CODES.NOT_FOUND, 'No active organisation.');
    }
    const orgId = actor.orgId;
    const reportId = parseUuidParam((req.params as { reportId?: string }).reportId, 'reportId');
    const follow = (req.query as { follow?: string } | undefined)?.follow;

    const [report] = await db
      .select()
      .from(reports)
      .where(and(eq(reports.id, reportId), eq(reports.organisationId, orgId), isNull(reports.deletedAt)))
      .limit(1);

    if (!report) {
      throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Report not found.');
    }

    const {
      staff,
      isAssignedWorker,
      publicFeedEnabled,
      mergedSourceCitizenViewingCanonical,
    } = await assertCanViewReportRow(db, orgId, report, actor);

    if (follow === 'canonical' && report.canonicalReportId) {
      reply.header('Location', `/api/v1/reports/${report.canonicalReportId}`);
      return reply.status(303).send({ canonicalReportId: report.canonicalReportId });
    }

    const [reporterRow] = staff
      ? await db
          .select({
            id: users.id,
            fullName: users.fullName,
            email: users.email,
            phone: users.phone,
          })
          .from(users)
          .where(eq(users.id, report.reporterId))
          .limit(1)
      : [undefined];

    const [activeAssign] = await db
      .select({
        id: assignments.id,
        workerId: assignments.workerId,
        workerName: users.fullName,
        status: assignments.status,
        assignmentMode: assignments.assignmentMode,
        scoreSnapshot: assignments.scoreSnapshotJson,
        acceptedAt: assignments.acceptedAt,
        startedAt: assignments.startedAt,
        completedAt: assignments.completedAt,
        createdAt: assignments.createdAt,
      })
      .from(assignments)
      .innerJoin(users, eq(assignments.workerId, users.id))
      .where(
        and(
          eq(assignments.organisationId, orgId),
          eq(assignments.reportId, reportId),
          inArray(assignments.status, ['assigned', 'accepted', 'in_progress']),
        ),
      )
      .orderBy(desc(assignments.createdAt))
      .limit(1);

    const [latestCompleted] = staff
      ? await db
          .select({ workerId: assignments.workerId })
          .from(assignments)
          .where(
            and(
              eq(assignments.organisationId, orgId),
              eq(assignments.reportId, reportId),
              eq(assignments.status, 'completed'),
            ),
          )
          .orderBy(desc(assignments.completedAt), desc(assignments.createdAt))
          .limit(1)
      : [undefined];

    const orgSettings = await getOrgSettings(db, orgId);

    const attachmentRows = await db
      .select({
        id: reportAttachments.id,
        originalFilename: reportAttachments.originalFilename,
        mimeType: reportAttachments.mimeType,
        sizeBytes: reportAttachments.sizeBytes,
        checksumSha256: reportAttachments.checksumSha256,
        evidenceStage: reportAttachments.evidenceStage,
        uploadStatus: reportAttachments.uploadStatus,
        createdAt: reportAttachments.createdAt,
      })
      .from(reportAttachments)
      .where(
        and(
          eq(reportAttachments.organisationId, orgId),
          eq(reportAttachments.reportId, reportId),
          eq(reportAttachments.uploadStatus, 'verified'),
          isNull(reportAttachments.deletedAt),
        ),
      )
      .orderBy(asc(reportAttachments.createdAt));

    const aiRows = staff
      ? await db
          .select({
            id: aiSuggestions.id,
            suggestionType: aiSuggestions.suggestionType,
            source: aiSuggestions.source,
            modelName: aiSuggestions.modelName,
            promptVersion: aiSuggestions.promptVersion,
            suggestedCategory: aiSuggestions.suggestedCategory,
            suggestedPriority: aiSuggestions.suggestedPriority,
            safetyFlagSuggested: aiSuggestions.safetyFlagSuggested,
            confidence: aiSuggestions.confidence,
            explanation: aiSuggestions.explanation,
            reviewerId: aiSuggestions.reviewerId,
            reviewDecision: aiSuggestions.reviewDecision,
            reviewedAt: aiSuggestions.reviewedAt,
            createdAt: aiSuggestions.createdAt,
          })
          .from(aiSuggestions)
          .where(
            and(
              eq(aiSuggestions.organisationId, orgId),
              eq(aiSuggestions.reportId, reportId),
            ),
          )
          .orderBy(desc(aiSuggestions.createdAt))
      : undefined;

    const canonicalRow = report.canonicalReportId
      ? (
          await db
            .select({
              id: reports.id,
              reportNumber: reports.reportNumber,
              status: reports.status,
              reporterId: reports.reporterId,
            })
            .from(reports)
            .where(
              and(
                eq(reports.organisationId, orgId),
                eq(reports.id, report.canonicalReportId),
              ),
            )
            .limit(1)
        )[0] ?? null
      : null;

    const projected = projectReportForActor(report, actor, {
      reporter: reporterRow ?? null,
      activeAssignment: activeAssign
        ? {
            ...activeAssign,
            acceptedAt: activeAssign.acceptedAt?.toISOString() ?? null,
            startedAt: activeAssign.startedAt?.toISOString() ?? null,
            completedAt: activeAssign.completedAt?.toISOString() ?? null,
            createdAt: activeAssign.createdAt.toISOString(),
          }
        : null,
      attachments: attachmentRows.map((a) => ({
        ...a,
        createdAt: a.createdAt.toISOString(),
      })),
      aiSuggestions: aiRows?.map((s) => ({
        ...s,
        reviewedAt: s.reviewedAt?.toISOString() ?? null,
        createdAt: s.createdAt.toISOString(),
      })),
      canonicalReport: canonicalRow,
      completedAssignmentWorkerId: latestCompleted?.workerId ?? null,
      orgSettings,
      isAssignedWorker,
      publicFeedEnabled,
      mergedSourceCitizenViewingCanonical,
    });

    if (!projected) {
      throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Report not found.');
    }
    return reply.send(projected);
  });

  app.patch(
    '/reports/:reportId',
    { preHandler: [auth.requireRoles('citizen', 'officer', 'supervisor', 'org_admin')] },
    async (req, reply) => {
      const actor = req.actor!;
      const orgId = actor.orgId!;
      const reportId = parseUuidParam((req.params as { reportId?: string }).reportId, 'reportId');
      const body = updateReportSchema.parse(req.body);
      const staff = isStaffActor(actor);

      const txResult = await db.transaction(async (tx) => {
        const [current] = await tx
          .select()
          .from(reports)
          .where(
            and(
              eq(reports.id, reportId),
              eq(reports.organisationId, orgId),
              isNull(reports.deletedAt),
            ),
          )
          .for('update');

        if (!current) {
          throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Report not found.');
        }

        if (staff) {
          assertStaffJurisdiction(actor, current);
          if (['verified', 'rejected', 'cancelled'].includes(current.status)) {
            throw new AppError(
              409,
              ERROR_CODES.INVALID_TRANSITION,
              `Cannot edit report in terminal status "${current.status}".`,
            );
          }
        } else {
          if (current.reporterId !== actor.userId) {
            throw new AppError(403, ERROR_CODES.FORBIDDEN, 'Only the reporter can edit this report.');
          }
          if (current.status !== 'submitted') {
            throw new AppError(
              409,
              ERROR_CODES.INVALID_TRANSITION,
              'Citizens may only edit reports while in "submitted" status.',
            );
          }
        }

        if (current.version !== body.expectedVersion) {
          throw new AppError(409, ERROR_CODES.VERSION_CONFLICT, 'Report version has changed.', {
            reportId,
            expectedVersion: body.expectedVersion,
            currentVersion: current.version,
          });
        }

        const nextLat = body.latitude === undefined ? current.latitude : body.latitude;
        const nextLng = body.longitude === undefined ? current.longitude : body.longitude;
        const coordsChanged =
          body.latitude !== undefined &&
          (body.latitude !== current.latitude || body.longitude !== current.longitude);

        let nextZoneId = current.zoneId;
        if (coordsChanged) {
          nextZoneId =
            nextLat !== null && nextLng !== null
              ? await findMatchingZoneId(tx, orgId, nextLat, nextLng)
              : null;
        }

        const nextCategory = body.category ?? current.category;
        let nextDepartmentId = current.departmentId;
        if (!staff && body.category && body.category !== current.category) {
          nextDepartmentId = await findMatchingDepartmentId(tx, orgId, nextCategory);
        }

        const now = new Date();
        const [updated] = await tx
          .update(reports)
          .set({
            category: nextCategory,
            departmentId: nextDepartmentId,
            requiredSkill:
              body.requiredSkill === undefined
                ? current.requiredSkill
                : body.requiredSkill?.trim() ?? null,
            title: body.title?.trim() ?? current.title,
            description: body.description?.trim() ?? current.description,
            locationText: body.locationText?.trim() ?? current.locationText,
            latitude: nextLat,
            longitude: nextLng,
            zoneId: nextZoneId,
            version: current.version + 1,
            updatedAt: now,
          })
          .where(and(eq(reports.id, reportId), eq(reports.version, current.version)))
          .returning();

        const eventType = coordsChanged ? 'report.updated_location' : 'report.updated';
        const ev = await appendReportEvent(tx, {
          organisationId: orgId,
          reportId,
          actorId: actor.userId,
          eventType,
          fromStatus: current.status,
          toStatus: current.status,
          isInternal: false,
          metadata: {
            coordsChanged,
            zoneId: nextZoneId,
          },
        });

        if (coordsChanged) {
          await enqueueOutbox(tx, {
            organisationId: orgId,
            aggregateType: 'report',
            aggregateId: reportId,
            eventType: 'report.updated_location',
            payload: {
              reportId,
              reportNumber: updated!.reportNumber,
              latitude: nextLat,
              longitude: nextLng,
              zoneId: nextZoneId,
              sourceEventId: ev.id,
            },
          });
        }

        return { updated: updated!, ev, eventType };
      });

      await publishSseEventBestEffort(redis, {
        seq: txResult.ev.seq,
        eventType: txResult.eventType,
        reportId,
        organisationId: orgId,
        status: txResult.updated.status as ReportStatus,
        isInternal: false,
        createdAt: txResult.ev.createdAt.toISOString(),
      });

      return reply.send({
        id: txResult.updated.id,
        category: txResult.updated.category,
        requiredSkill: txResult.updated.requiredSkill,
        title: txResult.updated.title,
        description: txResult.updated.description,
        locationText: txResult.updated.locationText,
        latitude: txResult.updated.latitude,
        longitude: txResult.updated.longitude,
        departmentId: txResult.updated.departmentId,
        zoneId: txResult.updated.zoneId,
        version: txResult.updated.version,
        updatedAt: txResult.updated.updatedAt.toISOString(),
      });
    },
  );

  app.patch(
    '/reports/:reportId/triage',
    { preHandler: [auth.requireRoles('officer', 'supervisor', 'org_admin')] },
    async (req, reply) => {
      const actor = req.actor!;
      const orgId = actor.orgId!;
      const reportId = parseUuidParam((req.params as { reportId?: string }).reportId, 'reportId');
      const body = triageReportSchema.parse(req.body);

      const txResult = await db.transaction(async (tx) => {
        const lockedRows = await tx
          .select()
          .from(reports)
          .where(
            and(
              eq(reports.id, reportId),
              eq(reports.organisationId, orgId),
              isNull(reports.deletedAt),
            ),
          )
          .for('update');
        const current = lockedRows[0];
        if (!current) {
          throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Report not found.');
        }
        assertStaffJurisdiction(actor, current);

        if (current.version !== body.expectedVersion) {
          throw new AppError(409, ERROR_CODES.VERSION_CONFLICT, 'Report version has changed.', {
            reportId,
            expectedVersion: body.expectedVersion,
            currentVersion: current.version,
          });
        }

        const transition = canTransition(
          current.status as ReportStatus,
          'triaged',
          actor.role!,
          { reason: body.reason ?? null },
        );
        if (!transition.allowed) {
          throw new AppError(
            transition.code === 'FORBIDDEN' ? 403 : 409,
            transition.code ?? ERROR_CODES.INVALID_TRANSITION,
            transition.message ?? 'Invalid transition.',
          );
        }

        const [dept] = await tx
          .select({ id: departments.id, slaRulesJson: departments.slaRulesJson })
          .from(departments)
          .where(
            and(
              eq(departments.id, body.departmentId),
              eq(departments.organisationId, orgId),
              isNull(departments.deletedAt),
            ),
          )
          .limit(1);
        if (!dept) {
          throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Department not found.');
        }

        if (body.zoneId) {
          const [zone] = await tx
            .select({ id: zones.id })
            .from(zones)
            .where(
              and(
                eq(zones.id, body.zoneId),
                eq(zones.organisationId, orgId),
                isNull(zones.deletedAt),
              ),
            )
            .limit(1);
          if (!zone) {
            throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Zone not found.');
          }
        }

        const now = new Date();
        const dueAt = computeDueAt(dept.slaRulesJson, body.priority, now);

        const [updated] = await tx
          .update(reports)
          .set({
            category: body.category ?? current.category,
            priority: body.priority,
            departmentId: body.departmentId,
            zoneId: body.zoneId === undefined ? current.zoneId : body.zoneId,
            safetyCritical: body.safetyCritical,
            status: 'triaged',
            dueAt,
            triagedAt: current.triagedAt ?? now,
            version: current.version + 1,
            updatedAt: now,
          })
          .where(and(eq(reports.id, reportId), eq(reports.version, current.version)))
          .returning();

        if (!updated) {
          throw new AppError(409, ERROR_CODES.VERSION_CONFLICT, 'Report version changed concurrently.');
        }

        if (body.aiReview) {
          const [reviewed] = await tx
            .update(aiSuggestions)
            .set({
              reviewerId: actor.userId,
              reviewDecision: body.aiReview.decision,
              reviewedAt: now,
            })
            .where(
              and(
                eq(aiSuggestions.id, body.aiReview.suggestionId),
                eq(aiSuggestions.reportId, reportId),
                eq(aiSuggestions.organisationId, orgId),
              ),
            )
            .returning({ id: aiSuggestions.id });

          if (reviewed) {
            await appendReportEvent(tx, {
              organisationId: orgId,
              reportId,
              actorId: actor.userId,
              eventType: 'ai.reviewed',
              fromStatus: current.status,
              toStatus: 'triaged',
              reason: body.reason ?? null,
              isInternal: true,
              metadata: {
                suggestionId: body.aiReview.suggestionId,
                decision: body.aiReview.decision,
              },
            });
          }
        }

        const ev = await appendReportEvent(tx, {
          organisationId: orgId,
          reportId,
          actorId: actor.userId,
          eventType: 'report.triaged',
          fromStatus: current.status,
          toStatus: 'triaged',
          reason: body.reason ?? null,
          isInternal: false,
          metadata: {
            priority: body.priority,
            departmentId: body.departmentId,
            safetyCritical: body.safetyCritical,
            dueAt: dueAt.toISOString(),
          },
        });

        await enqueueOutbox(tx, {
          organisationId: orgId,
          aggregateType: 'report',
          aggregateId: reportId,
          eventType: 'report.triaged',
          payload: {
            reportId,
            reportNumber: updated.reportNumber,
            priority: updated.priority,
            departmentId: updated.departmentId,
            safetyCritical: updated.safetyCritical,
            dueAt: dueAt.toISOString(),
            sourceEventId: ev.id,
          },
        });

        return { updated, ev };
      });

      await publishSseEventBestEffort(redis, {
        seq: txResult.ev.seq,
        eventType: 'report.triaged',
        reportId,
        organisationId: orgId,
        status: 'triaged',
        isInternal: false,
        createdAt: txResult.ev.createdAt.toISOString(),
      });

      return reply.send({
        id: txResult.updated.id,
        status: txResult.updated.status,
        priority: txResult.updated.priority,
        category: txResult.updated.category,
        departmentId: txResult.updated.departmentId,
        zoneId: txResult.updated.zoneId,
        safetyCritical: txResult.updated.safetyCritical,
        dueAt: txResult.updated.dueAt?.toISOString() ?? null,
        version: txResult.updated.version,
      });
    },
  );

  app.post(
    '/reports/:reportId/reject',
    { preHandler: [auth.requireRoles('officer', 'supervisor', 'org_admin')] },
    async (req, reply) => {
      const actor = req.actor!;
      const orgId = actor.orgId!;
      const reportId = parseUuidParam((req.params as { reportId?: string }).reportId, 'reportId');
      const body = reasonActionSchema.parse(req.body);

      const txResult = await db.transaction(async (tx) => {
        const [current] = await tx
          .select()
          .from(reports)
          .where(
            and(
              eq(reports.id, reportId),
              eq(reports.organisationId, orgId),
              isNull(reports.deletedAt),
            ),
          )
          .for('update');
        if (!current) {
          throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Report not found.');
        }
        assertStaffJurisdiction(actor, current);
        if (current.version !== body.expectedVersion) {
          throw new AppError(409, ERROR_CODES.VERSION_CONFLICT, 'Report version has changed.', {
            reportId,
            expectedVersion: body.expectedVersion,
            currentVersion: current.version,
          });
        }
        const transition = canTransition(
          current.status as ReportStatus,
          'rejected',
          actor.role!,
          { reason: body.reason },
        );
        if (!transition.allowed) {
          throw new AppError(
            transition.code === 'FORBIDDEN' ? 403 : 409,
            transition.code ?? ERROR_CODES.INVALID_TRANSITION,
            transition.message ?? 'Invalid transition.',
          );
        }

        const [updated] = await tx
          .update(reports)
          .set({
            status: 'rejected',
            version: current.version + 1,
            updatedAt: new Date(),
          })
          .where(and(eq(reports.id, reportId), eq(reports.version, current.version)))
          .returning();

        const ev = await appendReportEvent(tx, {
          organisationId: orgId,
          reportId,
          actorId: actor.userId,
          eventType: 'report.rejected',
          fromStatus: current.status,
          toStatus: 'rejected',
          reason: body.reason.trim(),
          isInternal: false,
        });

        await enqueueOutbox(tx, {
          organisationId: orgId,
          aggregateType: 'report',
          aggregateId: reportId,
          eventType: 'report.rejected',
          payload: {
            reportId,
            reportNumber: updated!.reportNumber,
            reason: body.reason.trim(),
            sourceEventId: ev.id,
          },
        });

        return { updated: updated!, ev };
      });

      await publishSseEventBestEffort(redis, {
        seq: txResult.ev.seq,
        eventType: 'report.rejected',
        reportId,
        organisationId: orgId,
        status: 'rejected',
        isInternal: false,
        createdAt: txResult.ev.createdAt.toISOString(),
      });

      return reply.send({
        id: txResult.updated.id,
        status: txResult.updated.status,
        version: txResult.updated.version,
      });
    },
  );

  app.post(
    '/reports/:reportId/cancel',
    { preHandler: [auth.requireRoles('citizen', 'officer', 'supervisor', 'org_admin')] },
    async (req, reply) => {
      const actor = req.actor!;
      const orgId = actor.orgId!;
      const reportId = parseUuidParam((req.params as { reportId?: string }).reportId, 'reportId');
      const body = reasonActionSchema.parse(req.body);

      const txResult = await db.transaction(async (tx) => {
        const [current] = await tx
          .select()
          .from(reports)
          .where(
            and(
              eq(reports.id, reportId),
              eq(reports.organisationId, orgId),
              isNull(reports.deletedAt),
            ),
          )
          .for('update');
        if (!current) {
          throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Report not found.');
        }
        if (isStaffActor(actor)) {
          assertStaffJurisdiction(actor, current);
        }
        if (current.version !== body.expectedVersion) {
          throw new AppError(409, ERROR_CODES.VERSION_CONFLICT, 'Report version has changed.', {
            reportId,
            expectedVersion: body.expectedVersion,
            currentVersion: current.version,
          });
        }
        const transition = canTransition(
          current.status as ReportStatus,
          'cancelled',
          actor.role!,
          {
            isOwner: current.reporterId === actor.userId,
            safetyCritical: current.safetyCritical,
            reason: body.reason,
          },
        );
        if (!transition.allowed) {
          throw new AppError(
            transition.code === 'FORBIDDEN' ? 403 : transition.code === 'VALIDATION_ERROR' ? 400 : 409,
            transition.code ?? ERROR_CODES.INVALID_TRANSITION,
            transition.message ?? 'Invalid transition.',
          );
        }

        // Cancel any active assignments
        await tx
          .update(assignments)
          .set({ status: 'cancelled', updatedAt: new Date() })
          .where(
            and(
              eq(assignments.organisationId, orgId),
              eq(assignments.reportId, reportId),
              inArray(assignments.status, ['assigned', 'accepted', 'in_progress']),
            ),
          );

        const [updated] = await tx
          .update(reports)
          .set({
            status: 'cancelled',
            version: current.version + 1,
            updatedAt: new Date(),
          })
          .where(and(eq(reports.id, reportId), eq(reports.version, current.version)))
          .returning();

        const ev = await appendReportEvent(tx, {
          organisationId: orgId,
          reportId,
          actorId: actor.userId,
          eventType: 'report.cancelled',
          fromStatus: current.status,
          toStatus: 'cancelled',
          reason: body.reason.trim(),
          isInternal: false,
        });

        await enqueueOutbox(tx, {
          organisationId: orgId,
          aggregateType: 'report',
          aggregateId: reportId,
          eventType: 'report.cancelled',
          payload: {
            reportId,
            reportNumber: updated!.reportNumber,
            reason: body.reason.trim(),
            sourceEventId: ev.id,
          },
        });

        return { updated: updated!, ev };
      });

      await publishSseEventBestEffort(redis, {
        seq: txResult.ev.seq,
        eventType: 'report.cancelled',
        reportId,
        organisationId: orgId,
        status: 'cancelled',
        isInternal: false,
        createdAt: txResult.ev.createdAt.toISOString(),
      });

      return reply.send({
        id: txResult.updated.id,
        status: txResult.updated.status,
        version: txResult.updated.version,
      });
    },
  );

  app.get(
    '/reports/:reportId/events',
    { preHandler: [auth.requireAuth] },
    async (req, reply) => {
      const actor = req.actor!;
      if (!actor.orgId) {
        throw new AppError(404, ERROR_CODES.NOT_FOUND, 'No active organisation.');
      }
      const orgId = actor.orgId;
      const reportId = parseUuidParam((req.params as { reportId?: string }).reportId, 'reportId');
      const query = cursorQuerySchema.parse(req.query);
      const cursor = parseSeqCursor(query.cursor);

      const [report] = await db
        .select({
          id: reports.id,
          organisationId: reports.organisationId,
          reporterId: reports.reporterId,
          status: reports.status,
        })
        .from(reports)
        .where(
          and(
            eq(reports.id, reportId),
            eq(reports.organisationId, orgId),
            isNull(reports.deletedAt),
          ),
        )
        .limit(1);

      if (!report) {
        throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Report not found.');
      }

      const { staff } = await assertCanViewReportRow(db, orgId, report, actor);

      const conditions = [
        eq(reportEvents.organisationId, orgId),
        eq(reportEvents.reportId, reportId),
      ];
      if (!staff) {
        conditions.push(eq(reportEvents.isInternal, false));
      }
      if (cursor) {
        conditions.push(gt(reportEvents.seq, cursor.seq));
      }

      const rows = await db
        .select({
          seq: reportEvents.seq,
          id: reportEvents.id,
          eventType: reportEvents.eventType,
          fromStatus: reportEvents.fromStatus,
          toStatus: reportEvents.toStatus,
          reason: reportEvents.reason,
          isInternal: reportEvents.isInternal,
          metadataJson: reportEvents.metadataJson,
          actorId: reportEvents.actorId,
          actorFullName: users.fullName,
          actorRole: memberships.role,
          createdAt: reportEvents.createdAt,
        })
        .from(reportEvents)
        .leftJoin(users, eq(reportEvents.actorId, users.id))
        .leftJoin(
          memberships,
          and(
            eq(memberships.userId, reportEvents.actorId),
            eq(memberships.organisationId, orgId),
            isNull(memberships.deletedAt),
          ),
        )
        .where(and(...conditions))
        .orderBy(asc(reportEvents.seq))
        .limit(query.limit + 1);

      const paged = buildSeqPage(rows, query.limit);
      return reply.send({
        data: paged.data.map((e) => {
          let actorName = 'System';
          let actorRole: string | null = null;
          if (e.actorId !== null) {
            if (staff) {
              actorName = e.actorFullName ?? 'System';
              actorRole = e.actorRole ?? null;
            } else if (e.actorId === actor.userId) {
              actorName = e.actorFullName ?? 'You';
              actorRole = e.actorRole ?? null;
            } else if (e.actorRole && STAFF_ROLES.includes(e.actorRole as OrgRole)) {
              actorName = 'Staff';
              actorRole = 'staff';
            } else if (e.actorRole === 'worker') {
              actorName = 'Field Worker';
              actorRole = 'worker';
            } else {
              actorName = 'Citizen';
              actorRole = 'citizen';
            }
          }
          return {
            seq: e.seq,
            id: e.id,
            eventType: e.eventType,
            fromStatus: e.fromStatus,
            toStatus: e.toStatus,
            reason: e.reason,
            isInternal: e.isInternal,
            metadata: sanitizeEventMetadataForViewer(e.metadataJson, staff),
            actorId: staff ? e.actorId : null,
            actorName,
            actorRole,
            createdAt: e.createdAt.toISOString(),
          };
        }),
        page: paged.page,
      });
    },
  );
}
