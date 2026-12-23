import type {
  AssignmentStatus,
  OrgRole,
  OrgSettings,
  PlatformRole,
  ReportCategory,
  ReportPriority,
  ReportStatus,
  ScoreBreakdown,
} from '@civicops/contracts';

export interface PageMeta {
  nextCursor: string | null;
  hasMore: boolean;
  limit: number;
}

export interface PaginatedResponse<T> {
  data: T[];
  page: PageMeta;
}

export interface OrganisationSummary {
  id: string;
  name: string;
  slug: string;
  timezone: string;
  status: string;
  settings?: OrgSettings;
  settingsJson?: OrgSettings;
  createdAt?: string;
}

export interface MembershipSummary {
  id: string;
  role: OrgRole;
  departmentId: string | null;
  zoneId: string | null;
  status: string;
}

export interface UserSummary {
  id: string;
  email: string;
  fullName: string;
  phone: string | null;
  platformRole: PlatformRole;
  status: string;
}

export interface AuthSession {
  user: UserSummary;
  organisation: OrganisationSummary | null;
  membership: MembershipSummary | null;
}

export interface Department {
  id: string;
  organisationId?: string;
  name: string;
  code: string;
  categoryRules?: { categories: ReportCategory[]; keywords: string[] };
  categoryRulesJson?: { categories: ReportCategory[]; keywords: string[] };
  slaRules?: {
    low_hours: number;
    medium_hours: number;
    high_hours: number;
    critical_hours: number;
  };
  slaRulesJson?: {
    low_hours: number;
    medium_hours: number;
    high_hours: number;
    critical_hours: number;
  };
  active: boolean;
}

export interface Zone {
  id: string;
  organisationId?: string;
  name: string;
  code: string;
  boundaryGeometry?: Record<string, unknown>;
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
  centroidLat: number;
  centroidLng: number;
  active: boolean;
}

export interface WorkerSummary {
  workerId: string;
  membershipId?: string;
  userId?: string;
  fullName: string;
  email?: string;
  departmentId: string | null;
  departmentName?: string | null;
  homeZoneId: string | null;
  homeZoneName?: string | null;
  skills: string[];
  maxActiveTasks: number;
  activeTasks: number;
  activeTaskCount?: number;
  available: boolean;
  shiftNotes?: string | null;
}

export interface WorkerCandidate {
  workerId: string;
  fullName: string;
  departmentId?: string | null;
  homeZoneId?: string | null;
  skills?: string[];
  maxActiveTasks?: number;
  available?: boolean;
  meetsMinScore?: boolean;
  lastAssignedAt?: string | null;
  score: ScoreBreakdown;
}

export interface ReportSummary {
  id: string;
  reportNumber: string;
  reporterId?: string;
  departmentId: string | null;
  departmentName?: string | null;
  zoneId: string | null;
  zoneName?: string | null;
  category: ReportCategory;
  requiredSkill?: string | null;
  title: string;
  description?: string;
  priority: ReportPriority;
  safetyCritical: boolean;
  status: ReportStatus;
  latitude: number | null;
  longitude: number | null;
  locationText: string;
  canonicalReportId?: string | null;
  canonicalReportNumber?: string | null;
  canonicalReport?: {
    id: string;
    reportNumber: string;
    status: ReportStatus;
    url: string;
  } | null;
  isMerged?: boolean;
  dueAt: string | null;
  triagedAt?: string | null;
  resolvedAt?: string | null;
  verifiedAt?: string | null;
  reopenCount?: number;
  completionNotes?: string | null;
  version: number;
  createdAt: string;
  updatedAt?: string;
  hasAiSuggestion?: boolean;
  duplicateCount?: number;
}

export interface ReportAttachment {
  id: string;
  reportId: string;
  originalFilename: string;
  mimeType: string;
  sizeBytes: number;
  evidenceStage: 'initial' | 'progress' | 'completion';
  uploadStatus: 'pending' | 'verified' | 'failed' | 'expired';
  uploadedBy?: string;
  createdAt: string;
  downloadUrl?: string;
}

export interface ActiveAssignment {
  id: string;
  reportId: string;
  workerId?: string;
  workerName?: string;
  assignedBy?: string;
  status: AssignmentStatus;
  assignmentMode: 'manual' | 'auto';
  scoreSnapshot?: ScoreBreakdown | null;
  scoreSnapshotJson?: ScoreBreakdown | null;
  rejectionReason?: string | null;
  acceptedAt?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
  createdAt: string;
  report?: ReportSummary;
}

export interface AssignmentMineRow extends ActiveAssignment {
  reportNumber?: string;
  title?: string;
  category?: ReportCategory;
  priority?: ReportPriority;
  safetyCritical?: boolean;
  reportStatus?: ReportStatus;
  reportVersion?: number;
  locationText?: string;
  latitude?: number | null;
  longitude?: number | null;
  dueAt?: string | null;
}

export interface AiSuggestion {
  id: string;
  reportId: string;
  suggestionType: 'classification' | 'duplicate_summary' | 'daily_summary';
  source: 'ollama' | 'keyword_rules';
  modelName: string;
  promptVersion: string;
  suggestedCategory: ReportCategory | null;
  suggestedPriority: ReportPriority | null;
  safetyFlagSuggested: boolean;
  confidence: number | null;
  explanation: string;
  reviewerId: string | null;
  reviewDecision: 'accepted' | 'modified' | 'rejected' | null;
  reviewedAt: string | null;
  createdAt: string;
}

export interface ReportEvent {
  seq: number;
  id: string;
  reportId: string;
  actorId: string | null;
  actorName?: string | null;
  actorRole?: string | null;
  eventType: string;
  fromStatus: ReportStatus | null;
  toStatus: ReportStatus | null;
  reason: string | null;
  isInternal: boolean;
  metadataJson?: Record<string, unknown>;
  createdAt: string;
}

