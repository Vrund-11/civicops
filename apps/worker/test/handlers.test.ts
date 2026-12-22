import { QUEUES } from '@civicops/config';
import { UnrecoverableError } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Transporter } from 'nodemailer';
import type { Pool } from 'pg';
import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { buildDailySummaryText } from '../src/ai/classifier.js';
import { extractOrganisationId, persistDeadLetterJob, redactSensitivePayload } from '../src/dlq.js';
import { handleCleanupJob } from '../src/handlers/cleanup.js';
import { computeDuplicateScore, haversineMeters } from '../src/handlers/deduplication.js';
import {
  buildCopy,
  handleNotificationJob,
  isChannelAllowedByPrefs,
  resolveRecipients,
} from '../src/handlers/notifications.js';
import { REDACT_PATHS } from '../src/logger.js';
import { OutboxRelay } from '../src/outbox-relay.js';
import {
  buildNotificationDedupKey,
  buildSsePayload,
  calculateOutboxBackoffMs,
  formatDlqError,
  getSseChannel,
  resolveQueuesForEvent,
  resolveReplayDispatch,
  shouldPublishSse,
  type OutboxRow,
} from '../src/routing.js';

describe('daily summary template', () => {
  it('formats aggregated metrics cleanly without PII', () => {
    const text = buildDailySummaryText({
      metricDate: '2026-12-22',
      openCount: 14,
      createdCount: 9,
      resolvedCount: 6,
      verifiedCount: 5,
      reopenedCount: 1,
      duplicateCount: 2,
      slaMetCount: 5,
      slaBreachedCount: 1,
      topCategory: 'pothole',
      topZone: 'NORTH-01',
    });

    expect(text).toContain('2026-12-22');
    expect(text).toContain('Created: 9 | Open: 14');
    expect(text).toContain('SLA met: 5 | SLA breached: 1');
    expect(text).toContain('Top category: pothole');
    expect(text).toContain('Top zone: NORTH-01');
  });
});

describe('routing, SSE, backoff, and DLQ helpers', () => {
  it('routes report.created to AI, dedup, and notifications', () => {
    expect(resolveQueuesForEvent('report.created')).toEqual([
      QUEUES.REPORT_AI,
      QUEUES.DEDUPLICATION,
      QUEUES.NOTIFICATIONS,
    ]);
  });

  it('routes report.reopened to AI and notifications', () => {
    expect(resolveQueuesForEvent('report.reopened')).toEqual([
      QUEUES.REPORT_AI,
      QUEUES.NOTIFICATIONS,
    ]);
  });

  it('routes report.updated_location to deduplication only', () => {
    expect(resolveQueuesForEvent('report.updated_location')).toEqual([QUEUES.DEDUPLICATION]);
  });

  it('routes sla.escalated and assignment.created to notifications', () => {
    expect(resolveQueuesForEvent('sla.escalated')).toEqual([QUEUES.NOTIFICATIONS]);
    expect(resolveQueuesForEvent('assignment.created')).toEqual([QUEUES.NOTIFICATIONS]);
  });

  it('returns empty list for unknown events', () => {
    expect(resolveQueuesForEvent('unknown.event')).toEqual([]);
  });

  it('formats SSE channel and minimal payload', () => {
    const orgId = '11111111-1111-4111-8111-111111111111';
    const reportId = '22222222-2222-4222-8222-222222222222';
    expect(getSseChannel(orgId)).toBe(`civicops:sse:${orgId}`);

    const sse = buildSsePayload({
      id: '33333333-3333-4333-8333-333333333333',
      organisation_id: orgId,
      aggregate_type: 'report',
      aggregate_id: reportId,
      event_type: 'sla.escalated',
      payload_json: { seq: 42, status: 'in_progress', isInternal: true },
      status: 'processing',
      attempts: 1,
      available_at: '2026-12-22T12:00:00.000Z',
      locked_at: '2026-12-22T12:00:01.000Z',
      processed_at: null,
      last_error: null,
      created_at: '2026-12-22T12:00:00.000Z',
    });

    expect(sse).toEqual({
      seq: 42,
      eventType: 'sla.escalated',
      reportId,
      organisationId: orgId,
      status: 'in_progress',
      isInternal: true,
      createdAt: '2026-12-22T12:00:00.000Z',
    });
  });

  it('calculates exponential outbox backoff with cap', () => {
    expect(calculateOutboxBackoffMs(1, 1000, 60000)).toBe(1000);
    expect(calculateOutboxBackoffMs(2, 1000, 60000)).toBe(2000);
    expect(calculateOutboxBackoffMs(3, 1000, 60000)).toBe(4000);
    expect(calculateOutboxBackoffMs(12, 1000, 60000)).toBe(60000);
  });

  it('formats and truncates DLQ error messages', () => {
    expect(formatDlqError(new Error('SMTP ECONNREFUSED'))).toBe('Error: SMTP ECONNREFUSED');
    expect(formatDlqError('  whitespace \n  error  ')).toBe('whitespace error');
    expect(formatDlqError('x'.repeat(300), 100).length).toBe(100);
    expect(formatDlqError('x'.repeat(300), 100).endsWith('...')).toBe(true);
  });

  it('builds stable notification dedup key and extracts org id', () => {
    expect(buildNotificationDedupKey('evt-1', 'usr-2', 'email')).toBe('evt-1:usr-2:email');
    expect(
      extractOrganisationId({ organisationId: '11111111-1111-4111-8111-111111111111' }),
    ).toBe('11111111-1111-4111-8111-111111111111');
    expect(extractOrganisationId({ organisationId: 'not-a-uuid' })).toBeNull();
  });
});

