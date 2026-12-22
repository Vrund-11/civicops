import { sql } from 'drizzle-orm';
import { loadDotEnvFile, loadEnv } from '@civicops/config';
import { createDb } from './client.js';

loadDotEnvFile();
const env = loadEnv();
const { pool, db } = createDb(env.DATABASE_URL, 2);

async function runPlan(label: string, query: ReturnType<typeof sql>) {
  console.log(`\n=== EXPLAIN ANALYZE: ${label} ===`);
  const res = await db.execute(query);
  for (const row of res.rows as Array<{ 'QUERY PLAN'?: string }>) {
    console.log(row['QUERY PLAN'] ?? JSON.stringify(row));
  }
}

try {
  const orgRes = await db.execute(sql`SELECT id FROM organisations WHERE slug = 'metro-city' LIMIT 1`);
  const orgId = (orgRes.rows[0] as { id: string } | undefined)?.id;
  if (!orgId) {
    console.log('No metro-city org found; run db:seed first.');
    process.exit(0);
  }

  await runPlan(
    '1. Officer triage cursor list',
    sql`EXPLAIN (ANALYZE, BUFFERS)
      SELECT id, report_number, status, priority, created_at
      FROM reports
      WHERE organisation_id = ${orgId} AND deleted_at IS NULL AND status = 'submitted'
      ORDER BY created_at DESC, id DESC
      LIMIT 21`,
  );

  await runPlan(
    '2. Geo bbox + FTS duplicate candidate scan',
    sql`EXPLAIN (ANALYZE, BUFFERS)
      SELECT id, report_number, ts_rank_cd(search_tsv, plainto_tsquery('english', 'streetlight dark')) AS rank
      FROM reports
      WHERE organisation_id = ${orgId}
        AND deleted_at IS NULL
        AND status NOT IN ('verified', 'rejected', 'cancelled')
        AND latitude BETWEEN 12.95 AND 13.00
        AND longitude BETWEEN 77.57 AND 77.62
        AND search_tsv @@ plainto_tsquery('english', 'streetlight dark')
      LIMIT 20`,
  );

  await runPlan(
    '3. SLA overdue cron scan',
    sql`EXPLAIN (ANALYZE, BUFFERS)
      SELECT id, organisation_id, due_at
      FROM reports
      WHERE deleted_at IS NULL
        AND sla_escalated_at IS NULL
        AND due_at < now()
        AND status IN ('submitted','triaged','assigned','accepted','in_progress','reassignment_requested','blocked','reopened')
      LIMIT 100`,
  );

  await runPlan(
    '4. Dashboard open counts by category',
    sql`EXPLAIN (ANALYZE, BUFFERS)
      SELECT category, count(*)::int
      FROM reports
      WHERE organisation_id = ${orgId}
        AND deleted_at IS NULL
        AND status NOT IN ('verified','rejected','cancelled')
      GROUP BY category`,
  );

  await runPlan(
    '5. Worker active workload count',
    sql`EXPLAIN (ANALYZE, BUFFERS)
      SELECT worker_id, count(*)::int
      FROM assignments
      WHERE organisation_id = ${orgId}
        AND status IN ('assigned', 'accepted', 'in_progress')
      GROUP BY worker_id`,
  );
} finally {
  await pool.end();
}
