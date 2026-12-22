import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import { AlertTriangle, CheckCircle2, Copy, Info, RefreshCw, X, XCircle } from 'lucide-react';
import { cn } from '../lib/format';
import type { ApiError } from '../lib/api';

/* ---------- Button ---------- */
export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'outline';
  size?: 'sm' | 'md' | 'lg';
  loading?: boolean;
}

export function Button({
  variant = 'primary',
  size = 'md',
  loading = false,
  disabled,
  className,
  children,
  type = 'button',
  ...props
}: ButtonProps) {
  const variants: Record<NonNullable<ButtonProps['variant']>, string> = {
    primary: 'bg-[#0369A1] text-white hover:bg-[#075985] active:bg-[#0C4A6E] shadow-xs',
    secondary: 'bg-[#0F172A] text-white hover:bg-[#1E293B] active:bg-[#020617] shadow-xs',
    outline:
      'bg-white text-[#0F172A] border border-slate-300 hover:bg-slate-50 active:bg-slate-100',
    ghost: 'bg-transparent text-slate-700 hover:bg-slate-100 active:bg-slate-200',
    danger: 'bg-[#DC2626] text-white hover:bg-[#B91C1C] active:bg-[#991B1B] shadow-xs',
  };

  const sizes: Record<NonNullable<ButtonProps['size']>, string> = {
    sm: 'min-h-[36px] px-3 py-1.5 text-xs font-bold gap-1.5',
    md: 'min-h-[44px] px-4 py-2 text-sm font-bold gap-2',
    lg: 'min-h-[48px] px-6 py-2.5 text-base font-bold gap-2.5 leading-snug',
  };

  return (
    <button
      type={type}
      disabled={disabled || loading}
      className={cn(
        'inline-flex items-center justify-center rounded-lg transition-colors duration-150 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-[#0369A1] disabled:cursor-not-allowed disabled:opacity-55',
        variants[variant],
        sizes[size],
        className,
      )}
      {...props}
    >
      {loading && (
        <span
          aria-hidden="true"
          className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent"
        />
      )}
      {children}
    </button>
  );
}

/* ---------- Form Controls ---------- */
export const Input = function Input({
  className,
  ...props
}: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={cn(
        'min-h-[44px] w-full rounded-lg border border-slate-300 bg-white px-3.5 text-sm text-[#020617] placeholder:text-slate-400 transition-colors focus:border-[#0369A1] focus:outline-none focus:ring-2 focus:ring-[#0369A1]/20 disabled:bg-slate-100 disabled:text-slate-500 aria-invalid:border-[#DC2626]',
        className,
      )}
      {...props}
    />
  );
};

export const Select = function Select({
  className,
  children,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={cn(
        'min-h-[44px] w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-[#020617] transition-colors focus:border-[#0369A1] focus:outline-none focus:ring-2 focus:ring-[#0369A1]/20 disabled:bg-slate-100 disabled:text-slate-500',
        className,
      )}
      {...props}
    >
      {children}
    </select>
  );
};

export const Textarea = function Textarea({
  className,
  ...props
}: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      className={cn(
        'min-h-[96px] w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-[#020617] placeholder:text-slate-400 transition-colors focus:border-[#0369A1] focus:outline-none focus:ring-2 focus:ring-[#0369A1]/20 disabled:bg-slate-100 disabled:text-slate-500 aria-invalid:border-[#DC2626]',
        className,
      )}
      {...props}
    />
  );
};

