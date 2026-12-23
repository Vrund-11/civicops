import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { and, desc, eq, isNull, lt, or } from 'drizzle-orm';
import { z } from 'zod';
import {
  ERROR_CODES,
  createPlatformOrgSchema,
  cursorQuerySchema,
  orgSettingsSchema,
  updateOrgSchema,
} from '@civicops/contracts';
import {
  DEFAULT_ORG_SETTINGS,
  invitations,
  memberships,
  organisations,
  users,
} from '../../db/schema/index.js';
import { enqueueOutbox } from '../../lib/audit.js';
import { generateOpaqueToken, hashPassword, sha256Hex } from '../../lib/crypto.js';
import { AppError, isPgErrorCode } from '../../lib/errors.js';
import {
  buildTimePage,
  parseTimeCursor,
  parseUuidParam,
  type ModuleDeps,
} from '../../lib/context.js';

const updatePlatformOrgSchema = z.object({
  name: z.string().min(2).max(120).optional(),
  timezone: z.string().min(1).max(64).optional(),
  status: z.enum(['active', 'suspended']).optional(),
});

function isValidTimeZone(tz: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export async function registerOrganisationRoutes(
  app: FastifyInstance,
  { db, env, auth }: ModuleDeps,
): Promise<void> {
  app.get('/organisations/current', { preHandler: [auth.requireAuth] }, async (req, reply) => {
    const actor = req.actor!;
    if (!actor.orgId) {
      throw new AppError(404, ERROR_CODES.NOT_FOUND, 'No active organisation.');
    }

    const [org] = await db
      .select({
        id: organisations.id,
        name: organisations.name,
        slug: organisations.slug,
        timezone: organisations.timezone,
        status: organisations.status,
        settingsJson: organisations.settingsJson,
        createdAt: organisations.createdAt,
        updatedAt: organisations.updatedAt,
      })
      .from(organisations)
      .where(and(eq(organisations.id, actor.orgId), isNull(organisations.deletedAt)))
      .limit(1);

    if (!org) {
      throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Organisation not found.');
    }

    const settings = orgSettingsSchema.parse({
      ...DEFAULT_ORG_SETTINGS,
      ...(org.settingsJson && typeof org.settingsJson === 'object'
        ? (org.settingsJson as Record<string, unknown>)
        : {}),
    });

    return reply.send({
      id: org.id,
      name: org.name,
      slug: org.slug,
      timezone: org.timezone,
      status: org.status,
      settings,
      createdAt: org.createdAt.toISOString(),
      updatedAt: org.updatedAt.toISOString(),
    });
  });

  app.patch(
    '/organisations/current',
    { preHandler: [auth.requireRoles('org_admin')] },
    async (req, reply) => {
      const actor = req.actor!;
      const body = updateOrgSchema.parse(req.body);

      if (body.timezone && !isValidTimeZone(body.timezone)) {
        throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, 'Invalid IANA timezone.');
      }

      const [existing] = await db
        .select()
        .from(organisations)
        .where(and(eq(organisations.id, actor.orgId!), isNull(organisations.deletedAt)))
        .limit(1);

      if (!existing) {
        throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Organisation not found.');
      }

      const currentSettings =
        existing.settingsJson && typeof existing.settingsJson === 'object'
          ? (existing.settingsJson as Record<string, unknown>)
          : {};
      const nextSettings = orgSettingsSchema.parse({
        ...DEFAULT_ORG_SETTINGS,
        ...currentSettings,
        ...(body.settings ?? {}),
      });

      const [updated] = await db
        .update(organisations)
        .set({
          name: body.name?.trim() ?? existing.name,
          timezone: body.timezone ?? existing.timezone,
          settingsJson: nextSettings,
          updatedAt: new Date(),
        })
        .where(eq(organisations.id, existing.id))
        .returning({
          id: organisations.id,
          name: organisations.name,
          slug: organisations.slug,
          timezone: organisations.timezone,
          status: organisations.status,
          settingsJson: organisations.settingsJson,
          createdAt: organisations.createdAt,
          updatedAt: organisations.updatedAt,
        });

      return reply.send({
        id: updated!.id,
        name: updated!.name,
        slug: updated!.slug,
        timezone: updated!.timezone,
        status: updated!.status,
        settings: nextSettings,
        createdAt: updated!.createdAt.toISOString(),
        updatedAt: updated!.updatedAt.toISOString(),
      });
    },
  );

  app.get(
    '/platform/organisations',
    { preHandler: [auth.requirePlatformAdmin] },
    async (req, reply) => {
      const query = cursorQuerySchema.parse(req.query);
      const cursor = parseTimeCursor(query.cursor);

      const conditions = [isNull(organisations.deletedAt)];
      if (cursor) {
        const cursorDate = new Date(cursor.t);
        conditions.push(
          or(
            lt(organisations.createdAt, cursorDate),
            and(eq(organisations.createdAt, cursorDate), lt(organisations.id, cursor.id)),
          )!,
        );
      }

      const rows = await db
        .select({
          id: organisations.id,
          name: organisations.name,
          slug: organisations.slug,
          timezone: organisations.timezone,
          status: organisations.status,
          settingsJson: organisations.settingsJson,
          createdAt: organisations.createdAt,
          updatedAt: organisations.updatedAt,
        })
        .from(organisations)
        .where(and(...conditions))
        .orderBy(desc(organisations.createdAt), desc(organisations.id))
        .limit(query.limit + 1);

      return reply.send(buildTimePage(rows, query.limit));
    },
  );

  app.post(
    '/platform/organisations',
    { preHandler: [auth.requirePlatformAdmin] },
    async (req, reply) => {
      const body = createPlatformOrgSchema.parse(req.body);
      if (!isValidTimeZone(body.timezone)) {
        throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, 'Invalid IANA timezone.');
      }

      try {
        const result = await db.transaction(async (tx) => {
          const orgId = randomUUID();
          const [created] = await tx
            .insert(organisations)
            .values({
              id: orgId,
              name: body.name.trim(),
              slug: body.slug,
              timezone: body.timezone,
              status: 'active',
              settingsJson: DEFAULT_ORG_SETTINGS,
            })
            .returning({
              id: organisations.id,
              name: organisations.name,
              slug: organisations.slug,
              timezone: organisations.timezone,
              status: organisations.status,
              settingsJson: organisations.settingsJson,
              createdAt: organisations.createdAt,
              updatedAt: organisations.updatedAt,
            });

          let bootstrapResult: Record<string, unknown> | undefined;
          if (body.bootstrapAdmin) {
            const email = body.bootstrapAdmin.email.trim().toLowerCase();
            const fullName = body.bootstrapAdmin.fullName.trim();

            if (body.bootstrapAdmin.password) {
              const [existingUser] = await tx
                .select()
                .from(users)
                .where(and(eq(users.email, email), isNull(users.deletedAt)))
                .limit(1);

              if (existingUser?.platformRole === 'platform_admin') {
                throw new AppError(
                  403,
                  ERROR_CODES.FORBIDDEN,
                  'Platform admin accounts cannot hold org memberships.',
                );
              }

              const userId = existingUser?.id ?? randomUUID();
              if (!existingUser) {
                const passwordHash = await hashPassword(body.bootstrapAdmin.password);
                await tx.insert(users).values({
                  id: userId,
                  email,
                  passwordHash,
                  fullName,
                  platformRole: 'none',
                  status: 'active',
                });
              }

              const membershipId = randomUUID();
              await tx.insert(memberships).values({
                id: membershipId,
                organisationId: orgId,
                userId,
                role: 'org_admin',
                status: 'active',
              });
              bootstrapResult = {
                mode: 'created',
                userId,
                membershipId,
                email,
                role: 'org_admin',
              };
            } else {
              const rawToken = generateOpaqueToken();
              const inviteId = randomUUID();
              const expiresAt = new Date(Date.now() + 72 * 3600 * 1000);
              await tx.insert(invitations).values({
                id: inviteId,
                organisationId: orgId,
                email,
                role: 'org_admin',
                tokenHash: sha256Hex(rawToken),
                invitedBy: req.actor!.userId,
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
                  role: 'org_admin',
                  expiresAt: expiresAt.toISOString(),
                  token: rawToken,
                  isInternal: true,
                },
              });
              bootstrapResult = {
                mode: 'invited',
                invitationId: inviteId,
                email,
                role: 'org_admin',
                expiresAt: expiresAt.toISOString(),
                ...(env.NODE_ENV !== 'production' ? { invitePath: `/invite/${rawToken}` } : {}),
              };
            }
          }

          return {
            ...created!,
            ...(bootstrapResult ? { bootstrapAdmin: bootstrapResult } : {}),
          };
        });

        return reply.status(201).send(result);
      } catch (err) {
        if (err instanceof AppError) throw err;
        if (isPgErrorCode(err, '23505')) {
          throw new AppError(409, ERROR_CODES.DUPLICATE_SLUG, 'Organisation slug already exists.');
        }
        throw err;
      }
    },
  );

  app.patch(
    '/platform/organisations/:orgId',
    { preHandler: [auth.requirePlatformAdmin] },
    async (req, reply) => {
      const orgId = parseUuidParam((req.params as { orgId?: string }).orgId, 'orgId');
      const body = updatePlatformOrgSchema.parse(req.body);

      if (body.timezone && !isValidTimeZone(body.timezone)) {
        throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, 'Invalid IANA timezone.');
      }

      const [existing] = await db
        .select()
        .from(organisations)
        .where(and(eq(organisations.id, orgId), isNull(organisations.deletedAt)))
        .limit(1);

      if (!existing) {
        throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Organisation not found.');
      }

      const [updated] = await db
        .update(organisations)
        .set({
          name: body.name?.trim() ?? existing.name,
          timezone: body.timezone ?? existing.timezone,
          status: body.status ?? existing.status,
          updatedAt: new Date(),
        })
        .where(eq(organisations.id, orgId))
        .returning({
          id: organisations.id,
          name: organisations.name,
          slug: organisations.slug,
          timezone: organisations.timezone,
          status: organisations.status,
          settingsJson: organisations.settingsJson,
          createdAt: organisations.createdAt,
          updatedAt: organisations.updatedAt,
        });

      return reply.send(updated);
    },
  );
}
