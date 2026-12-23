import { useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  ArrowRightLeft,
  Camera,
  CheckCircle2,
  ExternalLink,
  Image as ImageIcon,
  MapPin,
  PauseCircle,
  PlayCircle,
  Search,
  Wrench,
} from 'lucide-react';
import { PRIORITY_VALUES, type ReportPriority } from '@civicops/contracts';
import { api, isConflictError, uploadReportAttachment } from '../lib/api';
import { useAuth } from '../lib/auth';
import { normalizeAssignmentRow } from '../lib/normalize';
import type { AssignmentMineRow, ReportDetail, WorkerWorkload } from '../lib/types';
import {
  cn,
  formatBytes,
  formatCategory,
  formatDurationSeconds,
  formatPriority,
  formatRelativeTime,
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
import {
  Button,
  Card,
  ConflictBanner,
  EmptyState,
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

function useMyAssignments() {
  return useQuery({
    queryKey: ['assignments', 'mine'],
    queryFn: async () => {
      const res = await api.get<AssignmentMineRow[] | { data: AssignmentMineRow[] }>(
        '/assignments/mine',
      );
      const rows = Array.isArray(res) ? res : res.data;
      return rows.map(normalizeAssignmentRow);
    },
  });
}

export function TasksPage() {
  const { session } = useAuth();
  const queryClient = useQueryClient();
  const { push } = useToast();
  const workerId = session?.user.id ?? '';
  const query = useMyAssignments();
  const workloadQuery = useQuery({
    queryKey: ['worker', 'workload', workerId],
    enabled: Boolean(workerId),
    queryFn: () => api.get<WorkerWorkload>(`/workers/${workerId}/workload`),
  });

  const [statusFilter, setStatusFilter] = useState<string>('');
  const [priorityFilter, setPriorityFilter] = useState<'' | ReportPriority>('');
  const [search, setSearch] = useState('');
  const [togglingAvail, setTogglingAvail] = useState(false);

  const toggleAvailability = async () => {
    if (!workerId || !workloadQuery.data) return;
    setTogglingAvail(true);
    try {
      await api.patch(`/workers/${workerId}/profile`, {
        available: !workloadQuery.data.available,
      });
      push({
        tone: 'success',
        title: !workloadQuery.data.available ? 'Marked available for dispatch' : 'Marked unavailable',
      });
      await queryClient.invalidateQueries({ queryKey: ['worker', 'workload', workerId] });
    } catch (err) {
      push({
        tone: 'error',
        title: 'Availability update failed',
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setTogglingAvail(false);
    }
  };

  const filtered = useMemo(() => {
    const raw = query.data ?? [];
    const term = search.trim().toLowerCase();
    return raw.filter((a) => {
      const rStatus = a.report?.status ?? a.status;
      if (statusFilter === 'blocked' && rStatus !== 'blocked') return false;
      if (statusFilter && statusFilter !== 'blocked' && a.status !== statusFilter) return false;
      if (priorityFilter && a.report?.priority !== priorityFilter) return false;
      if (term) {
        const hay = `${a.report?.reportNumber ?? ''} ${a.report?.title ?? ''} ${a.report?.locationText ?? ''}`.toLowerCase();
        if (!hay.includes(term)) return false;
      }
      return true;
    });
  }, [query.data, statusFilter, priorityFilter, search]);

  const active = filtered.filter((a) => ['assigned', 'accepted', 'in_progress'].includes(a.status));
  const recent = filtered.filter((a) => !['assigned', 'accepted', 'in_progress'].includes(a.status));
  const workload = workloadQuery.data;

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader
        title="My field tasks"
        description="Tap a task to accept, update progress, navigate, and upload completion photos."
        actions={
          workload ? (
            <Button
              variant={workload.available ? 'outline' : 'secondary'}
              loading={togglingAvail}
              onClick={() => void toggleAvailability()}
            >
              <span
                className={cn(
                  'h-2.5 w-2.5 rounded-full',
                  workload.available ? 'bg-emerald-600' : 'bg-amber-500',
                )}
              />
              {workload.available ? 'Available for dispatch' : 'Paused / Unavailable'}
            </Button>
          ) : undefined
        }
      />

      {workload && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Card className="p-3.5">
            <p className="text-[11px] font-bold uppercase text-slate-500">Active / Cap</p>
            <p className="tabular-nums mt-1 text-xl font-bold text-[#0F172A]">
              {workload.activeCount} / {workload.maxActiveTasks}
            </p>
          </Card>
          <Card className="p-3.5">
            <p className="text-[11px] font-bold uppercase text-slate-500">Completed</p>
            <p className="tabular-nums mt-1 text-xl font-bold text-emerald-700">
              {workload.completedCount}
            </p>
          </Card>
          <Card className="p-3.5">
            <p className="text-[11px] font-bold uppercase text-slate-500">Overdue</p>
            <p className="tabular-nums mt-1 text-xl font-bold text-[#DC2626]">
              {workload.overdueCount}
            </p>
          </Card>
          <Card className="p-3.5">
            <p className="text-[11px] font-bold uppercase text-slate-500">Avg Fix Time</p>
            <p className="tabular-nums mt-1 text-xl font-bold text-[#0F172A]">
              {formatDurationSeconds(workload.avgCompletionSeconds)}
            </p>
          </Card>
        </div>
      )}

      <div className="space-y-3">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter tasks by status">
          {[
            { value: '', label: 'All' },
            { value: 'assigned', label: 'Assigned' },
            { value: 'accepted', label: 'Accepted' },
            { value: 'in_progress', label: 'In Progress' },
            { value: 'blocked', label: 'Blocked' },
            { value: 'completed', label: 'Completed' },
          ].map((f) => (
            <button
              key={f.label}
              type="button"
              aria-pressed={statusFilter === f.value}
              onClick={() => setStatusFilter(f.value)}
              className={cn(
                'min-h-[36px] rounded-full border px-3.5 text-xs font-bold transition',
                statusFilter === f.value
                  ? 'border-[#0F172A] bg-[#0F172A] text-white'
                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50',
              )}
            >
              {f.label}
            </button>
          ))}
        </div>
        <div className="grid gap-2.5 sm:grid-cols-3">
          <div className="relative sm:col-span-2">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden="true" />
            <Input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search task number, title, address…"
              aria-label="Search field tasks"
              className="pl-9"
            />
          </div>
          <Select
            aria-label="Filter tasks by priority"
            value={priorityFilter}
            onChange={(e) => setPriorityFilter(e.target.value as '' | ReportPriority)}
          >
            <option value="">All priorities</option>
            {PRIORITY_VALUES.map((p) => (
              <option key={p} value={p}>{formatPriority(p)}</option>
            ))}
          </Select>
        </div>
      </div>

      {query.isError && <ErrorBanner error={query.error} onRetry={() => void query.refetch()} />}

      {query.isLoading ? (
        <div className="space-y-3">
          <Skeleton className="h-32 w-full" />
          <Skeleton className="h-32 w-full" />
        </div>
      ) : active.length === 0 && recent.length === 0 ? (
        <EmptyState
          icon={<Wrench className="h-6 w-6" aria-hidden="true" />}
          title="No assigned tasks"
          description="You will be notified immediately when a dispatcher assigns work to you."
        />
      ) : (
        <div className="space-y-6">
          <section className="space-y-3">
            <h2 className="text-sm font-bold uppercase tracking-wide text-slate-600">
              Active queue ({active.length})
            </h2>
            {active.length === 0 ? (
              <p className="rounded-xl border border-dashed border-slate-300 bg-white px-4 py-6 text-center text-sm text-slate-500">
                No active tasks right now.
              </p>
            ) : (
              active.map((a) => {
                const r = a.report;
                return (
                  <Link key={a.id} to={`/tasks/${a.id}`} className="block">
                    <Card interactive className="p-4 sm:p-5">
                      <div className="flex flex-col gap-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="tabular-nums text-xs font-bold text-[#0369A1]">
                            {r?.reportNumber ?? a.reportId.slice(0, 8)}
                          </span>
                          <div className="flex flex-wrap gap-1.5">
                            {r ? <StatusBadge status={r.status} /> : <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-bold">{a.status}</span>}
                            {r?.priority && <PriorityBadge priority={r.priority} />}
                          </div>
                        </div>

                        <div>
                          <h3 className="text-base font-bold text-[#0F172A]">
                            {r?.title ?? 'Assigned field task'}
                          </h3>
                          {r?.locationText && (
                            <p className="mt-1 flex items-center gap-1.5 text-sm text-slate-600">
                              <MapPin className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
                              <span className="truncate">{r.locationText}</span>
                            </p>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 text-xs">
                          <span className="inline-flex items-center gap-1.5 font-bold text-slate-700">
                            {r && <CategoryIcon category={r.category} className="h-4 w-4 text-[#0369A1]" />}
                            {r ? formatCategory(r.category) : 'Service task'}
                          </span>
                          {r?.dueAt ? (
                            <SlaBadge dueAt={r.dueAt} status={r.status} />
                          ) : (
                            <span className="text-slate-500">Assigned {formatRelativeTime(a.createdAt)}</span>
                          )}
                        </div>
                      </div>
                    </Card>
                  </Link>
                );
              })
            )}
          </section>

          {recent.length > 0 && (
            <section className="space-y-2.5">
              <h2 className="text-sm font-bold uppercase tracking-wide text-slate-500">
                Recent ({recent.length})
              </h2>
              {recent.map((a) => (
                <Link key={a.id} to={`/tasks/${a.id}`} className="block">
                  <Card className="flex items-center justify-between gap-3 px-4 py-3 opacity-85 hover:opacity-100">
                    <div className="min-w-0">
                      <p className="tabular-nums text-xs font-bold text-slate-500">
                        {a.report?.reportNumber ?? a.reportId.slice(0, 8)}
                      </p>
                      <p className="truncate text-sm font-bold text-[#0F172A]">
                        {a.report?.title ?? 'Completed assignment'}
                      </p>
                    </div>
                    <span className="shrink-0 rounded-full border border-slate-200 bg-slate-100 px-2.5 py-0.5 text-xs font-bold text-slate-700">
                      {a.status}
                    </span>
                  </Card>
                </Link>
              ))}
            </section>
          )}
        </div>
      )}
    </div>
  );
}

const STEPPER_STEPS = [
  { key: 'assigned', label: 'Assigned' },
  { key: 'accepted', label: 'Accepted' },
  { key: 'in_progress', label: 'Working' },
  { key: 'resolved_pending_verification', label: 'Done' },
] as const;

export function TaskDetailPage() {
  const { assignmentId = '' } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { push } = useToast();
  const cameraRef = useRef<HTMLInputElement | null>(null);

  const query = useMyAssignments();
  const assignment = (query.data ?? []).find((a) => a.id === assignmentId);
  const report = assignment?.report;

  const reportDetailQuery = useQuery({
    queryKey: ['report', report?.id ?? ''],
    enabled: Boolean(report?.id),
    queryFn: () => api.get<ReportDetail>(`/reports/${report!.id}`),
  });
  const serverAttachments = reportDetailQuery.data?.attachments ?? [];

  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [reasonModal, setReasonModal] = useState<'block' | 'reject' | 'request-reassignment' | null>(null);
  const [reason, setReason] = useState('');
  const [completionNotes, setCompletionNotes] = useState('');
  const [uploadedEvidence, setUploadedEvidence] = useState<Array<{ id: string; name: string }>>([]);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);

  const refresh = async () => {
    setConflict(false);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['assignments', 'mine'] }),
      queryClient.invalidateQueries({ queryKey: ['reports'] }),
      ...(report?.id ? [queryClient.invalidateQueries({ queryKey: ['report', report.id] })] : []),
    ]);
  };

  const runAction = async (path: string, body?: unknown, successTitle = 'Task updated') => {
    setBusy(true);
    try {
      await api.post(path, body);
      push({ tone: 'success', title: successTitle });
      setReasonModal(null);
      setReason('');
      await refresh();
    } catch (err) {
      if (isConflictError(err)) {
        setConflict(true);
      } else {
        push({
          tone: 'error',
          title: 'Action failed',
          description: err instanceof Error ? err.message : 'Unable to update task.',
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleEvidenceFile = async (file: File | undefined) => {
    if (!file || !report) return;
    setUploadingPhoto(true);
    try {
      const { id: attachmentId } = await uploadReportAttachment(report.id, file, 'completion');
      setUploadedEvidence((prev) => [...prev, { id: attachmentId, name: file.name }]);
      push({ tone: 'success', title: 'Evidence uploaded', description: file.name });
    } catch (err) {
      push({
        tone: 'error',
        title: 'Photo upload failed',
        description: err instanceof Error ? err.message : 'Storage unavailable. Please retry.',
      });
    } finally {
      setUploadingPhoto(false);
    }
  };

  if (query.isLoading) {
    return (
      <div className="mx-auto max-w-2xl space-y-4">
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (!assignment || !report) {
    return (
      <div className="mx-auto max-w-2xl space-y-4">
        <Link to="/tasks" className="inline-flex items-center gap-1.5 text-sm font-bold text-[#0369A1]">
          <ArrowLeft className="h-4 w-4" /> Back to tasks
        </Link>
        <EmptyState
          title="Task not found"
          description="This assignment may have been reassigned or completed."
          action={<Button onClick={() => navigate('/tasks')}>View all tasks</Button>}
        />
      </div>
    );
  }

  const currentStepIdx =
    report.status === 'verified'
      ? STEPPER_STEPS.length
      : report.status === 'reassignment_requested'
        ? -1
        : Math.max(
            0,
            STEPPER_STEPS.findIndex(
              (s) => s.key === report.status || (report.status === 'blocked' && s.key === 'in_progress'),
            ),
          );

  const openAttachment = async (attId: string) => {
    try {
      const res = await api.get<{ url?: string; downloadUrl?: string }>(
        `/reports/${report.id}/attachments/${attId}/download`,
      );
      const safe = safeHttpUrl(res.downloadUrl ?? res.url);
      if (safe) window.open(safe, '_blank', 'noopener,noreferrer');
    } catch {
      push({ tone: 'error', title: 'Unable to open photo' });
    }
  };

  const canAccept = report.status === 'assigned';
  const canStart = report.status === 'accepted';
  const canWork = report.status === 'in_progress';
  const canUnblock = report.status === 'blocked';
  const canReassign = ['assigned', 'accepted', 'in_progress', 'blocked'].includes(report.status);

  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <Link to="/tasks" className="inline-flex min-h-[44px] items-center gap-1.5 text-sm font-bold text-[#0369A1]">
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        Back to my tasks
      </Link>

      {conflict && <ConflictBanner onRefresh={() => void refresh()} refreshing={query.isFetching} />}

      {/* Progress stepper */}
      <Card className="p-4">
        <ol className="grid grid-cols-4 gap-2" aria-label="Task progress">
          {STEPPER_STEPS.map((step, idx) => {
            const done = idx < currentStepIdx;
            const current = idx === currentStepIdx;
            return (
              <li key={step.key} className="text-center">
                <div
                  className={cn(
                    'mx-auto flex h-7 w-7 items-center justify-center rounded-full text-xs font-bold',
                    done
                      ? 'bg-emerald-600 text-white'
                      : current
                        ? 'bg-[#0369A1] text-white ring-4 ring-sky-100'
                        : 'bg-slate-200 text-slate-600',
                  )}
                >
                  {idx + 1}
                </div>
                <p
                  className={cn(
                    'mt-1.5 text-[11px] font-bold',
                    current ? 'text-[#0369A1]' : done ? 'text-emerald-800' : 'text-slate-500',
                  )}
                >
                  {step.label}
                </p>
              </li>
            );
          })}
        </ol>
      </Card>

      <Card className="space-y-4 p-5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="tabular-nums text-xs font-bold text-[#0369A1]">{report.reportNumber}</span>
          <StatusBadge status={report.status} />
          <PriorityBadge priority={report.priority} />
          {report.safetyCritical && <SafetyCriticalBadge />}
        </div>

        <h1 className="text-xl font-bold text-[#0F172A] sm:text-2xl">{report.title}</h1>
        {report.description && <p className="text-sm text-slate-700">{report.description}</p>}

        <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-sm">
          <p className="flex items-start gap-2 font-bold text-[#0F172A]">
            <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-[#0369A1]" aria-hidden="true" />
            <span>{report.locationText}</span>
          </p>
          {report.latitude !== null && report.longitude !== null && (
            <a
              href={mapsUrlForCoords(report.latitude, report.longitude)}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-3 inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 text-sm font-bold text-[#0F172A] hover:bg-slate-100"
            >
              Open in Maps
              <ExternalLink className="h-4 w-4" aria-hidden="true" />
            </a>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <SlaBadge dueAt={report.dueAt} status={report.status} />
          <Link to={`/reports/${report.id}`} className="font-bold text-[#0369A1] hover:underline">
            View full report &amp; timeline
          </Link>
        </div>
      </Card>

      {serverAttachments.length > 0 && (
        <Card className="space-y-3 p-4">
          <h2 className="inline-flex items-center gap-1.5 text-sm font-bold text-[#0F172A]">
            <ImageIcon className="h-4 w-4 text-slate-500" aria-hidden="true" />
            Uploaded evidence ({serverAttachments.length})
          </h2>
          <ul className="space-y-2">
            {serverAttachments.map((att) => (
              <li
                key={att.id}
                className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs"
              >
                <div className="min-w-0">
                  <p className="truncate font-bold text-[#0F172A]">{att.originalFilename}</p>
                  <p className="text-slate-500">
                    {att.evidenceStage} · {formatBytes(att.sizeBytes)}
                  </p>
                </div>
                <Button size="sm" variant="outline" onClick={() => void openAttachment(att.id)}>
                  Open
                </Button>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {/* Completion form when working */}
      {canWork && (
        <Card className="space-y-4 border-sky-200 p-5">
          <h2 className="text-base font-bold text-[#0F172A]">Complete this task</h2>

          <div className="space-y-2">
            <input
              ref={cameraRef}
              type="file"
              aria-label="Upload completion evidence photo"
              accept="image/jpeg,image/png,image/webp"
              capture="environment"
              className="sr-only"
              onChange={(e) => {
                void handleEvidenceFile(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
            <Button
              variant="outline"
              size="lg"
              loading={uploadingPhoto}
              onClick={() => cameraRef.current?.click()}
              className="w-full"
            >
              <Camera className="h-5 w-5" aria-hidden="true" />
              Take or upload completion photo
            </Button>

            {uploadedEvidence.length > 0 && (
              <ul className="space-y-1.5">
                {uploadedEvidence.map((ev) => (
                  <li
                    key={ev.id}
                    className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-900"
                  >
                    <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span className="truncate">{ev.name}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <Field id="comp-notes" label="Completion notes" required hint="Describe the repair performed (min 5 chars).">
            <Textarea
              id="comp-notes"
              value={completionNotes}
              onChange={(e) => setCompletionNotes(e.target.value)}
              placeholder="Replaced ballast and tested lamp photocell; verified illuminated."
            />
          </Field>

          <Button
            size="lg"
            loading={busy}
            disabled={completionNotes.trim().length < 5}
            onClick={() =>
              void runAction(
                `/assignments/${assignment.id}/complete`,
                {
                  expectedReportVersion: report.version,
                  completionNotes: completionNotes.trim(),
                  completionAttachmentIds: uploadedEvidence.map((e) => e.id),
                },
                'Task submitted for supervisor verification',
              )
            }
            className="w-full"
          >
            <CheckCircle2 className="h-5 w-5" aria-hidden="true" />
            Complete Task
          </Button>
        </Card>
      )}

      {/* Large 48px mobile action controls */}
      <div className="space-y-2.5">
        {canAccept && (
          <Button
            size="lg"
            loading={busy}
            className="w-full"
            onClick={() =>
              void runAction(
                `/assignments/${assignment.id}/accept`,
                { expectedReportVersion: report.version },
                'Task accepted',
              )
            }
          >
            <CheckCircle2 className="h-5 w-5" aria-hidden="true" />
            Accept Task
          </Button>
        )}

        {canStart && (
          <Button
            size="lg"
            loading={busy}
            className="w-full"
            onClick={() =>
              void runAction(
                `/assignments/${assignment.id}/start`,
                { expectedReportVersion: report.version },
                'Work started',
              )
            }
          >
            <PlayCircle className="h-5 w-5" aria-hidden="true" />
            Start Work
          </Button>
        )}

        {canUnblock && (
          <Button
            size="lg"
            loading={busy}
            className="w-full"
            onClick={() =>
              void runAction(
                `/assignments/${assignment.id}/unblock`,
                { expectedReportVersion: report.version },
                'Task unblocked and resumed',
              )
            }
          >
            <PlayCircle className="h-5 w-5" aria-hidden="true" />
            Resume Work
          </Button>
        )}

        {canWork && (
          <Button
            variant="outline"
            size="lg"
            className="w-full"
            onClick={() => setReasonModal('block')}
          >
            <PauseCircle className="h-5 w-5" aria-hidden="true" />
            Mark Blocked
          </Button>
        )}

        {canReassign && (
          <Button
            variant="ghost"
            size="lg"
            className="w-full text-slate-700"
            onClick={() => setReasonModal(canAccept ? 'reject' : 'request-reassignment')}
          >
            <ArrowRightLeft className="h-5 w-5" aria-hidden="true" />
            Request Reassignment
          </Button>
        )}
      </div>

      <Modal
        open={Boolean(reasonModal)}
        onClose={() => setReasonModal(null)}
        title={reasonModal === 'block' ? 'Mark task blocked' : 'Request reassignment'}
        description="Provide a short reason so dispatch can respond quickly."
        size="sm"
      >
        <div className="space-y-4">
          <Field id="tk-reason" label="Reason" required>
            <Textarea
              id="tk-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Explain blocker or why reassignment is needed…"
            />
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setReasonModal(null)}>Cancel</Button>
            <Button
              variant="danger"
              loading={busy}
              disabled={reason.trim().length < 5}
              onClick={() =>
                void runAction(
                  `/assignments/${assignment.id}/${reasonModal}`,
                  { expectedReportVersion: report.version, reason: reason.trim() },
                  reasonModal === 'block' ? 'Task marked blocked' : 'Reassignment requested',
                )
              }
            >
              Confirm
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