export function Field({
  id,
  label,
  hint,
  error,
  required,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  error?: string;
  required?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-sm font-bold text-[#0F172A]">
        {label}
        {required && <span className="ml-0.5 text-[#DC2626]">*</span>}
      </label>
      {children}
      {hint && !error && <p className="text-xs text-slate-500">{hint}</p>}
      {error && (
        <p id={`${id}-error`} role="alert" className="text-xs font-bold text-[#DC2626]">
          {error}
        </p>
      )}
    </div>
  );
}

/* ---------- Card & PageHeader ---------- */
export function Card({
  className,
  children,
  interactive = false,
}: {
  className?: string;
  children: ReactNode;
  interactive?: boolean;
}) {
  return (
    <div
      className={cn(
        'rounded-xl border border-[#E2E8F0] bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)]',
        interactive && 'transition-all duration-150 hover:-translate-y-0.5 hover:border-slate-300 hover:shadow-md',
        className,
      )}
    >
      {children}
    </div>
  );
}

export function PageHeader({
  title,
  description,
  actions,
  meta,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
  meta?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3 border-b border-slate-200 pb-5 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="text-2xl font-bold tracking-tight text-[#0F172A] sm:text-3xl">{title}</h1>
          {meta}
        </div>
        {description && <p className="mt-1 max-w-2xl text-sm text-slate-600">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/* ---------- Skeleton & Empty ---------- */
export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden="true" className={cn('animate-pulse rounded-lg bg-slate-200/80', className)} />;
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon?: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 bg-white px-6 py-14 text-center">
      {icon && (
        <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-slate-100 text-slate-500">
          {icon}
        </div>
      )}
      <h2 className="text-base font-bold text-[#0F172A]">{title}</h2>
      {description && <p className="mt-1 max-w-md text-sm text-slate-600">{description}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

/* ---------- Error & Conflict Banners ---------- */
export function ErrorBanner({
  error,
  onRetry,
  className,
}: {
  error: unknown;
  onRetry?: () => void;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  const apiErr = error as Partial<ApiError> | null;
  const message =
    error instanceof Error
      ? error.message
      : 'Something went wrong while communicating with CivicOps.';
  const requestId = apiErr?.requestId ?? null;
  const code = apiErr?.code ?? null;

  const copyRequestId = async () => {
    if (!requestId) return;
    try {
      await navigator.clipboard.writeText(requestId);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard blocked
    }
  };

  return (
    <div
      role="alert"
      className={cn(
        'flex flex-col gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3.5 text-sm text-rose-900 sm:flex-row sm:items-start sm:justify-between',
        className,
      )}
    >
      <div className="flex items-start gap-2.5">
        <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#DC2626]" aria-hidden="true" />
        <div>
          <p className="font-bold">
            {code && code !== 'INTERNAL_ERROR' ? `${code.replace(/_/g, ' ')}: ` : ''}
            {message}
          </p>
          {requestId && (
            <button
              type="button"
              onClick={copyRequestId}
              className="mt-1 inline-flex items-center gap-1 rounded text-xs font-medium text-rose-800 underline-offset-2 hover:underline"
            >
              <Copy className="h-3 w-3" aria-hidden="true" />
              <span className="tabular-nums">
                {copied ? 'Request ID copied' : `Request ID: ${requestId}`}
              </span>
            </button>
          )}
        </div>
      </div>
      {onRetry && (
        <Button variant="outline" size="sm" onClick={onRetry} className="shrink-0 border-rose-300 text-rose-900 hover:bg-rose-100">
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          Retry
        </Button>
      )}
    </div>
  );
}

export function ConflictBanner({
  message = 'This report was updated by someone else. Refresh to load the latest version before trying again.',
  onRefresh,
  refreshing,
}: {
  message?: string;
  onRefresh: () => void;
  refreshing?: boolean;
}) {
  return (
    <div
      role="alert"
      className="flex flex-col gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3.5 text-sm text-amber-950 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="flex items-start gap-2.5">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
        <div>
          <p className="font-bold">Update conflict (409)</p>
          <p className="text-amber-900">{message}</p>
        </div>
      </div>
      <Button
        variant="outline"
        size="sm"
        loading={refreshing}
        onClick={onRefresh}
        className="shrink-0 border-amber-400 bg-white text-amber-950 hover:bg-amber-100"
      >
        <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
        Refresh latest
      </Button>
    </div>
  );
}

/* ---------- Modal & ConfirmDialog ---------- */
export function Modal({
  open,
  onClose,
  title,
  description,
  size = 'md',
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  children: ReactNode;
}) {
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    previousFocusRef.current = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = prevOverflow;
      previousFocusRef.current?.focus?.();
    };
  }, [open, onClose]);

  if (!open) return null;

  const sizes = {
    sm: 'max-w-md',
    md: 'max-w-xl',
    lg: 'max-w-2xl',
    xl: 'max-w-4xl',
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0F172A]/60 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="modal-title"
        className={cn(
          'animate-enter flex max-h-[90vh] w-full flex-col rounded-2xl border border-slate-200 bg-white shadow-2xl',
          sizes[size],
        )}
      >
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-6 py-4">
          <div className="min-w-0">
            <h2 id="modal-title" className="text-lg font-bold text-[#0F172A]">
              {title}
            </h2>
            {description && <p className="mt-0.5 text-sm text-slate-600">{description}</p>}
          </div>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-500 transition hover:bg-slate-100 hover:text-slate-900"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>
        <div className="overflow-y-auto px-6 py-5">{children}</div>
      </div>
    </div>
  );
}

export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  description,
  confirmLabel = 'Confirm',
  destructive = false,
  loading = false,
  children,
}: {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  description: string;
  confirmLabel?: string;
  destructive?: boolean;
  loading?: boolean;
  children?: ReactNode;
}) {
  return (
    <Modal open={open} onClose={onClose} title={title} description={description} size="sm">
      {children && <div className="mb-5">{children}</div>}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="outline" onClick={onClose} disabled={loading}>
          Cancel
        </Button>
        <Button
          variant={destructive ? 'danger' : 'primary'}
          loading={loading}
          onClick={onConfirm}
        >
          {confirmLabel}
        </Button>
      </div>
    </Modal>
  );
}

