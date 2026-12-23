import { useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  ArrowRight,
  ArrowRightLeft,
  Bot,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  ExternalLink,
  GitMerge,
  Image as ImageIcon,
  MapPin,
  Pencil,
  PlayCircle,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  UploadCloud,
  UserCheck,
  XCircle,
  Zap,
} from 'lucide-react';
import {
  CATEGORY_VALUES,
  PRIORITY_VALUES,
  type ReportCategory,
  type ReportPriority,
} from '@civicops/contracts';
import { api, isConflictError, newIdempotencyKey, uploadReportAttachment } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useDepartments, useZones } from '../lib/queries';
import type {
  AiSuggestion,
  DuplicateCandidate,
  PaginatedResponse,
  ReportAttachment,
  ReportDetail,
  ReportEvent,
  WorkerCandidate,
} from '../lib/types';
import {
  cn,
  formatBytes,
  formatCategory,
  formatDateTime,
  formatEventLabel,
  formatPriority,
  formatRelativeTime,
  isStaffRole,
  isSupervisorOrAdmin,
  mapsUrlForCoords,
  safeHttpUrl,
} from '../lib/format';
import {
  CategoryIcon,
  PriorityBadge,
  SafetyCriticalBadge,
  SlaBadge,
  StatusBadge,
} from '../components/badges';
import { LeafletMap } from '../components/LeafletMap';
import {
  Button,
  Card,
  ConflictBanner,
  ErrorBanner,
  Field,
  Input,
  Modal,
  PageHeader,
  Select,
  Skeleton,
  Textarea,
  useToast,
} from '../components/ui';

