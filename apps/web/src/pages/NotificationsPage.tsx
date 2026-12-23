import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, Check, CheckCheck } from 'lucide-react';
import { api } from '../lib/api';
import type { NotificationItem, NotificationPreferences, PaginatedResponse } from '../lib/types';
import { cn, formatRelativeTime } from '../lib/format';
import { Button, Card, EmptyState, ErrorBanner, PageHeader, Skeleton, useToast } from '../components/ui';

export function NotificationsPage() {
  const queryClient = useQueryClient();
  const { push } = useToast();
  const [unreadOnly, setUnreadOnly] = useState(false);

  const query = useInfiniteQuery({
    queryKey: ['notifications', 'list'],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.get<PaginatedResponse<NotificationItem> & { unreadCount?: number }>('/notifications', {
        limit: 30,
        cursor: pageParam,
      }),
    getNextPageParam: (last) => (last.page.hasMore ? (last.page.nextCursor ?? undefined) : undefined),
  });

  const allItems = query.data?.pages.flatMap((p) => p.data) ?? [];
  const items = allItems.filter((n) => (unreadOnly ? !n.readAt : true));
  const unreadCount =
    query.data?.pages[0]?.unreadCount ?? allItems.filter((n) => !n.readAt).length;

  const markRead = async (id: string) => {
    try {
      await api.post(`/notifications/${id}/read`);
      await queryClient.invalidateQueries({ queryKey: ['notifications'] });
    } catch {
      push({ tone: 'error', title: 'Could not mark notification read' });
    }
  };

  const markAllRead = async () => {
    try {
      await api.post('/notifications/read-all');
      push({ tone: 'success', title: 'All notifications marked read' });
      await queryClient.invalidateQueries({ queryKey: ['notifications'] });
    } catch {
      push({ tone: 'error', title: 'Could not mark all read' });
    }
  };

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader
        title="Notifications"
        description={`${unreadCount} unread alert(s).`}
        actions={
          <div className="flex flex-wrap gap-2">
            <Link
              to="/settings/notifications"
              className="inline-flex min-h-[40px] items-center rounded-lg border border-slate-300 bg-white px-3.5 text-sm font-bold text-[#0F172A] hover:bg-slate-50"
            >
              Preferences
            </Link>
            {unreadCount > 0 && (
              <Button variant="outline" size="sm" onClick={() => void markAllRead()}>
                <CheckCheck className="h-4 w-4" aria-hidden="true" />
                Mark all read
              </Button>
            )}
          </div>
        }
      />

      <div className="flex gap-2">
        <button
          type="button"
          aria-pressed={!unreadOnly}
          onClick={() => setUnreadOnly(false)}
          className={cn(
            'min-h-[36px] rounded-full border px-4 text-xs font-bold',
            !unreadOnly
              ? 'border-[#0F172A] bg-[#0F172A] text-white'
              : 'border-slate-300 bg-white text-slate-700',
          )}
        >
          All
        </button>
        <button
          type="button"
          aria-pressed={unreadOnly}
          onClick={() => setUnreadOnly(true)}
          className={cn(
            'min-h-[36px] rounded-full border px-4 text-xs font-bold',
            unreadOnly
              ? 'border-[#0F172A] bg-[#0F172A] text-white'
              : 'border-slate-300 bg-white text-slate-700',
          )}
        >
          Unread ({unreadCount})
        </button>
      </div>

      {query.isError && <ErrorBanner error={query.error} onRetry={() => void query.refetch()} />}

      {query.isLoading ? (
        <div className="space-y-2.5">
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-20 w-full" />
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          icon={<Bell className="h-6 w-6" aria-hidden="true" />}
          title="No notifications"
          description={unreadOnly ? 'No unread alerts remain.' : 'Updates on reports and tasks will appear here.'}
        />
      ) : (
        <Card className="divide-y divide-slate-200 overflow-hidden">
          {items.map((n) => (
            <div
              key={n.id}
              className={cn(
                'flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between',
                !n.readAt && 'bg-sky-50/60',
              )}
            >
              <div className="min-w-0 space-y-1">
                <p className="text-sm font-bold text-[#0F172A]">{n.title}</p>
                <p className="text-sm text-slate-600">{n.body}</p>
                <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500">
                  <span>{formatRelativeTime(n.createdAt)}</span>
                  {n.reportId && (
                    <Link to={`/reports/${n.reportId}`} className="font-bold text-[#0369A1] hover:underline">
                      Open report
                    </Link>
                  )}
                </div>
              </div>
              {!n.readAt && (
                <Button size="sm" variant="outline" onClick={() => void markRead(n.id)} className="shrink-0">
                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  Mark read
                </Button>
              )}
            </div>
          ))}
        </Card>
      )}

      {query.hasNextPage && (
        <div className="text-center">
          <Button
            variant="outline"
            loading={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
          >
            Load more notifications
          </Button>
        </div>
      )}
    </div>
  );
}

