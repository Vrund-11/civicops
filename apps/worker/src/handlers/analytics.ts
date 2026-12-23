import { SENTINEL_UUID } from '@civicops/config';
import type { Pool } from 'pg';
import type { Logger } from 'pino';

export interface AnalyticsRollupResult {
  metricDate: string;
  orgRowsUpserted: number;
  breakdownRowsUpserted: number;
}

export async function handleAnalyticsRollupJob(
  pool: Pool,
  logger: Logger,
  targetDate?: string,
): Promise<AnalyticsRollupResult> {
  const metricDate = targetDate ?? new Date().toISOString().slice(0, 10);

  // 1. Org-wide rollups using SENTINEL_UUID for department_id_key & zone_id_key (DATA-MODEL.md §3.19)
  const orgRes = await pool.query(
    `WITH day_bounds AS (
       SELECT $1::date AS d,
              ($1::date)::timestamptz AS start_ts,
              (($1::date + 1)::timestamptz) AS end_ts
     ),
     per_org AS (
       SELECT
         o.id AS organisation_id,
         db.d AS metric_date,
         COUNT(r.id) FILTER (
           WHERE r.deleted_at IS NULL
             AND r.status NOT IN ('verified', 'rejected', 'cancelled')
         )::int AS open_count,
         COUNT(r.id) FILTER (
           WHERE r.deleted_at IS NULL
             AND r.created_at >= db.start_ts AND r.created_at < db.end_ts
         )::int AS created_count,
         COUNT(r.id) FILTER (
           WHERE r.deleted_at IS NULL
             AND r.resolved_at >= db.start_ts AND r.resolved_at < db.end_ts
         )::int AS resolved_count,
         COUNT(r.id) FILTER (
           WHERE r.deleted_at IS NULL
             AND r.verified_at >= db.start_ts AND r.verified_at < db.end_ts
         )::int AS verified_count,
         COUNT(r.id) FILTER (
           WHERE r.deleted_at IS NULL
             AND r.status = 'reopened'
         )::int AS reopened_count,
         (
           SELECT COUNT(*)::int
           FROM report_merges rm
           WHERE rm.organisation_id = o.id
             AND rm.created_at >= db.start_ts AND rm.created_at < db.end_ts
         ) AS duplicate_count,
         COUNT(r.id) FILTER (
           WHERE r.deleted_at IS NULL
             AND r.due_at IS NOT NULL
             AND r.resolved_at IS NOT NULL
             AND r.resolved_at <= r.due_at
             AND r.resolved_at >= db.start_ts AND r.resolved_at < db.end_ts
         )::int AS sla_met_count,
         COUNT(r.id) FILTER (
           WHERE r.deleted_at IS NULL
             AND r.sla_escalated_at IS NOT NULL
             AND r.sla_escalated_at >= db.start_ts AND r.sla_escalated_at < db.end_ts
         )::int AS sla_breached_count,
         AVG(EXTRACT(EPOCH FROM (r.triaged_at - r.created_at))) FILTER (
           WHERE r.deleted_at IS NULL AND r.triaged_at IS NOT NULL
             AND r.triaged_at >= db.start_ts AND r.triaged_at < db.end_ts
         )::float8 AS avg_triage_seconds,
         AVG(EXTRACT(EPOCH FROM (r.resolved_at - r.created_at))) FILTER (
           WHERE r.deleted_at IS NULL AND r.resolved_at IS NOT NULL
             AND r.resolved_at >= db.start_ts AND r.resolved_at < db.end_ts
         )::float8 AS avg_resolve_seconds
       FROM organisations o
       CROSS JOIN day_bounds db
       LEFT JOIN reports r ON r.organisation_id = o.id
       WHERE o.deleted_at IS NULL
       GROUP BY o.id, db.d, db.start_ts, db.end_ts
     )
     INSERT INTO daily_metrics (
       organisation_id, metric_date, department_id_key, zone_id_key,
       open_count, created_count, resolved_count, verified_count, reopened_count,
       duplicate_count, sla_met_count, sla_breached_count,
       avg_triage_seconds, avg_resolve_seconds, updated_at
     )
     SELECT
       organisation_id, metric_date, $2::uuid, $2::uuid,
       open_count, created_count, resolved_count, verified_count, reopened_count,
       duplicate_count, sla_met_count, sla_breached_count,
       avg_triage_seconds, avg_resolve_seconds, now()
     FROM per_org
     ON CONFLICT (organisation_id, metric_date, department_id_key, zone_id_key)
     DO UPDATE SET
       open_count = EXCLUDED.open_count,
       created_count = EXCLUDED.created_count,
       resolved_count = EXCLUDED.resolved_count,
       verified_count = EXCLUDED.verified_count,
       reopened_count = EXCLUDED.reopened_count,
       duplicate_count = EXCLUDED.duplicate_count,
       sla_met_count = EXCLUDED.sla_met_count,
       sla_breached_count = EXCLUDED.sla_breached_count,
       avg_triage_seconds = EXCLUDED.avg_triage_seconds,
       avg_resolve_seconds = EXCLUDED.avg_resolve_seconds,
       updated_at = now()`,
    [metricDate, SENTINEL_UUID],
  );

  // 2. Per (department_id, zone_id) breakdown rollups (sentinel UUID for nulls)
  const breakdownRes = await pool.query(
    `WITH day_bounds AS (
       SELECT $1::date AS d,
              ($1::date)::timestamptz AS start_ts,
              (($1::date + 1)::timestamptz) AS end_ts
     ),
     per_slice AS (
       SELECT
         r.organisation_id,
         db.d AS metric_date,
         COALESCE(r.department_id, $2::uuid) AS department_id_key,
         COALESCE(r.zone_id, $2::uuid) AS zone_id_key,
         COUNT(*) FILTER (
           WHERE r.status NOT IN ('verified', 'rejected', 'cancelled')
         )::int AS open_count,
         COUNT(*) FILTER (
           WHERE r.created_at >= db.start_ts AND r.created_at < db.end_ts
         )::int AS created_count,
         COUNT(*) FILTER (
           WHERE r.resolved_at >= db.start_ts AND r.resolved_at < db.end_ts
         )::int AS resolved_count,
         COUNT(*) FILTER (
           WHERE r.verified_at >= db.start_ts AND r.verified_at < db.end_ts
         )::int AS verified_count,
         COUNT(*) FILTER (
           WHERE r.status = 'reopened'
         )::int AS reopened_count,
         (
           SELECT COUNT(*)::int
           FROM report_merges rm
           INNER JOIN reports sr ON sr.id = rm.source_report_id
           WHERE rm.organisation_id = r.organisation_id
             AND COALESCE(sr.department_id, $2::uuid) = COALESCE(r.department_id, $2::uuid)
             AND COALESCE(sr.zone_id, $2::uuid) = COALESCE(r.zone_id, $2::uuid)
             AND rm.created_at >= db.start_ts AND rm.created_at < db.end_ts
         ) AS duplicate_count,
         COUNT(*) FILTER (
           WHERE r.due_at IS NOT NULL AND r.resolved_at IS NOT NULL
             AND r.resolved_at <= r.due_at
             AND r.resolved_at >= db.start_ts AND r.resolved_at < db.end_ts
         )::int AS sla_met_count,
         COUNT(*) FILTER (
           WHERE r.sla_escalated_at IS NOT NULL
             AND r.sla_escalated_at >= db.start_ts AND r.sla_escalated_at < db.end_ts
         )::int AS sla_breached_count,
         AVG(EXTRACT(EPOCH FROM (r.triaged_at - r.created_at))) FILTER (
           WHERE r.triaged_at IS NOT NULL
             AND r.triaged_at >= db.start_ts AND r.triaged_at < db.end_ts
         )::float8 AS avg_triage_seconds,
         AVG(EXTRACT(EPOCH FROM (r.resolved_at - r.created_at))) FILTER (
           WHERE r.resolved_at IS NOT NULL
             AND r.resolved_at >= db.start_ts AND r.resolved_at < db.end_ts
         )::float8 AS avg_resolve_seconds
       FROM reports r
       CROSS JOIN day_bounds db
       WHERE r.deleted_at IS NULL
         AND (r.department_id IS NOT NULL OR r.zone_id IS NOT NULL)
       GROUP BY r.organisation_id, db.d, COALESCE(r.department_id, $2::uuid), COALESCE(r.zone_id, $2::uuid)
     )
     INSERT INTO daily_metrics (
       organisation_id, metric_date, department_id_key, zone_id_key,
       open_count, created_count, resolved_count, verified_count, reopened_count,
       duplicate_count, sla_met_count, sla_breached_count,
       avg_triage_seconds, avg_resolve_seconds, updated_at
     )
     SELECT
       organisation_id, metric_date, department_id_key, zone_id_key,
       open_count, created_count, resolved_count, verified_count, reopened_count,
       duplicate_count, sla_met_count, sla_breached_count,
       avg_triage_seconds, avg_resolve_seconds, now()
     FROM per_slice
     ON CONFLICT (organisation_id, metric_date, department_id_key, zone_id_key)
     DO UPDATE SET
       open_count = EXCLUDED.open_count,
       created_count = EXCLUDED.created_count,
       resolved_count = EXCLUDED.resolved_count,
       verified_count = EXCLUDED.verified_count,
       reopened_count = EXCLUDED.reopened_count,
       duplicate_count = EXCLUDED.duplicate_count,
       sla_met_count = EXCLUDED.sla_met_count,
       sla_breached_count = EXCLUDED.sla_breached_count,
       avg_triage_seconds = EXCLUDED.avg_triage_seconds,
       avg_resolve_seconds = EXCLUDED.avg_resolve_seconds,
       updated_at = now()`,
    [metricDate, SENTINEL_UUID],
  );

  const result: AnalyticsRollupResult = {
    metricDate,
    orgRowsUpserted: orgRes.rowCount ?? 0,
    breakdownRowsUpserted: breakdownRes.rowCount ?? 0,
  };
  logger.info(result, 'analytics daily_metrics rollup completed');
  return result;
}
