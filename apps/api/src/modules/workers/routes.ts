import type { FastifyInstance } from 'fastify';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { ERROR_CODES, updateWorkerProfileSchema } from '@civicops/contracts';
import {
  assignments,
  memberships,
  reports,
  users,
  workerProfiles,
  zones,
} from '../../db/schema/index.js';
import { AppError } from '../../lib/errors.js';
import { parseUuidParam, type ModuleDeps } from '../../lib/context.js';

export async function registerWorkerRoutes(
  app: FastifyInstance,
  { db, auth }: ModuleDeps,
): Promise<void> {
  app.get(
    '/workers',
    { preHandler: [auth.requireRoles('officer', 'supervisor', 'org_admin')] },
    async (req, reply) => {
      const actor = req.actor!;
      const orgId = actor.orgId!;

      const rows = await db
        .select({
          workerId: users.id,
          membershipId: memberships.id,
          fullName: users.fullName,
          email: users.email,
          departmentId: memberships.departmentId,
          homeZoneId: workerProfiles.homeZoneId,
          skills: workerProfiles.skills,
          maxActiveTasks: workerProfiles.maxActiveTasks,
          available: workerProfiles.available,
          lastLat: workerProfiles.lastLat,
          lastLng: workerProfiles.lastLng,
          shiftNotes: workerProfiles.shiftNotes,
          status: memberships.status,
          activeTasks: sql<number>`COALESCE((
            SELECT count(*)::int FROM ${assignments} a
            WHERE a.organisation_id = ${orgId}
              AND a.worker_id = ${users.id}
              AND a.status IN ('assigned', 'accepted', 'in_progress')
          ), 0)`,
        })
        .from(memberships)
        .innerJoin(users, eq(memberships.userId, users.id))
        .leftJoin(workerProfiles, eq(workerProfiles.membershipId, memberships.id))
        .where(
          and(
            eq(memberships.organisationId, orgId),
            eq(memberships.role, 'worker'),
            isNull(memberships.deletedAt),
            isNull(users.deletedAt),
          ),
        );

      return reply.send({
        data: rows.map((r) => ({
          workerId: r.workerId,
          membershipId: r.membershipId,
          fullName: r.fullName,
          email: r.email,
          departmentId: r.departmentId,
          homeZoneId: r.homeZoneId,
          skills: r.skills ?? [],
          maxActiveTasks: r.maxActiveTasks ?? 5,
          activeTasks: r.activeTasks,
          available: r.available ?? true,
          lastLat: r.lastLat,
          lastLng: r.lastLng,
          shiftNotes: r.shiftNotes,
          status: r.status,
        })),
      });
    },
  );

  app.patch(
    '/workers/:workerId/profile',
    { preHandler: [auth.requireRoles('org_admin', 'supervisor', 'worker')] },
    async (req, reply) => {
      const actor = req.actor!;
      const orgId = actor.orgId!;
      const workerId = parseUuidParam((req.params as { workerId?: string }).workerId, 'workerId');
      const body = updateWorkerProfileSchema.parse(req.body);

      if (actor.role === 'worker') {
        if (actor.userId !== workerId) {
          throw new AppError(
            403,
            ERROR_CODES.FORBIDDEN,
            'Workers may only update their own availability.',
          );
        }
        const nonAvailabilityChanged =
          body.skills !== undefined ||
          body.maxActiveTasks !== undefined ||
          body.homeZoneId !== undefined ||
          body.shiftNotes !== undefined;
        if (nonAvailabilityChanged) {
          throw new AppError(
            403,
            ERROR_CODES.FORBIDDEN,
            'Workers may only toggle their own availability flag.',
          );
        }
      }

      const [membership] = await db
        .select()
        .from(memberships)
        .where(
          and(
            eq(memberships.organisationId, orgId),
            eq(memberships.userId, workerId),
            eq(memberships.role, 'worker'),
            isNull(memberships.deletedAt),
          ),
        )
        .limit(1);

      if (!membership) {
        throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Worker not found.');
      }

      if (body.homeZoneId) {
        const [zone] = await db
          .select({ id: zones.id })
          .from(zones)
          .where(
            and(
              eq(zones.id, body.homeZoneId),
              eq(zones.organisationId, orgId),
              isNull(zones.deletedAt),
            ),
          )
          .limit(1);
        if (!zone) {
          throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Zone not found.');
        }
      }

      const [existing] = await db
        .select()
        .from(workerProfiles)
        .where(eq(workerProfiles.membershipId, membership.id))
        .limit(1);

      const nextValues = {
        skills: body.skills ?? existing?.skills ?? [],
        maxActiveTasks: body.maxActiveTasks ?? existing?.maxActiveTasks ?? 5,
        homeZoneId:
          body.homeZoneId === undefined ? (existing?.homeZoneId ?? null) : body.homeZoneId,
        available: body.available ?? existing?.available ?? true,
        shiftNotes:
          body.shiftNotes === undefined ? (existing?.shiftNotes ?? null) : body.shiftNotes,
        updatedAt: new Date(),
      };

      const [saved] = existing
        ? await db
            .update(workerProfiles)
            .set(nextValues)
            .where(eq(workerProfiles.membershipId, membership.id))
            .returning()
        : await db
            .insert(workerProfiles)
            .values({
              membershipId: membership.id,
              organisationId: orgId,
              ...nextValues,
            })
            .returning();

      return reply.send({
        workerId,
        membershipId: membership.id,
        skills: saved!.skills,
        maxActiveTasks: saved!.maxActiveTasks,
        homeZoneId: saved!.homeZoneId,
        available: saved!.available,
        shiftNotes: saved!.shiftNotes,
        updatedAt: saved!.updatedAt.toISOString(),
      });
    },
  );

  app.get(
    '/workers/:workerId/workload',
    { preHandler: [auth.requireRoles('officer', 'supervisor', 'org_admin', 'worker')] },
    async (req, reply) => {
      const actor = req.actor!;
      const orgId = actor.orgId!;
      const workerId = parseUuidParam((req.params as { workerId?: string }).workerId, 'workerId');

      if (actor.role === 'worker' && actor.userId !== workerId) {
        throw new AppError(
          403,
          ERROR_CODES.FORBIDDEN,
          'Workers may only view their own workload.',
        );
      }

      const [membership] = await db
        .select({ id: memberships.id, userId: memberships.userId })
        .from(memberships)
        .where(
          and(
            eq(memberships.organisationId, orgId),
            eq(memberships.userId, workerId),
            eq(memberships.role, 'worker'),
            isNull(memberships.deletedAt),
          ),
        )
        .limit(1);

      if (!membership) {
        throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Worker not found.');
      }

      const [profile] = await db
        .select({ maxActiveTasks: workerProfiles.maxActiveTasks, available: workerProfiles.available })
        .from(workerProfiles)
        .where(eq(workerProfiles.membershipId, membership.id))
        .limit(1);

      const [counts] = await db
        .select({
          activeCount: sql<number>`count(*) FILTER (WHERE ${assignments.status} IN ('assigned','accepted','in_progress'))::int`,
          completedCount: sql<number>`count(*) FILTER (WHERE ${assignments.status} = 'completed')::int`,
          rejectedCount: sql<number>`count(*) FILTER (WHERE ${assignments.status} = 'rejected')::int`,
          avgCompletionSeconds: sql<number | null>`avg(EXTRACT(EPOCH FROM (${assignments.completedAt} - ${assignments.startedAt}))) FILTER (WHERE ${assignments.status} = 'completed' AND ${assignments.startedAt} IS NOT NULL AND ${assignments.completedAt} IS NOT NULL)`,
        })
        .from(assignments)
        .where(and(eq(assignments.organisationId, orgId), eq(assignments.workerId, workerId)));

      const [overdueRow] = await db
        .select({
          overdueCount: sql<number>`count(*)::int`,
        })
        .from(assignments)
        .innerJoin(reports, eq(assignments.reportId, reports.id))
        .where(
          and(
            eq(assignments.organisationId, orgId),
            eq(assignments.workerId, workerId),
            inArray(assignments.status, ['assigned', 'accepted', 'in_progress']),
            sql`${reports.dueAt} IS NOT NULL AND ${reports.dueAt} < now()`,
          ),
        );

      return reply.send({
        workerId,
        available: profile?.available ?? true,
        maxActiveTasks: profile?.maxActiveTasks ?? 5,
        activeCount: counts?.activeCount ?? 0,
        completedCount: counts?.completedCount ?? 0,
        rejectedCount: counts?.rejectedCount ?? 0,
        overdueCount: overdueRow?.overdueCount ?? 0,
        avgCompletionSeconds:
          counts?.avgCompletionSeconds !== null && counts?.avgCompletionSeconds !== undefined
            ? Math.round(Number(counts.avgCompletionSeconds))
            : null,
      });
    },
  );
}
