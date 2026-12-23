import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  Bell,
  Building2,
  CheckCheck,
  ClipboardList,
  Compass,
  FilePlus2,
  Inbox,
  LayoutDashboard,
  LogOut,
  Map as MapIcon,
  MapPin,
  Menu,
  ServerCrash,
  Settings,
  ShieldCheck,
  Users,
  Wrench,
  X,
} from 'lucide-react';
import type { OrgRole } from '@civicops/contracts';
import { useAuth } from '../lib/auth';
import { useEventStream, type StreamStatus } from '../lib/sse';
import { useMemberships, useNotificationsPreview } from '../lib/queries';
import { cn, formatRelativeTime, formatRole, roleHomePath } from '../lib/format';
import { api } from '../lib/api';
import { useQueryClient } from '@tanstack/react-query';

interface NavItem {
  to: string;
  label: string;
  icon: typeof LayoutDashboard;
  roles?: readonly OrgRole[];
  platformOnly?: boolean;
  group: string;
}

const NAV_ITEMS: NavItem[] = [
  { to: '/my-reports', label: 'My Reports', icon: ClipboardList, roles: ['citizen'], group: 'Reports' },
  { to: '/reports/new', label: 'Report Issue', icon: FilePlus2, roles: ['citizen', 'officer', 'org_admin'], group: 'Reports' },

  { to: '/triage', label: 'Triage Queue', icon: Inbox, roles: ['officer', 'supervisor', 'org_admin'], group: 'Operations' },
  { to: '/map', label: 'Issue Map', icon: MapIcon, roles: ['officer', 'supervisor', 'org_admin'], group: 'Operations' },
  { to: '/verify', label: 'Verify Fixes', icon: ShieldCheck, roles: ['supervisor', 'org_admin'], group: 'Operations' },
  { to: '/dashboard', label: 'Analytics', icon: LayoutDashboard, roles: ['officer', 'supervisor', 'org_admin'], group: 'Operations' },

  { to: '/tasks', label: 'My Tasks', icon: Wrench, roles: ['worker'], group: 'Field Work' },

  { to: '/admin/departments', label: 'Departments', icon: Building2, roles: ['org_admin', 'supervisor'], group: 'Administration' },
  { to: '/admin/zones', label: 'Zones', icon: MapPin, roles: ['org_admin'], group: 'Administration' },
  { to: '/admin/users', label: 'Users & Crews', icon: Users, roles: ['org_admin'], group: 'Administration' },
  { to: '/admin/settings', label: 'Policies', icon: Settings, roles: ['org_admin'], group: 'Administration' },
  { to: '/admin/dlq', label: 'Failed Jobs', icon: ServerCrash, roles: ['org_admin'], group: 'Administration' },
  { to: '/platform/orgs', label: 'Organisations', icon: Compass, platformOnly: true, group: 'Platform' },
];

function SseStatusPill({ status }: { status: StreamStatus }) {
  if (status === 'connected') {
    return (
      <span
        className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-bold text-emerald-900"
        title="Connected to live updates stream"
      >
        <span className="h-2 w-2 rounded-full bg-emerald-600" aria-hidden="true" />
        <span className="hidden sm:inline">Live</span>
      </span>
    );
  }
  if (status === 'reconnecting') {
    return (
      <span
        className="inline-flex items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-bold text-amber-900"
        title="Reconnecting to live stream — polling every 15s"
      >
        <span className="h-2 w-2 animate-pulse rounded-full bg-amber-500" aria-hidden="true" />
        <span className="hidden sm:inline">Reconnecting</span>
      </span>
    );
  }
  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-100 px-2.5 py-1 text-xs font-bold text-slate-700"
      title="Live updates paused — polling every 15s"
    >
      <span className="h-2 w-2 rounded-full bg-slate-500" aria-hidden="true" />
      <span className="hidden sm:inline">Polling 15s</span>
    </span>
  );
}

