import { z } from 'zod';

export const ROLE_VALUES = ['citizen', 'officer', 'worker', 'supervisor', 'org_admin'] as const;
export const ROLE_ENUM = z.enum(ROLE_VALUES);
export type OrgRole = z.infer<typeof ROLE_ENUM>;

export const PLATFORM_ROLE_VALUES = ['none', 'platform_admin'] as const;
export const PLATFORM_ROLE_ENUM = z.enum(PLATFORM_ROLE_VALUES);
export type PlatformRole = z.infer<typeof PLATFORM_ROLE_ENUM>;

export const STAFF_ROLES: readonly OrgRole[] = ['officer', 'supervisor', 'org_admin'];

export const CATEGORY_VALUES = [
  'streetlight',
  'pothole',
  'garbage',
  'water_leak',
  'drainage',
  'noise',
  'safety_hazard',
  'other',
] as const;
export const CATEGORY_ENUM = z.enum(CATEGORY_VALUES);
export type ReportCategory = z.infer<typeof CATEGORY_ENUM>;

export const PRIORITY_VALUES = ['low', 'medium', 'high', 'critical'] as const;
export const PRIORITY_ENUM = z.enum(PRIORITY_VALUES);
export type ReportPriority = z.infer<typeof PRIORITY_ENUM>;

export const REPORT_STATUS_VALUES = [
  'submitted',
  'triaged',
  'assigned',
  'accepted',
  'in_progress',
  'resolved_pending_verification',
  'verified',
  'rejected',
  'reassignment_requested',
  'blocked',
  'reopened',
  'cancelled',
] as const;
export const REPORT_STATUS_ENUM = z.enum(REPORT_STATUS_VALUES);
export type ReportStatus = z.infer<typeof REPORT_STATUS_ENUM>;

export const ASSIGNMENT_STATUS_VALUES = [
  'assigned',
  'accepted',
  'in_progress',
  'completed',
  'rejected',
  'reassigned',
  'cancelled',
] as const;
export const ASSIGNMENT_STATUS_ENUM = z.enum(ASSIGNMENT_STATUS_VALUES);
export type AssignmentStatus = z.infer<typeof ASSIGNMENT_STATUS_ENUM>;

export const EVIDENCE_STAGE_ENUM = z.enum(['initial', 'progress', 'completion']);
export const ALLOWED_IMAGE_MIMES = ['image/jpeg', 'image/png', 'image/webp'] as const;

export const ERROR_CODES = {
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  UNAUTHENTICATED: 'UNAUTHENTICATED',
  FORBIDDEN: 'FORBIDDEN',
  CSRF_REJECTED: 'CSRF_REJECTED',
  NOT_FOUND: 'NOT_FOUND',
  INVALID_TRANSITION: 'INVALID_TRANSITION',
  VERSION_CONFLICT: 'VERSION_CONFLICT',
  ASSIGNMENT_CONFLICT: 'ASSIGNMENT_CONFLICT',
  WORKER_AT_CAPACITY: 'WORKER_AT_CAPACITY',
  NO_ELIGIBLE_WORKER: 'NO_ELIGIBLE_WORKER',
  IDEMPOTENCY_KEY_REQUIRED: 'IDEMPOTENCY_KEY_REQUIRED',
  IDEMPOTENCY_IN_PROGRESS: 'IDEMPOTENCY_IN_PROGRESS',
  IDEMPOTENCY_KEY_PAYLOAD_MISMATCH: 'IDEMPOTENCY_KEY_PAYLOAD_MISMATCH',
  DUPLICATE_EMAIL: 'DUPLICATE_EMAIL',
  DUPLICATE_SLUG: 'DUPLICATE_SLUG',
  INVALID_CURSOR: 'INVALID_CURSOR',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  UNSUPPORTED_MEDIA_TYPE: 'UNSUPPORTED_MEDIA_TYPE',
  REOPEN_WINDOW_EXPIRED: 'REOPEN_WINDOW_EXPIRED',
  EVIDENCE_REQUIRED: 'EVIDENCE_REQUIRED',
  RATE_LIMITED: 'RATE_LIMITED',
  SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE',
  ATTACHMENT_STORAGE_UNAVAILABLE: 'ATTACHMENT_STORAGE_UNAVAILABLE',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
} as const;
export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

export function formatReportNumber(year: number, seq: number): string {
  return `CIV-${year}-${String(seq).padStart(6, '0')}`;
}

export function canonicalJsonStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJsonStringify(item)).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((k) => record[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJsonStringify(record[k])}`).join(',')}}`;
}

export interface TimeCursor {
  v: 1;
  t: string;
  id: string;
}

export interface SeqCursor {
  v: 1;
  seq: number;
}

export function encodeCursor(cursor: TimeCursor | SeqCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

export function decodeCursor<T extends TimeCursor | SeqCursor = TimeCursor>(raw: string): T | null {
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object') return null;
    const obj = parsed as Record<string, unknown>;
    if (obj.v !== 1) return null;
    if (typeof obj.t === 'string' && typeof obj.id === 'string') {
      return { v: 1, t: obj.t, id: obj.id } as T;
    }
    if (typeof obj.seq === 'number' && Number.isInteger(obj.seq) && obj.seq >= 0) {
      return { v: 1, seq: obj.seq } as T;
    }
    return null;
  } catch {
    return null;
  }
}
