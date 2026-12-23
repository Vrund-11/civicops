import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowUpDown,
  ClipboardCheck,
  GitMerge,
  Inbox,
  List,
  Map as MapIcon,
  Search,
} from 'lucide-react';
import {
  CATEGORY_VALUES,
  PRIORITY_VALUES,
  type ReportCategory,
  type ReportPriority,
  type ReportStatus,
} from '@civicops/contracts';
import { api, isConflictError } from '../lib/api';
import { useDepartments, useZones } from '../lib/queries';
import type { PaginatedResponse, ReportMergeRecord, ReportSummary } from '../lib/types';
import { cn, formatCategory, formatDateTime, formatPriority, formatRelativeTime } from '../lib/format';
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

const QUEUE_STATUS_TABS: Array<{ value: '' | ReportStatus; label: string }> = [
  { value: 'submitted', label: 'Submitted' },
  { value: 'reopened', label: 'Reopened' },
  { value: 'reassignment_requested', label: 'Reassign Req.' },
  { value: 'triaged', label: 'Triaged' },
  { value: 'blocked', label: 'Blocked' },
  { value: '', label: 'All reports' },
];

export function TriagePage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { push } = useToast();
  const departmentsQuery = useDepartments();
  const zonesQuery = useZones();

  const [status, setStatus] = useState<'' | ReportStatus>('submitted');
  const [priority, setPriority] = useState<'' | ReportPriority>('');
  const [category, setCategory] = useState<'' | ReportCategory>('');
  const [departmentId, setDepartmentId] = useState('');
  const [zoneId, setZoneId] = useState('');
  const [safetyOnly, setSafetyOnly] = useState(false);
  const [q, setQ] = useState('');
  const [sortBy, setSortBy] = useState<'createdAt' | 'priority' | 'dueAt'>('createdAt');
  const [viewMode, setViewMode] = useState<'list' | 'map'>('list');
  const [mergesOpen, setMergesOpen] = useState(false);

  // Quick triage modal
  const [activeReport, setActiveReport] = useState<ReportSummary | null>(null);
  const [tCategory, setTCategory] = useState<ReportCategory>('streetlight');
  const [tPriority, setTPriority] = useState<ReportPriority>('medium');
  const [tDept, setTDept] = useState('');
  const [tZone, setTZone] = useState('');
  const [tSafety, setTSafety] = useState(false);
  const [tReason, setTReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);

  const reportsQuery = useInfiniteQuery({
    queryKey: ['reports', 'triage', status, priority, category, departmentId, zoneId, safetyOnly, q],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.get<PaginatedResponse<ReportSummary>>('/reports', {
        status: status || undefined,
        priority: priority || undefined,
        category: category || undefined,
        departmentId: departmentId || undefined,
        zoneId: zoneId || undefined,
        safetyCritical: safetyOnly ? true : undefined,
        q: q.trim() || undefined,
        limit: 30,
        cursor: pageParam,
      }),
    getNextPageParam: (last) => (last.page.hasMore ? (last.page.nextCursor ?? undefined) : undefined),
  });

  const mergesQuery = useQuery({
    queryKey: ['reports', 'merges'],
    enabled: mergesOpen,
    queryFn: () => api.get<PaginatedResponse<ReportMergeRecord>>('/merges', { limit: 30 }),
  });

  const rows = useMemo(() => {
    const raw = reportsQuery.data?.pages.flatMap((p) => p.data) ?? [];
    const priRank: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };
    return [...raw].sort((a, b) => {
      if (sortBy === 'priority') {
        return (priRank[a.priority] ?? 9) - (priRank[b.priority] ?? 9);
      }
      if (sortBy === 'dueAt') {
        const at = a.dueAt ? new Date(a.dueAt).getTime() : Number.MAX_SAFE_INTEGER;
        const bt = b.dueAt ? new Date(b.dueAt).getTime() : Number.MAX_SAFE_INTEGER;
        return at - bt;
      }
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });
  }, [reportsQuery.data, sortBy]);

  const openQuickTriage = (r: ReportSummary) => {
    setActiveReport(r);
    setTCategory(r.category);
    setTPriority(r.priority);
    setTDept(r.departmentId ?? departmentsQuery.data?.[0]?.id ?? '');
    setTZone(r.zoneId ?? '');
    setTSafety(r.safetyCritical);
    setTReason('');
    setConflict(false);
  };

  const submitQuickTriage = async () => {
    if (!activeReport || !tDept) return;
    setSaving(true);
    try {
      await api.patch(`/reports/${activeReport.id}/triage`, {
        expectedVersion: activeReport.version,
        category: tCategory,
        priority: tPriority,
        departmentId: tDept,
        zoneId: tZone || null,
        safetyCritical: tSafety,
        reason: tReason.trim() || undefined,
      });
      push({ tone: 'success', title: `Triaged ${activeReport.reportNumber}` });
      setActiveReport(null);
      await queryClient.invalidateQueries({ queryKey: ['reports'] });
    } catch (err) {
      if (isConflictError(err)) {
        setConflict(true);
      } else {
        push({
          tone: 'error',
          title: 'Triage failed',
          description: err instanceof Error ? err.message : 'Unable to save triage.',
        });
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Triage queue"
        description="Review incoming civic reports, confirm routing and SLA priority, and dispatch field crews."
        actions={
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => setMergesOpen(true)}>
              <GitMerge className="h-4 w-4" aria-hidden="true" />
              Merge log
            </Button>
            <Button
              variant="outline"
              onClick={() => setViewMode((v) => (v === 'list' ? 'map' : 'list'))}
            >
              {viewMode === 'list' ? (
                <>
                  <MapIcon className="h-4 w-4" aria-hidden="true" />
                  Map toggle
                </>
              ) : (
                <>
                  <List className="h-4 w-4" aria-hidden="true" />
                  List toggle
                </>
              )}
            </Button>
            <Link
              to="/map"
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 text-sm font-bold text-[#0F172A] hover:bg-slate-50"
            >
              <MapIcon className="h-4 w-4" aria-hidden="true" />
              Full map
            </Link>
          </div>
        }
      />

      {/* Status filter pills */}
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter queue by status">
        {QUEUE_STATUS_TABS.map((t) => {
          const active = status === t.value;
          return (
            <button
              key={t.label}
              type="button"
              aria-pressed={active}
              onClick={() => setStatus(t.value)}
              className={cn(
                'min-h-[36px] rounded-full border px-3.5 text-xs font-bold transition',
                active
                  ? 'border-[#0F172A] bg-[#0F172A] text-white'
                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50',
              )}
            >
              {t.label}
            </button>
          );
        })}
      </div>

      {/* Filters bar */}
      <Card className="grid gap-3 p-3.5 sm:grid-cols-2 lg:grid-cols-6">
        <div className="relative lg:col-span-2">
          <Search
            className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400"
            aria-hidden="true"
          />
          <Input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search CIV number, title, address…"
            aria-label="Search triage queue"
            className="pl-9"
          />
        </div>
        <Select
          aria-label="Filter by priority"
          value={priority}
          onChange={(e) => setPriority(e.target.value as '' | ReportPriority)}
        >
          <option value="">All priorities</option>
          {PRIORITY_VALUES.map((p) => (
            <option key={p} value={p}>{formatPriority(p)}</option>
          ))}
        </Select>
        <Select
          aria-label="Filter by category"
          value={category}
          onChange={(e) => setCategory(e.target.value as '' | ReportCategory)}
        >
          <option value="">All categories</option>
          {CATEGORY_VALUES.map((c) => (
            <option key={c} value={c}>{formatCategory(c)}</option>
          ))}
        </Select>
        <Select
          aria-label="Filter by department"
          value={departmentId}
          onChange={(e) => setDepartmentId(e.target.value)}
        >
          <option value="">All departments</option>
          {(departmentsQuery.data ?? []).map((d) => (
            <option key={d.id} value={d.id}>{d.name}</option>
          ))}
        </Select>
        <Select
          aria-label="Filter by zone"
          value={zoneId}
          onChange={(e) => setZoneId(e.target.value)}
        >
          <option value="">All zones</option>
          {(zonesQuery.data ?? []).map((z) => (
            <option key={z.id} value={z.id}>{z.name}</option>
          ))}
        </Select>
        <label className="flex min-h-[44px] items-center justify-center gap-2 rounded-lg border border-slate-300 bg-slate-50 px-3 text-xs font-bold text-[#0F172A] lg:col-span-6 lg:w-fit">
          <input
            type="checkbox"
            checked={safetyOnly}
            onChange={(e) => setSafetyOnly(e.target.checked)}
            className="h-4 w-4 rounded border-slate-300"
          />
          Safety critical only
        </label>
      </Card>

      {reportsQuery.isError && (
        <ErrorBanner error={reportsQuery.error} onRetry={() => void reportsQuery.refetch()} />
      )}

      {reportsQuery.isLoading ? (
        <div className="space-y-2">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-14 w-full" />
          ))}
        </div>
      ) : rows.length === 0 ? (
        <EmptyState
          icon={<Inbox className="h-6 w-6" aria-hidden="true" />}
          title="No reports waiting in this view"
          description="Try switching status tabs or clearing active filters."
          action={
            <Button
              variant="outline"
              onClick={() => {
                setStatus('');
                setPriority('');
                setCategory('');
                setDepartmentId('');
                setZoneId('');
                setSafetyOnly(false);
                setQ('');
              }}
            >
              Clear filters
            </Button>
          }
        />
      ) : viewMode === 'map' ? (
        <LeafletMap
          mode="markers"
          clusterMarkers
          heightClass="h-[520px]"
          markers={rows
            .filter((r) => r.latitude !== null && r.longitude !== null)
            .map((r) => ({
              id: r.id,
              reportNumber: r.reportNumber,
              title: r.title,
              status: r.status,
              priority: r.priority,
              locationText: r.locationText,
              latitude: r.latitude!,
              longitude: r.longitude!,
            }))}
          onSelectMarker={(m) => navigate(`/reports/${m.id}`)}
          ariaLabel="Triage queue map view"
        />
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
              <thead className="bg-slate-50 text-xs font-bold uppercase tracking-wide text-slate-600">
                <tr>
                  <th scope="col" className="px-4 py-3">Report</th>
                  <th scope="col" className="px-4 py-3">Status</th>
                  <th scope="col" className="px-4 py-3">
                    <button
                      type="button"
                      onClick={() => setSortBy(sortBy === 'priority' ? 'createdAt' : 'priority')}
                      className="inline-flex items-center gap-1 hover:text-[#0F172A]"
                    >
                      Priority
                      <ArrowUpDown className="h-3 w-3" aria-hidden="true" />
                    </button>
                  </th>
                  <th scope="col" className="px-4 py-3">
                    <button
                      type="button"
                      onClick={() => setSortBy(sortBy === 'dueAt' ? 'createdAt' : 'dueAt')}
                      className="inline-flex items-center gap-1 hover:text-[#0F172A]"
                    >
                      SLA
                      <ArrowUpDown className="h-3 w-3" aria-hidden="true" />
                    </button>
                  </th>
                  <th scope="col" className="px-4 py-3">Reported</th>
                  <th scope="col" className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {rows.map((r) => (
                  <tr key={r.id} className="transition hover:bg-slate-50">
                    <td className="max-w-md px-4 py-3">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <Link
                          to={`/reports/${r.id}`}
                          className="tabular-nums font-bold text-[#0369A1] hover:underline"
                        >
                          {r.reportNumber}
                        </Link>
                        <span className="inline-flex items-center gap-1 text-slate-600">
                          <CategoryIcon category={r.category} className="h-3.5 w-3.5" />
                          {formatCategory(r.category)}
                        </span>
                        {r.safetyCritical && <SafetyCriticalBadge />}
                      </div>
                      <Link
                        to={`/reports/${r.id}`}
                        className="mt-0.5 block truncate font-bold text-[#0F172A] hover:underline"
                      >
                        {r.title}
                      </Link>
                      <p className="truncate text-xs text-slate-500">{r.locationText}</p>
                    </td>
                    <td className="px-4 py-3">
                      <StatusBadge status={r.status} />
                    </td>
                    <td className="px-4 py-3">
                      <PriorityBadge priority={r.priority} />
                    </td>
                    <td className="px-4 py-3">
                      <SlaBadge dueAt={r.dueAt} status={r.status} />
                    </td>
                    <td className="tabular-nums px-4 py-3 text-xs text-slate-500 whitespace-nowrap">
                      {formatRelativeTime(r.createdAt)}
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      {['submitted', 'reopened', 'reassignment_requested'].includes(r.status) ? (
                        <Button size="sm" variant="outline" onClick={() => openQuickTriage(r)}>
                          <ClipboardCheck className="h-3.5 w-3.5" aria-hidden="true" />
                          Triage
                        </Button>
                      ) : (
                        <Link
                          to={`/reports/${r.id}`}
                          className="inline-flex min-h-[36px] items-center rounded-lg px-3 text-xs font-bold text-[#0369A1] hover:bg-sky-50"
                        >
                          Inspect
                        </Link>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {reportsQuery.hasNextPage && (
            <div className="border-t border-slate-200 bg-slate-50 p-3 text-center">
              <Button
                variant="outline"
                size="sm"
                loading={reportsQuery.isFetchingNextPage}
                onClick={() => void reportsQuery.fetchNextPage()}
              >
                Load more
              </Button>
            </div>
          )}
        </Card>
      )}

      {/* Quick Triage Modal */}
      <Modal
        open={Boolean(activeReport)}
        onClose={() => setActiveReport(null)}
        title={`Quick triage · ${activeReport?.reportNumber ?? ''}`}
        description={activeReport?.title}
      >
        <div className="space-y-4">
          {conflict && (
            <ConflictBanner
              onRefresh={async () => {
                setConflict(false);
                setActiveReport(null);
                await queryClient.invalidateQueries({ queryKey: ['reports'] });
              }}
            />
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="qt-cat" label="Category" required>
              <Select
                id="qt-cat"
                value={tCategory}
                onChange={(e) => setTCategory(e.target.value as ReportCategory)}
              >
                {CATEGORY_VALUES.map((c) => (
                  <option key={c} value={c}>{formatCategory(c)}</option>
                ))}
              </Select>
            </Field>
            <Field id="qt-pri" label="Priority" required>
              <Select
                id="qt-pri"
                value={tPriority}
                onChange={(e) => setTPriority(e.target.value as ReportPriority)}
              >
                {PRIORITY_VALUES.map((p) => (
                  <option key={p} value={p}>{formatPriority(p)}</option>
                ))}
              </Select>
            </Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="qt-dept" label="Department" required>
              <Select id="qt-dept" value={tDept} onChange={(e) => setTDept(e.target.value)}>
                <option value="">Select…</option>
                {(departmentsQuery.data ?? []).map((d) => (
                  <option key={d.id} value={d.id}>{d.name}</option>
                ))}
              </Select>
            </Field>
            <Field id="qt-zone" label="Zone">
              <Select id="qt-zone" value={tZone} onChange={(e) => setTZone(e.target.value)}>
                <option value="">Keep current</option>
                {(zonesQuery.data ?? []).map((z) => (
                  <option key={z.id} value={z.id}>{z.name}</option>
                ))}
              </Select>
            </Field>
          </div>
          <label className="flex min-h-[44px] items-center gap-2.5 rounded-lg border border-slate-200 bg-slate-50 px-3.5 text-sm font-bold text-[#0F172A]">
            <input
              type="checkbox"
              checked={tSafety}
              onChange={(e) => setTSafety(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300"
            />
            Safety critical
          </label>
          <Field id="qt-reason" label="Reason / note">
            <Textarea
              id="qt-reason"
              value={tReason}
              onChange={(e) => setTReason(e.target.value)}
              placeholder="Optional triage note for audit trail…"
            />
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setActiveReport(null)}>Cancel</Button>
            <Button loading={saving} disabled={!tDept || conflict} onClick={() => void submitQuickTriage()}>
              Save triage
            </Button>
          </div>
        </div>
      </Modal>

      {/* Merge History Modal */}
      <Modal
        open={mergesOpen}
        onClose={() => setMergesOpen(false)}
        title="Duplicate merge audit log"
        description="Chronological record of reports merged into canonical records."
        size="lg"
      >
        {mergesQuery.isLoading ? (
          <Skeleton className="h-40 w-full" />
        ) : mergesQuery.isError ? (
          <ErrorBanner error={mergesQuery.error} onRetry={() => void mergesQuery.refetch()} />
        ) : (mergesQuery.data?.data.length ?? 0) === 0 ? (
          <p className="py-6 text-center text-sm text-slate-500">No duplicate merges recorded yet.</p>
        ) : (
          <div className="max-h-96 space-y-2.5 overflow-y-auto">
            {mergesQuery.data!.data.map((m) => (
              <div key={m.id} className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5 font-bold">
                    <Link to={`/reports/${m.sourceReportId}`} className="tabular-nums text-[#0369A1] hover:underline">
                      {m.sourceReportNumber ?? m.sourceReportId.slice(0, 8)}
                    </Link>
                    <span className="text-slate-400">→</span>
                    <Link to={`/reports/${m.canonicalReportId}`} className="tabular-nums text-[#0369A1] hover:underline">
                      {m.canonicalReportNumber ?? m.canonicalReportId.slice(0, 8)}
                    </Link>
                  </div>
                  <span className="tabular-nums text-slate-500">{formatDateTime(m.createdAt)}</span>
                </div>
                <p className="mt-1 text-slate-700">{m.reason}</p>
                <p className="mt-0.5 text-[11px] text-slate-500">
                  Merged by {m.mergedByName ?? m.mergedBy}
                  {m.similarityScore !== null ? ` · Similarity ${Math.round(m.similarityScore * 100)}%` : ''}
                </p>
              </div>
            ))}
          </div>
        )}
      </Modal>
    </div>
  );
}
