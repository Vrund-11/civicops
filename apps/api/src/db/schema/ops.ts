import { sql } from 'drizzle-orm';
import {
  boolean,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { organisations, users } from './org-auth.js';
import { reports } from './reports.js';

export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').primaryKey(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    reportId: uuid('report_id').references(() => reports.id),
    sourceEventId: uuid('source_event_id'),
    channel: text('channel').notNull(),
    type: text('type').notNull(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    payloadJson: jsonb('payload_json').notNull().default({}),
    deliveryStatus: text('delivery_status').notNull().default('pending'),
    readAt: timestamp('read_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_notifications_dedup')
      .on(t.sourceEventId, t.userId, t.channel)
      .where(sql`${t.sourceEventId} IS NOT NULL`),
    index('idx_notifications_org_user_read_created').on(
      t.organisationId,
      t.userId,
      t.readAt,
      t.createdAt,
    ),
  ],
);

export const userNotificationPreferences = pgTable(
  'user_notification_preferences',
  {
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    inAppEnabled: boolean('in_app_enabled').notNull().default(true),
    emailEnabled: boolean('email_enabled').notNull().default(true),
    eventTypesJson: jsonb('event_types_json')
      .notNull()
      .default({
        'report.created': true,
        'report.triaged': true,
        'assignment.created': true,
        'report.in_progress': false,
        'report.resolved_pending_verification': true,
        'report.verified': true,
        'report.reopened': true,
        'sla.escalated': true,
      }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.organisationId, t.userId] })],
);

export const outboxEvents = pgTable(
  'outbox_events',
  {
    id: uuid('id').primaryKey(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id),
    aggregateType: text('aggregate_type').notNull(),
    aggregateId: uuid('aggregate_id').notNull(),
    eventType: text('event_type').notNull(),
    payloadJson: jsonb('payload_json').notNull(),
    status: text('status').notNull().default('pending'),
    attempts: smallint('attempts').notNull().default(0),
    availableAt: timestamp('available_at', { withTimezone: true }).notNull().defaultNow(),
    lockedAt: timestamp('locked_at', { withTimezone: true }),
    processedAt: timestamp('processed_at', { withTimezone: true }),
    lastError: text('last_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_outbox_pending_available')
      .on(t.status, t.availableAt)
      .where(sql`${t.status} IN ('pending','processing')`),
  ],
);

export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    id: uuid('id').primaryKey(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id),
    key: text('key').notNull(),
    actorId: uuid('actor_id')
      .notNull()
      .references(() => users.id),
    method: text('method').notNull(),
    path: text('path').notNull(),
    requestHash: text('request_hash').notNull(),
    status: text('status').notNull().default('in_progress'),
    responseStatus: smallint('response_status'),
    responseJson: jsonb('response_json'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_idempotency_scope').on(t.organisationId, t.key, t.actorId, t.method, t.path),
    index('idx_idempotency_expires').on(t.expiresAt),
  ],
);

export const deadLetterJobs = pgTable(
  'dead_letter_jobs',
  {
    id: uuid('id').primaryKey(),
    queueName: text('queue_name').notNull(),
    jobId: text('job_id').notNull(),
    jobName: text('job_name').notNull(),
    organisationId: uuid('organisation_id').references(() => organisations.id),
    payloadJson: jsonb('payload_json').notNull(),
    errorMessage: text('error_message').notNull(),
    attemptsMade: smallint('attempts_made').notNull().default(0),
    status: text('status').notNull().default('open'),
    failedAt: timestamp('failed_at', { withTimezone: true }).notNull().defaultNow(),
    replayedAt: timestamp('replayed_at', { withTimezone: true }),
    replayedBy: uuid('replayed_by').references(() => users.id),
  },
  (t) => [index('idx_dlq_org_status_failed').on(t.organisationId, t.status, t.failedAt)],
);

export const dailyMetrics = pgTable(
  'daily_metrics',
  {
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id),
    metricDate: date('metric_date').notNull(),
    departmentIdKey: uuid('department_id_key').notNull(),
    zoneIdKey: uuid('zone_id_key').notNull(),
    openCount: integer('open_count').notNull().default(0),
    createdCount: integer('created_count').notNull().default(0),
    resolvedCount: integer('resolved_count').notNull().default(0),
    verifiedCount: integer('verified_count').notNull().default(0),
    reopenedCount: integer('reopened_count').notNull().default(0),
    duplicateCount: integer('duplicate_count').notNull().default(0),
    slaMetCount: integer('sla_met_count').notNull().default(0),
    slaBreachedCount: integer('sla_breached_count').notNull().default(0),
    avgTriageSeconds: doublePrecision('avg_triage_seconds'),
    avgResolveSeconds: doublePrecision('avg_resolve_seconds'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({
      columns: [t.organisationId, t.metricDate, t.departmentIdKey, t.zoneIdKey],
    }),
  ],
);
