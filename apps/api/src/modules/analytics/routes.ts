import type { FastifyInstance } from 'fastify';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { SENTINEL_UUID } from '@civicops/config';
import { z } from 'zod';
import {
  assignments,
  dailyMetrics,
  departments,
  memberships,
  reportMerges,
  reports,
  users,
  workerProfiles,
  zones,
} from '../../db/schema/index.js';
import type { ModuleDeps } from '../../lib/context.js';

const OPEN_STATUSES_SQL = sql`('submitted','triaged','assigned','accepted','in_progress','reassignment_requested','blocked','reopened')`;

async function readRedisCache(redis: ModuleDeps['redis'], key: string): Promise<string | null> {
  try {
    if (redis.status === 'ready') {
      return await redis.get(key);
    }
    if (redis.status === 'wait') {
      await Promise.race([
        redis.connect(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 300)),
      ]);
      return await redis.get(key);
    }
  } catch {
    // Graceful fallback to PG
  }
  return null;
}

async function writeRedisCache(
  redis: ModuleDeps['redis'],
  key: string,
  value: string,
  ttlSec: number,
): Promise<void> {
  try {
    if (redis.status === 'ready') {
      await redis.set(key, value, 'EX', ttlSec);
    }
  } catch {
    // Non-fatal
  }
}

