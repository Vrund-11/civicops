import {
  AlertOctagon,
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  Circle,
  ClipboardCheck,
  Clock,
  Construction,
  Droplets,
  Flame,
  Inbox,
  Lamp,
  Minus,
  PauseCircle,
  PlayCircle,
  RotateCcw,
  ShieldAlert,
  Trash2,
  UserCheck,
  Volume2,
  Waves,
  Wrench,
  XCircle,
} from 'lucide-react';
import type { ReportCategory, ReportPriority, ReportStatus } from '@civicops/contracts';
import {
  cn,
  formatPriority,
  formatSlaCountdown,
  formatStatus,
  getSlaState,
  type SlaHealth,
} from '../lib/format';

export function CategoryIcon({
  category,
  className = 'h-4 w-4',
}: {
  category: ReportCategory | string;
  className?: string;
}) {
  switch (category) {
    case 'streetlight':
      return <Lamp className={className} aria-hidden="true" />;
    case 'pothole':
      return <Construction className={className} aria-hidden="true" />;
    case 'garbage':
      return <Trash2 className={className} aria-hidden="true" />;
    case 'water_leak':
      return <Droplets className={className} aria-hidden="true" />;
    case 'drainage':
      return <Waves className={className} aria-hidden="true" />;
    case 'noise':
      return <Volume2 className={className} aria-hidden="true" />;
    case 'safety_hazard':
      return <ShieldAlert className={className} aria-hidden="true" />;
    default:
      return <Wrench className={className} aria-hidden="true" />;
  }
}

const STATUS_META: Record<
  ReportStatus,
  { classes: string; icon: typeof Circle; dotColor: string }
> = {
  submitted: {
    classes: 'bg-slate-100 text-slate-800 border-slate-300',
    icon: Inbox,
    dotColor: '#475569',
  },
  triaged: {
    classes: 'bg-sky-50 text-sky-900 border-sky-300',
    icon: ClipboardCheck,
    dotColor: '#0369A1',
  },
  assigned: {
    classes: 'bg-indigo-50 text-indigo-900 border-indigo-300',
    icon: UserCheck,
    dotColor: '#3730A3',
  },
  accepted: {
    classes: 'bg-blue-50 text-blue-900 border-blue-300',
    icon: UserCheck,
    dotColor: '#1D4ED8',
  },
  in_progress: {
    classes: 'bg-sky-100 text-[#0C4A6E] border-sky-400',
    icon: PlayCircle,
    dotColor: '#0284C7',
  },
  resolved_pending_verification: {
    classes: 'bg-amber-50 text-amber-900 border-amber-300',
    icon: Clock,
    dotColor: '#B45309',
  },
  verified: {
    classes: 'bg-emerald-50 text-emerald-900 border-emerald-300',
    icon: CheckCircle2,
    dotColor: '#047857',
  },
  rejected: {
    classes: 'bg-slate-100 text-slate-700 border-slate-300',
    icon: XCircle,
    dotColor: '#64748B',
  },
  reassignment_requested: {
    classes: 'bg-orange-50 text-orange-950 border-orange-300',
    icon: ArrowRightLeft,
    dotColor: '#C2410C',
  },
  blocked: {
    classes: 'bg-rose-50 text-rose-900 border-rose-300',
    icon: PauseCircle,
    dotColor: '#BE123C',
  },
  reopened: {
    classes: 'bg-amber-100 text-amber-950 border-amber-400',
    icon: RotateCcw,
    dotColor: '#D97706',
  },
  cancelled: {
    classes: 'bg-slate-100 text-slate-600 border-slate-300',
    icon: Minus,
    dotColor: '#94A3B8',
  },
};

export function statusColorHex(status: ReportStatus | string): string {
  return (STATUS_META as Record<string, { dotColor: string }>)[status]?.dotColor ?? '#0369A1';
}

export function StatusBadge({
  status,
  className,
}: {
  status: ReportStatus | string;
  className?: string;
}) {
  const meta =
    (STATUS_META as Record<string, (typeof STATUS_META)[ReportStatus]>)[status] ??
    STATUS_META.submitted;
  const Icon = meta.icon;
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-bold',
        meta.classes,
        className,
      )}
    >
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      {formatStatus(status)}
    </span>
  );
}

const PRIORITY_META: Record<ReportPriority, { classes: string; icon: typeof Circle }> = {
  low: { classes: 'bg-slate-100 text-slate-700 border-slate-300', icon: Minus },
  medium: { classes: 'bg-sky-50 text-sky-900 border-sky-200', icon: Circle },
  high: { classes: 'bg-amber-50 text-amber-950 border-amber-300', icon: AlertTriangle },
  critical: { classes: 'bg-rose-600 text-white border-rose-700', icon: Flame },
};

export function PriorityBadge({
  priority,
  className,
}: {
  priority: ReportPriority | string;
  className?: string;
}) {
  const meta =
    (PRIORITY_META as Record<string, (typeof PRIORITY_META)[ReportPriority]>)[priority] ??
    PRIORITY_META.medium;
  const Icon = meta.icon;
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 whitespace-nowrap rounded-md border px-2 py-0.5 text-xs font-bold',
        meta.classes,
        className,
      )}
    >
      <Icon className="h-3 w-3 shrink-0" aria-hidden="true" />
      {formatPriority(priority)}
    </span>
  );
}

export function SlaBadge({
  dueAt,
  status,
  className,
}: {
  dueAt: string | null | undefined;
  status: ReportStatus | string;
  className?: string;
}) {
  const health: SlaHealth = getSlaState(dueAt, status);
  const label = formatSlaCountdown(dueAt, status);

  const styles: Record<SlaHealth, string> = {
    none: 'bg-slate-50 text-slate-500 border-slate-200',
    met: 'bg-emerald-50 text-emerald-900 border-emerald-200',
    on_track: 'bg-emerald-50 text-emerald-900 border-emerald-200',
    at_risk: 'bg-amber-50 text-amber-950 border-amber-300',
    overdue: 'bg-rose-50 text-rose-900 border-rose-300',
  };

  return (
    <span
      className={cn(
        'tabular-nums inline-flex items-center gap-1 whitespace-nowrap rounded-md border px-2 py-0.5 text-xs font-bold',
        styles[health],
        className,
      )}
    >
      {health === 'overdue' ? (
        <AlertOctagon className="h-3 w-3 shrink-0" aria-hidden="true" />
      ) : health === 'at_risk' ? (
        <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
      ) : health === 'on_track' || health === 'met' ? (
        <CheckCircle2 className="h-3 w-3 shrink-0" aria-hidden="true" />
      ) : (
        <Clock className="h-3 w-3 shrink-0" aria-hidden="true" />
      )}
      {label}
    </span>
  );
}

export function SafetyCriticalBadge({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-rose-700 bg-rose-50 px-2 py-0.5 text-xs font-bold text-rose-900',
        className,
      )}
    >
      <ShieldAlert className="h-3 w-3 shrink-0 text-[#DC2626]" aria-hidden="true" />
      Safety critical
    </span>
  );
}
