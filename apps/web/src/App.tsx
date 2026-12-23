import { lazy, Suspense } from 'react';
import { BrowserRouter, Link, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider, RequireAuth, RequireRole } from './lib/auth';
import { SseProvider } from './lib/sse';
import { ToastProvider } from './components/ui';
import { AppShell } from './components/AppShell';
import { LandingPage } from './pages/LandingPage';
import { InviteAcceptPage, LoginPage, RegisterPage } from './pages/AuthPages';
import { MyReportsPage } from './pages/MyReportsPage';
import { NotificationSettingsPage, NotificationsPage } from './pages/NotificationsPage';

const ReportNewPage = lazy(() =>
  import('./pages/ReportNewPage').then((m) => ({ default: m.ReportNewPage })),
);
const ReportDetailPage = lazy(() =>
  import('./pages/ReportDetailPage').then((m) => ({ default: m.ReportDetailPage })),
);
const TriagePage = lazy(() =>
  import('./pages/TriagePage').then((m) => ({ default: m.TriagePage })),
);
const TasksPage = lazy(() =>
  import('./pages/TasksPage').then((m) => ({ default: m.TasksPage })),
);
const TaskDetailPage = lazy(() =>
  import('./pages/TasksPage').then((m) => ({ default: m.TaskDetailPage })),
);
const VerifyPage = lazy(() =>
  import('./pages/VerifyPage').then((m) => ({ default: m.VerifyPage })),
);

const DashboardPage = lazy(() =>
  import('./pages/DashboardPage').then((m) => ({ default: m.DashboardPage })),
);
const MapPage = lazy(() =>
  import('./pages/MapPage').then((m) => ({ default: m.MapPage })),
);
const AdminDepartmentsPage = lazy(() =>
  import('./pages/AdminPages').then((m) => ({ default: m.AdminDepartmentsPage })),
);
const AdminDlqPage = lazy(() =>
  import('./pages/AdminPages').then((m) => ({ default: m.AdminDlqPage })),
);
const AdminSettingsPage = lazy(() =>
  import('./pages/AdminPages').then((m) => ({ default: m.AdminSettingsPage })),
);
const AdminUsersPage = lazy(() =>
  import('./pages/AdminPages').then((m) => ({ default: m.AdminUsersPage })),
);
const AdminZonesPage = lazy(() =>
  import('./pages/AdminPages').then((m) => ({ default: m.AdminZonesPage })),
);
const PlatformOrgsPage = lazy(() =>
  import('./pages/AdminPages').then((m) => ({ default: m.PlatformOrgsPage })),
);

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

function RouteFallback() {
  return (
    <div className="flex min-h-[40vh] items-center justify-center p-6">
      <div className="h-7 w-7 animate-spin rounded-full border-2 border-slate-300 border-t-[#0369A1]" />
    </div>
  );
}

function ShellRoute({ children }: { children: React.ReactNode }) {
  return (
    <RequireAuth>
      <AppShell>
        <Suspense fallback={<RouteFallback />}>{children}</Suspense>
      </AppShell>
    </RequireAuth>
  );
}

