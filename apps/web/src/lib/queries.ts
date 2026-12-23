import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import type {
  Department,
  MembershipListItem,
  NotificationItem,
  OrganisationSummary,
  PaginatedResponse,
  WorkerSummary,
  Zone,
} from './types';

function unwrapList<T>(res: T[] | { data: T[] }): T[] {
  return Array.isArray(res) ? res : res.data;
}

export function useDepartments(enabled = true) {
  return useQuery({
    queryKey: ['departments'],
    enabled,
    staleTime: 60_000,
    queryFn: async () => {
      const res = await api.get<Department[] | { data: Department[] }>('/departments');
      return unwrapList(res);
    },
  });
}

export function useZones(enabled = true) {
  return useQuery({
    queryKey: ['zones'],
    enabled,
    staleTime: 60_000,
    queryFn: async () => {
      const res = await api.get<Zone[] | { data: Zone[] }>('/zones');
      return unwrapList(res);
    },
  });
}

export function useWorkers(enabled = true) {
  return useQuery({
    queryKey: ['workers'],
    enabled,
    staleTime: 30_000,
    queryFn: async () => {
      const res = await api.get<WorkerSummary[] | { data: WorkerSummary[] }>('/workers');
      return unwrapList(res);
    },
  });
}

export function useCurrentOrg(enabled = true) {
  return useQuery({
    queryKey: ['organisation', 'current'],
    enabled,
    staleTime: 60_000,
    queryFn: () => api.get<OrganisationSummary>('/organisations/current'),
  });
}

export function useNotificationsPreview(enabled = true) {
  return useQuery({
    queryKey: ['notifications', 'preview'],
    enabled,
    staleTime: 15_000,
    queryFn: () =>
      api.get<PaginatedResponse<NotificationItem> & { unreadCount?: number }>('/notifications', {
        limit: 8,
      }),
  });
}

export function useMemberships(enabled = true) {
  return useQuery({
    queryKey: ['auth', 'memberships'],
    enabled,
    staleTime: 60_000,
    queryFn: async () => {
      const res = await api.get<{ data: MembershipListItem[] }>('/auth/memberships');
      return res.data;
    },
  });
}
