import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  Image as ImageIcon,
  RotateCcw,
  ShieldCheck,
} from 'lucide-react';
import { api, newIdempotencyKey } from '../lib/api';
import { useAuth } from '../lib/auth';
import type { PaginatedResponse, ReportAttachment, ReportDetail, ReportSummary } from '../lib/types';
import { formatCategory, formatDateTime, safeHttpUrl } from '../lib/format';
import { PriorityBadge, SafetyCriticalBadge, SlaBadge, StatusBadge } from '../components/badges';
import {
  Button,
  Card,
  EmptyState,
  ErrorBanner,
  Field,
  Modal,
  PageHeader,
  Skeleton,
  Textarea,
  useToast,
} from '../components/ui';

function AttachmentPreview({
  reportId,
  att,
  onOpen,
}: {
  reportId: string;
  att: ReportAttachment;
  onOpen: (id: string) => void;
}) {
  const [thumbUrl, setThumbUrl] = useState<string | null>(null);
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    let active = true;
    void api
      .get<{ url?: string; downloadUrl?: string }>(
        `/reports/${reportId}/attachments/${att.id}/download`,
      )
      .then((res) => {
        if (!active) return;
        const safe = safeHttpUrl(res.downloadUrl ?? res.url);
        if (safe) setThumbUrl(safe);
      })
      .catch(() => {
        if (active) setImgFailed(true);
      });
    return () => {
      active = false;
    };
  }, [reportId, att.id]);

  return (
    <li className="overflow-hidden rounded-lg border border-slate-200 bg-white">
      {thumbUrl && !imgFailed && (
        <img
          src={thumbUrl}
          alt={att.originalFilename}
          onError={() => setImgFailed(true)}
          className="h-36 w-full object-cover bg-slate-100"
        />
      )}
      <div className="flex items-center justify-between gap-2 px-3 py-2">
        <span className="truncate text-xs font-bold text-slate-800">{att.originalFilename}</span>
        <Button size="sm" variant="ghost" onClick={() => onOpen(att.id)}>
          Open
        </Button>
      </div>
    </li>
  );
}