/* ---------- Toast ---------- */
type ToastTone = 'success' | 'error' | 'info' | 'warning';

interface ToastItem {
  id: string;
  title: string;
  description?: string;
  tone: ToastTone;
}

interface ToastContextValue {
  push: (toast: Omit<ToastItem, 'id'>) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);

  const dismiss = useCallback((id: string) => {
    setItems((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const push = useCallback(
    (toast: Omit<ToastItem, 'id'>) => {
      const id = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
      setItems((prev) => [...prev.slice(-3), { ...toast, id }]);
      window.setTimeout(() => dismiss(id), 4500);
    },
    [dismiss],
  );

  const toneStyles: Record<ToastTone, { bg: string; icon: ReactNode }> = {
    success: {
      bg: 'border-emerald-200 bg-white text-slate-900',
      icon: <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-700" aria-hidden="true" />,
    },
    error: {
      bg: 'border-rose-200 bg-white text-slate-900',
      icon: <XCircle className="h-5 w-5 shrink-0 text-[#DC2626]" aria-hidden="true" />,
    },
    warning: {
      bg: 'border-amber-200 bg-white text-slate-900',
      icon: <AlertTriangle className="h-5 w-5 shrink-0 text-amber-700" aria-hidden="true" />,
    },
    info: {
      bg: 'border-sky-200 bg-white text-slate-900',
      icon: <Info className="h-5 w-5 shrink-0 text-[#0369A1]" aria-hidden="true" />,
    },
  };

  return (
    <ToastContext.Provider value={{ push }}>
      {children}
      <div
        aria-live="polite"
        aria-atomic="false"
        className="pointer-events-none fixed right-4 bottom-20 z-[60] flex w-[calc(100%-2rem)] max-w-sm flex-col gap-2 sm:bottom-5"
      >
        {items.map((t) => (
          <div
            key={t.id}
            role={t.tone === 'error' ? 'alert' : 'status'}
            className={cn(
              'animate-enter pointer-events-auto flex items-start gap-3 rounded-xl border p-3.5 shadow-lg',
              toneStyles[t.tone].bg,
            )}
          >
            {toneStyles[t.tone].icon}
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold text-[#0F172A]">{t.title}</p>
              {t.description && <p className="mt-0.5 text-xs text-slate-600">{t.description}</p>}
            </div>
            <button
              type="button"
              onClick={() => dismiss(t.id)}
              aria-label="Dismiss notification"
              className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used inside ToastProvider');
  return ctx;
}
