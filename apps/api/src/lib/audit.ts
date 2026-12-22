import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import {
  departmentSlaRulesSchema,
  formatReportNumber,
  orgSettingsSchema,
  type OrgSettings,
  type ReportPriority,
  type SseEventPayload,
} from '@civicops/contracts';
import type { DbClient } from '../db/client.js';
import {
  DEFAULT_ORG_SETTINGS,
  assignments,
  organisationCounters,
  organisations,
  outboxEvents,
  reportEvents,
} from '../db/schema/index.js';

export type DbTx = Parameters<Parameters<DbClient['transaction']>[0]>[0];
export type DbOrTx = DbClient | DbTx;

export async function nextReportNumber(
  tx: DbOrTx,
  orgId: string,
  year = new Date().getUTCFullYear(),
): Promise<string> {
  const [row] = await tx
    .insert(organisationCounters)
    .values({
      organisationId: orgId,
      counterYear: year,
      lastValue: 1,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [organisationCounters.organisationId, organisationCounters.counterYear],
      set: {
        lastValue: sql`${organisationCounters.lastValue} + 1`,
        updatedAt: new Date(),
      },
    })
    .returning({ lastValue: organisationCounters.lastValue });

  const seq = Number(row?.lastValue ?? 1);
  return formatReportNumber(year, seq);
}

export interface AppendEventInput {
  organisationId: string;
  reportId: string;
  actorId: string | null;
  eventType: string;
  fromStatus: string | null;
  toStatus: string | null;
  reason?: string | null;
  isInternal?: boolean;
  metadata?: Record<string, unknown>;
}

export async function appendReportEvent(
  tx: DbOrTx,
  input: AppendEventInput,
): Promise<{ id: string; seq: number; createdAt: Date }> {
  const id = randomUUID();
  const [row] = await tx
    .insert(reportEvents)
    .values({
      id,
      organisationId: input.organisationId,
      reportId: input.reportId,
      actorId: input.actorId,
      eventType: input.eventType,
      fromStatus: input.fromStatus,
      toStatus: input.toStatus,
      reason: input.reason ?? null,
      isInternal: input.isInternal ?? false,
      metadataJson: input.metadata ?? {},
    })
    .returning({
      id: reportEvents.id,
      seq: reportEvents.seq,
      createdAt: reportEvents.createdAt,
    });

  if (!row) {
    throw new Error('Failed to append report event.');
  }
  return row;
}

export interface OutboxEventInput {
  organisationId: string;
  aggregateType: 'report' | 'assignment' | 'invitation';
  aggregateId: string;
  eventType: string;
  payload: Record<string, unknown>;
}

export async function enqueueOutbox(
  tx: DbOrTx,
  input: OutboxEventInput,
): Promise<string> {
  const id = randomUUID();
  await tx.insert(outboxEvents).values({
    id,
    organisationId: input.organisationId,
    aggregateType: input.aggregateType,
    aggregateId: input.aggregateId,
    eventType: input.eventType,
    payloadJson: input.payload,
    status: 'pending',
    attempts: 0,
    availableAt: new Date(),
  });
  return id;
}

export async function getOrgSettings(
  dbOrTx: DbOrTx,
  orgId: string,
): Promise<OrgSettings> {
  const [org] = await dbOrTx
    .select({ settingsJson: organisations.settingsJson })
    .from(organisations)
    .where(eq(organisations.id, orgId))
    .limit(1);

  const merged = {
    ...DEFAULT_ORG_SETTINGS,
    ...(org?.settingsJson && typeof org.settingsJson === 'object'
      ? (org.settingsJson as Record<string, unknown>)
      : {}),
  };
  return orgSettingsSchema.parse(merged);
}

export function computeDueAt(
  slaRulesRaw: unknown,
  priority: ReportPriority,
  fromDate: Date = new Date(),
): Date {
  const rules = departmentSlaRulesSchema.parse(
    slaRulesRaw && typeof slaRulesRaw === 'object' ? slaRulesRaw : {},
  );
  const hoursMap: Record<ReportPriority, number> = {
    low: rules.low_hours,
    medium: rules.medium_hours,
    high: rules.high_hours,
    critical: rules.critical_hours,
  };
  return new Date(fromDate.getTime() + hoursMap[priority] * 3600 * 1000);
}

export function sseChannelForOrg(orgId: string): string {
  return `civicops:sse:${orgId}`;
}

export async function isWorkerAssignedToReport(
  dbOrTx: DbOrTx,
  orgId: string,
  reportId: string,
  workerId: string,
): Promise<boolean> {
  const rows = await dbOrTx
    .select({ id: assignments.id })
    .from(assignments)
    .where(
      and(
        eq(assignments.organisationId, orgId),
        eq(assignments.reportId, reportId),
        eq(assignments.workerId, workerId),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

export async function publishSseEventBestEffort(
  redis: Redis,
  payload: SseEventPayload,
): Promise<void> {
  try {
    if (redis.status === 'wait') {
      await Promise.race([
        redis.connect(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 500)),
      ]);
    }
    if (redis.status === 'ready') {
      await redis.publish(sseChannelForOrg(payload.organisationId), JSON.stringify(payload));
    }
  } catch {
    // Non-fatal: SSE replay uses report_events.seq if Pub/Sub is unavailable.
  }
}
