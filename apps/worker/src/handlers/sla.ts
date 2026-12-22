import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { Logger } from 'pino';
import { withTransaction } from '../db.js';

const ACTIVE_SLA_STATUSES = [
  'submitted',
  'triaged',
  'assigned',
  'accepted',
  'in_progress',
  'reassignment_requested',
  'blocked',
  'reopened',
];

interface OverdueReportRow {
  id: string;
  organisation_id: string;
  report_number: string;
  department_id: string | null;
  status: string;
  priority: string;
  due_at: Date;
}

export async function handleSlaEscalationJob(
  pool: Pool,
  logger: Logger,
  batchSize = 100,
): Promise<{ escalatedCount: number }> {
  const escalatedCount = await withTransaction(pool, async (client) => {
    const overdueRes = await client.query<OverdueReportRow>(
      `SELECT id, organisation_id, report_number, department_id, status, priority, due_at
       FROM reports
       WHERE deleted_at IS NULL
         AND sla_escalated_at IS NULL
         AND due_at IS NOT NULL
         AND due_at < now()
         AND status = ANY($1::text[])
       ORDER BY due_at ASC
       LIMIT $2
       FOR UPDATE SKIP LOCKED`,
      [ACTIVE_SLA_STATUSES, batchSize],
    );

    let count = 0;
    for (const report of overdueRes.rows) {
      const upd = await client.query(
        `UPDATE reports
         SET sla_escalated_at = now(), updated_at = now()
         WHERE id = $1 AND sla_escalated_at IS NULL`,
        [report.id],
      );
      if (upd.rowCount !== 1) continue;

      const staffRes = await client.query<{ user_id: string }>(
        `SELECT m.user_id
         FROM memberships m
         WHERE m.organisation_id = $1
           AND m.status = 'active'
           AND m.deleted_at IS NULL
           AND m.role IN ('supervisor', 'officer', 'org_admin')
           AND ($2::uuid IS NULL OR m.department_id = $2::uuid OR m.role IN ('supervisor', 'org_admin'))`,
        [report.organisation_id, report.department_id],
      );
      const recipientUserIds = staffRes.rows.map((r) => r.user_id);

      const eventMeta = {
        reportNumber: report.report_number,
        priority: report.priority,
        dueAt: report.due_at.toISOString(),
        departmentId: report.department_id,
      };

      const eventRes = await client.query<{ seq: string }>(
        `INSERT INTO report_events (
           id, organisation_id, report_id, actor_id, event_type,
           from_status, to_status, reason, is_internal, metadata_json
         ) VALUES ($1, $2, $3, NULL, 'sla.escalated', $4, $4, $5, true, $6::jsonb)
         RETURNING seq`,
        [
          randomUUID(),
          report.organisation_id,
          report.id,
          report.status,
          `SLA deadline (${report.due_at.toISOString()}) exceeded.`,
          JSON.stringify(eventMeta),
        ],
      );

      const seq = Number(eventRes.rows[0]?.seq ?? 0);
      await client.query(
        `INSERT INTO outbox_events (
           id, organisation_id, aggregate_type, aggregate_id, event_type, payload_json
         ) VALUES ($1, $2, 'report', $3, 'sla.escalated', $4::jsonb)`,
        [
          randomUUID(),
          report.organisation_id,
          report.id,
          JSON.stringify({
            seq,
            reportId: report.id,
            reportNumber: report.report_number,
            status: report.status,
            priority: report.priority,
            dueAt: report.due_at.toISOString(),
            departmentId: report.department_id,
            isInternal: true,
            publishSse: true,
            recipientUserIds,
          }),
        ],
      );

      count += 1;
    }

    return count;
  });

  if (escalatedCount > 0) {
    logger.info({ escalatedCount }, 'sla escalations recorded');
  } else {
    logger.debug('sla sweep: no overdue reports');
  }

  return { escalatedCount };
}