export function ReportDetailPage() {
  const { reportId = '' } = useParams();
  const { role, session } = useAuth();
  const staff = isStaffRole(role);
  const supervisor = isSupervisorOrAdmin(role);
  const queryClient = useQueryClient();
  const { push } = useToast();

  const [conflict, setConflict] = useState(false);
  const [actionError, setActionError] = useState<unknown>(null);

  // Modals
  const [triageOpen, setTriageOpen] = useState(false);
  const [triageCategory, setTriageCategory] = useState<ReportCategory>('streetlight');
  const [triagePriority, setTriagePriority] = useState<ReportPriority>('medium');
  const [triageDept, setTriageDept] = useState('');
  const [triageZone, setTriageZone] = useState('');
  const [triageSafety, setTriageSafety] = useState(false);
  const [triageReason, setTriageReason] = useState('');
  const [triageSuggestionId, setTriageSuggestionId] = useState<string | null>(null);
  const [triageDecision, setTriageDecision] = useState<'accepted' | 'modified' | 'rejected' | null>(null);

  const [assignOpen, setAssignOpen] = useState(false);
  const [assignReason, setAssignReason] = useState('');
  const [reasonModal, setReasonModal] = useState<
    'reject' | 'cancel' | 'reopen' | 'verify_reject' | 'unblock' | 'request_reassignment' | null
  >(null);
  const [reasonText, setReasonText] = useState('');
  const [mergeTarget, setMergeTarget] = useState<DuplicateCandidate | null>(null);
  const [mergeReason, setMergeReason] = useState('');
  const [mergeElevateSafety, setMergeElevateSafety] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [editCategory, setEditCategory] = useState<ReportCategory>('streetlight');
  const [editTitle, setEditTitle] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editLocationText, setEditLocationText] = useState('');
  const [editSkill, setEditSkill] = useState('');
  const [editCoords, setEditCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [uploadStage, setUploadStage] = useState<'initial' | 'progress'>('initial');
  const [uploadingAttachment, setUploadingAttachment] = useState(false);
  const attachFileRef = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);

  const departmentsQuery = useDepartments(staff);
  const zonesQuery = useZones(staff);

  const reportQuery = useQuery({
    queryKey: ['report', reportId],
    enabled: Boolean(reportId),
    queryFn: () => api.get<ReportDetail>(`/reports/${reportId}`),
  });

  const eventsQuery = useInfiniteQuery({
    queryKey: ['report', reportId, 'events'],
    enabled: Boolean(reportId),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.get<PaginatedResponse<ReportEvent>>(`/reports/${reportId}/events`, {
        limit: 50,
        cursor: pageParam,
      }),
    getNextPageParam: (last) => (last.page.hasMore ? (last.page.nextCursor ?? undefined) : undefined),
  });

  const aiQuery = useQuery({
    queryKey: ['report', reportId, 'ai-suggestions'],
    enabled: Boolean(reportId) && staff,
    queryFn: async () => {
      const res = await api.get<AiSuggestion[] | { data: AiSuggestion[] }>(
        `/reports/${reportId}/ai-suggestions`,
      );
      return Array.isArray(res) ? res : res.data;
    },
  });

  const dupQuery = useQuery({
    queryKey: ['report', reportId, 'duplicates'],
    enabled: Boolean(reportId) && staff,
    queryFn: async () => {
      const res = await api.get<
        | DuplicateCandidate[]
        | { candidates: DuplicateCandidate[] }
        | { data: DuplicateCandidate[] }
      >(`/reports/${reportId}/duplicates`);
      if (Array.isArray(res)) return res;
      if ('candidates' in res) return res.candidates;
      return res.data;
    },
  });

  const previewQuery = useQuery({
    queryKey: ['report', reportId, 'assign-preview'],
    enabled: assignOpen && Boolean(reportId) && staff,
    queryFn: async () => {
      const res = await api.get<
        WorkerCandidate[] | { candidates: WorkerCandidate[] } | { data: WorkerCandidate[] }
      >(`/reports/${reportId}/assign/preview`);
      if (Array.isArray(res)) return res;
      if ('candidates' in res) return res.candidates;
      return res.data;
    },
  });

  const report = reportQuery.data;
  const events = eventsQuery.data?.pages.flatMap((p) => p.data) ?? [];
  const allSuggestions = aiQuery.data ?? report?.aiSuggestions ?? [];
  const classificationSuggestions = allSuggestions.filter(
    (s) => s.suggestionType === 'classification',
  );
  const duplicateSummarySuggestions = allSuggestions.filter(
    (s) => s.suggestionType === 'duplicate_summary',
  );
  const duplicates = dupQuery.data ?? [];
  const departments = departmentsQuery.data ?? [];
  const zones = zonesQuery.data ?? [];

  const refreshAll = async () => {
    setConflict(false);
    setActionError(null);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['report', reportId] }),
      queryClient.invalidateQueries({ queryKey: ['reports'] }),
    ]);
  };

  const handleActionErr = (err: unknown) => {
    if (isConflictError(err)) {
      setConflict(true);
    }
    setActionError(err);
  };

  const openTriage = (suggestion?: AiSuggestion) => {
    if (!report) return;
    setTriageCategory(suggestion?.suggestedCategory ?? report.category);
    setTriagePriority(suggestion?.suggestedPriority ?? report.priority);
    setTriageDept(report.departmentId ?? departments[0]?.id ?? '');
    setTriageZone(report.zoneId ?? '');
    setTriageSafety(
      suggestion ? suggestion.safetyFlagSuggested || report.safetyCritical : report.safetyCritical,
    );
    setTriageReason('');
    setTriageSuggestionId(suggestion?.id ?? null);
    setTriageDecision(suggestion ? 'modified' : null);
    setTriageOpen(true);
  };

  const submitTriage = async () => {
    if (!report || !triageDept) return;
    setBusy(true);
    setActionError(null);
    try {
      await api.patch(`/reports/${report.id}/triage`, {
        expectedVersion: report.version,
        category: triageCategory,
        priority: triagePriority,
        departmentId: triageDept,
        zoneId: triageZone || null,
        safetyCritical: triageSafety,
        reason: triageReason.trim() || undefined,
        ...(triageSuggestionId && triageDecision
          ? { aiReview: { suggestionId: triageSuggestionId, decision: triageDecision } }
          : {}),
      });
      setTriageOpen(false);
      push({ tone: 'success', title: 'Report triaged', description: `${report.reportNumber} updated.` });
      await refreshAll();
    } catch (err) {
      handleActionErr(err);
    } finally {
      setBusy(false);
    }
  };

  const reviewAi = async (suggestion: AiSuggestion, decision: 'accepted' | 'modified' | 'rejected') => {
    if (decision === 'modified') {
      openTriage(suggestion);
      return;
    }
    setBusy(true);
    setActionError(null);
    try {
      await api.post(`/reports/${reportId}/ai-suggestions/${suggestion.id}/review`, { decision });
      push({ tone: 'success', title: `Suggestion ${decision}` });
      await refreshAll();
    } catch (err) {
      handleActionErr(err);
    } finally {
      setBusy(false);
    }
  };

  const handleAssign = async (workerId?: string) => {
    if (!report) return;
    setBusy(true);
    setActionError(null);
    try {
      if (workerId) {
        await api.post(
          `/reports/${report.id}/assign`,
          {
            expectedVersion: report.version,
            workerId,
            reason: assignReason.trim() || undefined,
          },
          { idempotencyKey: newIdempotencyKey() },
        );
      } else {
        await api.post(
          `/reports/${report.id}/auto-assign`,
          {
            expectedVersion: report.version,
            reason: assignReason.trim() || 'Auto-assigned top scoring eligible worker.',
          },
          { idempotencyKey: newIdempotencyKey() },
        );
      }
      setAssignOpen(false);
      setAssignReason('');
      push({ tone: 'success', title: 'Assignment confirmed', description: `${report.reportNumber} dispatched.` });
      await refreshAll();
    } catch (err) {
      handleActionErr(err);
    } finally {
      setBusy(false);
    }
  };

  const handleMerge = async () => {
    if (!report || !mergeTarget || mergeReason.trim().length < 5) return;
    setBusy(true);
    setActionError(null);
    try {
      await api.post(
        `/reports/${report.id}/merge`,
        {
          canonicalReportId: mergeTarget.reportId ?? mergeTarget.id,
          expectedVersion: report.version,
          reason: mergeReason.trim(),
          ...(report.safetyCritical && mergeElevateSafety
            ? { elevateCanonicalSafetyCritical: true }
            : {}),
        },
        { idempotencyKey: newIdempotencyKey() },
      );
      setMergeTarget(null);
      setMergeReason('');
      setMergeElevateSafety(false);
      push({ tone: 'success', title: 'Duplicate merged', description: `Merged into ${mergeTarget.reportNumber}.` });
      await refreshAll();
    } catch (err) {
      handleActionErr(err);
    } finally {
      setBusy(false);
    }
  };

  const openEditModal = () => {
    if (!report) return;
    setEditCategory(report.category);
    setEditTitle(report.title);
    setEditDescription(report.description);
    setEditLocationText(report.locationText);
    setEditSkill(report.requiredSkill ?? '');
    setEditCoords(
      report.latitude !== null && report.longitude !== null
        ? { lat: report.latitude, lng: report.longitude }
        : null,
    );
    setEditOpen(true);
  };

  const submitEditReport = async () => {
    if (!report) return;
    setBusy(true);
    setActionError(null);
    try {
      const payload: Record<string, unknown> = {
        expectedVersion: report.version,
        locationText: editLocationText.trim(),
        requiredSkill: editSkill.trim() || null,
        latitude: editCoords ? editCoords.lat : null,
        longitude: editCoords ? editCoords.lng : null,
      };
      if (!staff) {
        payload.category = editCategory;
        payload.title = editTitle.trim();
        payload.description = editDescription.trim();
      }
      await api.patch(`/reports/${report.id}`, payload);
      setEditOpen(false);
      push({ tone: 'success', title: 'Report updated' });
      await refreshAll();
    } catch (err) {
      handleActionErr(err);
    } finally {
      setBusy(false);
    }
  };

  const handlePostSubmitAttachment = async (file: File | undefined) => {
    if (!file || !report) return;
    setUploadingAttachment(true);
    setActionError(null);
    try {
      await uploadReportAttachment(report.id, file, uploadStage);
      push({ tone: 'success', title: 'Attachment uploaded', description: file.name });
      await refreshAll();
    } catch (err) {
      handleActionErr(err);
    } finally {
      setUploadingAttachment(false);
    }
  };

  const handleVerify = async (decision: 'verify' | 'reject_fix', reason?: string) => {
    if (!report) return;
    setBusy(true);
    setActionError(null);
    try {
      await api.post(
        `/reports/${report.id}/verify`,
        {
          expectedVersion: report.version,
          decision,
          reason: reason?.trim() || undefined,
        },
        { idempotencyKey: newIdempotencyKey() },
      );
      setReasonModal(null);
      setReasonText('');
      push({
        tone: 'success',
        title: decision === 'verify' ? 'Resolution verified' : 'Sent back to worker',
      });
      await refreshAll();
    } catch (err) {
      handleActionErr(err);
    } finally {
      setBusy(false);
    }
  };

  const handleReasonSubmit = async () => {
    if (!report || !reasonModal) return;
    if (reasonModal === 'verify_reject') {
      await handleVerify('reject_fix', reasonText);
      return;
    }
    if (reasonModal === 'unblock') {
      if (!report.activeAssignment) return;
      setBusy(true);
      setActionError(null);
      try {
        await api.post(`/assignments/${report.activeAssignment.id}/unblock`, {
          expectedReportVersion: report.version,
          reason: reasonText.trim() || undefined,
        });
        setReasonModal(null);
        setReasonText('');
        push({ tone: 'success', title: 'Assignment unblocked' });
        await refreshAll();
      } catch (err) {
        handleActionErr(err);
      } finally {
        setBusy(false);
      }
      return;
    }
    if (reasonModal === 'request_reassignment') {
      if (!report.activeAssignment || reasonText.trim().length < 5) return;
      setBusy(true);
      setActionError(null);
      try {
        await api.post(`/assignments/${report.activeAssignment.id}/request-reassignment`, {
          expectedReportVersion: report.version,
          reason: reasonText.trim(),
        });
        setReasonModal(null);
        setReasonText('');
        push({ tone: 'success', title: 'Reassignment requested' });
        await refreshAll();
      } catch (err) {
        handleActionErr(err);
      } finally {
        setBusy(false);
      }
      return;
    }
    if (reasonText.trim().length < 5) return;
    setBusy(true);
    setActionError(null);
    try {
      await api.post(
        `/reports/${report.id}/${reasonModal}`,
        { expectedVersion: report.version, reason: reasonText.trim() },
        reasonModal === 'reopen' ? { idempotencyKey: newIdempotencyKey() } : undefined,
      );
      setReasonModal(null);
      setReasonText('');
      push({ tone: 'success', title: `Report ${reasonModal} action completed` });
      await refreshAll();
    } catch (err) {
      handleActionErr(err);
    } finally {
      setBusy(false);
    }
  };

  const handleDownloadAttachment = async (att: ReportAttachment) => {
    try {
      const res = await api.get<{ url?: string; downloadUrl?: string }>(
        `/reports/${reportId}/attachments/${att.id}/download`,
      );
      const safe = safeHttpUrl(res.downloadUrl ?? res.url);
      if (safe) {
        window.open(safe, '_blank', 'noopener,noreferrer');
      } else {
        push({ tone: 'error', title: 'Invalid download URL returned' });
      }
    } catch (err) {
      push({
        tone: 'error',
        title: 'Download failed',
        description: err instanceof Error ? err.message : 'Unable to fetch attachment URL.',
      });
    }
  };

  if (reportQuery.isLoading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-20 w-full" />
        <div className="grid gap-6 lg:grid-cols-3">
          <Skeleton className="h-80 lg:col-span-2" />
          <Skeleton className="h-80" />
        </div>
      </div>
    );
  }

  if (reportQuery.isError || !report) {
    return (
      <div className="space-y-4">
        <Link to={staff ? '/triage' : '/my-reports'} className="inline-flex items-center gap-1.5 text-sm font-bold text-[#0369A1]">
          <ArrowLeft className="h-4 w-4" /> Back to queue
        </Link>
        <ErrorBanner error={reportQuery.error ?? new Error('Report not found')} onRetry={() => void reportQuery.refetch()} />
      </div>
    );
  }

  const isOwner = Boolean(session?.user.id && report.reporterId === session.user.id);
  const canTriage = staff && ['submitted', 'reopened', 'reassignment_requested'].includes(report.status);
  const canAssign = staff && ['triaged', 'reassignment_requested', 'reopened'].includes(report.status);
  const canVerify = supervisor && report.status === 'resolved_pending_verification';
  const canReject = staff && report.status === 'submitted';
  const canEdit =
    (role === 'citizen' && isOwner && report.status === 'submitted') ||
    (staff && !['verified', 'rejected', 'cancelled'].includes(report.status));
  const canCancel =
    (role === 'citizen' && isOwner && report.status === 'submitted') ||
    (staff &&
      ['submitted', 'triaged', 'assigned', 'accepted', 'in_progress', 'blocked', 'reassignment_requested'].includes(
        report.status,
      ) &&
      !(role === 'officer' && report.safetyCritical));
  const canReopen =
    report.status === 'verified' &&
    (Boolean(report.canReopen) ||
      supervisor ||
      (role === 'citizen' && isOwner && report.withinReopenWindow === true));
  const canUnblock = staff && report.status === 'blocked' && Boolean(report.activeAssignment);
  const canForceReassign =
    staff &&
    Boolean(report.activeAssignment) &&
    ['assigned', 'accepted', 'in_progress', 'blocked'].includes(report.status);
  const canUploadMore =
    !['verified', 'rejected', 'cancelled'].includes(report.status) &&
    (staff || isOwner || (role === 'worker' && report.activeAssignment?.workerId === session?.user.id));

  const completerWorkerId = report.completedAssignmentWorkerId ?? report.activeAssignment?.workerId;
  const isSameWorkerAsCompleter = Boolean(completerWorkerId && session?.user.id === completerWorkerId);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2 text-xs font-bold text-slate-600">
        <Link to={staff ? '/triage' : role === 'worker' ? '/tasks' : '/my-reports'} className="inline-flex items-center gap-1 text-[#0369A1] hover:underline">
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          Back to list
        </Link>
        <span aria-hidden="true">/</span>
        <span className="tabular-nums text-[#0F172A]">{report.reportNumber}</span>
        <span className="rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-bold text-slate-700 tabular-nums">
          v{report.version}
        </span>
      </div>

      {/* Merged duplicate banner */}
      {report.canonicalReportId && (
        <div className="flex flex-col gap-3 rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-3.5 text-sm text-indigo-950 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-2.5">
            <GitMerge className="mt-0.5 h-4 w-4 shrink-0 text-indigo-700" aria-hidden="true" />
            <p>
              This report was merged as a duplicate into{' '}
              <strong className="tabular-nums">
                {report.canonicalReport?.reportNumber ?? report.canonicalReportNumber ?? 'active report'}
              </strong>.
            </p>
          </div>
          <Link
            to={`/reports/${report.canonicalReportId}`}
            className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-lg bg-indigo-700 px-3 text-xs font-bold text-white hover:bg-indigo-800"
          >
            View active report
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        </div>
      )}

      {conflict && <ConflictBanner onRefresh={() => void refreshAll()} refreshing={reportQuery.isFetching} />}
      {actionError !== null && !conflict && <ErrorBanner error={actionError} />}

      <PageHeader
        title={report.title}
        meta={
          <>
            <StatusBadge status={report.status} />
            <PriorityBadge priority={report.priority} />
            {report.safetyCritical && <SafetyCriticalBadge />}
            <SlaBadge dueAt={report.dueAt} status={report.status} />
          </>
        }
        description={`${report.reportNumber} · ${formatCategory(report.category)} · Reported ${formatDateTime(report.createdAt)}`}
        actions={
          <>
            {canTriage && (
              <Button variant="primary" onClick={() => openTriage()}>
                <ClipboardCheck className="h-4 w-4" aria-hidden="true" />
                Triage report
              </Button>
            )}
            {canAssign && (
              <Button variant="secondary" onClick={() => setAssignOpen(true)}>
                <UserCheck className="h-4 w-4" aria-hidden="true" />
                Assign worker
              </Button>
            )}
            {canUnblock && (
              <Button variant="primary" onClick={() => { setReasonText(''); setReasonModal('unblock'); }}>
                <PlayCircle className="h-4 w-4" aria-hidden="true" />
                Unblock task
              </Button>
            )}
            {canForceReassign && (
              <Button variant="outline" onClick={() => { setReasonText(''); setReasonModal('request_reassignment'); }}>
                <ArrowRightLeft className="h-4 w-4" aria-hidden="true" />
                Reassign
              </Button>
            )}
            {canEdit && (
              <Button variant="outline" onClick={openEditModal}>
                <Pencil className="h-4 w-4" aria-hidden="true" />
                {staff ? 'Pin / Edit' : 'Edit'}
              </Button>
            )}
            {canVerify && (
              <>
                <Button
                  variant="primary"
                  disabled={Boolean(isSameWorkerAsCompleter) || busy}
                  onClick={() => void handleVerify('verify')}
                  title={isSameWorkerAsCompleter ? 'Separation of duties: cannot verify your own work' : undefined}
                >
                  <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                  Verify resolution
                </Button>
                <Button variant="outline" onClick={() => setReasonModal('verify_reject')}>
                  Send back
                </Button>
              </>
            )}
            {canReopen && (
              <Button variant="outline" onClick={() => setReasonModal('reopen')}>
                <RotateCcw className="h-4 w-4" aria-hidden="true" />
                Reopen
              </Button>
            )}
            {canReject && (
              <Button variant="outline" onClick={() => setReasonModal('reject')}>
                <XCircle className="h-4 w-4" aria-hidden="true" />
                Reject
              </Button>
            )}
            {canCancel && (
              <Button variant="ghost" className="text-[#DC2626] hover:bg-rose-50" onClick={() => setReasonModal('cancel')}>
                Cancel
              </Button>
            )}
          </>
        }
      />

      <div className="grid gap-6 lg:grid-cols-12">
        {/* Left column */}
        <div className="space-y-6 lg:col-span-8">
          {/* Core details */}
          <Card className="space-y-4 p-5 sm:p-6">
            <h2 className="text-base font-bold text-[#0F172A]">Issue details</h2>
            <p className="whitespace-pre-line text-sm leading-relaxed text-slate-700">
              {report.description}
            </p>
            <dl className="grid grid-cols-1 gap-3 border-t border-slate-100 pt-4 text-xs sm:grid-cols-3">
              <div>
                <dt className="font-bold uppercase tracking-wide text-slate-500">Category</dt>
                <dd className="mt-1 inline-flex items-center gap-1.5 font-bold text-[#0F172A]">
                  <CategoryIcon category={report.category} className="h-4 w-4 text-[#0369A1]" />
                  {formatCategory(report.category)}
                </dd>
              </div>
              <div>
                <dt className="font-bold uppercase tracking-wide text-slate-500">Department</dt>
                <dd className="mt-1 font-bold text-[#0F172A]">
                  {report.departmentName ?? departments.find((d) => d.id === report.departmentId)?.name ?? 'Unassigned'}
                </dd>
              </div>
              <div>
                <dt className="font-bold uppercase tracking-wide text-slate-500">Zone</dt>
                <dd className="mt-1 font-bold text-[#0F172A]">
                  {report.zoneName ?? zones.find((z) => z.id === report.zoneId)?.name ?? 'Unassigned'}
                </dd>
              </div>
              <div>
                <dt className="font-bold uppercase tracking-wide text-slate-500">SLA Due</dt>
                <dd className="mt-1 tabular-nums font-bold text-[#0F172A]">
                  {formatDateTime(report.dueAt)}
                </dd>
              </div>
              <div>
                <dt className="font-bold uppercase tracking-wide text-slate-500">Reopens</dt>
                <dd className="mt-1 tabular-nums font-bold text-[#0F172A]">
                  {report.reopenCount ?? 0}
                </dd>
              </div>
              <div>
                <dt className="font-bold uppercase tracking-wide text-slate-500">Location</dt>
                <dd className="mt-1 font-bold text-[#0F172A]">{report.locationText}</dd>
              </div>
              {report.requiredSkill && (
                <div>
                  <dt className="font-bold uppercase tracking-wide text-slate-500">Required Skill</dt>
                  <dd className="mt-1 font-bold text-[#0369A1]">{report.requiredSkill}</dd>
                </div>
              )}
            </dl>

            {report.completionNotes && (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3.5 text-sm text-emerald-950">
                <p className="text-xs font-bold uppercase tracking-wide text-emerald-800">
                  Completion notes
                </p>
                <p className="mt-1">{report.completionNotes}</p>
              </div>
            )}
          </Card>

          {/* AI suggestion review card (staff only) */}
          {staff && classificationSuggestions.length > 0 && (
            <Card className="space-y-4 border-sky-200 p-5 sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="inline-flex items-center gap-2 text-base font-bold text-[#0F172A]">
                  <Sparkles className="h-4 w-4 text-[#0369A1]" aria-hidden="true" />
                  Triage Suggestion Review
                </h2>
                <span className="text-[11px] font-bold text-slate-500">
                  Always reviewed by staff before action
                </span>
              </div>
              {classificationSuggestions.map((s) => (
                <div key={s.id} className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-300 bg-white px-2.5 py-0.5 text-xs font-bold text-slate-800">
                      <Bot className="h-3.5 w-3.5 text-[#0369A1]" aria-hidden="true" />
                      {s.source === 'ollama' ? `AI · ${s.modelName}` : `Rule-based · ${s.modelName}`}
                    </span>
                    {s.confidence !== null && (
                      <span className="tabular-nums text-xs font-bold text-slate-700">
                        Confidence: {Math.round(s.confidence * 100)}%
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    {s.suggestedCategory && (
                      <span className="rounded bg-white px-2 py-1 font-bold text-slate-800 border border-slate-200">
                        Category: {formatCategory(s.suggestedCategory)}
                      </span>
                    )}
                    {s.suggestedPriority && (
                      <span className="rounded bg-white px-2 py-1 font-bold text-slate-800 border border-slate-200">
                        Priority: {formatPriority(s.suggestedPriority)}
                      </span>
                    )}
                    {s.safetyFlagSuggested && (
                      <span className="inline-flex items-center gap-1 rounded bg-rose-50 px-2 py-1 font-bold text-rose-900 border border-rose-300">
                        <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                        Safety flag suggested
                      </span>
                    )}
                  </div>

                  <p className="text-xs leading-relaxed text-slate-700">{s.explanation}</p>

                  {s.reviewDecision ? (
                    <p className="text-xs font-bold text-emerald-800">
                      Reviewed: {s.reviewDecision.toUpperCase()} ({formatRelativeTime(s.reviewedAt)})
                    </p>
                  ) : (
                    <div className="flex flex-wrap gap-2 pt-1">
                      <Button size="sm" variant="primary" disabled={busy} onClick={() => void reviewAi(s, 'accepted')}>
                        Accept
                      </Button>
                      <Button size="sm" variant="outline" disabled={busy} onClick={() => void reviewAi(s, 'modified')}>
                        Modify &amp; triage
                      </Button>
                      <Button size="sm" variant="ghost" disabled={busy} onClick={() => void reviewAi(s, 'rejected')}>
                        Reject
                      </Button>
                    </div>
                  )}
                </div>
              ))}
            </Card>
          )}

          {/* Duplicate summary AI notes (separate from classification triage) */}
          {staff && duplicateSummarySuggestions.length > 0 && (
            <Card className="space-y-3 border-indigo-200 p-5 sm:p-6">
              <h2 className="inline-flex items-center gap-2 text-base font-bold text-[#0F172A]">
                <Copy className="h-4 w-4 text-indigo-700" aria-hidden="true" />
                Automated Duplicate Summary
              </h2>
              {duplicateSummarySuggestions.map((s) => (
                <div key={s.id} className="space-y-1.5 rounded-xl border border-indigo-100 bg-indigo-50/60 p-3.5 text-xs text-indigo-950">
                  <div className="flex items-center justify-between gap-2 font-bold">
                    <span>{s.modelName}</span>
                    {s.confidence !== null && (
                      <span className="tabular-nums">Top match: {Math.round(s.confidence * 100)}%</span>
                    )}
                  </div>
                  <p className="leading-relaxed">{s.explanation}</p>
                </div>
              ))}
            </Card>
          )}

          {/* Attachments */}
          <Card className="space-y-4 p-5 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="inline-flex items-center gap-2 text-base font-bold text-[#0F172A]">
                <ImageIcon className="h-4 w-4 text-slate-500" aria-hidden="true" />
                Evidence &amp; attachments ({report.attachments?.length ?? 0})
              </h2>
              {canUploadMore && (
                <div className="flex items-center gap-2">
                  <Select
                    aria-label="Evidence stage"
                    value={uploadStage}
                    onChange={(e) => setUploadStage(e.target.value as 'initial' | 'progress')}
                    className="h-9 text-xs"
                  >
                    <option value="initial">Initial</option>
                    <option value="progress">Progress</option>
                  </Select>
                  <input
                    ref={attachFileRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    className="sr-only"
                    onChange={(e) => {
                      void handlePostSubmitAttachment(e.target.files?.[0]);
                      e.target.value = '';
                    }}
                  />
                  <Button
                    size="sm"
                    variant="outline"
                    loading={uploadingAttachment}
                    onClick={() => attachFileRef.current?.click()}
                  >
                    <UploadCloud className="h-3.5 w-3.5" aria-hidden="true" />
                    Add photo
                  </Button>
                </div>
              )}
            </div>
            {!report.attachments || report.attachments.length === 0 ? (
              <p className="text-sm text-slate-500">No photos attached to this report yet.</p>
            ) : (
              <ul className="grid gap-3 sm:grid-cols-2">
                {report.attachments.map((att) => (
                  <li
                    key={att.id}
                    className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-3"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-bold text-[#0F172A]">
                        {att.originalFilename}
                      </p>
                      <p className="tabular-nums text-xs text-slate-500">
                        {att.evidenceStage} · {formatBytes(att.sizeBytes)} · {att.uploadStatus}
                      </p>
                    </div>
                    <Button size="sm" variant="outline" onClick={() => void handleDownloadAttachment(att)}>
                      Open
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          {/* Audit Timeline */}
          <Card className="space-y-4 p-5 sm:p-6">
            <h2 className="text-base font-bold text-[#0F172A]">Immutable audit timeline</h2>
            {events.length === 0 ? (
              <p className="text-sm text-slate-500">No timeline events recorded yet.</p>
            ) : (
              <ol className="space-y-4 border-l-2 border-slate-200 pl-5">
                {events.map((ev) => (
                  <li key={ev.id} className="relative">
                    <span
                      aria-hidden="true"
                      className={cn(
                        'absolute -left-[25px] top-1 h-2.5 w-2.5 rounded-full ring-4 ring-white',
                        ev.isInternal ? 'bg-amber-500' : 'bg-[#0369A1]',
                      )}
                    />
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-bold text-[#0F172A]">
                        {formatEventLabel(ev.eventType)}
                      </span>
                      {ev.fromStatus && ev.toStatus && (
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-700">
                          {ev.fromStatus} → {ev.toStatus}
                        </span>
                      )}
                      {ev.isInternal && (
                        <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-900">
                          Internal
                        </span>
                      )}
                      <span className="tabular-nums text-slate-400">
                        {formatDateTime(ev.createdAt)}
                      </span>
                    </div>
                    {ev.actorName && (
                      <p className="mt-0.5 text-xs text-slate-500">
                        By {ev.actorName} {ev.actorRole ? `(${ev.actorRole})` : ''}
                      </p>
                    )}
                    {ev.reason && (
                      <p className="mt-1 rounded-md border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-700">
                        {ev.reason}
                      </p>
                    )}
                  </li>
                ))}
              </ol>
            )}
            {eventsQuery.hasNextPage && (
              <div className="pt-2 text-center">
                <Button
                  size="sm"
                  variant="outline"
                  loading={eventsQuery.isFetchingNextPage}
                  onClick={() => void eventsQuery.fetchNextPage()}
                >
                  Load more events
                </Button>
              </div>
            )}
          </Card>
        </div>

        {/* Right column */}
        <div className="space-y-6 lg:col-span-4">
          {/* Map pin */}
          <Card className="space-y-3 p-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="inline-flex items-center gap-1.5 text-sm font-bold text-[#0F172A]">
                <MapPin className="h-4 w-4 text-[#0369A1]" aria-hidden="true" />
                Location
              </h2>
              {report.latitude !== null && report.longitude !== null && (
                <a
                  href={mapsUrlForCoords(report.latitude, report.longitude)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-xs font-bold text-[#0369A1] hover:underline"
                >
                  OpenStreetMap
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
              )}
            </div>
            <p className="text-xs text-slate-600">{report.locationText}</p>
            {report.latitude !== null && report.longitude !== null ? (
              <>
                <LeafletMap
                  mode="readonly"
                  value={{ lat: report.latitude, lng: report.longitude }}
                  zoom={15}
                  heightClass="h-[220px]"
                  ariaLabel={`Map pin for ${report.reportNumber}`}
                />
                <p className="tabular-nums text-[11px] text-slate-500">
                  {report.latitude.toFixed(6)}, {report.longitude.toFixed(6)}
                </p>
              </>
            ) : (
              <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 px-4 py-8 text-center text-xs text-slate-500">
                Submitted with street address only (no map pin).
              </div>
            )}
          </Card>

          {/* Active assignment */}
          <Card className="space-y-3 p-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-[#0F172A]">Active assignment</h2>
              {canAssign && (
                <button
                  type="button"
                  onClick={() => setAssignOpen(true)}
                  className="text-xs font-bold text-[#0369A1] hover:underline"
                >
                  Dispatch
                </button>
              )}
            </div>
            {report.activeAssignment ? (
              <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-[#0F172A]">
                    {report.activeAssignment.workerName ?? 'Assigned worker'}
                  </span>
                  <span className="rounded bg-white px-2 py-0.5 font-bold uppercase text-slate-700 border border-slate-200">
                    {report.activeAssignment.status}
                  </span>
                </div>
                <p className="text-slate-600">
                  Mode: <strong>{report.activeAssignment.assignmentMode}</strong> ·{' '}
                  {formatRelativeTime(report.activeAssignment.createdAt)}
                </p>
                {(report.activeAssignment.scoreSnapshot ?? report.activeAssignment.scoreSnapshotJson) && (
                  <p className="tabular-nums font-bold text-[#0369A1]">
                    Match score:{' '}
                    {(report.activeAssignment.scoreSnapshot ?? report.activeAssignment.scoreSnapshotJson)!.total}
                    /100
                  </p>
                )}
              </div>
            ) : (
              <p className="text-xs text-slate-500">No active field worker assigned yet.</p>
            )}
          </Card>

          {/* Duplicates panel (staff only) */}
          {staff && (
            <Card className="space-y-3 p-4">
              <h2 className="inline-flex items-center gap-1.5 text-sm font-bold text-[#0F172A]">
                <Copy className="h-4 w-4 text-slate-500" aria-hidden="true" />
                Nearby duplicate candidates ({duplicates.length})
              </h2>
              {duplicates.length === 0 ? (
                <p className="text-xs text-slate-500">No similar nearby open reports detected.</p>
              ) : (
                <ul className="space-y-2">
                  {duplicates.map((d) => (
                    <li
                      key={d.reportId ?? d.id}
                      className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <Link
                          to={`/reports/${d.reportId ?? d.id}`}
                          className="tabular-nums font-bold text-[#0369A1] hover:underline"
                        >
                          {d.reportNumber}
                        </Link>
                        <span className="tabular-nums font-bold text-slate-700">
                          {Math.round(d.similarityScore * 100)}% match
                        </span>
                      </div>
                      <p className="font-bold text-[#0F172A]">{d.title}</p>
                      <p className="tabular-nums text-slate-500">
                        {d.distanceMeters !== null ? `${Math.round(d.distanceMeters)} m away · ` : ''}
                        {d.locationText}
                      </p>
                      <Button
                        size="sm"
                        variant="outline"
                        className="w-full"
                        disabled={Boolean(report.canonicalReportId)}
                        onClick={() => setMergeTarget(d)}
                      >
                        <GitMerge className="h-3.5 w-3.5" aria-hidden="true" />
                        Merge into {d.reportNumber}
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          )}
        </div>
      </div>

      {/* Triage Modal */}
      <Modal
        open={triageOpen}
        onClose={() => setTriageOpen(false)}
        title={`Triage ${report.reportNumber}`}
        description="Set department routing, priority SLA, and safety flag."
      >
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="tr-cat" label="Category" required>
              <Select
                id="tr-cat"
                value={triageCategory}
                onChange={(e) => setTriageCategory(e.target.value as ReportCategory)}
              >
                {CATEGORY_VALUES.map((c) => (
                  <option key={c} value={c}>{formatCategory(c)}</option>
                ))}
              </Select>
            </Field>
            <Field id="tr-pri" label="Priority" required>
              <Select
                id="tr-pri"
                value={triagePriority}
                onChange={(e) => setTriagePriority(e.target.value as ReportPriority)}
              >
                {PRIORITY_VALUES.map((p) => (
                  <option key={p} value={p}>{formatPriority(p)}</option>
                ))}
              </Select>
            </Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="tr-dept" label="Department" required>
              <Select id="tr-dept" value={triageDept} onChange={(e) => setTriageDept(e.target.value)}>
                <option value="">Select department…</option>
                {departments.map((d) => (
                  <option key={d.id} value={d.id}>{d.name}</option>
                ))}
              </Select>
            </Field>
            <Field id="tr-zone" label="Zone">
              <Select id="tr-zone" value={triageZone} onChange={(e) => setTriageZone(e.target.value)}>
                <option value="">Keep current / unassigned</option>
                {zones.map((z) => (
                  <option key={z.id} value={z.id}>{z.name}</option>
                ))}
              </Select>
            </Field>
          </div>
          <label className="flex min-h-[44px] items-center gap-2.5 rounded-lg border border-slate-200 bg-slate-50 px-3.5 text-sm font-bold text-[#0F172A]">
            <input
              type="checkbox"
              checked={triageSafety}
              onChange={(e) => setTriageSafety(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300"
            />
            Flag as safety critical
          </label>
          <Field id="tr-reason" label="Triage note">
            <Textarea
              id="tr-reason"
              value={triageReason}
              onChange={(e) => setTriageReason(e.target.value)}
              placeholder="Explain routing or priority adjustment…"
            />
          </Field>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setTriageOpen(false)}>Cancel</Button>
            <Button loading={busy} disabled={!triageDept} onClick={() => void submitTriage()}>
              Save triage
            </Button>
          </div>
        </div>
      </Modal>

      {/* Atomic Assignment Modal */}
      <Modal
        open={assignOpen}
        onClose={() => setAssignOpen(false)}
        title={`Dispatch ${report.reportNumber}`}
        description="Dry-run scored preview of eligible field workers. Auto-assign locks the best available match atomically."
        size="lg"
      >
        <div className="space-y-4">
          <Field id="as-reason" label="Dispatch note (optional)">
            <Input
              id="as-reason"
              value={assignReason}
              onChange={(e) => setAssignReason(e.target.value)}
              placeholder="e.g. Prioritize evening illumination check."
            />
          </Field>

          <div className="flex items-center justify-between rounded-xl border border-sky-200 bg-sky-50 px-4 py-3">
            <div>
              <p className="text-sm font-bold text-[#0F172A]">Atomic Auto-Assign</p>
              <p className="text-xs text-slate-600">Selects highest-scoring available crew member</p>
            </div>
            <Button loading={busy} onClick={() => void handleAssign()}>
              <Zap className="h-4 w-4" aria-hidden="true" />
              Auto-assign
            </Button>
          </div>

          {previewQuery.isLoading ? (
            <Skeleton className="h-40 w-full" />
          ) : previewQuery.isError ? (
            <ErrorBanner error={previewQuery.error} onRetry={() => void previewQuery.refetch()} />
          ) : (previewQuery.data?.length ?? 0) === 0 ? (
            <p className="rounded-lg border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">
              No eligible workers available in this queue right now.
            </p>
          ) : (
            <div className="space-y-3">
              {previewQuery.data!.map((c) => {
                const s = c.score;
                return (
                  <div
                    key={c.workerId}
                    className="rounded-xl border border-slate-200 bg-white p-4 space-y-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-sm font-bold text-[#0F172A]">{c.fullName}</p>
                        <p className="tabular-nums text-xs text-slate-500">
                          {s.activeTasksAtAssign ?? '—'}/{c.maxActiveTasks ?? '—'} active tasks
                          {s.distanceKm !== null ? ` · ${s.distanceKm.toFixed(1)} km away` : ''}
                        </p>
                      </div>
                      <div className="flex items-center gap-3">
                        <span className="tabular-nums text-lg font-bold text-[#0369A1]">
                          {s.total}
                          <span className="text-xs font-normal text-slate-400">/100</span>
                        </span>
                        <Button size="sm" variant="outline" loading={busy} onClick={() => void handleAssign(c.workerId)}>
                          Assign
                        </Button>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-x-4 gap-y-2 text-[11px] sm:grid-cols-5">
                      {[
                        { label: 'Dept', val: s.deptMatch, max: 20 },
                        { label: 'Zone/Dist', val: s.zoneDistance, max: 25 },
                        { label: 'Capacity', val: s.workload, max: 20 },
                        { label: 'Skill', val: s.skill, max: 15 },
                        { label: 'SLA/Bonus', val: s.slaUrgency + s.orgBonus, max: 20 },
                      ].map((bar) => (
                        <div key={bar.label}>
                          <div className="flex justify-between text-slate-600">
                            <span>{bar.label}</span>
                            <span className="tabular-nums font-bold text-slate-900">{bar.val}</span>
                          </div>
                          <div className="mt-1 h-1.5 rounded-full bg-slate-200">
                            <div
                              className="h-full rounded-full bg-[#0369A1]"
                              style={{ width: `${Math.min(100, Math.round((bar.val / bar.max) * 100))}%` }}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </Modal>

      {/* Merge Modal */}
      <Modal
        open={Boolean(mergeTarget)}
        onClose={() => {
          setMergeTarget(null);
          setMergeElevateSafety(false);
        }}
        title={`Merge into ${mergeTarget?.reportNumber ?? ''}`}
        description="This report will be cancelled and linked to the selected canonical report."
        size="sm"
      >
        <div className="space-y-4">
          {report.safetyCritical && (
            <div className="space-y-2 rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-950">
              <p className="font-bold">Source report is flagged safety-critical.</p>
              {supervisor ? (
                <label className="flex items-center gap-2 font-bold">
                  <input
                    type="checkbox"
                    checked={mergeElevateSafety}
                    onChange={(e) => setMergeElevateSafety(e.target.checked)}
                    className="h-4 w-4 rounded border-rose-300"
                  />
                  Elevate canonical report to safety-critical
                </label>
              ) : (
                <p>If canonical is not safety-critical, a supervisor/admin must perform this merge.</p>
              )}
            </div>
          )}
          <Field id="mg-reason" label="Merge reason" required hint="Minimum 5 characters.">
            <Textarea
              id="mg-reason"
              value={mergeReason}
              onChange={(e) => setMergeReason(e.target.value)}
              placeholder="Same streetlight pole reported 18m apart."
            />
          </Field>
          <div className="flex justify-end gap-2">
            <Button
              variant="outline"
              onClick={() => {
                setMergeTarget(null);
                setMergeElevateSafety(false);
              }}
            >
              Cancel
            </Button>
            <Button variant="danger" loading={busy} disabled={mergeReason.trim().length < 5} onClick={() => void handleMerge()}>
              Confirm merge
            </Button>
          </div>
        </div>
      </Modal>

      {/* Edit / Pin Location Modal */}
      <Modal
        open={editOpen}
        onClose={() => setEditOpen(false)}
        title={staff ? `Pin / edit ${report.reportNumber}` : `Edit ${report.reportNumber}`}
        description={
          staff
            ? 'Pin missing map coordinates or update location details and required skill.'
            : 'Update report details before triage.'
        }
        size="lg"
      >
        <div className="space-y-4">
          {!staff && (
            <>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field id="ed-cat" label="Category">
                  <Select
                    id="ed-cat"
                    value={editCategory}
                    onChange={(e) => setEditCategory(e.target.value as ReportCategory)}
                  >
                    {CATEGORY_VALUES.map((c) => (
                      <option key={c} value={c}>{formatCategory(c)}</option>
                    ))}
                  </Select>
                </Field>
                <Field id="ed-skill-cit" label="Required skill (optional)">
                  <Input
                    id="ed-skill-cit"
                    value={editSkill}
                    onChange={(e) => setEditSkill(e.target.value)}
                    placeholder="e.g. electrical"
                  />
                </Field>
              </div>
              <Field id="ed-title" label="Title" required>
                <Input
                  id="ed-title"
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                />
              </Field>
              <Field id="ed-desc" label="Description" required>
                <Textarea
                  id="ed-desc"
                  value={editDescription}
                  onChange={(e) => setEditDescription(e.target.value)}
                />
              </Field>
            </>
          )}
          {staff && (
            <Field id="ed-skill-staff" label="Required specialist skill">
              <Input
                id="ed-skill-staff"
                value={editSkill}
                onChange={(e) => setEditSkill(e.target.value)}
                placeholder="e.g. electrical, asphalt, plumbing"
              />
            </Field>
          )}
          <Field id="ed-loc" label="Street address / landmark" required>
            <Input
              id="ed-loc"
              value={editLocationText}
              onChange={(e) => setEditLocationText(e.target.value)}
            />
          </Field>
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-bold text-[#0F172A]">Map pin</span>
              {editCoords && (
                <button
                  type="button"
                  onClick={() => setEditCoords(null)}
                  className="font-bold text-slate-600 hover:underline"
                >
                  Clear pin
                </button>
              )}
            </div>
            <LeafletMap
              mode="picker"
              value={editCoords}
              onChange={(c) => setEditCoords(c)}
              heightClass="h-[240px]"
              ariaLabel="Pick or adjust report coordinates"
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setEditOpen(false)}>Cancel</Button>
            <Button
              loading={busy}
              disabled={editLocationText.trim().length < 4}
              onClick={() => void submitEditReport()}
            >
              Save changes
            </Button>
          </div>
        </div>
      </Modal>

      {/* Reason Action Modal (reject/cancel/reopen/send-back/unblock/reassign) */}
      <Modal
        open={Boolean(reasonModal)}
        onClose={() => setReasonModal(null)}
        title={
          reasonModal === 'reject'
            ? 'Reject report'
            : reasonModal === 'cancel'
              ? 'Cancel report'
              : reasonModal === 'reopen'
                ? 'Reopen report'
                : reasonModal === 'unblock'
                  ? 'Unblock assignment'
                  : reasonModal === 'request_reassignment'
                    ? 'Force reassignment'
                    : 'Send back for rework'
        }
        description="Please record a clear reason for the immutable audit timeline."
        size="sm"
      >
        <div className="space-y-4">
          <Field
            id="rs-text"
            label={reasonModal === 'unblock' ? 'Note (optional)' : 'Reason'}
            required={reasonModal !== 'unblock'}
            hint={reasonModal === 'unblock' ? 'Optional note on how the blocker was cleared.' : 'Minimum 5 characters.'}
          >
            <Textarea
              id="rs-text"
              value={reasonText}
              onChange={(e) => setReasonText(e.target.value)}
              placeholder="Provide details…"
            />
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setReasonModal(null)}>Cancel</Button>
            <Button
              variant={reasonModal === 'reopen' || reasonModal === 'unblock' ? 'primary' : 'danger'}
              loading={busy}
              disabled={reasonModal !== 'unblock' && reasonText.trim().length < 5}
              onClick={() => void handleReasonSubmit()}
            >
              Confirm
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
