import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { Logger } from 'pino';
import { formatDlqError } from './routing.js';

export interface DeadLetterEntry {
  queueName: string;
  jobId: string;
  jobName: string;
  organisationId: string | null;
  payload: unknown;
  error: unknown;
  attemptsMade: number;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function extractOrganisationId(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const obj = payload as Record<string, unknown>;
  const candidate = obj.organisationId ?? obj.organisation_id;
  return typeof candidate === 'string' && UUID_RE.test(candidate) ? candidate : null;
}

export async function persistDeadLetterJob(
  pool: Pool,
  logger: Logger,
  entry: DeadLetterEntry,
): Promise<string> {
  const id = randomUUID();
  const errorMessage = formatDlqError(entry.error);
  const safePayload =
    entry.payload && typeof entry.payload === 'object' ? entry.payload : { raw: entry.payload };
  const attemptsMade = Math.max(0, Math.min(32767, Math.trunc(entry.attemptsMade)));

  await pool.query(
    `INSERT INTO dead_letter_jobs (
       id, queue_name, job_id, job_name, organisation_id, payload_json, error_message, attempts_made, status
     ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, 'open')`,
    [
      id,
      entry.queueName,
      entry.jobId,
      entry.jobName,
      entry.organisationId,
      JSON.stringify(safePayload),
      errorMessage,
      attemptsMade,
    ],
  );

  logger.error(
    {
      dlqId: id,
      queueName: entry.queueName,
      jobId: entry.jobId,
      jobName: entry.jobName,
      organisationId: entry.organisationId,
      attemptsMade,
      errorMessage,
    },
    'job persisted to dead_letter_jobs',
  );

  return id;
}