describe('deduplication and notification preference helpers', () => {
  it('computes accurate Haversine distance', () => {
    expect(haversineMeters(40.7128, -74.006, 40.7128, -74.006)).toBeCloseTo(0, 3);
    const meters = haversineMeters(40.7128, -74.006, 40.7137, -74.006);
    expect(meters).toBeGreaterThan(95);
    expect(meters).toBeLessThan(105);
  });

  it('computes composite duplicate score matching spec formula', () => {
    const identical = computeDuplicateScore({
      sameCategory: true,
      bothHaveCoords: true,
      distanceMeters: 0,
      radiusMeters: 150,
      sameZone: true,
      ftsRank: 0.5,
      trigramSimilarity: 1.0,
    });
    expect(identical).toBe(1);

    const partial = computeDuplicateScore({
      sameCategory: true,
      bothHaveCoords: true,
      distanceMeters: 75,
      radiusMeters: 150,
      sameZone: false,
      ftsRank: 0.25,
      trigramSimilarity: 0.5,
    });
    // 0.45 * 0.5 + 0.40 * 0.5 + 0.15 = 0.575
    expect(partial).toBe(0.575);
  });

  it('honors user notification preferences per channel and event type', () => {
    expect(isChannelAllowedByPrefs(null, 'report.in_progress', 'email')).toBe(false);
    expect(isChannelAllowedByPrefs(null, 'sla.escalated', 'email')).toBe(true);

    const prefs = {
      inAppEnabled: true,
      emailEnabled: false,
      eventTypes: { 'sla.escalated': true, 'report.created': false },
    };
    expect(isChannelAllowedByPrefs(prefs, 'sla.escalated', 'in_app')).toBe(true);
    expect(isChannelAllowedByPrefs(prefs, 'sla.escalated', 'email')).toBe(false);
    expect(isChannelAllowedByPrefs(prefs, 'report.created', 'in_app')).toBe(false);
  });
});

function makeOutboxRow(overrides: Partial<OutboxRow> = {}): OutboxRow {
  return {
    id: '33333333-3333-4333-8333-333333333333',
    organisation_id: '11111111-1111-4111-8111-111111111111',
    aggregate_type: 'report',
    aggregate_id: '22222222-2222-4222-8222-222222222222',
    event_type: 'report.triaged',
    payload_json: {},
    status: 'processing',
    attempts: 1,
    available_at: '2026-12-22T12:00:00.000Z',
    locked_at: '2026-12-22T12:00:01.000Z',
    processed_at: null,
    last_error: null,
    created_at: '2026-12-22T12:00:00.000Z',
    ...overrides,
  };
}

