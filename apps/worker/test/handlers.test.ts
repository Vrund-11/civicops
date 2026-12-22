import { QUEUES } from '@civicops/config';
import { describe, expect, it } from 'vitest';
import { buildDailySummaryText } from '../src/ai/classifier.js';
import { extractOrganisationId } from '../src/dlq.js';
import { computeDuplicateScore, haversineMeters } from '../src/handlers/deduplication.js';
import { isChannelAllowedByPrefs } from '../src/handlers/notifications.js';
import {
  buildNotificationDedupKey,
  buildSsePayload,
  calculateOutboxBackoffMs,
  formatDlqError,
  getSseChannel,
  resolveQueuesForEvent,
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
