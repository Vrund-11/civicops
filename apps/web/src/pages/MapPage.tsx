import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Filter, MapPin, X } from 'lucide-react';
import {
  PRIORITY_VALUES,
  REPORT_STATUS_VALUES,
  type ReportPriority,
  type ReportStatus,
} from '@civicops/contracts';
import { api } from '../lib/api';
import { useDepartments, useZones } from '../lib/queries';
import type { PaginatedResponse, ReportSummary } from '../lib/types';
import { formatCategory, formatPriority, formatStatus } from '../lib/format';
import { LeafletMap, type MapMarkerItem } from '../components/LeafletMap';
import { PriorityBadge, SlaBadge, StatusBadge } from '../components/badges';
import { Card, ErrorBanner, PageHeader, Select } from '../components/ui';

export function MapPage() {
  const departmentsQuery = useDepartments();
  const zonesQuery = useZones();

  const [status, setStatus] = useState<'' | ReportStatus>('');
  const [priority, setPriority] = useState<'' | ReportPriority>('');
  const [departmentId, setDepartmentId] = useState('');
  const [zoneId, setZoneId] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(true);

  const reportsQuery = useQuery({
    queryKey: ['reports', 'map', status, priority, departmentId, zoneId],
    queryFn: () =>
      api.get<PaginatedResponse<ReportSummary>>('/reports', {
        status: status || undefined,
        priority: priority || undefined,
        departmentId: departmentId || undefined,
        zoneId: zoneId || undefined,
        limit: 100,
      }),
  });

  const reports = useMemo(
    () =>
      (reportsQuery.data?.data ?? []).filter(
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
