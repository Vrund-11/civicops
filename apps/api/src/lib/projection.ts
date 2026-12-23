import { ERROR_CODES, STAFF_ROLES, type OrgSettings } from '@civicops/contracts';
import { AppError } from './errors.js';
import type { AuthActor } from '../plugins/auth.js';

export interface ProjectableReport {
  id: string;
  organisationId: string;
  reportNumber: string;
  reporterId: string;
  departmentId: string | null;
  zoneId: string | null;
  category: string;
  requiredSkill: string | null;
  title: string;
  description: string;
  priority: string;
  safetyCritical: boolean;
  status: string;
  latitude: number | null;
  longitude: number | null;
  locationText: string;
  canonicalReportId: string | null;
  dueAt: Date | string | null;
  triagedAt: Date | string | null;
  resolvedAt: Date | string | null;
  verifiedAt: Date | string | null;
  slaEscalatedAt: Date | string | null;
  reopenCount: number;
  completionNotes: string | null;
  version: number;
  createdAt: Date | string;
  updatedAt: Date | string;
}

export interface ProjectableReporter {
  id: string;
  fullName: string;
  email: string;
  phone: string | null;
}

export interface ProjectableEvent {
  seq: number;
  id: string;
  eventType: string;
  fromStatus: string | null;
  toStatus: string | null;
  reason: string | null;
  isInternal: boolean;
  metadataJson: unknown;
  actorId: string | null;
  createdAt: Date | string;
}

export interface ProjectableCanonicalPointer {
  id: string;
  reportNumber: string;
  status: string;
  reporterId: string;
}

export interface ProjectionExtras {
  reporter?: ProjectableReporter | null;
  activeAssignment?: Record<string, unknown> | null;
  attachments?: Array<Record<string, unknown>>;
  aiSuggestions?: Array<Record<string, unknown>>;
  events?: ProjectableEvent[];
  canonicalReport?: ProjectableCanonicalPointer | null;
  completedAssignmentWorkerId?: string | null;
  orgSettings?: Pick<OrgSettings, 'reopen_window_days' | 'max_reopens'> | null;
  isAssignedWorker?: boolean;
  publicFeedEnabled?: boolean;
  mergedSourceCitizenViewingCanonical?: boolean;
}

export const PUBLIC_FEED_STATUSES = [
  'verified',
  'resolved_pending_verification',
  'in_progress',
  'assigned',
  'triaged',
] as const;

const SAFE_EVENT_METADATA_KEYS = new Set([
  'reportNumber',
  'category',
  'zoneId',
  'departmentId',
  'priority',
  'safetyCritical',
  'dueAt',
  'assignmentMode',
  'canonicalReportId',
  'sourceReportId',
  'reopenCount',
]);

export function sanitizeEventMetadataForViewer(
  metadata: unknown,
  staff: boolean,
): Record<string, unknown> {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
    return {};
  }
  const src = metadata as Record<string, unknown>;
  if (staff) return src;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(src)) {
    if (SAFE_EVENT_METADATA_KEYS.has(k)) {
      out[k] = v;
    }
  }
  return out;
}

export function isStaffActor(actor: AuthActor): boolean {
  return Boolean(actor.role && STAFF_ROLES.includes(actor.role));
}

export function isWithinStaffJurisdiction(
  report: Pick<ProjectableReport, 'departmentId' | 'zoneId'>,
  actor: AuthActor,
): boolean {
  if (actor.role !== 'officer' && actor.role !== 'supervisor') {
    return true;
  }
  if (actor.deptId && report.departmentId && report.departmentId !== actor.deptId) {
    return false;
  }
  if (actor.zoneId && report.zoneId && report.zoneId !== actor.zoneId) {
    return false;
  }
  return true;
}

export function assertStaffJurisdiction(
  actor: AuthActor,
  report: Pick<ProjectableReport, 'departmentId' | 'zoneId'>,
): void {
  if (!isWithinStaffJurisdiction(report, actor)) {
    throw new AppError(
      403,
      ERROR_CODES.FORBIDDEN,
      'Report is outside your department or zone jurisdiction.',
    );
  }
}

export function canActorViewReport(
  report: Pick<ProjectableReport, 'organisationId' | 'reporterId'> &
    Partial<Pick<ProjectableReport, 'departmentId' | 'zoneId'>>,
  actor: AuthActor,
  options?: { isAssignedWorker?: boolean; publicFeedEnabled?: boolean; allowMergedSourceLink?: boolean },
): boolean {
  if (!actor.orgId || actor.orgId !== report.organisationId) {
    return false;
  }
  if (isStaffActor(actor)) {
    return isWithinStaffJurisdiction(
      { departmentId: report.departmentId ?? null, zoneId: report.zoneId ?? null },
      actor,
    );
  }
  if (actor.role === 'worker') {
    return Boolean(options?.isAssignedWorker);
  }
  if (actor.role === 'citizen') {
    return (
      report.reporterId === actor.userId ||
      Boolean(options?.publicFeedEnabled) ||
      Boolean(options?.allowMergedSourceLink)
    );
  }
  return false;
}

function toIso(value: Date | string | null): string | null {
  if (value === null) return null;
  return value instanceof Date ? value.toISOString() : value;
}

