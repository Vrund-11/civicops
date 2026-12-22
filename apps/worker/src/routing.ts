import { QUEUES } from '@civicops/config';

export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

export interface OutboxRow {
  id: string;
  organisation_id: string;
  aggregate_type: string;
  aggregate_id: string;
  event_type: string;
  payload_json: Record<string, unknown>;
  status: string;
  attempts: number;
  available_at: Date | string;
  locked_at: Date | string | null;
  processed_at: Date | string | null;
  last_error: string | null;
  created_at: Date | string;
}

export const EVENT_QUEUE_MAP: Readonly<Record<string, readonly QueueName[]>> = {
  'report.created': [QUEUES.REPORT_AI, QUEUES.DEDUPLICATION, QUEUES.NOTIFICATIONS],
  'report.reopened': [QUEUES.REPORT_AI, QUEUES.NOTIFICATIONS],
  'report.updated_location': [QUEUES.DEDUPLICATION],
  'report.triaged': [QUEUES.NOTIFICATIONS],
  'report.rejected': [QUEUES.NOTIFICATIONS],
  'report.in_progress': [QUEUES.NOTIFICATIONS],
  'report.blocked': [QUEUES.NOTIFICATIONS],
  'report.unblocked': [QUEUES.NOTIFICATIONS],
  'report.resolved_pending_verification': [QUEUES.NOTIFICATIONS],
  'report.verified': [QUEUES.NOTIFICATIONS],
  'report.verification_rejected': [QUEUES.NOTIFICATIONS],
  'report.cancelled': [QUEUES.NOTIFICATIONS],
  'report.merged': [QUEUES.NOTIFICATIONS],
  'assignment.created': [QUEUES.NOTIFICATIONS],
  'assignment.accepted': [QUEUES.NOTIFICATIONS],
  'assignment.reassignment_requested': [QUEUES.NOTIFICATIONS],
  'sla.escalated': [QUEUES.NOTIFICATIONS],
  'invitation.created': [QUEUES.NOTIFICATIONS],
};

const VALID_QUEUE_NAMES = new Set<string>(Object.values(QUEUES));

export function isQueueName(value: unknown): value is QueueName {
  return typeof value === 'string' && VALID_QUEUE_NAMES.has(value);
}

export function resolveQueuesForEvent(eventType: string): readonly QueueName[] {
  return EVENT_QUEUE_MAP[eventType] ?? [];
}

export interface ReplayDispatch {
  targetQueues: readonly QueueName[];
  jobName: string;
  jobData: Record<string, unknown>;
}

const REPLAY_ENVELOPE_KEYS = new Set([
  'dlqId',
  'originalQueue',
  'originalJobId',
  'originalJobName',
  'targetQueue',
  'replayedBy',
  'publishSse',
]);

export function resolveReplayDispatch(row: OutboxRow): ReplayDispatch {
  const payload = row.payload_json ?? {};
  const jobName =
    typeof payload.originalJobName === 'string' && payload.originalJobName.length > 0
      ? payload.originalJobName
      : row.event_type;

  const rawQueue = payload.targetQueue ?? payload.originalQueue;
  const targetQueues = isQueueName(rawQueue) ? [rawQueue] : resolveQueuesForEvent(jobName);

  let jobData: Record<string, unknown>;
  if (payload.payload && typeof payload.payload === 'object' && !Array.isArray(payload.payload)) {
    jobData = payload.payload as Record<string, unknown>;
  } else {
    jobData = {};
    for (const [key, value] of Object.entries(payload)) {
      if (!REPLAY_ENVELOPE_KEYS.has(key)) {
        jobData[key] = value;
      }
    }
  }

  return { targetQueues, jobName, jobData };
}

export function shouldPublishSse(row: OutboxRow): boolean {
  if (row.aggregate_type === 'dlq_replay' || row.event_type === 'invitation.created') {
    return false;
  }
  return row.payload_json?.publishSse === true;
}

export function getSseChannel(organisationId: string): string {
  return `civicops:sse:${organisationId}`;
}

export interface MinimalSseMessage {
  seq: number;
  eventType: string;
  reportId: string | null;
  organisationId: string;
  status?: string;
  isInternal: boolean;
  createdAt: string;
}

export function buildSsePayload(row: OutboxRow): MinimalSseMessage {
  const payload = row.payload_json ?? {};
  const rawSeq = payload.seq;
  const seq = typeof rawSeq === 'number' && Number.isInteger(rawSeq) ? rawSeq : 0;
  const reportId =
    row.aggregate_type === 'report'
      ? row.aggregate_id
      : typeof payload.reportId === 'string'
        ? payload.reportId
        : null;
  const status = typeof payload.status === 'string' ? payload.status : undefined;
  const isInternal = reportId === null || payload.isInternal !== false;
  const createdAt =
    row.created_at instanceof Date ? row.created_at.toISOString() : new Date(row.created_at).toISOString();

  return {
    seq,
    eventType: row.event_type,
    reportId,
    organisationId: row.organisation_id,
    ...(status ? { status } : {}),
    isInternal,
    createdAt,
  };
}

export function calculateOutboxBackoffMs(attempts: number, baseMs = 1_000, maxMs = 60_000): number {
  const exp = Math.max(0, Math.min(attempts - 1, 10));
  return Math.min(maxMs, baseMs * 2 ** exp);
}

export function formatDlqError(err: unknown, maxLen = 2_000): string {
  let text: string;
  if (err instanceof Error) {
    text = err.message ? `${err.name}: ${err.message}` : err.name;
  } else if (typeof err === 'string') {
    text = err;
  } else {
    try {
      text = JSON.stringify(err);
    } catch {
      text = String(err);
    }
  }
  const normalized = text.replace(/\s+/g, ' ').trim() || 'Unknown job failure';
  return normalized.length > maxLen ? `${normalized.slice(0, maxLen - 3)}...` : normalized;
}

export function buildNotificationDedupKey(
  sourceEventId: string,
  userId: string,
  channel: 'in_app' | 'email',
): string {
  return `${sourceEventId}:${userId}:${channel}`;
}
