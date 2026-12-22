import type { FastifyInstance } from 'fastify';
import { and, desc, eq, isNull, lt, or, sql } from 'drizzle-orm';
import {
  ERROR_CODES,
  cursorQuerySchema,
  updateNotificationPreferencesSchema,
} from '@civicops/contracts';
import { notifications, userNotificationPreferences } from '../../db/schema/index.js';
import { AppError } from '../../lib/errors.js';
import {
  buildTimePage,
  parseTimeCursor,
  parseUuidParam,
  type ModuleDeps,
} from '../../lib/context.js';

const DEFAULT_EVENT_TYPES: Record<string, boolean> = {
  'report.created': true,
  'report.triaged': true,
  'assignment.created': true,
  'report.in_progress': false,
  'report.resolved_pending_verification': true,
  'report.verified': true,
  'report.reopened': true,
  'sla.escalated': true,
};

export async function registerNotificationRoutes(
  app: FastifyInstance,
  { db, auth }: ModuleDeps,
): Promise<void> {
  app.get('/notifications', { preHandler: [auth.requireAuth] }, async (req, reply) => {
    const actor = req.actor!;
    if (!actor.orgId) {
      throw new AppError(404, ERROR_CODES.NOT_FOUND, 'No active organisation.');
    }
    const orgId = actor.orgId;
    const query = cursorQuerySchema.parse(req.query);
    const cursor = parseTimeCursor(query.cursor);

    const conditions = [
      eq(notifications.organisationId, orgId),
      eq(notifications.userId, actor.userId),
      eq(notifications.channel, 'in_app'),
    ];
    if (cursor) {
      const cursorDate = new Date(cursor.t);
      conditions.push(
        or(
          lt(notifications.createdAt, cursorDate),
          and(eq(notifications.createdAt, cursorDate), lt(notifications.id, cursor.id)),
        )!,
      );
    }

    const rows = await db
      .select({
        id: notifications.id,
        reportId: notifications.reportId,
        type: notifications.type,
        title: notifications.title,
        body: notifications.body,
        payloadJson: notifications.payloadJson,
        deliveryStatus: notifications.deliveryStatus,
        readAt: notifications.readAt,
        createdAt: notifications.createdAt,
      })
      .from(notifications)
      .where(and(...conditions))
      .orderBy(desc(notifications.createdAt), desc(notifications.id))
      .limit(query.limit + 1);

    const [unreadRow] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(notifications)
      .where(
        and(
          eq(notifications.organisationId, orgId),
          eq(notifications.userId, actor.userId),
          eq(notifications.channel, 'in_app'),
          isNull(notifications.readAt),
        ),
      );

    const paged = buildTimePage(rows, query.limit);
    return reply.send({
      data: paged.data.map((n) => ({
        id: n.id,
        reportId: n.reportId,
        type: n.type,
        title: n.title,
        body: n.body,
        payload: n.payloadJson,
        deliveryStatus: n.deliveryStatus,
        readAt: n.readAt?.toISOString() ?? null,
        createdAt: n.createdAt.toISOString(),
      })),
      unreadCount: unreadRow?.count ?? 0,
      page: paged.page,
    });
  });

  app.post(
    '/notifications/:notificationId/read',
    { preHandler: [auth.requireAuth] },
    async (req, reply) => {
      const actor = req.actor!;
      if (!actor.orgId) {
        throw new AppError(404, ERROR_CODES.NOT_FOUND, 'No active organisation.');
      }
      const notificationId = parseUuidParam(
        (req.params as { notificationId?: string }).notificationId,
        'notificationId',
      );

      const [updated] = await db
        .update(notifications)
        .set({ readAt: new Date() })
        .where(
          and(
            eq(notifications.id, notificationId),
            eq(notifications.organisationId, actor.orgId),
            eq(notifications.userId, actor.userId),
          ),
        )
        .returning({ id: notifications.id, readAt: notifications.readAt });

      if (!updated) {
        throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Notification not found.');
      }

      return reply.send({
        id: updated.id,
        readAt: updated.readAt?.toISOString() ?? null,
      });
    },
  );

  app.post(
    '/notifications/read-all',
    { preHandler: [auth.requireAuth] },
    async (req, reply) => {
      const actor = req.actor!;
      if (!actor.orgId) {
        throw new AppError(404, ERROR_CODES.NOT_FOUND, 'No active organisation.');
      }

      const updated = await db
        .update(notifications)
        .set({ readAt: new Date() })
        .where(
          and(
            eq(notifications.organisationId, actor.orgId),
            eq(notifications.userId, actor.userId),
            eq(notifications.channel, 'in_app'),
            isNull(notifications.readAt),
          ),
        )
        .returning({ id: notifications.id });

      return reply.send({ updatedCount: updated.length });
    },
  );

  app.get(
    '/notifications/preferences',
    { preHandler: [auth.requireAuth] },
    async (req, reply) => {
      const actor = req.actor!;
      if (!actor.orgId) {
        throw new AppError(404, ERROR_CODES.NOT_FOUND, 'No active organisation.');
      }

      const [prefs] = await db
        .select()
        .from(userNotificationPreferences)
        .where(
          and(
            eq(userNotificationPreferences.organisationId, actor.orgId),
            eq(userNotificationPreferences.userId, actor.userId),
          ),
        )
        .limit(1);

      return reply.send({
        inAppEnabled: prefs?.inAppEnabled ?? true,
        emailEnabled: prefs?.emailEnabled ?? true,
        eventTypes: {
          ...DEFAULT_EVENT_TYPES,
          ...(prefs?.eventTypesJson && typeof prefs.eventTypesJson === 'object'
            ? (prefs.eventTypesJson as Record<string, boolean>)
            : {}),
        },
        updatedAt: prefs?.updatedAt.toISOString() ?? null,
      });
    },
  );

  app.patch(
    '/notifications/preferences',
    { preHandler: [auth.requireAuth] },
    async (req, reply) => {
      const actor = req.actor!;
      if (!actor.orgId) {
        throw new AppError(404, ERROR_CODES.NOT_FOUND, 'No active organisation.');
      }
      const body = updateNotificationPreferencesSchema.parse(req.body);

      const [existing] = await db
        .select()
        .from(userNotificationPreferences)
        .where(
          and(
            eq(userNotificationPreferences.organisationId, actor.orgId),
            eq(userNotificationPreferences.userId, actor.userId),
          ),
        )
        .limit(1);

      const currentEvents =
        existing?.eventTypesJson && typeof existing.eventTypesJson === 'object'
          ? (existing.eventTypesJson as Record<string, boolean>)
          : {};
      const nextEvents = {
        ...DEFAULT_EVENT_TYPES,
        ...currentEvents,
        ...(body.eventTypes ?? {}),
      };
      const nextInApp = body.inAppEnabled ?? existing?.inAppEnabled ?? true;
      const nextEmail = body.emailEnabled ?? existing?.emailEnabled ?? true;
      const now = new Date();

      const [saved] = await db
        .insert(userNotificationPreferences)
        .values({
          organisationId: actor.orgId,
          userId: actor.userId,
          inAppEnabled: nextInApp,
          emailEnabled: nextEmail,
          eventTypesJson: nextEvents,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [
            userNotificationPreferences.organisationId,
            userNotificationPreferences.userId,
          ],
          set: {
            inAppEnabled: nextInApp,
            emailEnabled: nextEmail,
            eventTypesJson: nextEvents,
            updatedAt: now,
          },
        })
        .returning();

      return reply.send({
        inAppEnabled: saved!.inAppEnabled,
        emailEnabled: saved!.emailEnabled,
        eventTypes: saved!.eventTypesJson,
        updatedAt: saved!.updatedAt.toISOString(),
      });
    },
  );
}