function VerifyEvidenceCard({
  reportSummary,
  onDone,
}: {
  reportSummary: ReportSummary;
  onDone: () => void;
}) {
  const { session } = useAuth();
  const { push } = useToast();
  const [rejectOpen, setRejectOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  const detailQuery = useQuery({
    queryKey: ['report', reportSummary.id],
    queryFn: () => api.get<ReportDetail>(`/reports/${reportSummary.id}`),
  });

  const detail = detailQuery.data;
  const initialPhotos = (detail?.attachments ?? []).filter((a) => a.evidenceStage === 'initial');
  const completionPhotos = (detail?.attachments ?? []).filter((a) => a.evidenceStage === 'completion');
  const completerWorkerId = detail?.completedAssignmentWorkerId ?? detail?.activeAssignment?.workerId;
  const isSelfWorker = Boolean(completerWorkerId && session?.user.id === completerWorkerId);

  const submitDecision = async (decision: 'verify' | 'reject_fix', note?: string) => {
    setBusy(true);
    try {
      await api.post(
        `/reports/${reportSummary.id}/verify`,
        {
          expectedVersion: detail?.version ?? reportSummary.version,
          decision,
          reason: note?.trim() || undefined,
        },
        { idempotencyKey: newIdempotencyKey() },
      );
      setRejectOpen(false);
      setReason('');
      push({
        tone: 'success',
        title:
          decision === 'verify'
            ? `${reportSummary.reportNumber} verified`
            : `${reportSummary.reportNumber} sent back for rework`,
      });
      onDone();
    } catch (err) {
      push({
        tone: 'error',
        title: 'Verification failed',
        description: err instanceof Error ? err.message : 'Unable to save decision.',
      });
    } finally {
      setBusy(false);
    }
  };

  const openPhoto = async (attId: string) => {
    try {
      const res = await api.get<{ url?: string; downloadUrl?: string }>(
        `/reports/${reportSummary.id}/attachments/${attId}/download`,
      );
      const safe = safeHttpUrl(res.downloadUrl ?? res.url);
      if (safe) window.open(safe, '_blank', 'noopener,noreferrer');
    } catch {
      push({ tone: 'error', title: 'Could not open attachment' });
    }
  };

  return (
    <Card className="space-y-4 p-5 sm:p-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Link
              to={`/reports/${reportSummary.id}`}
              className="tabular-nums font-bold text-[#0369A1] hover:underline"
            >
              {reportSummary.reportNumber}
            </Link>
            <span className="text-slate-500">{formatCategory(reportSummary.category)}</span>
            {reportSummary.safetyCritical && <SafetyCriticalBadge />}
          </div>
          <h2 className="text-lg font-bold text-[#0F172A]">{reportSummary.title}</h2>
          <p className="text-xs text-slate-600">
            {reportSummary.locationText} · Resolved {formatDateTime(reportSummary.resolvedAt ?? reportSummary.updatedAt)}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge status={reportSummary.status} />
          <PriorityBadge priority={reportSummary.priority} />
          <SlaBadge dueAt={reportSummary.dueAt} status={reportSummary.status} />
        </div>
      </div>

      {detail?.completionNotes && (
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-800">
          <span className="font-bold text-[#0F172A]">Worker notes: </span>
          {detail.completionNotes}
        </div>
      )}

      {/* Side-by-side evidence */}
      <div className="grid gap-4 md:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
          <p className="mb-2 inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-600">
            <ImageIcon className="h-3.5 w-3.5" aria-hidden="true" />
            Initial report evidence ({initialPhotos.length})
          </p>
          {initialPhotos.length === 0 ? (
            <p className="py-6 text-center text-xs text-slate-400">No initial photos submitted</p>
          ) : (
            <ul className="grid gap-2.5 sm:grid-cols-2">
              {initialPhotos.map((att) => (
                <AttachmentPreview
                  key={att.id}
                  reportId={reportSummary.id}
                  att={att}
                  onOpen={(id) => void openPhoto(id)}
                />
              ))}
            </ul>
          )}
        </div>

        <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-4">
          <p className="mb-2 inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-emerald-900">
            <ImageIcon className="h-3.5 w-3.5" aria-hidden="true" />
            Completion evidence ({completionPhotos.length})
          </p>
          {completionPhotos.length === 0 ? (
            <p className="py-6 text-center text-xs text-emerald-800/70">No completion photos attached</p>
          ) : (
            <ul className="grid gap-2.5 sm:grid-cols-2">
              {completionPhotos.map((att) => (
                <AttachmentPreview
                  key={att.id}
                  reportId={reportSummary.id}
                  att={att}
                  onOpen={(id) => void openPhoto(id)}
                />
              ))}
            </ul>
          )}
        </div>
      </div>

      {isSelfWorker && (
        <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-bold text-amber-950">
          Separation of duties: you completed this task and cannot verify your own work.
        </p>
      )}

      <div className="flex flex-col-reverse gap-2 border-t border-slate-100 pt-4 sm:flex-row sm:justify-end">
        <Button variant="outline" disabled={busy} onClick={() => setRejectOpen(true)}>
          <RotateCcw className="h-4 w-4" aria-hidden="true" />
          Send back
        </Button>
        <Button
          variant="primary"
          loading={busy}
          disabled={Boolean(isSelfWorker)}
          onClick={() => void submitDecision('verify')}
        >
          <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
          Verify resolution
        </Button>
      </div>

      <Modal
        open={rejectOpen}
        onClose={() => setRejectOpen(false)}
        title={`Send back ${reportSummary.reportNumber}`}
        description="Explain what deficiency must be fixed before verification."
        size="sm"
      >
        <div className="space-y-4">
          <Field id={`vr-${reportSummary.id}`} label="Deficiency note" required>
            <Textarea
              id={`vr-${reportSummary.id}`}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Photo is blurry; retake with pole ID visible."
            />
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setRejectOpen(false)}>Cancel</Button>
            <Button
              variant="danger"
              loading={busy}
              disabled={reason.trim().length < 5}
              onClick={() => void submitDecision('reject_fix', reason)}
            >
              Send back to crew
            </Button>
          </div>
        </div>
      </Modal>
    </Card>
  );
}

export function VerifyPage() {
  const queryClient = useQueryClient();

  const queueQuery = useQuery({
    queryKey: ['reports', 'verify'],
    queryFn: () =>
      api.get<PaginatedResponse<ReportSummary>>('/reports', {
        status: 'resolved_pending_verification',
        limit: 50,
      }),
  });

  const rows = queueQuery.data?.data ?? [];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Verify fixes"
        description="Compare before and after evidence under separation of duties before closing citizen reports."
      />

      {queueQuery.isError && (
        <ErrorBanner error={queueQuery.error} onRetry={() => void queueQuery.refetch()} />
      )}

      {queueQuery.isLoading ? (
        <div className="space-y-4">
          <Skeleton className="h-56 w-full" />
          <Skeleton className="h-56 w-full" />
        </div>
      ) : rows.length === 0 ? (
        <EmptyState
          icon={<ShieldCheck className="h-6 w-6 text-emerald-600" aria-hidden="true" />}
          title="Verification queue is clear"
          description="All resolved reports have been reviewed."
        />
      ) : (
        <div className="space-y-5">
          {rows.map((r) => (
            <VerifyEvidenceCard
              key={r.id}
              reportSummary={r}
              onDone={() => {
                void queryClient.invalidateQueries({ queryKey: ['reports'] });
                void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
}
