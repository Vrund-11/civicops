import type { FastifyInstance } from 'fastify';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { ERROR_CODES, reviewAiSuggestionSchema } from '@civicops/contracts';
import { aiSuggestions, reports } from '../../db/schema/index.js';
import { appendReportEvent } from '../../lib/audit.js';
import { AppError } from '../../lib/errors.js';
import { assertStaffJurisdiction } from '../../lib/projection.js';
import { parseUuidParam, type ModuleDeps } from '../../lib/context.js';

export async function registerAiRoutes(
  app: FastifyInstance,
  { db, auth }: ModuleDeps,
): Promise<void> {
  app.get(
    '/reports/:reportId/ai-suggestions',
    { preHandler: [auth.requireRoles('officer', 'supervisor', 'org_admin')] },
    async (req, reply) => {
      const actor = req.actor!;
      const orgId = actor.orgId!;
      const reportId = parseUuidParam((req.params as { reportId?: string }).reportId, 'reportId');

      const [report] = await db
        .select({
          id: reports.id,
          departmentId: reports.departmentId,
          zoneId: reports.zoneId,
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
      assertStaffJurisdiction(actor, report);

      const rows = await db
        .select({
          id: aiSuggestions.id,
          reportId: aiSuggestions.reportId,
          suggestionType: aiSuggestions.suggestionType,
          source: aiSuggestions.source,
          modelName: aiSuggestions.modelName,
          promptVersion: aiSuggestions.promptVersion,
          suggestedCategory: aiSuggestions.suggestedCategory,
          suggestedPriority: aiSuggestions.suggestedPriority,
          safetyFlagSuggested: aiSuggestions.safetyFlagSuggested,
          confidence: aiSuggestions.confidence,
          explanation: aiSuggestions.explanation,
          rawOutputJson: aiSuggestions.rawOutputJson,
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
        .orderBy(desc(aiSuggestions.createdAt));

      return reply.send({
        data: rows.map((r) => ({
          ...r,
          reviewedAt: r.reviewedAt?.toISOString() ?? null,
          createdAt: r.createdAt.toISOString(),
        })),
      });
    },
  );

  app.post(
    '/reports/:reportId/ai-suggestions/:suggestionId/review',
    { preHandler: [auth.requireRoles('officer', 'supervisor', 'org_admin')] },
    async (req, reply) => {
      const actor = req.actor!;
      const orgId = actor.orgId!;
      const reportId = parseUuidParam((req.params as { reportId?: string }).reportId, 'reportId');
      const suggestionId = parseUuidParam(
        (req.params as { suggestionId?: string }).suggestionId,
        'suggestionId',
      );
      const body = reviewAiSuggestionSchema.parse(req.body);

      const updated = await db.transaction(async (tx) => {
        const [report] = await tx
          .select({
            id: reports.id,
            departmentId: reports.departmentId,
            zoneId: reports.zoneId,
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
        assertStaffJurisdiction(actor, report);

        const [existing] = await tx
          .select()
          .from(aiSuggestions)
          .where(
            and(
              eq(aiSuggestions.id, suggestionId),
              eq(aiSuggestions.reportId, reportId),
              eq(aiSuggestions.organisationId, orgId),
            ),
          )
          .limit(1);

        if (!existing) {
          throw new AppError(404, ERROR_CODES.NOT_FOUND, 'AI suggestion not found.');
        }

        const now = new Date();
        // Human-in-the-loop: ONLY updates ai_suggestions; never mutates reports directly.
        const [row] = await tx
          .update(aiSuggestions)
          .set({
            reviewerId: actor.userId,
            reviewDecision: body.decision,
            reviewedAt: now,
          })
          .where(eq(aiSuggestions.id, suggestionId))
          .returning();

        await appendReportEvent(tx, {
          organisationId: orgId,
          reportId,
          actorId: actor.userId,
          eventType: 'ai.reviewed',
          fromStatus: null,
          toStatus: null,
          isInternal: true,
          metadata: {
            suggestionId,
            decision: body.decision,
            source: existing.source,
            modelName: existing.modelName,
          },
        });

        return row!;
      });

      return reply.send({
        id: updated.id,
        reportId: updated.reportId,
        reviewerId: updated.reviewerId,
        reviewDecision: updated.reviewDecision,
        reviewedAt: updated.reviewedAt?.toISOString() ?? null,
      });
    },
  );
}
