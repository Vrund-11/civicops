import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  bigserial,
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  real,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { departments, organisations, users, zones } from './org-auth.js';

export const reports = pgTable(
  'reports',
  {
    id: uuid('id').primaryKey(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id),
    reportNumber: text('report_number').notNull(),
    reporterId: uuid('reporter_id')
      .notNull()
      .references(() => users.id),
    departmentId: uuid('department_id').references(() => departments.id),
    zoneId: uuid('zone_id').references(() => zones.id),
    category: text('category').notNull(),
    requiredSkill: text('required_skill'),
    title: text('title').notNull(),
    description: text('description').notNull(),
    priority: text('priority').notNull().default('medium'),
    safetyCritical: boolean('safety_critical').notNull().default(false),
    status: text('status').notNull().default('submitted'),
    latitude: doublePrecision('latitude'),
    longitude: doublePrecision('longitude'),
    locationText: text('location_text').notNull(),
    canonicalReportId: uuid('canonical_report_id').references((): AnyPgColumn => reports.id),
    dueAt: timestamp('due_at', { withTimezone: true }),
    triagedAt: timestamp('triaged_at', { withTimezone: true }),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    slaEscalatedAt: timestamp('sla_escalated_at', { withTimezone: true }),
    reopenCount: smallint('reopen_count').notNull().default(0),
    completionNotes: text('completion_notes'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('uq_reports_org_number').on(t.organisationId, t.reportNumber),
    index('idx_reports_org_status_created')
      .on(t.organisationId, t.status, t.createdAt)
      .where(sql`${t.deletedAt} IS NULL`),
    index('idx_reports_org_category_status')
      .on(t.organisationId, t.category, t.status)
      .where(sql`${t.deletedAt} IS NULL`),
    index('idx_reports_org_dept_priority_due')
      .on(t.organisationId, t.departmentId, t.priority, t.dueAt)
      .where(sql`${t.deletedAt} IS NULL`),
    index('idx_reports_org_zone_status_created')
      .on(t.organisationId, t.zoneId, t.status, t.createdAt)
      .where(sql`${t.deletedAt} IS NULL`),
    index('idx_reports_org_reporter_created')
      .on(t.organisationId, t.reporterId, t.createdAt)
      .where(sql`${t.deletedAt} IS NULL`),
    index('idx_reports_org_geo_open')
      .on(t.organisationId, t.latitude, t.longitude)
      .where(
        sql`${t.deletedAt} IS NULL AND ${t.latitude} IS NOT NULL AND ${t.status} NOT IN ('verified','rejected','cancelled')`,
      ),
    index('idx_reports_org_sla_open')
      .on(t.organisationId, t.dueAt)
      .where(
        sql`${t.deletedAt} IS NULL AND ${t.slaEscalatedAt} IS NULL AND ${t.status} IN ('submitted','triaged','assigned','accepted','in_progress','reassignment_requested','blocked','reopened')`,
      ),
    check('chk_reports_title_len', sql`char_length(${t.title}) BETWEEN 4 AND 160`),
    check('chk_reports_desc_len', sql`char_length(${t.description}) BETWEEN 10 AND 4000`),
    check('chk_reports_priority', sql`${t.priority} IN ('low','medium','high','critical')`),
    check(
      'chk_reports_status',
      sql`${t.status} IN ('submitted','triaged','assigned','accepted','in_progress','resolved_pending_verification','verified','rejected','reassignment_requested','blocked','reopened','cancelled')`,
    ),
    check('chk_reports_lat_lng_pair', sql`(${t.latitude} IS NULL) = (${t.longitude} IS NULL)`),
    check(
      'chk_reports_lat_range',
      sql`${t.latitude} IS NULL OR (-90 <= ${t.latitude} AND ${t.latitude} <= 90)`,
    ),
    check(
      'chk_reports_lng_range',
      sql`${t.longitude} IS NULL OR (-180 <= ${t.longitude} AND ${t.longitude} <= 180)`,
    ),
  ],
);

export const reportAttachments = pgTable(
  'report_attachments',
  {
    id: uuid('id').primaryKey(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id),
    reportId: uuid('report_id')
      .notNull()
      .references(() => reports.id),
    objectKey: text('object_key').notNull().unique(),
    originalFilename: text('original_filename').notNull(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    checksumSha256: text('checksum_sha256').notNull(),
    evidenceStage: text('evidence_stage').notNull(),
    uploadStatus: text('upload_status').notNull().default('pending'),
    uploadedBy: uuid('uploaded_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    check('chk_attachments_size', sql`${t.sizeBytes} > 0 AND ${t.sizeBytes} <= 10485760`),
    check(
      'chk_attachments_stage',
      sql`${t.evidenceStage} IN ('initial','progress','completion')`,
    ),
    check(
      'chk_attachments_status',
      sql`${t.uploadStatus} IN ('pending','verified','failed','expired')`,
    ),
  ],
);

export const assignments = pgTable(
  'assignments',
  {
    id: uuid('id').primaryKey(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id),
    reportId: uuid('report_id')
      .notNull()
      .references(() => reports.id),
    workerId: uuid('worker_id')
      .notNull()
      .references(() => users.id),
    assignedBy: uuid('assigned_by')
      .notNull()
      .references(() => users.id),
    status: text('status').notNull(),
    assignmentMode: text('assignment_mode').notNull(),
    scoreSnapshotJson: jsonb('score_snapshot_json'),
    rejectionReason: text('rejection_reason'),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_assignments_one_active_per_report')
      .on(t.reportId)
      .where(sql`${t.status} IN ('assigned','accepted','in_progress')`),
    index('idx_assignments_org_worker_status').on(t.organisationId, t.workerId, t.status),
    check(
      'chk_assignments_status',
      sql`${t.status} IN ('assigned','accepted','in_progress','completed','rejected','reassigned','cancelled')`,
    ),
    check('chk_assignments_mode', sql`${t.assignmentMode} IN ('manual','auto')`),
  ],
);

export const reportEvents = pgTable(
  'report_events',
  {
    seq: bigserial('seq', { mode: 'number' }).notNull(),
    id: uuid('id').primaryKey(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id),
    reportId: uuid('report_id')
      .notNull()
      .references(() => reports.id),
    actorId: uuid('actor_id').references(() => users.id),
    eventType: text('event_type').notNull(),
    fromStatus: text('from_status'),
    toStatus: text('to_status'),
    reason: text('reason'),
    isInternal: boolean('is_internal').notNull().default(false),
    metadataJson: jsonb('metadata_json').notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_report_events_report_created_seq').on(t.reportId, t.createdAt, t.seq),
    index('idx_report_events_org_seq').on(t.organisationId, t.seq),
  ],
);

export const reportMerges = pgTable(
  'report_merges',
  {
    id: uuid('id').primaryKey(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id),
    sourceReportId: uuid('source_report_id')
      .notNull()
      .unique()
      .references(() => reports.id),
    canonicalReportId: uuid('canonical_report_id')
      .notNull()
      .references(() => reports.id),
    mergedBy: uuid('merged_by')
      .notNull()
      .references(() => users.id),
    similarityScore: real('similarity_score'),
    reason: text('reason').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check('chk_report_merges_distinct', sql`${t.sourceReportId} <> ${t.canonicalReportId}`)],
);

export const aiSuggestions = pgTable(
  'ai_suggestions',
  {
    id: uuid('id').primaryKey(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id),
    reportId: uuid('report_id')
      .notNull()
      .references(() => reports.id),
    suggestionType: text('suggestion_type').notNull(),
    source: text('source').notNull(),
    modelName: text('model_name').notNull(),
    promptVersion: text('prompt_version').notNull(),
    suggestedCategory: text('suggested_category'),
    suggestedPriority: text('suggested_priority'),
    safetyFlagSuggested: boolean('safety_flag_suggested').notNull().default(false),
    confidence: real('confidence'),
    explanation: text('explanation').notNull(),
    rawOutputJson: jsonb('raw_output_json').notNull().default({}),
    reviewerId: uuid('reviewer_id').references(() => users.id),
    reviewDecision: text('review_decision'),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_ai_suggestions_classification_version')
      .on(t.reportId, t.suggestionType, t.promptVersion)
      .where(sql`${t.suggestionType} = 'classification'`),
    check(
      'chk_ai_suggestion_type',
      sql`${t.suggestionType} IN ('classification','duplicate_summary','daily_summary')`,
    ),
    check('chk_ai_source', sql`${t.source} IN ('ollama','keyword_rules')`),
    check(
      'chk_ai_review_decision',
      sql`${t.reviewDecision} IS NULL OR ${t.reviewDecision} IN ('accepted','modified','rejected')`,
    ),
  ],
);
