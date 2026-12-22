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

  useEffect(() => {
    if (!session) {
      setStatus('polling');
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
      let reportId: string | undefined;
      try {
        const parsed = JSON.parse(String(raw.data)) as { reportId?: string | null };
        if (parsed.reportId) reportId = parsed.reportId;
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
      try {
        source = new EventSource('/api/v1/stream/events', { withCredentials: true });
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
  }, [session, queryClient]);

  return <SseContext.Provider value={status}>{children}</SseContext.Provider>;
}

export function useEventStream(): StreamStatus {
  return useContext(SseContext);
}
