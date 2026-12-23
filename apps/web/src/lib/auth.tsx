import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import type { OrgRole } from '@civicops/contracts';
import { api, ApiError, setOnUnauthenticated } from './api';
import type { AuthSession } from './types';
import { roleHomePath } from './format';

interface AuthContextValue {
  session: AuthSession | null;
  loading: boolean;
  error: ApiError | null;
  role: OrgRole | null;
  isPlatformAdmin: boolean;
  login: (params: { email: string; password: string; organisationSlug?: string }) => Promise<AuthSession>;
  register: (params: {
    organisationName: string;
    organisationSlug: string;
    fullName: string;
    email: string;
    password: string;
    phone?: string;
  }) => Promise<AuthSession>;
  logout: () => Promise<void>;
  refreshSession: () => Promise<AuthSession | null>;
  switchOrganisation: (organisationId: string) => Promise<AuthSession>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [session, setSession] = useState<AuthSession | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ApiError | null>(null);

  const refreshSession = useCallback(async (): Promise<AuthSession | null> => {
    try {
      const data = await api.get<AuthSession>('/auth/me');
      setSession(data);
      setError(null);
      return data;
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setSession(null);
        setError(null);
      } else {
        setSession(null);
        setError(err instanceof ApiError ? err : null);
      }
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    setOnUnauthenticated(() => {
      setSession(null);
      queryClient.clear();
    });
    void refreshSession();
    return () => setOnUnauthenticated(null);
  }, [refreshSession, queryClient]);

  const login = useCallback(
    async (params: { email: string; password: string; organisationSlug?: string }) => {
      const data = await api.post<AuthSession>('/auth/login', params, { skipAuthRefresh: true });
      setSession(data);
      setError(null);
      queryClient.clear();
      return data;
    },
    [queryClient],
  );

  const register = useCallback(
    async (params: {
      organisationName: string;
      organisationSlug: string;
      fullName: string;
      email: string;
      password: string;
      phone?: string;
    }) => {
      const data = await api.post<AuthSession>('/auth/register', params, { skipAuthRefresh: true });
      setSession(data);
      setError(null);
      queryClient.clear();
      return data;
    },
    [queryClient],
  );

  const logout = useCallback(async () => {
    try {
      await api.post<void>('/auth/logout', undefined, { skipAuthRefresh: true });
    } catch {
      // Clear local session regardless
    } finally {
      setSession(null);
      queryClient.clear();
    }
  }, [queryClient]);

  const switchOrganisation = useCallback(
    async (organisationId: string) => {
      const data = await api.post<AuthSession>('/auth/switch-organisation', { organisationId });
      setSession(data);
      setError(null);
      queryClient.clear();
      return data;
    },
    [queryClient],
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      session,
      loading,
      error,
      role: session?.membership?.role ?? null,
      isPlatformAdmin: session?.user.platformRole === 'platform_admin',
      login,
      register,
      logout,
      refreshSession,
      switchOrganisation,
    }),
    [session, loading, error, login, register, logout, refreshSession, switchOrganisation],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}

export function RequireAuth({ children }: { children: ReactNode }) {
  const { session, loading } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F8FAFC] p-6">
        <div className="flex flex-col items-center gap-3 text-slate-600">
          <div className="h-7 w-7 animate-spin rounded-full border-2 border-slate-300 border-t-[#0369A1]" />
          <p className="text-sm font-medium">Loading workspace…</p>
        </div>
      </div>
    );
  }

  if (!session) {
    return <Navigate to="/login" state={{ from: location.pathname }} replace />;
  }

  return <>{children}</>;
}

export function RequireRole({
  roles,
  allowPlatformAdmin = false,
  children,
}: {
  roles: readonly OrgRole[];
  allowPlatformAdmin?: boolean;
  children: ReactNode;
}) {
  const { session, loading, role, isPlatformAdmin } = useAuth();
  const location = useLocation();

  if (loading) return null;
  if (!session) {
    return <Navigate to="/login" state={{ from: location.pathname }} replace />;
  }

  const permitted =
    (role !== null && roles.includes(role)) || (allowPlatformAdmin && isPlatformAdmin);

  if (!permitted) {
    return (
      <div className="mx-auto max-w-xl px-6 py-16 text-center">
        <h1 className="text-2xl font-bold text-[#0F172A]">Access restricted</h1>
        <p className="mt-2 text-sm text-slate-600">
          Your current role does not have permission to view this page.
        </p>
        <a
          href={roleHomePath(role, session.user.platformRole)}
          className="mt-6 inline-flex min-h-[44px] items-center justify-center rounded-lg bg-[#0369A1] px-5 text-sm font-bold text-white transition hover:bg-[#075985]"
        >
          Go to workspace home
        </a>
      </div>
    );
  }

  return <>{children}</>;
}