export function BrandMark({ inverse = false }: { inverse?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2.5">
      <span
        className={cn(
          'flex h-8 w-8 items-center justify-center rounded-lg border',
          inverse
            ? 'border-sky-400/40 bg-[#0369A1] text-white'
            : 'border-slate-800 bg-[#0F172A] text-white',
        )}
        aria-hidden="true"
      >
        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2.4">
          <path d="M4 17V9l8-5 8 5v8" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M9 17v-5h6v5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </span>
      <span className={cn('text-lg font-bold tracking-tight', inverse ? 'text-white' : 'text-[#0F172A]')}>
        CivicOps
      </span>
    </span>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const { session, role, isPlatformAdmin, logout, switchOrganisation } = useAuth();
  const streamStatus = useEventStream();
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [switchingOrg, setSwitchingOrg] = useState(false);
  const notifRef = useRef<HTMLDivElement | null>(null);

  const hasOrg = Boolean(session?.organisation?.id);
  const notifQuery = useNotificationsPreview(hasOrg);
  const membershipsQuery = useMemberships(Boolean(session));
  const memberships = membershipsQuery.data ?? [];
  const notifications = notifQuery.data?.data ?? [];
  const unreadCount =
    notifQuery.data?.unreadCount ?? notifications.filter((n) => !n.readAt).length;

  useEffect(() => {
    setDrawerOpen(false);
    setNotifOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!notifOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) {
        setNotifOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setNotifOpen(false);
    };
    document.addEventListener('mousedown', onOutside);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('keydown', onKey);
    };
  }, [notifOpen]);

  const visibleItems = NAV_ITEMS.filter((item) => {
    if (item.platformOnly) return isPlatformAdmin;
    if (item.to === '/admin/dlq' && isPlatformAdmin) return true;
    if (item.roles && role && item.roles.includes(role)) return true;
    return false;
  });

  const groups = Array.from(new Set(visibleItems.map((i) => i.group)));

  const handleLogout = async () => {
    await logout();
    navigate('/login');
  };

  const handleMarkAllRead = async () => {
    try {
      await api.post('/notifications/read-all');
      await queryClient.invalidateQueries({ queryKey: ['notifications'] });
    } catch {
      // Quiet fail in popover
    }
  };

  const renderNavLinks = () => (
    <nav aria-label="Main navigation" className="flex-1 space-y-6 overflow-y-auto px-3 py-4">
      {groups.map((group) => (
        <div key={group} className="space-y-1">
          <p className="px-3 text-[11px] font-bold uppercase tracking-wider text-slate-400">
            {group}
          </p>
          {visibleItems
            .filter((i) => i.group === group)
            .map((item) => {
              const Icon = item.icon;
              return (
                <NavLink
                  key={item.to}
                  to={item.to}
                  className={({ isActive }) =>
                    cn(
                      'flex min-h-[42px] items-center gap-3 rounded-lg px-3 text-sm font-bold transition-colors',
                      isActive
                        ? 'bg-[#0369A1] text-white shadow-xs'
                        : 'text-slate-200 hover:bg-slate-800 hover:text-white',
                    )
                  }
                >
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span className="truncate">{item.label}</span>
                </NavLink>
              );
            })}
        </div>
      ))}

      {hasOrg && (
        <div className="space-y-1 border-t border-slate-800 pt-4">
          <p className="px-3 text-[11px] font-bold uppercase tracking-wider text-slate-400">
            Account
          </p>
          <NavLink
            to="/notifications"
            className={({ isActive }) =>
              cn(
                'flex min-h-[42px] items-center justify-between gap-3 rounded-lg px-3 text-sm font-bold transition-colors',
                isActive
                  ? 'bg-[#0369A1] text-white'
                  : 'text-slate-200 hover:bg-slate-800 hover:text-white',
              )
            }
          >
            <span className="flex items-center gap-3">
              <Bell className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Notifications</span>
            </span>
            {unreadCount > 0 && (
              <span className="tabular-nums rounded-full bg-rose-600 px-2 py-0.5 text-[11px] font-bold text-white">
                {unreadCount}
              </span>
            )}
          </NavLink>
          <NavLink
            to="/settings/notifications"
            className={({ isActive }) =>
              cn(
                'flex min-h-[42px] items-center gap-3 rounded-lg px-3 text-sm font-bold transition-colors',
                isActive
                  ? 'bg-[#0369A1] text-white'
                  : 'text-slate-200 hover:bg-slate-800 hover:text-white',
              )
            }
          >
            <Settings className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Preferences</span>
          </NavLink>
        </div>
      )}
    </nav>
  );

  const userFooter = (
    <div className="border-t border-slate-800 p-3">
      <div className="rounded-lg bg-slate-800/80 px-3 py-2.5">
        <p className="truncate text-sm font-bold text-white">{session?.user.fullName}</p>
        <p className="truncate text-xs text-slate-300">
          {formatRole(role, session?.user.platformRole)}
          {session?.organisation ? ` · ${session.organisation.name}` : ''}
        </p>
        <button
          type="button"
          onClick={handleLogout}
          className="mt-2.5 flex min-h-[36px] w-full items-center justify-center gap-2 rounded-md border border-slate-600 bg-slate-900 px-3 text-xs font-bold text-slate-100 transition hover:bg-slate-700"
        >
          <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
          Sign out
        </button>
      </div>
    </div>
  );

  const homeHref = roleHomePath(role, session?.user.platformRole);

  return (
    <div className="min-h-screen bg-[#F8FAFC]">
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>

      {/* Desktop sidebar */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 flex-col bg-[#0F172A] text-white lg:flex">
        <div className="flex h-16 items-center border-b border-slate-800 px-5">
          <Link to={homeHref} className="focus-visible:outline-sky-400">
            <BrandMark inverse />
          </Link>
        </div>
        {renderNavLinks()}
        {userFooter}
      </aside>

      {/* Mobile slide-over drawer */}
      {drawerOpen && (
        <div
          className="fixed inset-0 z-50 flex lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Navigation menu"
        >
          <div
            className="fixed inset-0 bg-[#0F172A]/60"
            onClick={() => setDrawerOpen(false)}
          />
          <aside className="relative flex w-72 max-w-[82vw] flex-col bg-[#0F172A] text-white shadow-2xl">
            <div className="flex h-16 items-center justify-between border-b border-slate-800 px-4">
              <BrandMark inverse />
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                aria-label="Close navigation menu"
                className="flex h-10 w-10 items-center justify-center rounded-lg text-slate-300 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>
            {renderNavLinks()}
            {userFooter}
          </aside>
        </div>
      )}

      {/* Main area */}
      <div className="flex min-h-screen flex-col lg:pl-64">
        <header className="sticky top-0 z-20 flex h-16 items-center justify-between gap-3 border-b border-[#E2E8F0] bg-white/95 px-4 backdrop-blur-xs sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              aria-label="Open navigation menu"
              aria-expanded={drawerOpen}
              className="flex h-11 w-11 items-center justify-center rounded-lg border border-slate-200 text-[#0F172A] hover:bg-slate-100 lg:hidden"
            >
              <Menu className="h-5 w-5" aria-hidden="true" />
            </button>

            <div className="min-w-0">
              <p className="truncate text-sm font-bold text-[#0F172A]">
                {session?.organisation?.name ?? 'CivicOps Platform'}
              </p>
              <p className="hidden truncate text-xs text-slate-500 sm:block">
                {formatRole(role, session?.user.platformRole)} workspace
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-3">
            {memberships.length > 1 && (
              <label className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-600">
                <span className="sr-only">Switch organisation</span>
                <select
                  aria-label="Switch organisation"
                  disabled={switchingOrg}
                  value={session?.organisation?.id ?? ''}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    if (!nextId || nextId === session?.organisation?.id) return;
                    setSwitchingOrg(true);
                    void switchOrganisation(nextId)
                      .then((nextSession) => {
                        navigate(
                          roleHomePath(nextSession.membership?.role, nextSession.user.platformRole),
                        );
                      })
                      .finally(() => setSwitchingOrg(false));
                  }}
                  className="h-9 max-w-[180px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-bold text-[#0F172A]"
                >
                  {memberships.map((m) => (
                    <option key={m.organisationId} value={m.organisationId}>
                      {m.organisationName} ({formatRole(m.role)})
                    </option>
                  ))}
                </select>
              </label>
            )}

            {hasOrg ? (
              <>
                <SseStatusPill status={streamStatus} />

                {/* Notification popover */}
                <div ref={notifRef} className="relative">
                  <button
                    type="button"
                    onClick={() => setNotifOpen((v) => !v)}
                    aria-label={`Notifications${unreadCount > 0 ? `, ${unreadCount} unread` : ''}`}
                    aria-expanded={notifOpen}
                    className="relative flex h-11 w-11 items-center justify-center rounded-lg border border-slate-200 bg-white text-[#0F172A] transition hover:bg-slate-50"
                  >
                    <Bell className="h-4.5 w-4.5" aria-hidden="true" />
                    {unreadCount > 0 && (
                      <span className="tabular-nums absolute -top-1 -right-1 flex h-5 min-w-[20px] items-center justify-center rounded-full bg-[#DC2626] px-1 text-[10px] font-bold text-white">
                        {unreadCount > 99 ? '99+' : unreadCount}
                      </span>
                    )}
                  </button>

                  {notifOpen && (
                    <div className="absolute right-0 mt-2 w-80 max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl">
                      <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
                        <p className="text-sm font-bold text-[#0F172A]">Notifications</p>
                        {unreadCount > 0 && (
                          <button
                            type="button"
                            onClick={handleMarkAllRead}
                            className="inline-flex items-center gap-1 text-xs font-bold text-[#0369A1] hover:underline"
                          >
                            <CheckCheck className="h-3.5 w-3.5" aria-hidden="true" />
                            Mark all read
                          </button>
                        )}
                      </div>
                      <div className="max-h-80 overflow-y-auto divide-y divide-slate-100">
                        {notifications.length === 0 ? (
                          <p className="px-4 py-8 text-center text-xs text-slate-500">
                            You are all caught up.
                          </p>
                        ) : (
                          notifications.map((n) => (
                            <Link
                              key={n.id}
                              to={n.reportId ? `/reports/${n.reportId}` : '/notifications'}
                              className={cn(
                                'block px-4 py-3 transition hover:bg-slate-50',
                                !n.readAt && 'bg-sky-50/50',
                              )}
                            >
                              <p className="text-xs font-bold text-[#0F172A]">{n.title}</p>
                              <p className="mt-0.5 line-clamp-2 text-xs text-slate-600">{n.body}</p>
                              <p className="mt-1 text-[11px] text-slate-400">
                                {formatRelativeTime(n.createdAt)}
                              </p>
                            </Link>
                          ))
                        )}
                      </div>
                      <Link
                        to="/notifications"
                        className="block border-t border-slate-200 bg-slate-50 px-4 py-2.5 text-center text-xs font-bold text-[#0369A1] hover:bg-slate-100"
                      >
                        View all notifications
                      </Link>
                    </div>
                  )}
                </div>
              </>
            ) : (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-100 px-2.5 py-1 text-xs font-bold text-slate-700">
                Platform Console
              </span>
            )}
          </div>
        </header>

        <main
          id="main-content"
          className={cn(
            'mx-auto w-full max-w-[1400px] flex-1 px-4 py-6 sm:px-6 lg:px-8',
            role === 'worker' && 'pb-24 lg:pb-8',
          )}
        >
          {children}
        </main>
      </div>

      {/* Mobile bottom tab bar for field workers */}
      {role === 'worker' && (
        <nav
          aria-label="Field worker quick navigation"
          className="fixed inset-x-0 bottom-0 z-30 flex h-16 items-center justify-around border-t border-slate-200 bg-white px-2 lg:hidden"
        >
          <NavLink
            to="/tasks"
            className={({ isActive }) =>
              cn(
                'flex min-h-[48px] flex-1 flex-col items-center justify-center rounded-lg text-[11px] font-bold',
                isActive ? 'text-[#0369A1]' : 'text-slate-600',
              )
            }
          >
            <Wrench className="h-5 w-5" aria-hidden="true" />
            <span>Tasks</span>
          </NavLink>
          <NavLink
            to="/notifications"
            className={({ isActive }) =>
              cn(
                'relative flex min-h-[48px] flex-1 flex-col items-center justify-center rounded-lg text-[11px] font-bold',
                isActive ? 'text-[#0369A1]' : 'text-slate-600',
              )
            }
          >
            <Bell className="h-5 w-5" aria-hidden="true" />
            <span>Alerts</span>
            {unreadCount > 0 && (
              <span className="tabular-nums absolute top-1.5 right-1/3 h-2 w-2 rounded-full bg-[#DC2626]" />
            )}
          </NavLink>
          <NavLink
            to="/settings/notifications"
            className={({ isActive }) =>
              cn(
                'flex min-h-[48px] flex-1 flex-col items-center justify-center rounded-lg text-[11px] font-bold',
                isActive ? 'text-[#0369A1]' : 'text-slate-600',
              )
            }
          >
            <Settings className="h-5 w-5" aria-hidden="true" />
            <span>Settings</span>
          </NavLink>
        </nav>
      )}
    </div>
  );
}
