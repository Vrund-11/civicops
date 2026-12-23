import { z } from 'zod';
import {
  ALLOWED_IMAGE_MIMES,
  CATEGORY_ENUM,
  EVIDENCE_STAGE_ENUM,
  PLATFORM_ROLE_ENUM,
  PRIORITY_ENUM,
  REPORT_STATUS_ENUM,
  ROLE_ENUM,
} from './enums.js';

export const uuidSchema = z.string().uuid();

export const cursorQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().min(1).optional(),
});

export const errorEnvelopeSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.record(z.unknown()).optional(),
  }),
  requestId: z.string(),
});
export type ErrorEnvelope = z.infer<typeof errorEnvelopeSchema>;

// Auth
export const registerSchema = z.object({
  organisationName: z.string().min(2).max(120),
  organisationSlug: z
    .string()
    .min(2)
    .max(64)
    .regex(/^[a-z0-9-]+$/, 'Slug must be lowercase alphanumeric and hyphens only.'),
  fullName: z.string().min(1).max(120),
  email: z.string().email().max(255),
  password: z.string().min(10).max(128),
  phone: z.string().min(5).max(32).optional(),
});

export const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1).max(128),
  organisationSlug: z.string().min(2).max(64).optional(),
});

export const acceptInvitationSchema = z.object({
  token: z.string().min(16).max(256),
  fullName: z.string().min(1).max(120),
  password: z.string().min(10).max(128),
  phone: z.string().min(5).max(32).optional(),
});

export const authUserResponseSchema = z.object({
  user: z.object({
    id: uuidSchema,
    email: z.string().email(),
    fullName: z.string(),
    phone: z.string().nullable(),
    platformRole: PLATFORM_ROLE_ENUM,
    status: z.string(),
  }),
  organisation: z
    .object({
      id: uuidSchema,
      name: z.string(),
      slug: z.string(),
      timezone: z.string(),
      status: z.string(),
    })
    .nullable(),
  membership: z
    .object({
      id: uuidSchema,
      role: ROLE_ENUM,
      departmentId: uuidSchema.nullable(),
      zoneId: uuidSchema.nullable(),
      status: z.string(),
    })
    .nullable(),
});
export type AuthMeResponse = z.infer<typeof authUserResponseSchema>;

// Organisations
export const orgSettingsSchema = z.object({
  reopen_window_days: z.number().int().min(1).max(90).default(7),
  max_reopens: z.number().int().min(0).max(10).default(2),
  require_completion_evidence: z.boolean().default(true),
  public_report_feed_enabled: z.boolean().default(false),
  duplicate_radius_meters: z.number().int().min(10).max(5000).default(150),
  duplicate_window_days: z.number().int().min(1).max(90).default(14),
  auto_assign_min_score: z.number().min(0).max(100).default(30),
});
export type OrgSettings = z.infer<typeof orgSettingsSchema>;

export const updateOrgSchema = z.object({
  name: z.string().min(2).max(120).optional(),
  timezone: z.string().min(1).max(64).optional(),
  settings: orgSettingsSchema.partial().optional(),
});

export const createPlatformOrgSchema = z.object({
  name: z.string().min(2).max(120),
  slug: z
    .string()
    .min(2)
    .max(64)
    .regex(/^[a-z0-9-]+$/),
  timezone: z.string().min(1).max(64).default('UTC'),
  bootstrapAdmin: z
    .object({
      email: z.string().email().max(255),
      fullName: z.string().min(1).max(120),
      password: z.string().min(10).max(128).optional(),
    })
    .optional(),
});

export const switchOrganisationSchema = z
  .object({
    organisationId: uuidSchema.optional(),
    organisationSlug: z.string().min(2).max(64).optional(),
  })
  .refine((d) => Boolean(d.organisationId || d.organisationSlug), {
    message: 'organisationId or organisationSlug is required.',
  });

// Users / Memberships
export const inviteUserSchema = z.object({
  email: z.string().email(),
  role: ROLE_ENUM,
  departmentId: uuidSchema.optional(),
  zoneId: uuidSchema.optional(),
});