export interface DuplicateCandidate {
  reportId: string;
  id?: string;
  reportNumber: string;
  title: string;
  category: ReportCategory;
  status: ReportStatus;
  priority: ReportPriority;
  locationText: string;
  distanceMeters: number | null;
  similarityScore: number;
  createdAt: string;
}

export interface ReportDetail extends ReportSummary {
  description: string;
  attachments: ReportAttachment[];
  activeAssignment: ActiveAssignment | null;
  completedAssignmentWorkerId?: string | null;
  aiSuggestions?: AiSuggestion[];
  canReopen?: boolean;
  withinReopenWindow?: boolean;
}

export interface MembershipListItem {
  membershipId: string;
  organisationId: string;
  organisationName: string;
  organisationSlug: string;
  timezone: string;
  role: OrgRole;
  departmentId: string | null;
  zoneId: string | null;
  current: boolean;
}

export interface InvitationSummary {
  id: string;
  email: string;
  role: OrgRole;
  departmentId: string | null;
  zoneId: string | null;
  status: 'pending' | 'accepted' | 'expired';
  acceptedAt: string | null;
  expiresAt: string;
  createdAt: string;
  invitePath?: string;
}

export interface WorkerWorkload {
  workerId: string;
  available: boolean;
  maxActiveTasks: number;
  activeCount: number;
  completedCount: number;
  rejectedCount: number;
  overdueCount: number;
  avgCompletionSeconds: number | null;
}

export interface ReportMergeRecord {
  id: string;
  sourceReportId: string;
  sourceReportNumber: string | null;
  sourceTitle: string | null;
  canonicalReportId: string;
  canonicalReportNumber: string | null;
  canonicalTitle: string | null;
  mergedBy: string;
  mergedByName: string | null;
  similarityScore: number | null;
  reason: string;
  createdAt: string;
}

export interface OrgMember {
  id: string;
  userId: string;
  membershipId?: string;
  email: string;
  fullName: string;
  role: OrgRole;
  departmentId: string | null;
  zoneId: string | null;
  status: 'active' | 'inactive' | 'suspended' | 'invited';
  createdAt: string;
  workerProfile?: {
    skills: string[];
    maxActiveTasks: number;
    homeZoneId: string | null;
    available: boolean;
    shiftNotes: string | null;
  } | null;
}

export interface NotificationItem {
  id: string;
  reportId: string | null;
  type: string;
  title: string;
  body: string;
  channel: string;
  readAt: string | null;
  createdAt: string;
}

export interface NotificationPreferences {
  inAppEnabled: boolean;
  emailEnabled: boolean;
  eventTypes: Record<string, boolean>;
}

export interface DashboardSummary {
  generatedAt?: string;
  asOf?: string;
  cachedAt?: string;
  openCount?: number;
  openReports?: number;
  totalReports?: number;
  slaCompliancePct?: number | null;
  slaComplianceRate?: number | null;
  avgTriageSeconds: number | null;
  avgResolveSeconds: number | null;
  reopenedRatePct?: number | null;
  reopenRate?: number | null;
  duplicateCount: number;
  openByCategory?: Array<{ category: ReportCategory; count: number }>;
  byCategory?: Array<{ category: ReportCategory; count: number }>;
  openByZone?: Array<{ zoneId: string | null; zoneName: string; count: number }>;
  byZone?: Array<{ zoneId: string | null; zoneName: string; count: number }>;
  byStatus?: Array<{ status: ReportStatus; count: number }>;
  workerWorkload?: Array<{
    workerId: string;
    fullName: string;
    activeTasks: number;
    maxActiveTasks: number;
    available?: boolean;
    completedTasks?: number;
    overdueTasks?: number;
  }>;
}

export interface DashboardSla {
  generatedAt?: string;
  asOf?: string;
  onTrack?: number;
  atRisk?: number;
  overdue?: number;
  byDepartment?: Array<{
    departmentId: string | null;
    departmentName: string;
    onTrackCount?: number;
    atRiskCount?: number;
    overdueCount?: number;
    onTrack?: number;
    atRisk?: number;
    overdue?: number;
  }>;
  byPriority?: Array<{
    priority: ReportPriority;
    onTrackCount?: number;
    atRiskCount?: number;
    overdueCount?: number;
    onTrack?: number;
    atRisk?: number;
    overdue?: number;
  }>;
  byZone?: Array<{
    zoneId: string | null;
    zoneName: string;
    onTrackCount?: number;
    atRiskCount?: number;
    overdueCount?: number;
    onTrack?: number;
    atRisk?: number;
    overdue?: number;
  }>;
}

export interface DailySummary {
  date?: string;
  metricDate?: string;
  generatedAt?: string;
  source?: 'ollama' | 'sql_template' | 'deterministic_sql_template' | 'keyword_rules';
  modelName?: string;
  summary: string;
  bullets?: string[];
  highlights?: string[];
  metrics?: Record<string, number | string>;
}

export interface DlqJob {
  id: string;
  queueName: string;
  jobId: string;
  jobName: string;
  organisationId: string | null;
  payload?: Record<string, unknown>;
  payloadJson?: Record<string, unknown>;
  errorMessage: string;
  attemptsMade: number;
  status: 'open' | 'replayed' | 'discarded';
  failedAt: string;
  replayedAt: string | null;
}

export interface PendingUpload {
  localId: string;
  file: File;
  evidenceStage: 'initial' | 'progress' | 'completion';
  checksumSha256?: string;
  status: 'queued' | 'uploading' | 'failed' | 'uploaded';
  errorMessage?: string;
  attachmentId?: string;
}
