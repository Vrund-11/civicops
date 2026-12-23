import type { Pool } from 'pg';
import type { Logger } from 'pino';

export interface CleanupResult {
  expiredAttachments: number;
  deletedS3Objects: number;
  deletedIdempotencyKeys: number;
  deletedRefreshSessions: number;
  deletedNotifications: number;
  deletedDlqJobs: number;
  deletedOutboxEvents: number;
}

export interface CleanupOptions {
  deleteObject?: (objectKey: string) => Promise<void>;
}

export async function handleCleanupJob(
  pool: Pool,
  logger: Logger,
  options: CleanupOptions = {},
): Promise<CleanupResult> {
  // 1. Expire pending report_attachments > 24h old and delete unconfirmed S3 objects
  const attachRes = await pool.query<{ object_key: string }>(
    `UPDATE report_attachments
     SET upload_status = 'expired', updated_at = now()
     WHERE upload_status = 'pending'
       AND created_at < now() - interval '24 hours'
     RETURNING object_key`,
  );

  let deletedS3Objects = 0;
  if (options.deleteObject && Array.isArray(attachRes.rows)) {
    for (const row of attachRes.rows) {
      if (!row.object_key) continue;
      try {
        await options.deleteObject(row.object_key);
        deletedS3Objects += 1;
      } catch (err) {
        logger.warn(
          {
            objectKey: row.object_key,
            error: err instanceof Error ? err.message : String(err),
          },
          'failed to delete expired unconfirmed S3 object',
        );
      }
    }
  }

  // 2. Delete expired idempotency_keys (> 24h past expires_at = > 48h total)
  const idemRes = await pool.query(
    `DELETE FROM idempotency_keys
     WHERE expires_at < now() - interval '24 hours'`,
  );

  // 3. Delete old refresh_sessions (> 30d past expiry or revocation)
  const sessRes = await pool.query(
    `DELETE FROM refresh_sessions
     WHERE expires_at < now() - interval '30 days'
        OR (revoked_at IS NOT NULL AND revoked_at < now() - interval '30 days')`,
  );

  // 4. Delete old read notifications (> 180d) and very old unread notifications (> 365d)
  const notifRes = await pool.query(
    `DELETE FROM notifications
     WHERE (read_at IS NOT NULL AND read_at < now() - interval '180 days')
        OR (read_at IS NULL AND created_at < now() - interval '365 days')`,
  );

  // 5. Delete resolved dead_letter_jobs (> 90d)
  const dlqRes = await pool.query(
    `DELETE FROM dead_letter_jobs
     WHERE status IN ('replayed', 'discarded')
       AND failed_at < now() - interval '90 days'`,
  );

  // 6. Delete published outbox_events older than 7 days
  const outboxRes = await pool.query(
    `DELETE FROM outbox_events
     WHERE status = 'published'
       AND processed_at < now() - interval '7 days'`,
  );

  const result: CleanupResult = {
    expiredAttachments: attachRes.rowCount ?? 0,
    deletedS3Objects,
    deletedIdempotencyKeys: idemRes.rowCount ?? 0,
    deletedRefreshSessions: sessRes.rowCount ?? 0,
    deletedNotifications: notifRes.rowCount ?? 0,
    deletedDlqJobs: dlqRes.rowCount ?? 0,
    deletedOutboxEvents: outboxRes.rowCount ?? 0,
  };

  logger.info(result, 'retention cleanup completed');
  return result;
}
