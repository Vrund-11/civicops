import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { and, desc, eq, isNull, lt, or } from 'drizzle-orm';
import { z } from 'zod';
import {
  ERROR_CODES,
  ROLE_ENUM,
  cursorQuerySchema,
  inviteUserSchema,
  updateMembershipSchema,
  uuidSchema,
} from '@civicops/contracts';
import {
  departments,
  invitations,
  memberships,
  refreshSessions,
  users,
  workerProfiles,
  zones,
} from '../../db/schema/index.js';
import { enqueueOutbox } from '../../lib/audit.js';
import { generateOpaqueToken, sha256Hex } from '../../lib/crypto.js';
import { AppError } from '../../lib/errors.js';
import {
  buildTimePage,
  parseTimeCursor,
  parseUuidParam,
  type ModuleDeps,
} from '../../lib/context.js';

const listUsersQuerySchema = cursorQuerySchema.extend({
  role: ROLE_ENUM.optional(),
  departmentId: uuidSchema.optional(),
  status: z.enum(['active', 'inactive', 'suspended']).optional(),
});

export async function registerUserRoutes(
  app: FastifyInstance,
  { db, env, auth }: ModuleDeps,
): Promise<void> {
  app.get(
    '/users',
    { preHandler: [auth.requireRoles('org_admin', 'supervisor')] },
    async (req, reply) => {
      const actor = req.actor!;
      const query = listUsersQuerySchema.parse(req.query);
      const cursor = parseTimeCursor(query.cursor);

      const conditions = [
        eq(memberships.organisationId, actor.orgId!),
        isNull(memberships.deletedAt),
        isNull(users.deletedAt),
      ];
      if (query.role) conditions.push(eq(memberships.role, query.role));
      if (query.departmentId) conditions.push(eq(memberships.departmentId, query.departmentId));
      if (query.status) conditions.push(eq(memberships.status, query.status));
      if (cursor) {
        const cursorDate = new Date(cursor.t);
        conditions.push(
          or(
            lt(memberships.createdAt, cursorDate),
            and(eq(memberships.createdAt, cursorDate), lt(memberships.id, cursor.id)),
          )!,
        );
      }

      const rows = await db
        .select({
          id: memberships.id,
          userId: users.id,
          email: users.email,
          fullName: users.fullName,
          phone: users.phone,
          userStatus: users.status,
          role: memberships.role,
          departmentId: memberships.departmentId,
          zoneId: memberships.zoneId,
          status: memberships.status,
          lastLoginAt: users.lastLoginAt,
          createdAt: memberships.createdAt,
          wpMembershipId: workerProfiles.membershipId,
          wpSkills: workerProfiles.skills,
          wpMaxActiveTasks: workerProfiles.maxActiveTasks,
          wpHomeZoneId: workerProfiles.homeZoneId,
          wpAvailable: workerProfiles.available,
          wpShiftNotes: workerProfiles.shiftNotes,
        })
        .from(memberships)
        .innerJoin(users, eq(memberships.userId, users.id))
        .leftJoin(workerProfiles, eq(workerProfiles.membershipId, memberships.id))
        .where(and(...conditions))
        .orderBy(desc(memberships.createdAt), desc(memberships.id))
        .limit(query.limit + 1);

      const page = buildTimePage(rows, query.limit);
      return reply.send({
        data: page.data.map((r) => ({
          id: r.id,
          userId: r.userId,
          email: r.email,
          fullName: r.fullName,
          phone: r.phone,
          userStatus: r.userStatus,
          role: r.role,
          departmentId: r.departmentId,
          zoneId: r.zoneId,
          status: r.status,
          lastLoginAt: r.lastLoginAt,
          createdAt: r.createdAt,
          workerProfile: r.wpMembershipId
            ? {
                skills: r.wpSkills ?? [],
                maxActiveTasks: r.wpMaxActiveTasks ?? 5,
                homeZoneId: r.wpHomeZoneId,
                available: r.wpAvailable ?? true,
                shiftNotes: r.wpShiftNotes,
              }
            : null,
        })),
        page: page.page,
      });
    },
  );

  app.post(
    '/users/invite',
    { preHandler: [auth.requireRoles('org_admin')] },
    async (req, reply) => {
      const actor = req.actor!;
      const orgId = actor.orgId!;
      const body = inviteUserSchema.parse(req.body);
      const email = body.email.trim().toLowerCase();

      if (body.departmentId) {
        const [dept] = await db
          .select({ id: departments.id })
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
      }

      if (body.zoneId) {
        const [zone] = await db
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

      const rawToken = generateOpaqueToken();
      const tokenHash = sha256Hex(rawToken);
      const inviteId = randomUUID();
      const expiresAt = new Date(Date.now() + 72 * 3600 * 1000);

      await db.transaction(async (tx) => {
        await tx.insert(invitations).values({
          id: inviteId,
          organisationId: orgId,
          email,
          role: body.role,
          departmentId: body.departmentId ?? null,
          zoneId: body.zoneId ?? null,
          tokenHash,
          invitedBy: actor.userId,
          expiresAt,
        });

        await enqueueOutbox(tx, {
          organisationId: orgId,
          aggregateType: 'invitation',
          aggregateId: inviteId,
          eventType: 'invitation.created',
          payload: {
            invitationId: inviteId,
            email,
            role: body.role,
            departmentId: body.departmentId ?? null,
            zoneId: body.zoneId ?? null,
            expiresAt: expiresAt.toISOString(),
            token: rawToken,
            isInternal: true,
          },
        });
      });

      return reply.status(201).send({
        id: inviteId,
        email,
        role: body.role,
        departmentId: body.departmentId ?? null,
        zoneId: body.zoneId ?? null,
        expiresAt: expiresAt.toISOString(),
        ...(env.NODE_ENV !== 'production' ? { invitePath: `/invite/${rawToken}` } : {}),
      });
    },
  );

  app.get(
    '/users/invitations',
    { preHandler: [auth.requireRoles('org_admin')] },
    async (req, reply) => {
      const actor = req.actor!;
      const rows = await db
        .select({
          id: invitations.id,
          email: invitations.email,
          role: invitations.role,
          departmentId: invitations.departmentId,
          zoneId: invitations.zoneId,
          acceptedAt: invitations.acceptedAt,
          expiresAt: invitations.expiresAt,
          createdAt: invitations.createdAt,
        })
        .from(invitations)
        .where(eq(invitations.organisationId, actor.orgId!))
        .orderBy(desc(invitations.createdAt))
        .limit(50);

      const nowMs = Date.now();
      return reply.send({
        data: rows.map((r) => ({
          id: r.id,
          email: r.email,
          role: r.role,
          departmentId: r.departmentId,
          zoneId: r.zoneId,
          acceptedAt: r.acceptedAt?.toISOString() ?? null,
          expiresAt: r.expiresAt.toISOString(),
          createdAt: r.createdAt.toISOString(),
          status: r.acceptedAt
            ? 'accepted'
            : r.expiresAt.getTime() <= nowMs
              ? 'expired'
              : 'pending',
        })),
      });
    },
  );

  app.post(
    '/users/invitations/:invitationId/resend',
    { preHandler: [auth.requireRoles('org_admin')] },
    async (req, reply) => {
      const actor = req.actor!;
      const orgId = actor.orgId!;
      const invitationId = parseUuidParam(
        (req.params as { invitationId?: string }).invitationId,
        'invitationId',
      );

      const [existing] = await db
        .select()
        .from(invitations)
        .where(and(eq(invitations.id, invitationId), eq(invitations.organisationId, orgId)))
        .limit(1);

      if (!existing) {
        throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Invitation not found.');
      }
      if (existing.acceptedAt) {
        throw new AppError(409, ERROR_CODES.INVALID_TRANSITION, 'Invitation has already been accepted.');
      }

      const rawToken = generateOpaqueToken();
      const tokenHash = sha256Hex(rawToken);
      const expiresAt = new Date(Date.now() + 72 * 3600 * 1000);

      await db.transaction(async (tx) => {
        await tx
          .update(invitations)
          .set({ tokenHash, expiresAt })
          .where(eq(invitations.id, invitationId));

        await enqueueOutbox(tx, {
          organisationId: orgId,
          aggregateType: 'invitation',
          aggregateId: invitationId,
          eventType: 'invitation.created',
          payload: {
            invitationId,
            email: existing.email,
            role: existing.role,
            departmentId: existing.departmentId,
            zoneId: existing.zoneId,
            expiresAt: expiresAt.toISOString(),
            token: rawToken,
            isInternal: true,
          },
        });
      });

      return reply.send({
        id: invitationId,
        expiresAt: expiresAt.toISOString(),
        ...(env.NODE_ENV !== 'production' ? { invitePath: `/invite/${rawToken}` } : {}),
      });
    },
  );

  app.delete(
    '/users/invitations/:invitationId',
    { preHandler: [auth.requireRoles('org_admin')] },
    async (req, reply) => {
      const actor = req.actor!;
      const orgId = actor.orgId!;
      const invitationId = parseUuidParam(
        (req.params as { invitationId?: string }).invitationId,
        'invitationId',
      );

      const [existing] = await db
        .select({ id: invitations.id, acceptedAt: invitations.acceptedAt })
        .from(invitations)
        .where(and(eq(invitations.id, invitationId), eq(invitations.organisationId, orgId)))
        .limit(1);

      if (!existing) {
        throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Invitation not found.');
      }
      if (existing.acceptedAt) {
        throw new AppError(409, ERROR_CODES.INVALID_TRANSITION, 'Cannot revoke an accepted invitation.');
      }

      await db.delete(invitations).where(eq(invitations.id, invitationId));
      return reply.status(204).send();
    },
  );

  app.patch(
    '/users/:userId/membership',
    { preHandler: [auth.requireRoles('org_admin')] },
    async (req, reply) => {
      const actor = req.actor!;
      const orgId = actor.orgId!;
      const userId = parseUuidParam((req.params as { userId?: string }).userId, 'userId');
      const body = updateMembershipSchema.parse(req.body);

      if (body.departmentId) {
        const [dept] = await db
          .select({ id: departments.id })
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
      }

      if (body.zoneId) {
        const [zone] = await db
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

      const updated = await db.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(memberships)
          .where(
            and(
              eq(memberships.organisationId, orgId),
              eq(memberships.userId, userId),
              isNull(memberships.deletedAt),
            ),
          )
          .limit(1);

        if (!existing) {
          throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Membership not found.');
        }

        const nextRole = body.role ?? existing.role;
        const nextStatus = body.status ?? existing.status;
        const nextDeptId =
          body.departmentId === undefined ? existing.departmentId : body.departmentId;
        const nextZoneId = body.zoneId === undefined ? existing.zoneId : body.zoneId;

        const [row] = await tx
          .update(memberships)
          .set({
            role: nextRole,
            departmentId: nextDeptId,
            zoneId: nextZoneId,
            status: nextStatus,
            updatedAt: new Date(),
          })
          .where(eq(memberships.id, existing.id))
          .returning();

        // Ensure worker profile exists if promoted to worker
        if (nextRole === 'worker') {
          await tx
            .insert(workerProfiles)
            .values({
              membershipId: existing.id,
              organisationId: orgId,
              skills: [],
              maxActiveTasks: 5,
              homeZoneId: nextZoneId,
              available: true,
            })
            .onConflictDoNothing();
        }

        // Revoke refresh sessions on suspend/inactive or role change
        const shouldRevoke =
          (body.status !== undefined && body.status !== 'active') ||
          (body.role !== undefined && body.role !== existing.role);

        if (shouldRevoke) {
          await tx
            .update(refreshSessions)
            .set({ revokedAt: new Date(), revokedReason: 'admin_revoke' })
            .where(
              and(
                eq(refreshSessions.userId, userId),
                eq(refreshSessions.organisationId, orgId),
                isNull(refreshSessions.revokedAt),
              ),
            );
        }

        return { row: row!, sessionsRevoked: shouldRevoke };
      });

      return reply.send({
        id: updated.row.id,
        userId: updated.row.userId,
        role: updated.row.role,
        departmentId: updated.row.departmentId,
        zoneId: updated.row.zoneId,
        status: updated.row.status,
        sessionsRevoked: updated.sessionsRevoked,
        updatedAt: updated.row.updatedAt.toISOString(),
      });
    },
  );
}
