import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { ERROR_CODES, createZoneSchema } from '@civicops/contracts';
import { reports, workerProfiles, zones } from '../../db/schema/index.js';
import { AppError, isPgErrorCode } from '../../lib/errors.js';
import { extractGeometryBounds } from '../../lib/geo.js';
import { parseUuidParam, type ModuleDeps } from '../../lib/context.js';

const flexCreateZoneSchema = createZoneSchema.partial({
  minLat: true,
  maxLat: true,
  minLng: true,
  maxLng: true,
  centroidLat: true,
  centroidLng: true,
});

const updateZoneSchema = z.object({
  name: z.string().min(2).max(120).optional(),
  code: z
    .string()
    .min(2)
    .max(32)
    .regex(/^[A-Z0-9_-]+$/)
    .optional(),
  boundaryGeometry: z.record(z.unknown()).optional(),
  active: z.boolean().optional(),
});

export async function registerZoneRoutes(
  app: FastifyInstance,
  { db, auth }: ModuleDeps,
): Promise<void> {
  app.get('/zones', { preHandler: [auth.requireAuth] }, async (req, reply) => {
    const actor = req.actor!;
    if (!actor.orgId) {
      throw new AppError(404, ERROR_CODES.NOT_FOUND, 'No active organisation.');
    }

    const rows = await db
      .select({
        id: zones.id,
        name: zones.name,
        code: zones.code,
        boundaryGeometry: zones.boundaryGeometry,
        minLat: zones.minLat,
        maxLat: zones.maxLat,
        minLng: zones.minLng,
        maxLng: zones.maxLng,
        centroidLat: zones.centroidLat,
        centroidLng: zones.centroidLng,
        active: zones.active,
        createdAt: zones.createdAt,
        updatedAt: zones.updatedAt,
      })
      .from(zones)
      .where(and(eq(zones.organisationId, actor.orgId), isNull(zones.deletedAt)))
      .orderBy(asc(zones.name));

    return reply.send({ data: rows });
  });

  app.post('/zones', { preHandler: [auth.requireRoles('org_admin')] }, async (req, reply) => {
    const actor = req.actor!;
    const body = flexCreateZoneSchema.parse(req.body);

    const hasExplicitBounds =
      body.minLat !== undefined &&
      body.maxLat !== undefined &&
      body.minLng !== undefined &&
      body.maxLng !== undefined &&
      body.centroidLat !== undefined &&
      body.centroidLng !== undefined;

    const bounds = extractGeometryBounds(
      body.boundaryGeometry,
      hasExplicitBounds
        ? {
            minLat: body.minLat!,
            maxLat: body.maxLat!,
            minLng: body.minLng!,
            maxLng: body.maxLng!,
            centroidLat: body.centroidLat!,
            centroidLng: body.centroidLng!,
          }
        : undefined,
    );

    if (!bounds || bounds.minLat > bounds.maxLat || bounds.minLng > bounds.maxLng) {
      throw new AppError(
        400,
        ERROR_CODES.VALIDATION_ERROR,
        'Unable to derive valid bounding box from boundaryGeometry.',
      );
    }

    try {
      const [created] = await db
        .insert(zones)
        .values({
          id: randomUUID(),
          organisationId: actor.orgId!,
          name: body.name.trim(),
          code: body.code,
          boundaryGeometry: body.boundaryGeometry,
          minLat: bounds.minLat,
          maxLat: bounds.maxLat,
          minLng: bounds.minLng,
          maxLng: bounds.maxLng,
          centroidLat: bounds.centroidLat,
          centroidLng: bounds.centroidLng,
          active: true,
        })
        .returning({
          id: zones.id,
          name: zones.name,
          code: zones.code,
          boundaryGeometry: zones.boundaryGeometry,
          minLat: zones.minLat,
          maxLat: zones.maxLat,
          minLng: zones.minLng,
          maxLng: zones.maxLng,
          centroidLat: zones.centroidLat,
          centroidLng: zones.centroidLng,
          active: zones.active,
          createdAt: zones.createdAt,
          updatedAt: zones.updatedAt,
        });

      return reply.status(201).send(created);
    } catch (err) {
      if (isPgErrorCode(err, '23505')) {
        throw new AppError(
          409,
          ERROR_CODES.VALIDATION_ERROR,
          `Zone code "${body.code}" already exists.`,
        );
      }
      throw err;
    }
  });

  app.patch(
    '/zones/:zoneId',
    { preHandler: [auth.requireRoles('org_admin')] },
    async (req, reply) => {
      const actor = req.actor!;
      const zoneId = parseUuidParam((req.params as { zoneId?: string }).zoneId, 'zoneId');
      const body = updateZoneSchema.parse(req.body);

      const [existing] = await db
        .select()
        .from(zones)
        .where(
          and(
            eq(zones.id, zoneId),
            eq(zones.organisationId, actor.orgId!),
            isNull(zones.deletedAt),
          ),
        )
        .limit(1);

      if (!existing) {
        throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Zone not found.');
      }

      let bounds = {
        minLat: existing.minLat,
        maxLat: existing.maxLat,
        minLng: existing.minLng,
        maxLng: existing.maxLng,
        centroidLat: existing.centroidLat,
        centroidLng: existing.centroidLng,
      };
      if (body.boundaryGeometry) {
        const computed = extractGeometryBounds(body.boundaryGeometry);
        if (!computed || computed.minLat > computed.maxLat || computed.minLng > computed.maxLng) {
          throw new AppError(
            400,
            ERROR_CODES.VALIDATION_ERROR,
            'Unable to derive valid bounding box from boundaryGeometry.',
          );
        }
        bounds = computed;
      }

      try {
        const [updated] = await db
          .update(zones)
          .set({
            name: body.name?.trim() ?? existing.name,
            code: body.code ?? existing.code,
            boundaryGeometry: body.boundaryGeometry ?? existing.boundaryGeometry,
            minLat: bounds.minLat,
            maxLat: bounds.maxLat,
            minLng: bounds.minLng,
            maxLng: bounds.maxLng,
            centroidLat: bounds.centroidLat,
            centroidLng: bounds.centroidLng,
            active: body.active ?? existing.active,
            updatedAt: new Date(),
          })
          .where(eq(zones.id, zoneId))
          .returning({
            id: zones.id,
            name: zones.name,
            code: zones.code,
            boundaryGeometry: zones.boundaryGeometry,
            minLat: zones.minLat,
            maxLat: zones.maxLat,
            minLng: zones.minLng,
            maxLng: zones.maxLng,
            centroidLat: zones.centroidLat,
            centroidLng: zones.centroidLng,
            active: zones.active,
            createdAt: zones.createdAt,
            updatedAt: zones.updatedAt,
          });

        return reply.send(updated);
      } catch (err) {
        if (isPgErrorCode(err, '23505')) {
          throw new AppError(
            409,
            ERROR_CODES.VALIDATION_ERROR,
            `Zone code "${body.code}" already exists.`,
          );
        }
        throw err;
      }
    },
  );

  app.delete(
    '/zones/:zoneId',
    { preHandler: [auth.requireRoles('org_admin')] },
    async (req, reply) => {
      const actor = req.actor!;
      const orgId = actor.orgId!;
      const zoneId = parseUuidParam((req.params as { zoneId?: string }).zoneId, 'zoneId');

      const [existing] = await db
        .select({ id: zones.id })
        .from(zones)
        .where(and(eq(zones.id, zoneId), eq(zones.organisationId, orgId), isNull(zones.deletedAt)))
        .limit(1);

      if (!existing) {
        throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Zone not found.');
      }

      const [reportCount] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(reports)
        .where(and(eq(reports.organisationId, orgId), eq(reports.zoneId, zoneId), isNull(reports.deletedAt)));
      const [workerCount] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(workerProfiles)
        .where(and(eq(workerProfiles.organisationId, orgId), eq(workerProfiles.homeZoneId, zoneId)));

      if ((reportCount?.count ?? 0) > 0 || (workerCount?.count ?? 0) > 0) {
        throw new AppError(
          409,
          ERROR_CODES.VALIDATION_ERROR,
          'Cannot delete zone that is referenced by reports or workers.',
        );
      }

      await db
        .update(zones)
        .set({ deletedAt: new Date(), active: false, updatedAt: new Date() })
        .where(eq(zones.id, zoneId));

      return reply.status(204).send();
    },
  );
}