function NotFoundPage() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-[#F8FAFC] px-6 text-center">
      <p className="tabular-nums text-sm font-bold text-[#0369A1]">404</p>
      <h1 className="mt-1 text-3xl font-bold text-[#0F172A]">Page not found</h1>
      <p className="mt-2 max-w-md text-sm text-slate-600">
        The requested CivicOps screen does not exist or has moved.
      </p>
      <Link
        to="/"
        className="mt-6 inline-flex min-h-[44px] items-center rounded-lg bg-[#0369A1] px-5 text-sm font-bold text-white hover:bg-[#075985]"
      >
        Return home
      </Link>
    </div>
  );
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <AuthProvider>
          <SseProvider>
            <BrowserRouter>
              <Routes>
                {/* Public */}
                <Route path="/" element={<LandingPage />} />
                <Route path="/login" element={<LoginPage />} />
                <Route path="/register" element={<RegisterPage />} />
                <Route path="/invite/:token" element={<InviteAcceptPage />} />

                {/* Citizen & shared report routes */}
                <Route
                  path="/reports/new"
                  element={
                    <ShellRoute>
                      <RequireRole roles={['citizen', 'officer', 'org_admin']}>
                        <ReportNewPage />
                      </RequireRole>
                    </ShellRoute>
                  }
                />
                <Route
                  path="/my-reports"
                  element={
                    <ShellRoute>
                      <RequireRole roles={['citizen']}>
                        <MyReportsPage />
                      </RequireRole>
                    </ShellRoute>
                  }
                />
                <Route
                  path="/reports/:reportId"
                  element={
                    <ShellRoute>
                      <ReportDetailPage />
                    </ShellRoute>
                  }
                />

                {/* Staff Operations */}
                <Route
                  path="/triage"
                  element={
                    <ShellRoute>
                      <RequireRole roles={['officer', 'supervisor', 'org_admin']}>
                        <TriagePage />
                      </RequireRole>
                    </ShellRoute>
                  }
                />
                <Route
                  path="/map"
                  element={
                    <ShellRoute>
                      <RequireRole roles={['officer', 'supervisor', 'org_admin']}>
                        <MapPage />
                      </RequireRole>
                    </ShellRoute>
                  }
                />
                <Route
                  path="/verify"
                  element={
                    <ShellRoute>
                      <RequireRole roles={['supervisor', 'org_admin']}>
                        <VerifyPage />
                      </RequireRole>
                    </ShellRoute>
                  }
                />
                <Route
                  path="/dashboard"
                  element={
                    <ShellRoute>
                      <RequireRole roles={['officer', 'supervisor', 'org_admin']}>
                        <DashboardPage />
                      </RequireRole>
                    </ShellRoute>
                  }
                />

                {/* Field Worker */}
                <Route
                  path="/tasks"
                  element={
                    <ShellRoute>
                      <RequireRole roles={['worker']}>
                        <TasksPage />
                      </RequireRole>
                    </ShellRoute>
                  }
                />
                <Route
                  path="/tasks/:assignmentId"
                  element={
                    <ShellRoute>
                      <RequireRole roles={['worker']}>
                        <TaskDetailPage />
                      </RequireRole>
                    </ShellRoute>
                  }
                />

                {/* Notifications */}
                <Route
                  path="/notifications"
                  element={
                    <ShellRoute>
                      <NotificationsPage />
                    </ShellRoute>
                  }
                />
                <Route
                  path="/settings/notifications"
                  element={
                    <ShellRoute>
                      <NotificationSettingsPage />
                    </ShellRoute>
                  }
                />

                {/* Admin */}
                <Route
                  path="/admin/departments"
                  element={
                    <ShellRoute>
                      <RequireRole roles={['org_admin', 'supervisor']}>
                        <AdminDepartmentsPage />
                      </RequireRole>
                    </ShellRoute>
                  }
                />
                <Route
                  path="/admin/zones"
                  element={
                    <ShellRoute>
                      <RequireRole roles={['org_admin']}>
                        <AdminZonesPage />
                      </RequireRole>
                    </ShellRoute>
                  }
                />
                <Route
                  path="/admin/users"
                  element={
                    <ShellRoute>
                      <RequireRole roles={['org_admin']}>
                        <AdminUsersPage />
                      </RequireRole>
                    </ShellRoute>
                  }
                />
                <Route
                  path="/admin/settings"
                  element={
                    <ShellRoute>
                      <RequireRole roles={['org_admin']}>
                        <AdminSettingsPage />
                      </RequireRole>
                    </ShellRoute>
                  }
                />
                <Route
                  path="/admin/dlq"
                  element={
                    <ShellRoute>
                      <RequireRole roles={['org_admin']} allowPlatformAdmin>
                        <AdminDlqPage />
                      </RequireRole>
                    </ShellRoute>
                  }
                />
                <Route
                  path="/platform/orgs"
                  element={
                    <ShellRoute>
                      <RequireRole roles={[]} allowPlatformAdmin>
                        <PlatformOrgsPage />
                      </RequireRole>
                    </ShellRoute>
                  }
                />

                <Route path="*" element={<NotFoundPage />} />
              </Routes>
            </BrowserRouter>
          </SseProvider>
        </AuthProvider>
      </ToastProvider>
    </QueryClientProvider>
  );
}
