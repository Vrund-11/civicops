import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from './auth';

export type StreamStatus = 'connected' | 'reconnecting' | 'polling';

const SseContext = createContext<StreamStatus>('polling');

export function SseProvider({ children }: { children: ReactNode }) {
  const { session } = useAuth();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<StreamStatus>('polling');
  const retryTimerRef = useRef<number | null>(null);
  const pollTimerRef = useRef<number | null>(null);
  const attemptsRef = useRef(0);
  const lastEventIdRef = useRef<string | null>(null);
  const orgId = session?.organisation?.id ?? null;

  useEffect(() => {
    if (!orgId) {
      setStatus('polling');
      lastEventIdRef.current = null;
      return;
    }

    let disposed = false;
    let source: EventSource | null = null;

    const clearTimers = () => {
      if (retryTimerRef.current !== null) {
        window.clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
      if (pollTimerRef.current !== null) {
        window.clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };

    const startPolling = () => {
      if (pollTimerRef.current !== null) return;
      pollTimerRef.current = window.setInterval(() => {
        if (document.visibilityState === 'visible') {
          void queryClient.invalidateQueries({ queryKey: ['reports'] });
          void queryClient.invalidateQueries({ queryKey: ['assignments', 'mine'] });
          void queryClient.invalidateQueries({ queryKey: ['notifications'] });
          void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
        }
      }, 15_000);
    };

    const stopPolling = () => {
      if (pollTimerRef.current !== null) {
        window.clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };

    const handleDomainEvent = (raw: MessageEvent) => {
      if (raw.lastEventId) {
        lastEventIdRef.current = raw.lastEventId;
      }
      let reportId: string | undefined;
      try {
        const parsed = JSON.parse(String(raw.data)) as { reportId?: string | null; seq?: number };
        if (parsed.reportId) reportId = parsed.reportId;
        if (!raw.lastEventId && typeof parsed.seq === 'number') {
          lastEventIdRef.current = String(parsed.seq);
        }
      } catch {
        // Ignore parse error, still invalidate broad lists
      }

      void queryClient.invalidateQueries({ queryKey: ['reports'] });
      void queryClient.invalidateQueries({ queryKey: ['assignments', 'mine'] });
      void queryClient.invalidateQueries({ queryKey: ['notifications'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      if (reportId) {
        void queryClient.invalidateQueries({ queryKey: ['report', reportId] });
      }
    };

    const connect = () => {
      if (disposed) return;
      const qs = lastEventIdRef.current
        ? `?lastEventId=${encodeURIComponent(lastEventIdRef.current)}`
        : '';
      try {
        source = new EventSource(`/api/v1/stream/events${qs}`, { withCredentials: true });
      } catch {
        setStatus('polling');
        startPolling();
        return;
      }

      source.onopen = () => {
        if (disposed) return;
        attemptsRef.current = 0;
        setStatus('connected');
        stopPolling();
      };

      source.onmessage = handleDomainEvent;
      for (const evtName of [
        'report.created',
        'report.triaged',
        'report.rejected',
        'report.cancelled',
        'report.updated',
        'report.updated_location',
        'report.in_progress',
        'report.blocked',
        'report.unblocked',
        'report.resolved_pending_verification',
        'report.verified',
        'report.verification_rejected',
        'report.reopened',
        'report.merged_into_canonical',
        'report.duplicate_merged',
        'assignment.created',
        'assignment.accepted',
        'assignment.reassignment_requested',
        // Emitted via report_events replay on Last-Event-ID reconnect
        'sla.escalated',
        'snapshot_required',
      ]) {
        source.addEventListener(evtName, handleDomainEvent);
      }

      source.addEventListener('auth_expired', () => {
        if (disposed) return;
        source?.close();
        source = null;
        setStatus('reconnecting');
        void (async () => {
          try {
            const res = await fetch('/api/v1/auth/refresh', {
              method: 'POST',
              credentials: 'include',
            });
            if (!disposed && res.ok) {
              attemptsRef.current = 0;
              connect();
              return;
            }
          } catch {
            // Fall through to backoff reconnect
          }
          if (!disposed) {
            startPolling();
            retryTimerRef.current = window.setTimeout(connect, 4000);
          }
        })();
      });

      source.onerror = () => {
        if (disposed) return;
        source?.close();
        source = null;
        attemptsRef.current += 1;
        const delayMs = Math.min(30_000, 2000 * 2 ** Math.min(attemptsRef.current, 4));
        setStatus(attemptsRef.current >= 2 ? 'polling' : 'reconnecting');
        startPolling();
        retryTimerRef.current = window.setTimeout(connect, delayMs);
      };
    };

    connect();

    return () => {
      disposed = true;
      clearTimers();
      source?.close();
    };
  }, [orgId, queryClient]);

  return <SseContext.Provider value={status}>{children}</SseContext.Provider>;
}

export function useEventStream(): StreamStatus {
  return useContext(SseContext);
}
