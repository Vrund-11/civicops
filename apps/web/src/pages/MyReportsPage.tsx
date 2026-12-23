import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useInfiniteQuery } from '@tanstack/react-query';
import { FilePlus2, Inbox, MapPin, Search } from 'lucide-react';
import type { ReportStatus } from '@civicops/contracts';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useCurrentOrg } from '../lib/queries';
import type { PaginatedResponse, ReportSummary } from '../lib/types';
import { cn, formatCategory, formatRelativeTime } from '../lib/format';
import { CategoryIcon, PriorityBadge, SlaBadge, StatusBadge } from '../components/badges';
import { Button, Card, EmptyState, ErrorBanner, Input, PageHeader, Skeleton } from '../components/ui';

const STATUS_FILTERS: Array<{ value: '' | ReportStatus; label: string }> = [
  { value: '', label: 'All' },
  { value: 'submitted', label: 'Submitted' },
  { value: 'triaged', label: 'Triaged' },
  { value: 'assigned', label: 'Assigned' },
  { value: 'accepted', label: 'Accepted' },
  { value: 'in_progress', label: 'In Progress' },
  { value: 'blocked', label: 'Blocked' },
  { value: 'reassignment_requested', label: 'Reassign Req.' },
  { value: 'resolved_pending_verification', label: 'Pending Verify' },
  { value: 'verified', label: 'Verified' },
  { value: 'reopened', label: 'Reopened' },
  { value: 'rejected', label: 'Rejected' },
  { value: 'cancelled', label: 'Cancelled' },
];

export function MyReportsPage() {
  const { session } = useAuth();
  const orgQuery = useCurrentOrg(Boolean(session?.organisation?.id));
  const publicFeedEnabled = Boolean(
    (orgQuery.data?.settings ?? orgQuery.data?.settingsJson)?.public_report_feed_enabled,
  );

  const [feedMode, setFeedMode] = useState<'mine' | 'public'>('mine');
  const [status, setStatus] = useState<'' | ReportStatus>('');
  const [search, setSearch] = useState('');

  const effectiveMine = !publicFeedEnabled || feedMode === 'mine';

  const reportsQuery = useInfiniteQuery({
    queryKey: ['reports', 'mine', effectiveMine ? 'mine' : 'public', status, search],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.get<PaginatedResponse<ReportSummary>>('/reports', {
        mine: effectiveMine ? true : undefined,
        status: status || undefined,
        q: search.trim() || undefined,
        limit: 20,
        cursor: pageParam,
      }),
    getNextPageParam: (lastPage) => (lastPage.page.hasMore ? (lastPage.page.nextCursor ?? undefined) : undefined),
  });

  const rows = reportsQuery.data?.pages.flatMap((p) => p.data) ?? [];

  return (
    <div className="space-y-6">
      <PageHeader
        title={feedMode === 'public' && publicFeedEnabled ? 'Community reports' : 'My reports'}
        description={
          feedMode === 'public' && publicFeedEnabled
            ? 'Anonymized civic issues across your organisation (locations rounded for privacy).'
            : 'Track status updates, SLA targets, and resolution verification for issues you reported.'
        }
        actions={
          <Link
            to="/reports/new"
            className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#0369A1] px-4 text-sm font-bold text-white shadow-xs transition hover:bg-[#075985]"
          >
            <FilePlus2 className="h-4 w-4" aria-hidden="true" />
            Report an issue
          </Link>
        }
      />

      {publicFeedEnabled && (
        <div className="inline-flex rounded-xl border border-slate-200 bg-white p-1" role="group" aria-label="Report feed scope">
          <button
            type="button"
            aria-pressed={feedMode === 'mine'}
            onClick={() => setFeedMode('mine')}
            className={cn(
              'min-h-[36px] rounded-lg px-4 text-xs font-bold transition',
              feedMode === 'mine' ? 'bg-[#0369A1] text-white' : 'text-slate-600 hover:text-[#0F172A]',
            )}
          >
            My reports
          </button>
          <button
            type="button"
            aria-pressed={feedMode === 'public'}
            onClick={() => setFeedMode('public')}
            className={cn(
              'min-h-[36px] rounded-lg px-4 text-xs font-bold transition',
              feedMode === 'public' ? 'bg-[#0369A1] text-white' : 'text-slate-600 hover:text-[#0F172A]',
            )}
          >
            Public community feed
          </button>
        </div>
      )}

      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter reports by status">
          {STATUS_FILTERS.map((f) => {
            const active = status === f.value;
            return (
              <button
                key={f.label}
                type="button"
                aria-pressed={active}
                onClick={() => setStatus(f.value)}
                className={cn(
                  'min-h-[36px] rounded-full border px-3.5 text-xs font-bold transition',
                  active
                    ? 'border-[#0F172A] bg-[#0F172A] text-white'
                    : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50',
                )}
              >
                {f.label}
              </button>
            );
          })}
        </div>

        <div className="relative w-full lg:max-w-xs">
          <Search
            className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400"
            aria-hidden="true"
          />
          <Input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search number or title…"
            aria-label="Search my reports"
            className="pl-9"
          />
        </div>
      </div>

      {reportsQuery.isError && (
        <ErrorBanner error={reportsQuery.error} onRetry={() => void reportsQuery.refetch()} />
      )}

      {reportsQuery.isLoading ? (
        <div className="space-y-3">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-24 w-full" />
          ))}
        </div>
      ) : rows.length === 0 ? (
        <EmptyState
          icon={<Inbox className="h-6 w-6" aria-hidden="true" />}
          title="No reports found"
          description={
            status || search
              ? 'Try clearing your status or search filters.'
              : 'You have not submitted any civic issues yet.'
          }
          action={
            status || search ? (
              <Button variant="outline" onClick={() => { setStatus(''); setSearch(''); }}>
                Clear filters
              </Button>
            ) : (
              <Link
                to="/reports/new"
                className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#0369A1] px-4 text-sm font-bold text-white"
              >
                <FilePlus2 className="h-4 w-4" />
                Submit your first report
              </Link>
            )
          }
        />
      ) : (
        <div className="space-y-3">
          {rows.map((r) => (
            <Link key={r.id} to={`/reports/${r.id}`} className="block">
              <Card interactive className="p-4 sm:p-5">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="tabular-nums font-bold text-[#0369A1]">
                        {r.reportNumber}
                      </span>
                      <span className="inline-flex items-center gap-1 text-slate-600">
                        <CategoryIcon category={r.category} className="h-3.5 w-3.5" />
                        {formatCategory(r.category)}
                      </span>
                      <span className="text-slate-400">·</span>
                      <span className="text-slate-500">{formatRelativeTime(r.createdAt)}</span>
                    </div>
                    <h2 className="text-base font-bold text-[#0F172A]">{r.title}</h2>
                    <p className="flex items-center gap-1.5 text-xs text-slate-600">
                      <MapPin className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
                      <span className="truncate">
                        {r.locationText ||
                          (r.latitude !== null && r.longitude !== null
                            ? `Approx. ${r.latitude.toFixed(3)}, ${r.longitude.toFixed(3)}`
                            : 'Zone area only')}
                      </span>
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                    <StatusBadge status={r.status} />
                    <PriorityBadge priority={r.priority} />
                    {r.dueAt && <SlaBadge dueAt={r.dueAt} status={r.status} />}
                  </div>
                </div>
              </Card>
            </Link>
          ))}

          {reportsQuery.hasNextPage && (
            <div className="pt-2 text-center">
              <Button
                variant="outline"
                loading={reportsQuery.isFetchingNextPage}
                onClick={() => void reportsQuery.fetchNextPage()}
              >
                Load more reports
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