export const updateMembershipSchema = z.object({
  role: ROLE_ENUM.optional(),
  departmentId: uuidSchema.nullable().optional(),
  zoneId: uuidSchema.nullable().optional(),
  status: z.enum(['active', 'inactive', 'suspended']).optional(),
});

// Departments & Zones
export const departmentCategoryRulesSchema = z.object({
  categories: z.array(CATEGORY_ENUM).default([]),
  keywords: z.array(z.string()).default([]),
});

export const departmentSlaRulesSchema = z.object({
  low_hours: z.number().int().min(1).max(720).default(168),
  medium_hours: z.number().int().min(1).max(720).default(72),
  high_hours: z.number().int().min(1).max(720).default(24),
  critical_hours: z.number().int().min(1).max(720).default(6),
});

export const createDepartmentSchema = z.object({
  name: z.string().min(2).max(120),
  code: z
    .string()
    .min(2)
    .max(32)
    .regex(/^[A-Z0-9_]+$/),
  categoryRules: departmentCategoryRulesSchema.default({}),
  slaRules: departmentSlaRulesSchema.default({}),
});

export const createZoneSchema = z.object({
  name: z.string().min(2).max(120),
  code: z
    .string()
    .min(2)
    .max(32)
    .regex(/^[A-Z0-9_-]+$/),
  boundaryGeometry: z.record(z.unknown()),
  minLat: z.number().min(-90).max(90),
  maxLat: z.number().min(-90).max(90),
  minLng: z.number().min(-180).max(180),
  maxLng: z.number().min(-180).max(180),
  centroidLat: z.number().min(-90).max(90),
  centroidLng: z.number().min(-180).max(180),
});

// Worker Profile
export const updateWorkerProfileSchema = z.object({
  skills: z.array(z.string().min(1).max(64)).max(25).optional(),
  maxActiveTasks: z.number().int().min(1).max(50).optional(),
  homeZoneId: uuidSchema.nullable().optional(),
  available: z.boolean().optional(),
  shiftNotes: z.string().max(500).nullable().optional(),
});

// Reports
export const createReportSchema = z
  .object({
    category: CATEGORY_ENUM,
    requiredSkill: z.string().min(1).max(64).optional(),
    title: z.string().min(4).max(160),
    description: z.string().min(10).max(4000),
    latitude: z.number().min(-90).max(90).optional(),
    longitude: z.number().min(-180).max(180).optional(),
    locationText: z.string().min(4).max(300),
  })
  .refine((d) => (d.latitude === undefined) === (d.longitude === undefined), {
    message: 'latitude and longitude must both be provided or both omitted.',
    path: ['latitude'],
  });

export const listReportsQuerySchema = cursorQuerySchema.extend({
  status: REPORT_STATUS_ENUM.optional(),
  category: CATEGORY_ENUM.optional(),
  priority: PRIORITY_ENUM.optional(),
  departmentId: uuidSchema.optional(),
  zoneId: uuidSchema.optional(),
  safetyCritical: z.coerce.boolean().optional(),
  mine: z.coerce.boolean().optional(),
  q: z.string().max(200).optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  nearLat: z.coerce.number().min(-90).max(90).optional(),
  nearLng: z.coerce.number().min(-180).max(180).optional(),
  radiusMeters: z.coerce.number().min(10).max(50000).optional(),
});

export const updateReportSchema = z
  .object({
    expectedVersion: z.number().int().min(1),
    category: CATEGORY_ENUM.optional(),
    requiredSkill: z.string().min(1).max(64).nullable().optional(),
    title: z.string().min(4).max(160).optional(),
    description: z.string().min(10).max(4000).optional(),
    locationText: z.string().min(4).max(300).optional(),
    latitude: z.number().min(-90).max(90).nullable().optional(),
    longitude: z.number().min(-180).max(180).nullable().optional(),
  })
  .refine((d) => (d.latitude === undefined) === (d.longitude === undefined), {
    message: 'latitude and longitude must both be provided or both omitted.',
    path: ['latitude'],
  })
  .refine(
    (d) =>
      (d.latitude === null && d.longitude === null) ||
      (d.latitude !== null && d.longitude !== null) ||
      (d.latitude === undefined && d.longitude === undefined),
    {
      message: 'latitude and longitude must both be null or both be numbers.',
      path: ['latitude'],
    },
  );