const EVENT_TYPE_LABELS: Record<string, string> = {
  'report.created': 'New report created',
  'report.triaged': 'Report triaged & SLA assigned',
  'assignment.created': 'Task assigned',
  'report.in_progress': 'Work started on report',
  'report.resolved_pending_verification': 'Fix submitted for verification',
  'report.verified': 'Report verified & closed',
  'report.reopened': 'Report reopened',
  'sla.escalated': 'SLA warning or breach escalation',
};

export function NotificationSettingsPage() {
  const { push } = useToast();
  const query = useQuery({
    queryKey: ['notifications', 'preferences'],
    queryFn: () => api.get<NotificationPreferences>('/notifications/preferences'),
  });

  const [inApp, setInApp] = useState(true);
  const [email, setEmail] = useState(true);
  const [events, setEvents] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!query.data) return;
    setInApp(query.data.inAppEnabled);
    setEmail(query.data.emailEnabled);
    setEvents(query.data.eventTypes ?? {});
  }, [query.data]);

  const handleSave = async () => {
    setSaving(true);
    try {
      await api.patch('/notifications/preferences', {
        inAppEnabled: inApp,
        emailEnabled: email,
        eventTypes: events,
      });
      push({ tone: 'success', title: 'Preferences saved' });
    } catch (err) {
      push({
        tone: 'error',
        title: 'Save failed',
        description: err instanceof Error ? err.message : 'Unable to save preferences.',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <PageHeader
        title="Notification preferences"
        description="Choose how CivicOps alerts you about reports, dispatches, and SLA escalations."
      />

      {query.isError && <ErrorBanner error={query.error} onRetry={() => void query.refetch()} />}

      {query.isLoading ? (
        <Skeleton className="h-64 w-full" />
      ) : (
        <Card className="space-y-6 p-6">
          <div className="space-y-3">
            <h2 className="text-sm font-bold uppercase tracking-wide text-slate-600">Channels</h2>
            <label className="flex min-h-[44px] items-center justify-between gap-4 rounded-lg border border-slate-200 px-4 py-3">
              <div>
                <p className="text-sm font-bold text-[#0F172A]">In-app notifications</p>
                <p className="text-xs text-slate-500">Show alerts in the header bell and inbox</p>
              </div>
              <input
                type="checkbox"
                checked={inApp}
                onChange={(e) => setInApp(e.target.checked)}
                className="h-5 w-5 rounded border-slate-300 text-[#0369A1]"
              />
            </label>
            <label className="flex min-h-[44px] items-center justify-between gap-4 rounded-lg border border-slate-200 px-4 py-3">
              <div>
                <p className="text-sm font-bold text-[#0F172A]">Email notifications</p>
                <p className="text-xs text-slate-500">Send digest/event alerts via organisation email</p>
              </div>
              <input
                type="checkbox"
                checked={email}
                onChange={(e) => setEmail(e.target.checked)}
                className="h-5 w-5 rounded border-slate-300 text-[#0369A1]"
              />
            </label>
          </div>

          <div className="space-y-2 border-t border-slate-200 pt-5">
            <h2 className="text-sm font-bold uppercase tracking-wide text-slate-600">Event types</h2>
            <div className="divide-y divide-slate-100">
              {Object.entries(EVENT_TYPE_LABELS).map(([key, label]) => (
                <label key={key} className="flex min-h-[44px] items-center justify-between gap-3 py-2.5">
                  <span className="text-sm font-medium text-[#0F172A]">{label}</span>
                  <input
                    type="checkbox"
                    checked={events[key] ?? true}
                    onChange={(e) => setEvents((prev) => ({ ...prev, [key]: e.target.checked }))}
                    className="h-4 w-4 rounded border-slate-300 text-[#0369A1]"
                  />
                </label>
              ))}
            </div>
          </div>

          <div className="flex justify-end">
            <Button loading={saving} onClick={() => void handleSave()}>
              Save preferences
            </Button>
          </div>
        </Card>
      )}
    </div>
  );
}
