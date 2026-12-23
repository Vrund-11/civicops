import { useQuery } from '@tanstack/react-query';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  AlertOctagon,
  AlertTriangle,
  Bot,
  CheckCircle2,
  Clock,
  RefreshCw,
} from 'lucide-react';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { computeSlaTotals } from '../lib/normalize';
import { useWorkers } from '../lib/queries';
import type { DailySummary, DashboardSla, DashboardSummary } from '../lib/types';
import {
  formatCategory,
  formatDateTime,
  formatDurationSeconds,
  formatPercent,
  isSupervisorOrAdmin,
} from '../lib/format';
import { Button, Card, ErrorBanner, PageHeader, Skeleton } from '../components/ui';

function KpiCard({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  hint?: string;
}) {
  return (
    <Card className="p-4 sm:p-5">
      <p className="text-xs font-bold uppercase tracking-wide text-slate-500">{label}</p>
      <p className="tabular-nums mt-2 text-2xl font-bold text-[#0F172A] sm:text-3xl">{value}</p>
      {hint && <p className="mt-1 text-xs text-slate-500">{hint}</p>}
    </Card>
  );
}

export function DashboardPage() {
  const { role } = useAuth();
  const canSeeDaily = isSupervisorOrAdmin(role);

  const summaryQuery = useQuery({
    queryKey: ['dashboard', 'summary'],
    queryFn: () => api.get<DashboardSummary>('/dashboard/summary'),
    staleTime: 30_000,
  });

  const slaQuery = useQuery({
    queryKey: ['dashboard', 'sla'],
    queryFn: () => api.get<DashboardSla>('/dashboard/sla'),
    staleTime: 30_000,
  });

  const dailyQuery = useQuery({
    queryKey: ['dashboard', 'daily-summary'],
    enabled: canSeeDaily,
    queryFn: () => api.get<DailySummary>('/dashboard/daily-summary'),
    staleTime: 60_000,
  });

  const workersQuery = useWorkers();

  const summary = summaryQuery.data;
  const sla = slaQuery.data;
  const slaTotals = sla ? computeSlaTotals(sla) : null;
  const asOf =
    summary?.generatedAt ??
    summary?.asOf ??
    summary?.cachedAt ??
    sla?.generatedAt ??
    sla?.asOf;

  const formatPct = (pct: number | null | undefined, fallbackRate?: number | null) => {
    if (pct !== null && pct !== undefined && Number.isFinite(pct)) {
      return `${pct.toFixed(pct % 1 === 0 ? 0 : 1)}%`;
    }
    return formatPercent(fallbackRate);
  };

  const categoryData = (summary?.openByCategory ?? summary?.byCategory ?? []).map((item) => ({
    name: formatCategory(item.category),
    count: item.count,
  }));

  const zoneData = (summary?.openByZone ?? summary?.byZone ?? []).map((item) => ({
    name: item.zoneName || 'Unassigned',
    count: item.count,
  }));

  const workloadRows =
    summary?.workerWorkload ??
    (workersQuery.data ?? []).map((w) => ({
      workerId: w.workerId,
      fullName: w.fullName,
      activeTasks: w.activeTasks,
      maxActiveTasks: w.maxActiveTasks,
    }));

  const dailyItems = dailyQuery.data?.bullets ?? dailyQuery.data?.highlights ?? [];

  const refreshAll = () => {
    void summaryQuery.refetch();
    void slaQuery.refetch();
    if (canSeeDaily) void dailyQuery.refetch();
    void workersQuery.refetch();
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Operations analytics"
        description="Live KPI overview of open workload, SLA compliance, and crew utilization."
        meta={
          asOf ? (
            <span className="tabular-nums inline-flex items-center gap-1 rounded-full border border-slate-200 bg-white px-2.5 py-0.5 text-xs font-medium text-slate-600">
              <Clock className="h-3 w-3" aria-hidden="true" />
              As of {formatDateTime(asOf)}
            </span>
          ) : null
        }
        actions={
          <Button variant="outline" size="sm" onClick={refreshAll}>
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Refresh
          </Button>
        }
      />

      {summaryQuery.isError && (
        <ErrorBanner error={summaryQuery.error} onRetry={() => void summaryQuery.refetch()} />
      )}

      {/* KPI Row */}
      {summaryQuery.isLoading ? (
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-6">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-28 w-full" />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3 xl:grid-cols-6">
          <KpiCard label="Open Reports" value={String(summary?.openCount ?? summary?.openReports ?? 0)} />
          <KpiCard label="SLA Compliance" value={formatPct(summary?.slaCompliancePct, summary?.slaComplianceRate)} />
          <KpiCard label="Avg Triage" value={formatDurationSeconds(summary?.avgTriageSeconds)} />
          <KpiCard label="Avg Resolution" value={formatDurationSeconds(summary?.avgResolveSeconds)} />
          <KpiCard label="Reopen Rate" value={formatPct(summary?.reopenedRatePct, summary?.reopenRate)} />
          <KpiCard label="Duplicates" value={String(summary?.duplicateCount ?? 0)} />
        </div>
      )}

      {/* SLA Health Strip */}
      {slaTotals && (
        <div className="grid gap-3 sm:grid-cols-3">
          <Card className="flex items-center justify-between border-emerald-200 bg-emerald-50/70 p-4">
            <div className="flex items-center gap-3">
              <CheckCircle2 className="h-6 w-6 text-emerald-700" aria-hidden="true" />
              <div>
                <p className="text-xs font-bold uppercase tracking-wide text-emerald-900">
                  On Track
                </p>
                <p className="text-xs text-emerald-800">&gt; 4h remaining</p>
              </div>
            </div>
            <span className="tabular-nums text-3xl font-bold text-emerald-950">{slaTotals.onTrack}</span>
          </Card>

          <Card className="flex items-center justify-between border-amber-300 bg-amber-50/70 p-4">
            <div className="flex items-center gap-3">
              <AlertTriangle className="h-6 w-6 text-amber-700" aria-hidden="true" />
              <div>
                <p className="text-xs font-bold uppercase tracking-wide text-amber-950">
                  At Risk (&lt;4h)
                </p>
                <p className="text-xs text-amber-900">Needs attention</p>
              </div>
            </div>
            <span className="tabular-nums text-3xl font-bold text-amber-950">{slaTotals.atRisk}</span>
          </Card>

          <Card className="flex items-center justify-between border-rose-300 bg-rose-50/70 p-4">
            <div className="flex items-center gap-3">
              <AlertOctagon className="h-6 w-6 text-[#DC2626]" aria-hidden="true" />
              <div>
                <p className="text-xs font-bold uppercase tracking-wide text-rose-950">
                  Overdue
                </p>
                <p className="text-xs text-rose-900">Past SLA deadline</p>
              </div>
            </div>
            <span className="tabular-nums text-3xl font-bold text-rose-950">{slaTotals.overdue}</span>
          </Card>
        </div>
      )}

      {/* SLA Breakdowns by Department & Zone */}
      {sla && ((sla.byDepartment?.length ?? 0) > 0 || (sla.byZone?.length ?? 0) > 0) && (
        <div className="grid gap-6 lg:grid-cols-2">
          <Card className="overflow-hidden">
            <div className="border-b border-slate-200 px-5 py-3.5">
              <h2 className="text-base font-bold text-[#0F172A]">SLA breakdown by department</h2>
            </div>
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                <thead className="bg-slate-50 font-bold uppercase text-slate-600">
                  <tr>
                    <th className="px-4 py-2.5">Department</th>
                    <th className="px-4 py-2.5 text-right">On Track</th>
                    <th className="px-4 py-2.5 text-right">At Risk</th>
                    <th className="px-4 py-2.5 text-right">Overdue</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  {(sla.byDepartment ?? []).map((d) => (
                    <tr key={d.departmentId ?? 'unassigned'}>
                      <td className="px-4 py-2.5 font-bold text-[#0F172A]">{d.departmentName}</td>
                      <td className="tabular-nums px-4 py-2.5 text-right text-emerald-700 font-bold">
                        {d.onTrackCount ?? d.onTrack ?? 0}
                      </td>
                      <td className="tabular-nums px-4 py-2.5 text-right text-amber-700 font-bold">
                        {d.atRiskCount ?? d.atRisk ?? 0}
                      </td>
                      <td className="tabular-nums px-4 py-2.5 text-right text-[#DC2626] font-bold">
                        {d.overdueCount ?? d.overdue ?? 0}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          <Card className="overflow-hidden">
            <div className="border-b border-slate-200 px-5 py-3.5">
              <h2 className="text-base font-bold text-[#0F172A]">SLA breakdown by zone</h2>
            </div>
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                <thead className="bg-slate-50 font-bold uppercase text-slate-600">
                  <tr>
                    <th className="px-4 py-2.5">Zone</th>
                    <th className="px-4 py-2.5 text-right">On Track</th>
                    <th className="px-4 py-2.5 text-right">At Risk</th>
                    <th className="px-4 py-2.5 text-right">Overdue</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  {(sla.byZone ?? []).map((z) => (
                    <tr key={z.zoneId ?? 'unassigned'}>
                      <td className="px-4 py-2.5 font-bold text-[#0F172A]">{z.zoneName}</td>
                      <td className="tabular-nums px-4 py-2.5 text-right text-emerald-700 font-bold">
                        {z.onTrackCount ?? z.onTrack ?? 0}
                      </td>
                      <td className="tabular-nums px-4 py-2.5 text-right text-amber-700 font-bold">
                        {z.atRiskCount ?? z.atRisk ?? 0}
                      </td>
                      <td className="tabular-nums px-4 py-2.5 text-right text-[#DC2626] font-bold">
                        {z.overdueCount ?? z.overdue ?? 0}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      )}

      {/* Charts */}
      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="text-base font-bold text-[#0F172A]">Open reports by category</h2>
          <p className="mt-0.5 text-xs text-slate-500">Current backlog grouped by issue type</p>
          <div className="mt-4 h-[280px] w-full">
            {categoryData.length === 0 ? (
              <div className="flex h-full items-center justify-center text-sm text-slate-400">
                No category data yet
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={categoryData} margin={{ top: 8, right: 12, left: -12, bottom: 24 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                  <XAxis
                    dataKey="name"
                    tick={{ fontSize: 11, fill: '#334155' }}
                    angle={-20}
                    textAnchor="end"
                    interval={0}
                  />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#334155' }} />
                  <Tooltip
                    contentStyle={{
                      borderRadius: 8,
                      borderColor: '#CBD5E1',
                      fontSize: 12,
                    }}
                  />
                  <Bar dataKey="count" name="Open Reports" fill="#0369A1" radius={[6, 6, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </Card>

        <Card className="p-5">
          <h2 className="text-base font-bold text-[#0F172A]">Open reports by zone</h2>
          <p className="mt-0.5 text-xs text-slate-500">Geographic workload distribution</p>
          <div className="mt-4 h-[280px] w-full">
            {zoneData.length === 0 ? (
              <div className="flex h-full items-center justify-center text-sm text-slate-400">
                No zone data yet
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={zoneData} margin={{ top: 8, right: 12, left: -12, bottom: 16 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                  <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#334155' }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#334155' }} />
                  <Tooltip
                    contentStyle={{
                      borderRadius: 8,
                      borderColor: '#CBD5E1',
                      fontSize: 12,
                    }}
                  />
                  <Bar dataKey="count" name="Open Reports" fill="#0F172A" radius={[6, 6, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </Card>
      </div>

      {/* Workload & Daily Summary */}
      <div className="grid gap-6 lg:grid-cols-12">
        <Card className="p-5 lg:col-span-7">
          <h2 className="text-base font-bold text-[#0F172A]">Worker workload</h2>
          <p className="mt-0.5 text-xs text-slate-500">Active assignments relative to max capacity</p>
          <div className="mt-4 space-y-3">
            {workloadRows.length === 0 ? (
              <p className="py-6 text-center text-sm text-slate-500">No field workers configured yet.</p>
            ) : (
              workloadRows.map((w) => {
                const pct =
                  w.maxActiveTasks > 0
                    ? Math.min(100, Math.round((w.activeTasks / w.maxActiveTasks) * 100))
                    : 0;
                return (
                  <div key={w.workerId} className="space-y-1.5">
                    <div className="flex items-center justify-between text-sm">
                      <span className="font-bold text-[#0F172A]">{w.fullName}</span>
                      <span className="tabular-nums text-xs font-bold text-slate-600">
                        {w.activeTasks} / {w.maxActiveTasks} ({pct}%)
                      </span>
                    </div>
                    <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-200">
                      <div
                        className={
                          pct >= 90
                            ? 'h-full rounded-full bg-[#DC2626]'
                            : pct >= 70
                              ? 'h-full rounded-full bg-amber-500'
                              : 'h-full rounded-full bg-[#0369A1]'
                        }
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </Card>

        {canSeeDaily && (
          <Card className="space-y-3 border-sky-200 p-5 lg:col-span-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="inline-flex items-center gap-2 text-base font-bold text-[#0F172A]">
                <Bot className="h-4 w-4 text-[#0369A1]" aria-hidden="true" />
                Daily summary
              </h2>
              {dailyQuery.data?.source && (
                <span className="rounded-full border border-slate-200 bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-slate-700">
                  {dailyQuery.data.source === 'ollama' ? 'Local AI' : 'SQL summary'}
                </span>
              )}
            </div>
            {dailyQuery.isLoading ? (
              <Skeleton className="h-28 w-full" />
            ) : dailyQuery.isError ? (
              <p className="text-xs text-slate-500">Daily summary is not available yet.</p>
            ) : (
              <>
                <p className="whitespace-pre-line text-sm leading-relaxed text-slate-700">
                  {dailyQuery.data?.summary}
                </p>
                {dailyItems.length > 0 && (
                  <ul className="list-disc space-y-1 pl-4 text-xs text-slate-600">
                    {dailyItems.map((h, i) => (
                      <li key={i}>{h}</li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </Card>
        )}
      </div>
    </div>
  );
}
