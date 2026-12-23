import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { and, desc, eq, gte, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  ERROR_CODES,
  cursorQuerySchema,
  mergeReportSchema,
} from '@civicops/contracts';
import {
  assignments,
  reportMerges,
  reports,
  users,
} from '../../db/schema/index.js';
import {
  appendReportEvent,
  enqueueOutbox,
  getOrgSettings,
  publishSseEventBestEffort,
} from '../../lib/audit.js';
import { AppError } from '../../lib/errors.js';
import { computeBoundingBox, haversineDistanceMeters } from '../../lib/geo.js';
import { withIdempotency } from '../../lib/idempotency.js';
import { assertStaffJurisdiction } from '../../lib/projection.js';
import { buildTimePage, parseTimeCursor, parseUuidParam, type ModuleDeps } from '../../lib/context.js';

const extendedMergeSchema = mergeReportSchema.extend({
  elevateCanonicalSafetyCritical: z.boolean().optional(),
  similarityScore: z.number().min(0).max(1).optional(),
});

export async function registerDeduplicationRoutes(
  app: FastifyInstance,
  { db, redis, auth }: ModuleDeps,
): Promise<void> {
  app.get(
    '/reports/:reportId/duplicates',
    { preHandler: [auth.requireRoles('officer', 'supervisor', 'org_admin')] },
    async (req, reply) => {
      const actor = req.actor!;
      const orgId = actor.orgId!;
      const reportId = parseUuidParam((req.params as { reportId?: string }).reportId, 'reportId');

      const [source] = await db
        .select()
        .from(reports)
        .where(
          and(
            eq(reports.id, reportId),
            eq(reports.organisationId, orgId),
            isNull(reports.deletedAt),
          ),
        )
        .limit(1);

      if (!source) {
        throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Report not found.');
      }
      assertStaffJurisdiction(actor, source);

      const settings = await getOrgSettings(db, orgId);
      const radiusMeters = settings.duplicate_radius_meters;
      const windowDate = new Date(
        source.createdAt.getTime() - settings.duplicate_window_days * 86400 * 1000,
      );
      const sourceText = `${source.title} ${source.description}`;
      const sourceTextLower = sourceText.toLowerCase();
      const sourceHasCoords = source.latitude !== null && source.longitude !== null;

      const conditions = [
        eq(reports.organisationId, orgId),
        ne(reports.id, source.id),
        isNull(reports.deletedAt),
        isNull(reports.canonicalReportId),
        sql`${reports.status} NOT IN ('verified','rejected','cancelled')`,
        gte(reports.createdAt, windowDate),
      ];

      if (sourceHasCoords) {
        const bbox = computeBoundingBox(source.latitude!, source.longitude!, radiusMeters);
        conditions.push(
          sql`(
            (${reports.latitude} IS NOT NULL AND ${reports.latitude} BETWEEN ${bbox.minLat} AND ${bbox.maxLat} AND ${reports.longitude} BETWEEN ${bbox.minLng} AND ${bbox.maxLng})
            OR (${reports.latitude} IS NULL AND ${reports.category} = ${source.category}${source.zoneId ? sql` AND ${reports.zoneId} = ${source.zoneId}` : sql``})
          )`,
        );
      } else {
        conditions.push(eq(reports.category, source.category));
        if (source.zoneId) {
          conditions.push(eq(reports.zoneId, source.zoneId));
        }
      }

      const rows = await db
        .select({
          id: reports.id,
          reportNumber: reports.reportNumber,
          title: reports.title,
          category: reports.category,
          priority: reports.priority,
          status: reports.status,
          safetyCritical: reports.safetyCritical,
          zoneId: reports.zoneId,
          latitude: reports.latitude,
          longitude: reports.longitude,
          locationText: reports.locationText,
          createdAt: reports.createdAt,
          ftsRank: sql<number>`ts_rank_cd(search_tsv, plainto_tsquery('english', ${sourceText}))`,
          trgmSim: sql<number>`similarity(lower(${reports.title} || ' ' || ${reports.description}), ${sourceTextLower})`,
        })
        .from(reports)
        .where(and(...conditions))
        .limit(50);

      const candidates = rows
        .map((c) => {
          const bothHaveCoords =
            sourceHasCoords && c.latitude !== null && c.longitude !== null;
          let distanceMeters: number | null = null;
          let geoScore = 0;

          if (bothHaveCoords) {
            distanceMeters = Math.round(
              haversineDistanceMeters(
                source.latitude!,
                source.longitude!,
                c.latitude!,
                c.longitude!,
              ),
            );
            if (distanceMeters > radiusMeters) return null;
            geoScore = Math.max(0, 1 - distanceMeters / radiusMeters);
          } else {
            const sameZone = Boolean(source.zoneId && c.zoneId && source.zoneId === c.zoneId);
            geoScore = sameZone ? 0.4 : 0;
          }

          const ftsNorm = Math.min(1, Number(c.ftsRank ?? 0) / 0.5);
          const trgmSim = Math.max(0, Math.min(1, Number(c.trgmSim ?? 0)));
          const textScore = 0.5 * ftsNorm + 0.5 * trgmSim;
          const categoryBonus = c.category === source.category ? 0.15 : 0;
          const similarityScore =
            Math.round((0.45 * geoScore + 0.4 * textScore + categoryBonus) * 1000) / 1000;

          if (similarityScore < 0.45) return null;

          return {
            reportId: c.id,
            reportNumber: c.reportNumber,
            title: c.title,
            category: c.category,
            priority: c.priority,
            status: c.status,
            safetyCritical: c.safetyCritical,
            locationText: c.locationText,
            distanceMeters,
            similarityScore,
            highSimilarity: similarityScore >= 0.7,
            createdAt: c.createdAt.toISOString(),
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null)
        .sort((a, b) => b.similarityScore - a.similarityScore)
        .slice(0, 10);

      return reply.send({
        sourceReportId: source.id,
        radiusMeters,
        windowDays: settings.duplicate_window_days,
        candidates,
      });
    },
  );

  app.post(
    '/reports/:reportId/merge',
    { preHandler: [auth.requireRoles('officer', 'supervisor', 'org_admin')] },
    async (req, reply) => {
      const actor = req.actor!;
      const orgId = actor.orgId!;
      const sourceReportId = parseUuidParam(
        (req.params as { reportId?: string }).reportId,
        'reportId',
      );
      const body = extendedMergeSchema.parse(req.body);
      const canonicalReportId = body.canonicalReportId;

      if (sourceReportId === canonicalReportId) {
        throw new AppError(
          400,
          ERROR_CODES.VALIDATION_ERROR,
          'Cannot merge a report into itself.',
        );
      }

      const outcome = await withIdempotency(db, req, reply, body, async (tx) => {
        // Deadlock-free lock order: sorted ascending UUID
        const orderedIds = [sourceReportId, canonicalReportId].sort((a, b) =>
          a.localeCompare(b),
        );
        const lockedRows = await tx
          .select()
          .from(reports)
          .where(
            and(
              eq(reports.organisationId, orgId),
              inArray(reports.id, orderedIds),
              isNull(reports.deletedAt),
            ),
          )
          .orderBy(reports.id)
          .for('update');

        const source = lockedRows.find((r) => r.id === sourceReportId);
        const canonical = lockedRows.find((r) => r.id === canonicalReportId);

        if (!source || !canonical) {
          throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Source or canonical report not found.');
        }
        assertStaffJurisdiction(actor, source);

        if (source.version !== body.expectedVersion) {
          throw new AppError(409, ERROR_CODES.VERSION_CONFLICT, 'Source report version changed.', {
            reportId: source.id,
            expectedVersion: body.expectedVersion,
            currentVersion: source.version,
          });
        }

        if (source.canonicalReportId !== null || canonical.canonicalReportId !== null) {
          throw new AppError(
            409,
            ERROR_CODES.INVALID_TRANSITION,
            'One of the reports has already been merged.',
            { reason: 'ALREADY_MERGED' },
          );
        }

        if (['verified', 'rejected', 'cancelled'].includes(source.status)) {
          throw new AppError(
            409,
            ERROR_CODES.INVALID_TRANSITION,
            `Source report in status "${source.status}" cannot be merged.`,
            { reason: 'INVALID_MERGE_STATE' },
          );
        }

        if (['rejected', 'cancelled'].includes(canonical.status)) {
          throw new AppError(
            409,
            ERROR_CODES.INVALID_TRANSITION,
            `Canonical report in status "${canonical.status}" cannot receive merges.`,
            { reason: 'INVALID_MERGE_STATE' },
          );
        }

        // Safety-critical guard
        if (source.safetyCritical && !canonical.safetyCritical) {
          const canElevate =
            (actor.role === 'supervisor' || actor.role === 'org_admin') &&
            Boolean(body.elevateCanonicalSafetyCritical);
          if (!canElevate) {
            throw new AppError(
              403,
              ERROR_CODES.FORBIDDEN,
              'Merging a safety-critical report into a non-safety-critical report requires supervisor/org_admin with elevateCanonicalSafetyCritical=true.',
            );
          }
          await tx
            .update(reports)
            .set({
              safetyCritical: true,
              version: canonical.version + 1,
              updatedAt: new Date(),
            })
            .where(eq(reports.id, canonical.id));
        }

        const now = new Date();
        // Cancel any active assignments on source
        await tx
          .update(assignments)
          .set({ status: 'cancelled', updatedAt: now })
          .where(
            and(
              eq(assignments.organisationId, orgId),
              eq(assignments.reportId, source.id),
              inArray(assignments.status, ['assigned', 'accepted', 'in_progress']),
            ),
          );

        // Mark source cancelled pointing to canonical
        await tx
          .update(reports)
          .set({
            status: 'cancelled',
            canonicalReportId: canonical.id,
            version: source.version + 1,
            updatedAt: now,
          })
          .where(eq(reports.id, source.id));

        await tx.insert(reportMerges).values({
          id: randomUUID(),
          organisationId: orgId,
          sourceReportId: source.id,
          canonicalReportId: canonical.id,
          mergedBy: actor.userId,
          similarityScore: body.similarityScore ?? null,
          reason: body.reason.trim(),
        });

        const srcEv = await appendReportEvent(tx, {
          organisationId: orgId,
          reportId: source.id,
          actorId: actor.userId,
          eventType: 'report.merged_into_canonical',
          fromStatus: source.status,
          toStatus: 'cancelled',
          reason: body.reason.trim(),
          isInternal: false,
          metadata: {
            canonicalReportId: canonical.id,
            canonicalReportNumber: canonical.reportNumber,
          },
        });

        const canonEv = await appendReportEvent(tx, {
          organisationId: orgId,
          reportId: canonical.id,
          actorId: actor.userId,
          eventType: 'report.duplicate_merged',
          fromStatus: canonical.status,
          toStatus: canonical.status,
          reason: body.reason.trim(),
          isInternal: true,
          metadata: {
            sourceReportId: source.id,
            sourceReportNumber: source.reportNumber,
          },
        });

        await enqueueOutbox(tx, {
          organisationId: orgId,
          aggregateType: 'report',
          aggregateId: source.id,
          eventType: 'report.merged',
          payload: {
            sourceReportId: source.id,
            sourceReportNumber: source.reportNumber,
            canonicalReportId: canonical.id,
            canonicalReportNumber: canonical.reportNumber,
            reason: body.reason.trim(),
            sourceEventId: srcEv.id,
          },
        });

        return {
          statusCode: 200,
          body: {
            sourceReportId: source.id,
            canonicalReportId: canonical.id,
            sourceStatus: 'cancelled' as const,
            canonicalUrl: `/api/v1/reports/${canonical.id}`,
          },
          afterCommit: async () => {
            await publishSseEventBestEffort(redis, {
              seq: srcEv.seq,
              eventType: 'report.merged_into_canonical',
              reportId: source.id,
              organisationId: orgId,
              status: 'cancelled',
              isInternal: false,
              createdAt: srcEv.createdAt.toISOString(),
            });
            await publishSseEventBestEffort(redis, {
              seq: canonEv.seq,
              eventType: 'report.duplicate_merged',
              reportId: canonical.id,
              organisationId: orgId,
              isInternal: true,
              createdAt: canonEv.createdAt.toISOString(),
            });
          },
        };
      });

      return reply.status(outcome.statusCode).send(outcome.body);
    },
  );

  app.get(
    '/merges',
    { preHandler: [auth.requireRoles('officer', 'supervisor', 'org_admin')] },
    async (req, reply) => {
      const actor = req.actor!;
      const orgId = actor.orgId!;
      const query = cursorQuerySchema.parse(req.query);
      const cursor = parseTimeCursor(query.cursor);

      const conditions = [eq(reportMerges.organisationId, orgId)];
      if (cursor) {
        const cursorDate = new Date(cursor.t);
        conditions.push(
          or(
            lt(reportMerges.createdAt, cursorDate),
            and(eq(reportMerges.createdAt, cursorDate), lt(reportMerges.id, cursor.id)),
          )!,
        );
      }

      const rows = await db
        .select({
          id: reportMerges.id,
          sourceReportId: reportMerges.sourceReportId,
          canonicalReportId: reportMerges.canonicalReportId,
          mergedBy: reportMerges.mergedBy,
          mergedByName: users.fullName,
          similarityScore: reportMerges.similarityScore,
          reason: reportMerges.reason,
          createdAt: reportMerges.createdAt,
        })
        .from(reportMerges)
        .leftJoin(users, eq(reportMerges.mergedBy, users.id))
        .where(and(...conditions))
        .orderBy(desc(reportMerges.createdAt), desc(reportMerges.id))
        .limit(query.limit + 1);

      const paged = buildTimePage(rows, query.limit);
      const reportIds = Array.from(
        new Set(paged.data.flatMap((r) => [r.sourceReportId, r.canonicalReportId])),
      );
      const numById = new Map<string, { reportNumber: string; title: string }>();
      if (reportIds.length > 0) {
        const repRows = await db
          .select({ id: reports.id, reportNumber: reports.reportNumber, title: reports.title })
          .from(reports)
          .where(and(eq(reports.organisationId, orgId), inArray(reports.id, reportIds)));
        for (const r of repRows) numById.set(r.id, { reportNumber: r.reportNumber, title: r.title });
      }

      return reply.send({
        data: paged.data.map((r) => ({
          id: r.id,
          sourceReportId: r.sourceReportId,
          sourceReportNumber: numById.get(r.sourceReportId)?.reportNumber ?? null,
          sourceTitle: numById.get(r.sourceReportId)?.title ?? null,
          canonicalReportId: r.canonicalReportId,
          canonicalReportNumber: numById.get(r.canonicalReportId)?.reportNumber ?? null,
          canonicalTitle: numById.get(r.canonicalReportId)?.title ?? null,
          mergedBy: r.mergedBy,
          mergedByName: r.mergedByName ?? null,
          similarityScore: r.similarityScore,
          reason: r.reason,
          createdAt: r.createdAt.toISOString(),
        })),
        page: paged.page,
      });
    },
  );
}