export async function registerAnalyticsRoutes(
  app: FastifyInstance,
  { db, env, redis, auth }: ModuleDeps,
): Promise<void> {
  app.get(
    '/dashboard/summary',
    { preHandler: [auth.requireRoles('officer', 'supervisor', 'org_admin')] },
    async (req, reply) => {
      const orgId = req.actor!.orgId!;
      const cacheKey = `civicops:dashboard:summary:${orgId}`;
      const cached = await readRedisCache(redis, cacheKey);
      if (cached) {
        reply.header('X-Cache', 'HIT');
        return reply.type('application/json').send(cached);
      }

      const [totals] = await db
        .select({
          openCount: sql<number>`count(*) FILTER (WHERE ${reports.status} IN ${OPEN_STATUSES_SQL})::int`,
          resolvedPendingCount: sql<number>`count(*) FILTER (WHERE ${reports.status} = 'resolved_pending_verification')::int`,
          verifiedCount: sql<number>`count(*) FILTER (WHERE ${reports.status} = 'verified')::int`,
          reopenedTotal: sql<number>`count(*) FILTER (WHERE ${reports.reopenCount} > 0)::int`,
          totalReports: sql<number>`count(*)::int`,
          safetyCriticalOpen: sql<number>`count(*) FILTER (WHERE ${reports.safetyCritical} = true AND ${reports.status} IN ${OPEN_STATUSES_SQL})::int`,
          slaTracked: sql<number>`count(*) FILTER (WHERE ${reports.dueAt} IS NOT NULL)::int`,
          slaMet: sql<number>`count(*) FILTER (WHERE ${reports.dueAt} IS NOT NULL AND ((${reports.resolvedAt} IS NOT NULL AND ${reports.resolvedAt} <= ${reports.dueAt}) OR (${reports.resolvedAt} IS NULL AND ${reports.dueAt} >= now())))::int`,
          avgTriageSeconds: sql<number | null>`avg(EXTRACT(EPOCH FROM (${reports.triagedAt} - ${reports.createdAt}))) FILTER (WHERE ${reports.triagedAt} IS NOT NULL)`,
          avgResolveSeconds: sql<number | null>`avg(EXTRACT(EPOCH FROM (${reports.resolvedAt} - ${reports.createdAt}))) FILTER (WHERE ${reports.resolvedAt} IS NOT NULL)`,
        })
        .from(reports)
        .where(and(eq(reports.organisationId, orgId), isNull(reports.deletedAt)));

      const openByCategory = await db
        .select({
          category: reports.category,
          count: sql<number>`count(*)::int`,
        })
        .from(reports)
        .where(
          and(
            eq(reports.organisationId, orgId),
            isNull(reports.deletedAt),
            sql`${reports.status} IN ${OPEN_STATUSES_SQL}`,
          ),
        )
        .groupBy(reports.category);

      const openByZone = await db
        .select({
          zoneId: reports.zoneId,
          zoneName: zones.name,
          count: sql<number>`count(*)::int`,
        })
        .from(reports)
        .leftJoin(zones, eq(reports.zoneId, zones.id))
        .where(
          and(
            eq(reports.organisationId, orgId),
            isNull(reports.deletedAt),
            sql`${reports.status} IN ${OPEN_STATUSES_SQL}`,
          ),
        )
        .groupBy(reports.zoneId, zones.name);

      const [dupRow] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(reportMerges)
        .where(eq(reportMerges.organisationId, orgId));

      const workerWorkload = await db
        .select({
          workerId: users.id,
          fullName: users.fullName,
          available: workerProfiles.available,
          maxActiveTasks: workerProfiles.maxActiveTasks,
          activeTasks: sql<number>`COALESCE((
            SELECT count(*)::int FROM ${assignments} a
            WHERE a.organisation_id = ${orgId}
              AND a.worker_id = ${users.id}
              AND a.status IN ('assigned','accepted','in_progress')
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

      const slaTracked = totals?.slaTracked ?? 0;
      const slaCompliancePct =
        slaTracked > 0 ? Math.round(((totals?.slaMet ?? 0) / slaTracked) * 1000) / 10 : 100;
      const verifiedCount = totals?.verifiedCount ?? 0;
      const reopenedDenom = verifiedCount + (totals?.reopenedTotal ?? 0);
      const reopenedRatePct =
        reopenedDenom > 0
          ? Math.round(((totals?.reopenedTotal ?? 0) / reopenedDenom) * 1000) / 10
          : 0;

      const payload = {
        openCount: totals?.openCount ?? 0,
        resolvedPendingCount: totals?.resolvedPendingCount ?? 0,
        verifiedCount,
        totalReports: totals?.totalReports ?? 0,
        safetyCriticalOpen: totals?.safetyCriticalOpen ?? 0,
        slaCompliancePct,
        avgTriageSeconds:
          totals?.avgTriageSeconds !== null && totals?.avgTriageSeconds !== undefined
            ? Math.round(Number(totals.avgTriageSeconds))
            : null,
        avgResolveSeconds:
          totals?.avgResolveSeconds !== null && totals?.avgResolveSeconds !== undefined
            ? Math.round(Number(totals.avgResolveSeconds))
            : null,
        reopenedRatePct,
        duplicateCount: dupRow?.count ?? 0,
        openByCategory,
        openByZone: openByZone.map((z) => ({
          zoneId: z.zoneId,
          zoneName: z.zoneName ?? 'Unassigned',
          count: z.count,
        })),
        workerWorkload: workerWorkload.map((w) => ({
          workerId: w.workerId,
          fullName: w.fullName,
          available: w.available ?? true,
          maxActiveTasks: w.maxActiveTasks ?? 5,
          activeTasks: w.activeTasks,
        })),
        generatedAt: new Date().toISOString(),
      };

      const serialized = JSON.stringify(payload);
      await writeRedisCache(redis, cacheKey, serialized, 30);
      reply.header('X-Cache', 'MISS');
      return reply.type('application/json').send(serialized);
    },
  );

  app.get(
    '/dashboard/sla',
    { preHandler: [auth.requireRoles('officer', 'supervisor', 'org_admin')] },
    async (req, reply) => {
      const orgId = req.actor!.orgId!;

      const byDepartment = await db
        .select({
          departmentId: reports.departmentId,
          departmentName: departments.name,
          overdueCount: sql<number>`count(*) FILTER (WHERE ${reports.dueAt} < now())::int`,
          atRiskCount: sql<number>`count(*) FILTER (WHERE ${reports.dueAt} >= now() AND ${reports.dueAt} <= now() + interval '4 hours')::int`,
          onTrackCount: sql<number>`count(*) FILTER (WHERE ${reports.dueAt} > now() + interval '4 hours')::int`,
        })
        .from(reports)
        .leftJoin(departments, eq(reports.departmentId, departments.id))
        .where(
          and(
            eq(reports.organisationId, orgId),
            isNull(reports.deletedAt),
            sql`${reports.dueAt} IS NOT NULL AND ${reports.status} IN ${OPEN_STATUSES_SQL}`,
          ),
        )
        .groupBy(reports.departmentId, departments.name);

      const byPriority = await db
        .select({
          priority: reports.priority,
          overdueCount: sql<number>`count(*) FILTER (WHERE ${reports.dueAt} < now())::int`,
          atRiskCount: sql<number>`count(*) FILTER (WHERE ${reports.dueAt} >= now() AND ${reports.dueAt} <= now() + interval '4 hours')::int`,
          onTrackCount: sql<number>`count(*) FILTER (WHERE ${reports.dueAt} > now() + interval '4 hours')::int`,
        })
        .from(reports)
        .where(
          and(
            eq(reports.organisationId, orgId),
            isNull(reports.deletedAt),
            sql`${reports.dueAt} IS NOT NULL AND ${reports.status} IN ${OPEN_STATUSES_SQL}`,
          ),
        )
        .groupBy(reports.priority);

      const byZone = await db
        .select({
          zoneId: reports.zoneId,
          zoneName: zones.name,
          overdueCount: sql<number>`count(*) FILTER (WHERE ${reports.dueAt} < now())::int`,
          atRiskCount: sql<number>`count(*) FILTER (WHERE ${reports.dueAt} >= now() AND ${reports.dueAt} <= now() + interval '4 hours')::int`,
          onTrackCount: sql<number>`count(*) FILTER (WHERE ${reports.dueAt} > now() + interval '4 hours')::int`,
        })
        .from(reports)
        .leftJoin(zones, eq(reports.zoneId, zones.id))
        .where(
          and(
            eq(reports.organisationId, orgId),
            isNull(reports.deletedAt),
            sql`${reports.dueAt} IS NOT NULL AND ${reports.status} IN ${OPEN_STATUSES_SQL}`,
          ),
        )
        .groupBy(reports.zoneId, zones.name);

      return reply.send({
        byDepartment: byDepartment.map((d) => ({
          ...d,
          departmentName: d.departmentName ?? 'Unassigned',
        })),
        byPriority,
        byZone: byZone.map((z) => ({
          ...z,
          zoneName: z.zoneName ?? 'Unassigned',
        })),
        generatedAt: new Date().toISOString(),
      });
    },
  );

  app.get(
    '/dashboard/daily-summary',
    { preHandler: [auth.requireRoles('supervisor', 'org_admin')] },
    async (req, reply) => {
      const orgId = req.actor!.orgId!;

      const [latestMetric] = await db
        .select()
        .from(dailyMetrics)
        .where(
          and(
            eq(dailyMetrics.organisationId, orgId),
            eq(dailyMetrics.departmentIdKey, SENTINEL_UUID),
            eq(dailyMetrics.zoneIdKey, SENTINEL_UUID),
          ),
        )
        .orderBy(desc(dailyMetrics.metricDate))
        .limit(1);

      let stats: {
        metricDate: string;
        openCount: number;
        createdCount: number;
        resolvedCount: number;
        verifiedCount: number;
        reopenedCount: number;
        duplicateCount: number;
        slaBreachedCount: number;
      };

      if (latestMetric) {
        stats = {
          metricDate: String(latestMetric.metricDate),
          openCount: latestMetric.openCount,
          createdCount: latestMetric.createdCount,
          resolvedCount: latestMetric.resolvedCount,
          verifiedCount: latestMetric.verifiedCount,
          reopenedCount: latestMetric.reopenedCount,
          duplicateCount: latestMetric.duplicateCount,
          slaBreachedCount: latestMetric.slaBreachedCount,
        };
      } else {
        const [live] = await db
          .select({
            openCount: sql<number>`count(*) FILTER (WHERE ${reports.status} IN ${OPEN_STATUSES_SQL})::int`,
            createdCount: sql<number>`count(*) FILTER (WHERE ${reports.createdAt} >= now() - interval '24 hours')::int`,
            resolvedCount: sql<number>`count(*) FILTER (WHERE ${reports.resolvedAt} >= now() - interval '24 hours')::int`,
            verifiedCount: sql<number>`count(*) FILTER (WHERE ${reports.verifiedAt} >= now() - interval '24 hours')::int`,
            reopenedCount: sql<number>`count(*) FILTER (WHERE ${reports.reopenCount} > 0)::int`,
            slaBreachedCount: sql<number>`count(*) FILTER (WHERE ${reports.dueAt} IS NOT NULL AND ${reports.dueAt} < now() AND ${reports.status} IN ${OPEN_STATUSES_SQL})::int`,
          })
          .from(reports)
          .where(and(eq(reports.organisationId, orgId), isNull(reports.deletedAt)));
        const [dups] = await db
          .select({ count: sql<number>`count(*)::int` })
          .from(reportMerges)
          .where(
            and(
              eq(reportMerges.organisationId, orgId),
              sql`${reportMerges.createdAt} >= now() - interval '24 hours'`,
            ),
          );

        stats = {
          metricDate: new Date().toISOString().slice(0, 10),
          openCount: live?.openCount ?? 0,
          createdCount: live?.createdCount ?? 0,
          resolvedCount: live?.resolvedCount ?? 0,
          verifiedCount: live?.verifiedCount ?? 0,
          reopenedCount: live?.reopenedCount ?? 0,
          duplicateCount: dups?.count ?? 0,
          slaBreachedCount: live?.slaBreachedCount ?? 0,
        };
      }

      const bullets = [
        `${stats.createdCount} new reports created; ${stats.openCount} currently open.`,
        `${stats.resolvedCount} resolved and ${stats.verifiedCount} verified.`,
        `${stats.slaBreachedCount} open reports past SLA deadline.`,
        `${stats.reopenedCount} reopened reports and ${stats.duplicateCount} duplicate merges recorded.`,
      ];

      if (env.AI_ENABLED) {
        try {
          const endpoint = `${env.OLLAMA_BASE_URL.replace(/\/+$/, '')}/api/chat`;
          const aiRes = await fetch(endpoint, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              model: env.OLLAMA_MODEL,
              stream: false,
              format: 'json',
              options: { temperature: 0.2 },
              messages: [
                {
                  role: 'system',
                  content:
                    'Summarize municipal daily aggregate counts into concise JSON {"summary": string, "bullets": string[]} with 2-4 bullet points. Use only provided numbers.',
                },
                { role: 'user', content: JSON.stringify(stats) },
              ],
            }),
            signal: AbortSignal.timeout(env.OLLAMA_TIMEOUT_MS),
          });
          if (aiRes.ok) {
            const raw = (await aiRes.json()) as { message?: { content?: string } };
            if (typeof raw.message?.content === 'string') {
              const parsed = z
                .object({
                  summary: z.string().min(10).max(1000),
                  bullets: z.array(z.string().min(5).max(300)).min(1).max(6).optional(),
                })
                .safeParse(JSON.parse(raw.message.content));
              if (parsed.success) {
                return reply.send({
                  source: 'ollama',
                  modelName: env.OLLAMA_MODEL,
                  metricDate: stats.metricDate,
                  stats,
                  summary: parsed.data.summary,
                  bullets: parsed.data.bullets ?? bullets,
                });
              }
            }
          }
        } catch {
          // Graceful fallback to deterministic SQL template
        }
      }

      return reply.send({
        source: 'deterministic_sql_template',
        metricDate: stats.metricDate,
        stats,
        summary: bullets.join(' '),
        bullets,
      });
    },
  );
}
