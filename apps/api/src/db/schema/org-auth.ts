import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  doublePrecision,
  index,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

export const DEFAULT_ORG_SETTINGS = {
  reopen_window_days: 7,
  max_reopens: 2,
  require_completion_evidence: true,
  public_report_feed_enabled: false,
  duplicate_radius_meters: 150,
  duplicate_window_days: 14,
  auto_assign_min_score: 30,
};

export const organisations = pgTable(
  'organisations',
  {
    id: uuid('id').primaryKey(),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    timezone: text('timezone').notNull().default('UTC'),
    status: text('status').notNull().default('active'),
    settingsJson: jsonb('settings_json').notNull().default(DEFAULT_ORG_SETTINGS),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('uq_organisations_slug_active')
      .on(t.slug)
      .where(sql`${t.deletedAt} IS NULL`),
    check('chk_organisations_name_len', sql`char_length(${t.name}) BETWEEN 2 AND 120`),
    check('chk_organisations_slug_fmt', sql`${t.slug} ~ '^[a-z0-9-]+$'`),
    check('chk_organisations_status', sql`${t.status} IN ('active','suspended')`),
  ],
);

export const organisationCounters = pgTable(
  'organisation_counters',
  {
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id),
    counterYear: smallint('counter_year').notNull(),
    lastValue: bigint('last_value', { mode: 'number' }).notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.organisationId, t.counterYear] })],
);

export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey(),
    email: text('email').notNull(),
    passwordHash: text('password_hash').notNull(),
    fullName: text('full_name').notNull(),
    phone: text('phone'),
    platformRole: text('platform_role').notNull().default('none'),
    status: text('status').notNull().default('active'),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('uq_users_email_lower_active')
      .on(sql`lower(${t.email})`)
      .where(sql`${t.deletedAt} IS NULL`),
    check('chk_users_full_name_len', sql`char_length(${t.fullName}) BETWEEN 1 AND 120`),
    check('chk_users_platform_role', sql`${t.platformRole} IN ('none','platform_admin')`),
    check('chk_users_status', sql`${t.status} IN ('active','invited','suspended')`),
  ],
);

export const refreshSessions = pgTable(
  'refresh_sessions',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    organisationId: uuid('organisation_id').references(() => organisations.id),
    familyId: uuid('family_id').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    replacedById: uuid('replaced_by_id').references((): AnyPgColumn => refreshSessions.id),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokedReason: text('revoked_reason'),
    userAgentHash: text('user_agent_hash'),
    ipPrefix: text('ip_prefix'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_refresh_sessions_user_revoked').on(t.userId, t.revokedAt),
    index('idx_refresh_sessions_family').on(t.familyId),
    index('idx_refresh_sessions_expires').on(t.expiresAt),
  ],
);

export const departments = pgTable(
  'departments',
  {
    id: uuid('id').primaryKey(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id),
    name: text('name').notNull(),
    code: text('code').notNull(),
    categoryRulesJson: jsonb('category_rules_json').notNull().default({ categories: [], keywords: [] }),
    slaRulesJson: jsonb('sla_rules_json')
      .notNull()
      .default({ low_hours: 168, medium_hours: 72, high_hours: 24, critical_hours: 6 }),
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('uq_departments_org_code_active')
      .on(t.organisationId, t.code)
      .where(sql`${t.deletedAt} IS NULL`),
  ],
);

export const zones = pgTable(
  'zones',
  {
    id: uuid('id').primaryKey(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id),
    name: text('name').notNull(),
    code: text('code').notNull(),
    boundaryGeometry: jsonb('boundary_geometry').notNull(),
    minLat: doublePrecision('min_lat').notNull(),
    maxLat: doublePrecision('max_lat').notNull(),
    minLng: doublePrecision('min_lng').notNull(),
    maxLng: doublePrecision('max_lng').notNull(),
    centroidLat: doublePrecision('centroid_lat').notNull(),
    centroidLng: doublePrecision('centroid_lng').notNull(),
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('uq_zones_org_code_active')
      .on(t.organisationId, t.code)
      .where(sql`${t.deletedAt} IS NULL`),
    check(
      'chk_zones_lat_bounds',
      sql`-90 <= ${t.minLat} AND ${t.maxLat} <= 90 AND ${t.minLat} <= ${t.maxLat}`,
    ),
    check(
      'chk_zones_lng_bounds',
      sql`-180 <= ${t.minLng} AND ${t.maxLng} <= 180 AND ${t.minLng} <= ${t.maxLng}`,
    ),
  ],
);

export const memberships = pgTable(
  'memberships',
  {
    id: uuid('id').primaryKey(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    role: text('role').notNull(),
    departmentId: uuid('department_id').references(() => departments.id),
    zoneId: uuid('zone_id').references(() => zones.id),
    status: text('status').notNull().default('active'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('uq_memberships_org_user_active')
      .on(t.organisationId, t.userId)
      .where(sql`${t.deletedAt} IS NULL`),
    index('idx_memberships_org_role_dept_status').on(
      t.organisationId,
      t.role,
      t.departmentId,
      t.status,
    ),
    check(
      'chk_memberships_role',
      sql`${t.role} IN ('citizen','officer','worker','supervisor','org_admin')`,
    ),
    check('chk_memberships_status', sql`${t.status} IN ('active','inactive','suspended')`),
  ],
);

export const invitations = pgTable('invitations', {
  id: uuid('id').primaryKey(),
  organisationId: uuid('organisation_id')
    .notNull()
    .references(() => organisations.id),
  email: text('email').notNull(),
  role: text('role').notNull(),
  departmentId: uuid('department_id').references(() => departments.id),
  zoneId: uuid('zone_id').references(() => zones.id),
  tokenHash: text('token_hash').notNull().unique(),
  invitedBy: uuid('invited_by')
    .notNull()
    .references(() => users.id),
  acceptedAt: timestamp('accepted_at', { withTimezone: true }),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const workerProfiles = pgTable(
  'worker_profiles',
  {
    membershipId: uuid('membership_id')
      .primaryKey()
      .references(() => memberships.id, { onDelete: 'cascade' }),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id),
    skills: text('skills').array().notNull().default(sql`'{}'::text[]`),
    maxActiveTasks: smallint('max_active_tasks').notNull().default(5),
    homeZoneId: uuid('home_zone_id').references(() => zones.id),
    lastLat: doublePrecision('last_lat'),
    lastLng: doublePrecision('last_lng'),
    available: boolean('available').notNull().default(true),
    shiftNotes: text('shift_notes'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_worker_profiles_org_zone_avail').on(t.organisationId, t.homeZoneId, t.available),
    index('idx_worker_profiles_skills_gin').using('gin', t.skills),
    check('chk_worker_max_active_tasks', sql`${t.maxActiveTasks} BETWEEN 1 AND 50`),
  ],
);