describe('security and seam fixes', () => {
  it('recursively redacts sensitive keys before persisting DLQ payloads', async () => {
    const input = {
      reportNumber: 'RPT-101',
      token: 'raw-token',
      inviteToken: 'inv-123',
      nested: {
        refreshToken: 'ref-456',
        password: 'pw',
        Secret: 'top-secret',
        items: [
          {
            authorization: 'Bearer abc',
            cookie: 'sid=1',
            dsn: 'postgres://user:pass@host/db',
            safe: 'keep-me',
          },
        ],
      },
    };

    const redacted = redactSensitivePayload(input) as Record<string, unknown>;
    expect(redacted.reportNumber).toBe('RPT-101');
    expect(redacted.token).toBe('[REDACTED]');
    expect(redacted.inviteToken).toBe('[REDACTED]');
    const nested = redacted.nested as Record<string, unknown>;
    expect(nested.refreshToken).toBe('[REDACTED]');
    expect(nested.password).toBe('[REDACTED]');
    expect(nested.Secret).toBe('[REDACTED]');
    const item = (nested.items as Array<Record<string, unknown>>)[0];
    expect(item?.authorization).toBe('[REDACTED]');
    expect(item?.cookie).toBe('[REDACTED]');
    expect(item?.dsn).toBe('[REDACTED]');
    expect(item?.safe).toBe('keep-me');

    const query = vi.fn().mockResolvedValue({ rowCount: 1, rows: [] });
    await persistDeadLetterJob(
      { query } as unknown as Pool,
      pino({ level: 'silent' }),
      {
        queueName: 'notifications',
        jobId: 'job-1',
        jobName: 'invitation.created',
        organisationId: '11111111-1111-4111-8111-111111111111',
        payload: input,
        error: new Error('smtp failed'),
        attemptsMade: 3,
      },
    );
    const persistedJson = JSON.parse(String(query.mock.calls[0]?.[1]?.[5]));
    expect(persistedJson.token).toBe('[REDACTED]');
    expect(persistedJson.inviteToken).toBe('[REDACTED]');
    expect(persistedJson.nested.items[0].dsn).toBe('[REDACTED]');
    expect(persistedJson.nested.items[0].safe).toBe('keep-me');
  });

  it('defaults isInternal to true when omitted or when reportId is null', () => {
    const omitted = buildSsePayload(makeOutboxRow({ payload_json: { seq: 5 } }));
    expect(omitted.isInternal).toBe(true);

    const nullReport = buildSsePayload(
      makeOutboxRow({
        aggregate_type: 'invitation',
        aggregate_id: '44444444-4444-4444-8444-444444444444',
        event_type: 'invitation.created',
        payload_json: { isInternal: false },
      }),
    );
    expect(nullReport.reportId).toBeNull();
    expect(nullReport.isInternal).toBe(true);

    const publicReport = buildSsePayload(
      makeOutboxRow({ payload_json: { seq: 6, isInternal: false } }),
    );
    expect(publicReport.isInternal).toBe(false);
  });

  it('unwraps dlq_replay payloads and skips SSE for replay, invitation, and non-publishSse events', async () => {
    const replayRow = makeOutboxRow({
      aggregate_type: 'dlq_replay',
      event_type: 'fallback.name',
      payload_json: {
        targetQueue: QUEUES.SLA,
        originalJobName: 'sla.sweep',
        payload: { batchSize: 25, flag: true },
        dlqId: 'dlq-1',
      },
    });
    expect(resolveReplayDispatch(replayRow)).toEqual({
      targetQueues: [QUEUES.SLA],
      jobName: 'sla.sweep',
      jobData: { batchSize: 25, flag: true },
    });
    expect(shouldPublishSse(replayRow)).toBe(false);

    const flatReplayRow = makeOutboxRow({
      aggregate_type: 'dlq_replay',
      event_type: 'report.created',
      payload_json: {
        originalQueue: QUEUES.REPORT_AI,
        organisationId: '11111111-1111-4111-8111-111111111111',
        reportId: '22222222-2222-4222-8222-222222222222',
        dlqId: 'dlq-2',
        replayedBy: 'user-1',
      },
    });
    expect(resolveReplayDispatch(flatReplayRow)).toEqual({
      targetQueues: [QUEUES.REPORT_AI],
      jobName: 'report.created',
      jobData: {
        organisationId: '11111111-1111-4111-8111-111111111111',
        reportId: '22222222-2222-4222-8222-222222222222',
      },
    });

    const inviteRow = makeOutboxRow({
      aggregate_type: 'invitation',
      event_type: 'invitation.created',
      payload_json: { publishSse: true },
    });
    expect(shouldPublishSse(inviteRow)).toBe(false);
    expect(shouldPublishSse(makeOutboxRow({ payload_json: {} }))).toBe(false);
    expect(shouldPublishSse(makeOutboxRow({ payload_json: { publishSse: true } }))).toBe(true);

    const slaQueueAdd = vi.fn().mockResolvedValue(undefined);
    const notifQueueAdd = vi.fn().mockResolvedValue(undefined);
    const publish = vi.fn().mockResolvedValue(1);
    const poolQuery = vi
      .fn()
      .mockResolvedValueOnce({
        rows: [
          replayRow,
          makeOutboxRow({
            id: '55555555-5555-4555-8555-555555555555',
            event_type: 'sla.escalated',
            payload_json: { seq: 9, status: 'in_progress', isInternal: true, publishSse: true },
          }),
        ],
      })
      .mockResolvedValue({ rowCount: 1, rows: [] });

    const queueStub = () => ({ add: vi.fn().mockResolvedValue(undefined) });
    const relay = new OutboxRelay({
      pool: { query: poolQuery } as unknown as Pool,
      redisPub: { publish } as unknown as Redis,
      queues: {
        [QUEUES.REPORT_AI]: queueStub(),
        [QUEUES.DEDUPLICATION]: queueStub(),
        [QUEUES.NOTIFICATIONS]: { add: notifQueueAdd },
        [QUEUES.SLA]: { add: slaQueueAdd },
        [QUEUES.ANALYTICS]: queueStub(),
        [QUEUES.CLEANUP]: queueStub(),
      } as never,
      logger: pino({ level: 'silent' }),
    });

    const count = await relay.pollOnce();
    expect(count).toBe(2);
    expect(slaQueueAdd).toHaveBeenCalledWith(
      'sla.sweep',
      { batchSize: 25, flag: true },
      { jobId: replayRow.id },
    );
    expect(notifQueueAdd).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it('handles invitation.created via SMTP without inserting notifications and enforces required fields', async () => {
    const query = vi.fn();
    const sendMail = vi.fn().mockResolvedValue({ messageId: 'm-1' });
    const deps = {
      pool: { query } as unknown as Pool,
      transporter: { sendMail } as unknown as Transporter,
      smtpFrom: 'noreply@civicops.local',
      appOrigin: 'https://civicops.test/',
      logger: pino({ level: 'silent' }),
    };

    const result = await handleNotificationJob(
      {
        outboxId: 'evt-inv',
        organisationId: '11111111-1111-4111-8111-111111111111',
        eventType: 'invitation.created',
        payload: { email: 'new@example.com', role: 'officer', token: 'a+b/c=1' },
      },
      deps,
    );

    expect(result).toEqual({ processed: 1, emailsSent: 1, skippedPref: 0 });
    expect(query).not.toHaveBeenCalled();
    expect(sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'new@example.com',
        text: expect.stringContaining('https://civicops.test/invite/a%2Bb%2Fc%3D1'),
      }),
    );

    await expect(
      handleNotificationJob(
        {
          outboxId: 'evt-bad',
          organisationId: '11111111-1111-4111-8111-111111111111',
          eventType: 'invitation.created',
          payload: { email: 'new@example.com' },
        },
        deps,
      ),
    ).rejects.toBeInstanceOf(UnrecoverableError);
  });

  it('provides copy for all newly added event types', () => {
    const events = [
      'report.rejected',
      'report.cancelled',
      'report.blocked',
      'report.unblocked',
      'report.verification_rejected',
      'assignment.accepted',
      'assignment.reassignment_requested',
      'invitation.created',
    ];
    for (const eventType of events) {
      const copy = buildCopy(
        {
          outboxId: 'evt-1',
          organisationId: '11111111-1111-4111-8111-111111111111',
          eventType,
          payload: { reportNumber: 'R-42', role: 'supervisor', token: 'tok-123' },
        },
        'https://civicops.test',
      );
      expect(copy.title.length).toBeGreaterThan(0);
      expect(copy.body.length).toBeGreaterThan(0);
      expect(copy.body).not.toContain('emitted event');
    }
  });

  it('routes staff events, worker verification rejections, and enforces active org membership join', async () => {
    const staffPool = {
      query: vi
        .fn()
        .mockResolvedValueOnce({
          rows: [{ reporter_id: 'citizen-1', department_id: 'dept-1' }],
        })
        .mockResolvedValueOnce({
          rows: [{ user_id: 'officer-1' }, { user_id: 'sup-1' }],
        }),
    } as unknown as Pool;

    const recipients = await resolveRecipients(staffPool, {
      outboxId: 'evt-1',
      organisationId: 'org-1',
      eventType: 'report.created',
      reportId: 'rep-1',
    });
    expect(recipients).toEqual(['officer-1', 'sup-1']);

    const workerRecipients = await resolveRecipients(staffPool, {
      outboxId: 'evt-2',
      organisationId: 'org-1',
      eventType: 'report.verification_rejected',
      reportId: 'rep-1',
      payload: { workerId: 'worker-9' },
    });
    expect(workerRecipients).toEqual(['worker-9']);

    const checkPool = {
      query: vi.fn().mockResolvedValueOnce({ rows: [] }),
    } as unknown as Pool;
    await handleNotificationJob(
      {
        outboxId: 'evt-3',
        organisationId: 'org-1',
        eventType: 'report.triaged',
        recipientUserIds: ['cross-tenant-user'],
      },
      {
        pool: checkPool,
        transporter: { sendMail: vi.fn() } as unknown as Transporter,
        smtpFrom: 'noreply@civicops.local',
        logger: pino({ level: 'silent' }),
      },
    );
    const sql = String((checkPool.query as ReturnType<typeof vi.fn>).mock.calls[0]?.[0]);
    expect(sql).toContain('INNER JOIN memberships m');
    expect(sql).toContain('m.organisation_id = $1');
    expect(sql).toContain("m.status = 'active'");
    expect(sql).toContain('m.deleted_at IS NULL');
  });

  it('purges published outbox_events older than 7 days and expands logger redact paths', async () => {
    const query = vi.fn().mockResolvedValue({ rowCount: 3 });
    const res = await handleCleanupJob({ query } as unknown as Pool, pino({ level: 'silent' }));
    expect(res.deletedOutboxEvents).toBe(3);
    const sqls = query.mock.calls.map((c) => String(c[0]));
    expect(sqls.some((s) => s.includes('DELETE FROM outbox_events') && s.includes("interval '7 days'"))).toBe(
      true,
    );

    for (const path of [
      'fullName',
      '*.fullName',
      '*.*.fullName',
      'secret',
      '*.secret',
      '*.*.secret',
      'inviteToken',
      '*.inviteToken',
      'S3_SECRET_KEY',
      'DATABASE_URL',
      'JWT_ACCESS_SECRET',
      'SMTP_PASS',
      'set-cookie',
      'res.headers["set-cookie"]',
      'req.headers.cookie',
    ]) {
      expect(REDACT_PATHS).toContain(path);
    }
  });
});
