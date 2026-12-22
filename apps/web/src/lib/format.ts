import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import type {
  OrgRole,
  PlatformRole,
  ReportCategory,
  ReportPriority,
  ReportStatus,
} from '@civicops/contracts';

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

export function isStaffRole(role: OrgRole | null | undefined): boolean {
  return role === 'officer' || role === 'supervisor' || role === 'org_admin';
}

export function isSupervisorOrAdmin(role: OrgRole | null | undefined): boolean {
  return role === 'supervisor' || role === 'org_admin';
}

export function isOrgAdmin(role: OrgRole | null | undefined): boolean {
  return role === 'org_admin';
}

export function roleHomePath(
  role: OrgRole | null | undefined,
  platformRole?: PlatformRole | null,
): string {
  if (role === 'citizen') return '/my-reports';
  if (role === 'worker') return '/tasks';
  if (role === 'officer') return '/triage';
  if (role === 'supervisor' || role === 'org_admin') return '/dashboard';
  if (platformRole === 'platform_admin') return '/platform/orgs';
  return '/login';
}

const ROLE_LABELS: Record<OrgRole, string> = {
  citizen: 'Citizen',
  officer: 'Officer',
  worker: 'Field Worker',
  supervisor: 'Supervisor',
  org_admin: 'Org Admin',
};

export function formatRole(role: OrgRole | null | undefined, platformRole?: PlatformRole): string {
  if (role) return ROLE_LABELS[role];
  if (platformRole === 'platform_admin') return 'Platform Admin';
  return 'User';
}

const CATEGORY_LABELS: Record<ReportCategory, string> = {
  streetlight: 'Streetlight',
  pothole: 'Pothole',
  garbage: 'Garbage & Waste',
  water_leak: 'Water Leak',
  drainage: 'Drainage',
  noise: 'Noise',
  safety_hazard: 'Safety Hazard',
  other: 'Other',
};

export function formatCategory(category: ReportCategory | string): string {
  return (CATEGORY_LABELS as Record<string, string>)[category] ?? category.replace(/_/g, ' ');
}

const STATUS_LABELS: Record<ReportStatus, string> = {
  submitted: 'Submitted',
  triaged: 'Triaged',
  assigned: 'Assigned',
  accepted: 'Accepted',
  in_progress: 'In Progress',
  resolved_pending_verification: 'Pending Verification',
  verified: 'Verified',
  rejected: 'Rejected',
  reassignment_requested: 'Reassign Requested',
  blocked: 'Blocked',
  reopened: 'Reopened',
  cancelled: 'Cancelled',
};

export function formatStatus(status: ReportStatus | string): string {
  return (STATUS_LABELS as Record<string, string>)[status] ?? status.replace(/_/g, ' ');
}

const PRIORITY_LABELS: Record<ReportPriority, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  critical: 'Critical',
};

export function formatPriority(priority: ReportPriority | string): string {
  return (PRIORITY_LABELS as Record<string, string>)[priority] ?? priority;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatDateShort(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

export function formatRelativeTime(iso: string | null | undefined, nowMs = Date.now()): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const diffSec = Math.round((nowMs - d.getTime()) / 1000);
  if (diffSec < 45) return 'just now';
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.round(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d ago`;
  return formatDateShort(iso);
}

export function formatDurationSeconds(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) {
    return '—';
  }
  if (seconds < 60) return `${Math.round(seconds)}s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = seconds / 3600;
  if (hours < 48) return `${hours.toFixed(hours < 10 ? 1 : 0)}h`;
  return `${(hours / 24).toFixed(1)}d`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export type SlaHealth = 'none' | 'met' | 'on_track' | 'at_risk' | 'overdue';

const TERMINAL_STATUSES = new Set<string>(['verified', 'rejected', 'cancelled']);

export function getSlaState(
  dueAt: string | null | undefined,
  status: ReportStatus | string,
  nowMs = Date.now(),
): SlaHealth {
  if (!dueAt) return 'none';
  if (TERMINAL_STATUSES.has(status)) return 'met';
  const dueMs = new Date(dueAt).getTime();
  if (Number.isNaN(dueMs)) return 'none';
  const remainingMs = dueMs - nowMs;
  if (remainingMs < 0) return 'overdue';
  if (remainingMs <= 4 * 3600 * 1000) return 'at_risk';
  return 'on_track';
}

export function formatSlaCountdown(
  dueAt: string | null | undefined,
  status: ReportStatus | string,
  nowMs = Date.now(),
): string {
  const state = getSlaState(dueAt, status, nowMs);
  if (state === 'none') return 'No SLA';
  if (state === 'met') return 'Closed';
  const diffMs = new Date(dueAt!).getTime() - nowMs;
  const absMin = Math.round(Math.abs(diffMs) / 60000);
  const h = Math.floor(absMin / 60);
  const m = absMin % 60;
  const span = h >= 48 ? `${Math.round(h / 24)}d` : h > 0 ? `${h}h ${m}m` : `${m}m`;
  return diffMs < 0 ? `Overdue ${span}` : `${span} left`;
}

export function safeHttpUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  if (raw.startsWith('/') && !raw.startsWith('//')) return raw;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function mapsUrlForCoords(lat: number, lng: number): string {
  return `https://www.openstreetmap.org/?mlat=${encodeURIComponent(lat)}&mlon=${encodeURIComponent(lng)}#map=17/${encodeURIComponent(lat)}/${encodeURIComponent(lng)}`;
}

export function formatPercent(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const pct = value <= 1 ? value * 100 : value;
  return `${pct.toFixed(pct % 1 === 0 ? 0 : 1)}%`;
}

export async function sha256FileHex(file: File): Promise<string> {
  const buffer = await file.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function formatEventLabel(eventType: string): string {
  return eventType
    .replace(/\./g, ' · ')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}