export const triageReportSchema = z.object({
  expectedVersion: z.number().int().min(1),
  category: CATEGORY_ENUM.optional(),
  priority: PRIORITY_ENUM,
  departmentId: uuidSchema,
  zoneId: uuidSchema.nullable().optional(),
  safetyCritical: z.boolean().default(false),
  reason: z.string().min(3).max(500).optional(),
  aiReview: z
    .object({
      suggestionId: uuidSchema,
      decision: z.enum(['accepted', 'modified', 'rejected']),
    })
    .optional(),
});

export const reasonActionSchema = z.object({
  expectedVersion: z.number().int().min(1),
  reason: z.string().min(5).max(1000),
});

export const verifyReportSchema = z.object({
  expectedVersion: z.number().int().min(1),
  decision: z.enum(['verify', 'reject_fix']),
  reason: z.string().min(3).max(1000).optional(),
});

export const mergeReportSchema = z.object({
  canonicalReportId: uuidSchema,
  expectedVersion: z.number().int().min(1),
  reason: z.string().min(5).max(1000),
  elevateCanonicalSafetyCritical: z.boolean().optional(),
});

// Attachments
export const presignAttachmentSchema = z.object({
  filename: z.string().min(1).max(255),
  mimeType: z.enum(ALLOWED_IMAGE_MIMES),
  sizeBytes: z.number().int().min(1).max(10 * 1024 * 1024),
  checksumSha256: z.string().regex(/^[a-fA-F0-9]{64}$/),
  evidenceStage: EVIDENCE_STAGE_ENUM.default('initial'),
});

// Assignments & Scoring
export interface ScoreBreakdown {
  total: number;
  deptMatch: number;
  zoneDistance: number;
  workload: number;
  skill: number;
  slaUrgency: number;
  orgBonus: number;
  activeTasksAtAssign: number;
  distanceKm: number | null;
}

export const assignReportSchema = z.object({
  expectedVersion: z.number().int().min(1),
  workerId: uuidSchema,
  reason: z.string().min(3).max(500).optional(),
});

export const autoAssignSchema = z.object({
  expectedVersion: z.number().int().min(1),
  reason: z.string().min(3).max(500).optional(),
});

export const completeAssignmentSchema = z.object({
  expectedReportVersion: z.number().int().min(1),
  completionNotes: z.string().min(5).max(2000),
  completionAttachmentIds: z.array(uuidSchema).default([]),
});

// AI Suggestions
export const reviewAiSuggestionSchema = z.object({
  decision: z.enum(['accepted', 'modified', 'rejected']),
});

// Notifications
export const updateNotificationPreferencesSchema = z.object({
  inAppEnabled: z.boolean().optional(),
  emailEnabled: z.boolean().optional(),
  eventTypes: z.record(z.boolean()).optional(),
});

// SSE Events
export const sseEventSchema = z.object({
  seq: z.number().int(),
  eventType: z.string(),
  reportId: uuidSchema.nullable(),
  organisationId: uuidSchema,
  status: REPORT_STATUS_ENUM.optional(),
  isInternal: z.boolean().default(false),
  createdAt: z.string().datetime(),
});
export type SseEventPayload = z.infer<typeof sseEventSchema>;

// DLQ
export const dlqQuerySchema = cursorQuerySchema.extend({
  status: z.enum(['open', 'replayed', 'discarded']).optional(),
  queueName: z.string().optional(),
});

export const healthResponseSchema = z.object({
  status: z.literal('ok'),
  uptimeSec: z.number(),
});

export const readyResponseSchema = z.object({
  status: z.enum(['ok', 'degraded', 'unavailable']),
  checks: z.object({
    postgres: z.enum(['ok', 'down']),
    redis: z.enum(['ok', 'down']),
    minio: z.enum(['ok', 'down']),
  }),
});
