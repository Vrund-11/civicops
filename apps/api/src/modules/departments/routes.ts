import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  ERROR_CODES,
  createDepartmentSchema,
  departmentCategoryRulesSchema,
  departmentSlaRulesSchema,
} from '@civicops/contracts';
import { departments, memberships, reports } from '../../db/schema/index.js';
import { AppError, isPgErrorCode } from '../../lib/errors.js';
import { parseUuidParam, type ModuleDeps } from '../../lib/context.js';

const updateDepartmentSchema = z.object({
  name: z.string().min(2).max(120).optional(),
  code: z
    .string()
    .min(2)
    .max(32)
    .regex(/^[A-Z0-9_]+$/)
    .optional(),
  categoryRules: departmentCategoryRulesSchema.optional(),
  slaRules: departmentSlaRulesSchema.optional(),
  active: z.boolean().optional(),
});

export async function registerDepartmentRoutes(
  app: FastifyInstance,
  { db, auth }: ModuleDeps,
): Promise<void> {
  app.get('/departments', { preHandler: [auth.requireAuth] }, async (req, reply) => {
    const actor = req.actor!;
    if (!actor.orgId) {
      throw new AppError(404, ERROR_CODES.NOT_FOUND, 'No active organisation.');
    }

    const rows = await db
      .select({
        id: departments.id,
        name: departments.name,
        code: departments.code,
        categoryRules: departments.categoryRulesJson,
        slaRules: departments.slaRulesJson,
        active: departments.active,
        createdAt: departments.createdAt,
        updatedAt: departments.updatedAt,
      })
      .from(departments)
      .where(and(eq(departments.organisationId, actor.orgId), isNull(departments.deletedAt)))
      .orderBy(asc(departments.name));

    return reply.send({ data: rows });
  });

  app.post(
    '/departments',
    { preHandler: [auth.requireRoles('org_admin')] },
    async (req, reply) => {
      const actor = req.actor!;
      const body = createDepartmentSchema.parse(req.body);

      try {
        const [created] = await db
          .insert(departments)
          .values({
            id: randomUUID(),
            organisationId: actor.orgId!,
            name: body.name.trim(),
            code: body.code,
            categoryRulesJson: body.categoryRules,
            slaRulesJson: body.slaRules,
            active: true,
          })
          .returning({
            id: departments.id,
            name: departments.name,
            code: departments.code,
            categoryRules: departments.categoryRulesJson,
            slaRules: departments.slaRulesJson,
            active: departments.active,
            createdAt: departments.createdAt,
            updatedAt: departments.updatedAt,
          });

        return reply.status(201).send(created);
      } catch (err) {
        if (isPgErrorCode(err, '23505')) {
          throw new AppError(
            409,
            ERROR_CODES.VALIDATION_ERROR,
            `Department code "${body.code}" already exists.`,
          );
        }
        throw err;
      }
    },
  );

  app.patch(
    '/departments/:departmentId',
    { preHandler: [auth.requireRoles('org_admin', 'supervisor')] },
    async (req, reply) => {
      const actor = req.actor!;
      const departmentId = parseUuidParam(
        (req.params as { departmentId?: string }).departmentId,
        'departmentId',
      );
      const body = updateDepartmentSchema.parse(req.body);

      if (actor.role === 'supervisor') {
        const nonSlaChanged =
          body.name !== undefined ||
          body.code !== undefined ||
          body.categoryRules !== undefined ||
          body.active !== undefined;
        if (nonSlaChanged) {
          throw new AppError(
            403,
            ERROR_CODES.FORBIDDEN,
            'Supervisors may only update department SLA rules.',
          );
        }
      }

      const [existing] = await db
        .select()
        .from(departments)
        .where(
          and(
            eq(departments.id, departmentId),
            eq(departments.organisationId, actor.orgId!),
            isNull(departments.deletedAt),
          ),
        )
        .limit(1);

      if (!existing) {
        throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Department not found.');
      }

      try {
        const [updated] = await db
          .update(departments)
          .set({
            name: body.name?.trim() ?? existing.name,
            code: body.code ?? existing.code,
            categoryRulesJson: body.categoryRules ?? existing.categoryRulesJson,
            slaRulesJson: body.slaRules ?? existing.slaRulesJson,
            active: body.active ?? existing.active,
            updatedAt: new Date(),
          })
          .where(eq(departments.id, departmentId))
          .returning({
            id: departments.id,
            name: departments.name,
            code: departments.code,
            categoryRules: departments.categoryRulesJson,
            slaRules: departments.slaRulesJson,
            active: departments.active,
            createdAt: departments.createdAt,
            updatedAt: departments.updatedAt,
          });

        return reply.send(updated);
      } catch (err) {
        if (isPgErrorCode(err, '23505')) {
          throw new AppError(
            409,
            ERROR_CODES.VALIDATION_ERROR,
            `Department code "${body.code}" already exists.`,
          );
        }
        throw err;
      }
    },
  );

  app.delete(
    '/departments/:departmentId',
    { preHandler: [auth.requireRoles('org_admin')] },
    async (req, reply) => {
      const actor = req.actor!;
      const orgId = actor.orgId!;
      const departmentId = parseUuidParam(
        (req.params as { departmentId?: string }).departmentId,
        'departmentId',
      );

      const [existing] = await db
        .select({ id: departments.id })
        .from(departments)
        .where(
          and(
            eq(departments.id, departmentId),
            eq(departments.organisationId, orgId),
            isNull(departments.deletedAt),
          ),
        )
        .limit(1);

      if (!existing) {
        throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Department not found.');
      }

      const [reportCount] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(reports)
        .where(
          and(
            eq(reports.organisationId, orgId),
            eq(reports.departmentId, departmentId),
            isNull(reports.deletedAt),
          ),
        );
      const [memberCount] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(memberships)
        .where(
          and(
            eq(memberships.organisationId, orgId),
            eq(memberships.departmentId, departmentId),
            isNull(memberships.deletedAt),
          ),
        );

      if ((reportCount?.count ?? 0) > 0 || (memberCount?.count ?? 0) > 0) {
        throw new AppError(
          409,
          ERROR_CODES.VALIDATION_ERROR,
          'Cannot delete department that has active members or reports.',
        );
      }

      await db
        .update(departments)
        .set({ deletedAt: new Date(), active: false, updatedAt: new Date() })
        .where(eq(departments.id, departmentId));

      return reply.status(204).send();
    },
  );
}
