import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useInfiniteQuery } from '@tanstack/react-query';
import { ArrowRight, Filter, MapPin, Search, X } from 'lucide-react';
import {
  CATEGORY_VALUES,
  PRIORITY_VALUES,
  REPORT_STATUS_VALUES,
  type ReportCategory,
  type ReportPriority,
  type ReportStatus,
} from '@civicops/contracts';
import { api } from '../lib/api';
import { useDepartments, useZones } from '../lib/queries';
import type { PaginatedResponse, ReportSummary } from '../lib/types';
import { formatCategory, formatPriority, formatStatus } from '../lib/format';
import { LeafletMap, type MapMarkerItem } from '../components/LeafletMap';
import { PriorityBadge, SlaBadge, StatusBadge } from '../components/badges';
import { Button, Card, ErrorBanner, Input, PageHeader, Select } from '../components/ui';

export function MapPage() {
  const departmentsQuery = useDepartments();
  const zonesQuery = useZones();

  const [status, setStatus] = useState<'' | ReportStatus>('');
  const [category, setCategory] = useState<'' | ReportCategory>('');
  const [priority, setPriority] = useState<'' | ReportPriority>('');
  const [departmentId, setDepartmentId] = useState('');
  const [zoneId, setZoneId] = useState('');
  const [safetyCriticalOnly, setSafetyCriticalOnly] = useState(false);
  const [q, setQ] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(true);

  const reportsQuery = useInfiniteQuery({
    queryKey: [
      'reports',
      'map',
      status,
      category,
      priority,
      departmentId,
      zoneId,
      safetyCriticalOnly,
      q,
    ],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.get<PaginatedResponse<ReportSummary>>('/reports', {
        status: status || undefined,
        category: category || undefined,
        priority: priority || undefined,
        departmentId: departmentId || undefined,
        zoneId: zoneId || undefined,
        safetyCritical: safetyCriticalOnly ? true : undefined,
        q: q.trim() || undefined,
        limit: 100,
        cursor: pageParam,
      }),
    getNextPageParam: (last) => (last.page.hasMore ? (last.page.nextCursor ?? undefined) : undefined),
  });

  const reports = useMemo(
    () =>
      (reportsQuery.data?.pages.flatMap((p) => p.data) ?? []).filter(
        (r) => !['verified', 'rejected', 'cancelled'].includes(r.status) || status === r.status,
      ),
    [reportsQuery.data, status],
  );

  const markers = useMemo<MapMarkerItem[]>(
    () =>
      reports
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
        })),
    [reports],
  );

  const selected = reports.find((r) => r.id === selectedId) ?? null;

  return (
    <div className="space-y-4">
      <PageHeader
        title="Open issues map"
        description={`${markers.length} pinned report(s) displayed on OpenStreetMap.`}
        actions={
          <button
            type="button"
            onClick={() => setFiltersOpen((v) => !v)}
            className="inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 text-sm font-bold text-[#0F172A] hover:bg-slate-50"
          >
            <Filter className="h-4 w-4" aria-hidden="true" />
            {filtersOpen ? 'Hide filters' : 'Show filters'}
          </button>
        }
      />

      {reportsQuery.isError && (
        <ErrorBanner error={reportsQuery.error} onRetry={() => void reportsQuery.refetch()} />
      )}

      <div className="grid gap-4 lg:grid-cols-12">
        {filtersOpen && (
          <Card className="space-y-4 p-4 lg:col-span-3">
            <h2 className="text-sm font-bold text-[#0F172A]">Map filters</h2>
            <div className="space-y-3">
              <div>
                <label htmlFor="mp-q" className="mb-1 block text-xs font-bold text-slate-600">
                  Search
                </label>
                <div className="relative">
                  <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" aria-hidden="true" />
                  <Input
                    id="mp-q"
                    type="search"
                    value={q}
                    onChange={(e) => setQ(e.target.value)}
                    placeholder="Title, CIV, address…"
                    className="pl-8"
                  />
                </div>
              </div>
              <div>
                <label htmlFor="mp-cat" className="mb-1 block text-xs font-bold text-slate-600">
                  Category
                </label>
                <Select
                  id="mp-cat"
                  value={category}
                  onChange={(e) => setCategory(e.target.value as '' | ReportCategory)}
                >
                  <option value="">All categories</option>
                  {CATEGORY_VALUES.map((c) => (
                    <option key={c} value={c}>{formatCategory(c)}</option>
                  ))}
                </Select>
              </div>
              <div>
                <label htmlFor="mp-status" className="mb-1 block text-xs font-bold text-slate-600">
                  Status
                </label>
                <Select
                  id="mp-status"
                  value={status}
                  onChange={(e) => setStatus(e.target.value as '' | ReportStatus)}
                >
                  <option value="">All open statuses</option>
                  {REPORT_STATUS_VALUES.map((s) => (
                    <option key={s} value={s}>{formatStatus(s)}</option>
                  ))}
                </Select>
              </div>
              <div>
                <label htmlFor="mp-pri" className="mb-1 block text-xs font-bold text-slate-600">
                  Priority
                </label>
                <Select
                  id="mp-pri"
                  value={priority}
                  onChange={(e) => setPriority(e.target.value as '' | ReportPriority)}
                >
                  <option value="">All priorities</option>
                  {PRIORITY_VALUES.map((p) => (
                    <option key={p} value={p}>{formatPriority(p)}</option>
                  ))}
                </Select>
              </div>
              <div>
                <label htmlFor="mp-dept" className="mb-1 block text-xs font-bold text-slate-600">
                  Department
                </label>
                <Select id="mp-dept" value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
                  <option value="">All departments</option>
                  {(departmentsQuery.data ?? []).map((d) => (
                    <option key={d.id} value={d.id}>{d.name}</option>
                  ))}
                </Select>
              </div>
              <div>
                <label htmlFor="mp-zone" className="mb-1 block text-xs font-bold text-slate-600">
                  Zone
                </label>
                <Select id="mp-zone" value={zoneId} onChange={(e) => setZoneId(e.target.value)}>
                  <option value="">All zones</option>
                  {(zonesQuery.data ?? []).map((z) => (
                    <option key={z.id} value={z.id}>{z.name}</option>
                  ))}
                </Select>
              </div>
              <label className="flex min-h-[38px] items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 text-xs font-bold text-[#0F172A]">
                <input
                  type="checkbox"
                  checked={safetyCriticalOnly}
                  onChange={(e) => setSafetyCriticalOnly(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300"
                />
                Safety critical only
              </label>
              {reportsQuery.hasNextPage && (
                <Button
                  size="sm"
                  variant="outline"
                  className="w-full"
                  loading={reportsQuery.isFetchingNextPage}
                  onClick={() => void reportsQuery.fetchNextPage()}
                >
                  Load more pins
                </Button>
              )}
            </div>

            {selected && (
              <div className="space-y-2.5 rounded-xl border border-sky-200 bg-sky-50 p-3.5">
                <div className="flex items-start justify-between gap-2">
                  <span className="tabular-nums text-xs font-bold text-[#0369A1]">
                    {selected.reportNumber}
                  </span>
                  <button
                    type="button"
                    aria-label="Close preview"
                    onClick={() => setSelectedId(null)}
                    className="rounded p-0.5 text-slate-500 hover:bg-sky-100"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
                <p className="text-sm font-bold text-[#0F172A]">{selected.title}</p>
                <p className="flex items-start gap-1 text-xs text-slate-600">
                  <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  {selected.locationText}
                </p>
                <div className="flex flex-wrap gap-1.5">
                  <StatusBadge status={selected.status} />
                  <PriorityBadge priority={selected.priority} />
                  <SlaBadge dueAt={selected.dueAt} status={selected.status} />
                </div>
                <p className="text-[11px] font-medium text-slate-500">
                  {formatCategory(selected.category)}
                </p>
                <Link
                  to={`/reports/${selected.id}`}
                  className="inline-flex min-h-[38px] w-full items-center justify-center gap-1.5 rounded-lg bg-[#0369A1] px-3 text-xs font-bold text-white hover:bg-[#075985]"
                >
                  Open report
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </Link>
              </div>
            )}
          </Card>
        )}

        <div className={filtersOpen ? 'lg:col-span-9' : 'lg:col-span-12'}>
          <LeafletMap
            mode="markers"
            clusterMarkers
            markers={markers}
            selectedMarkerId={selectedId}
            onSelectMarker={(m) => setSelectedId(m.id)}
            heightClass="h-[calc(100vh-220px)] min-h-[460px]"
            ariaLabel="Map of open civic issue reports"
          />
        </div>
      </div>
    </div>
  );
}