function roundApproxCoord(value: number | null): number | null {
  if (value === null) return null;
  return Math.round(value * 1000) / 1000;
}

export function projectReportForActor(
  report: ProjectableReport,
  actor: AuthActor,
  extra: ProjectionExtras = {},
): Record<string, unknown> | null {
  if (
    !canActorViewReport(report, actor, {
      isAssignedWorker: extra.isAssignedWorker,
      publicFeedEnabled: extra.publicFeedEnabled,
      allowMergedSourceLink: extra.mergedSourceCitizenViewingCanonical,
    })
  ) {
    return null;
  }

  const staff = isStaffActor(actor);
  const isOwner = report.reporterId === actor.userId;
  const isPublicFeedNonOwner =
    !staff && !isOwner && Boolean(extra.publicFeedEnabled) && !extra.mergedSourceCitizenViewingCanonical;
  const isPublicOrCanonicalNonOwner =
    !staff &&
    !isOwner &&
    (Boolean(extra.mergedSourceCitizenViewingCanonical) ||
      Boolean(extra.publicFeedEnabled) ||
      actor.role === 'citizen');

  const base: Record<string, unknown> = {
    id: report.id,
    reportNumber: report.reportNumber,
    departmentId: report.departmentId,
    zoneId: report.zoneId,
    category: report.category,
    requiredSkill: report.requiredSkill,
    title: report.title,
    description:
      extra.mergedSourceCitizenViewingCanonical && !staff && !isOwner
        ? 'This canonical report tracks the merged issue status.'
        : report.description,
    priority: report.priority,
    safetyCritical: report.safetyCritical,
    status: report.status,
    ...(isPublicOrCanonicalNonOwner
      ? isPublicFeedNonOwner
        ? {
            latitude: roundApproxCoord(report.latitude),
            longitude: roundApproxCoord(report.longitude),
          }
        : {}
      : {
          latitude: report.latitude,
          longitude: report.longitude,
          locationText: report.locationText,
          completionNotes: report.completionNotes,
        }),
    canonicalReportId: report.canonicalReportId,
    isMerged: Boolean(report.canonicalReportId),
    dueAt: toIso(report.dueAt),
    triagedAt: toIso(report.triagedAt),
    resolvedAt: toIso(report.resolvedAt),
    verifiedAt: toIso(report.verifiedAt),
    reopenCount: report.reopenCount,
    version: report.version,
    createdAt: toIso(report.createdAt),
    updatedAt: toIso(report.updatedAt),
  };

  if (extra.orgSettings) {
    const verifiedMs = report.verifiedAt ? new Date(report.verifiedAt).getTime() : null;
    const withinReopenWindow =
      verifiedMs !== null &&
      !Number.isNaN(verifiedMs) &&
      Date.now() <= verifiedMs + extra.orgSettings.reopen_window_days * 86400 * 1000;
    const underMaxReopens = report.reopenCount < extra.orgSettings.max_reopens;
    base.withinReopenWindow = withinReopenWindow;
    base.canReopen =
      report.status === 'verified' &&
      (actor.role === 'supervisor' ||
        actor.role === 'org_admin' ||
        (actor.role === 'citizen' && isOwner && withinReopenWindow && underMaxReopens));
  }

  if (staff) {
    base.reporterId = report.reporterId;
    base.slaEscalatedAt = toIso(report.slaEscalatedAt);
    if (extra.completedAssignmentWorkerId !== undefined) {
      base.completedAssignmentWorkerId = extra.completedAssignmentWorkerId;
    }
    if (extra.reporter) {
      base.reporter = {
        id: extra.reporter.id,
        fullName: extra.reporter.fullName,
        email: extra.reporter.email,
        phone: extra.reporter.phone,
      };
    }
  } else if (isOwner) {
    base.reporterId = report.reporterId;
  } else {
    // Strip reporter PII for citizens viewing public/canonical reports & workers
    base.reporterId = null;
  }

  if (extra.canonicalReport) {
    base.canonicalReport = {
      id: extra.canonicalReport.id,
      reportNumber: extra.canonicalReport.reportNumber,
      status: extra.canonicalReport.status,
      url: `/api/v1/reports/${extra.canonicalReport.id}`,
    };
  }

  if (extra.activeAssignment !== undefined && !isPublicOrCanonicalNonOwner) {
    base.activeAssignment = extra.activeAssignment;
  }

  if (extra.attachments !== undefined) {
    base.attachments =
      extra.mergedSourceCitizenViewingCanonical && !staff && !isOwner
        ? []
        : extra.attachments;
  }

  if (staff && extra.aiSuggestions !== undefined) {
    base.aiSuggestions = extra.aiSuggestions;
  }

  if (extra.events !== undefined) {
    base.events = (staff ? extra.events : extra.events.filter((e) => !e.isInternal)).map(
      (e) => ({
        seq: e.seq,
        id: e.id,
        eventType: e.eventType,
        fromStatus: e.fromStatus,
        toStatus: e.toStatus,
        reason: e.reason,
        isInternal: e.isInternal,
        metadata: sanitizeEventMetadataForViewer(e.metadataJson, staff),
        actorId: staff ? e.actorId : null,
        createdAt: toIso(e.createdAt),
      }),
    );
  }

  return base;
}
