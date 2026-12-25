import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertCircle, Calendar, CheckCircle2, ChevronDown, ChevronRight, Info, Loader2, X } from 'lucide-react';
import { CLASSIFICATION_BADGES } from '../lib/api.js';
import { formatLeadStatusLabel } from '../lib/friendlyErrors.js';

export function PageHeader({ eyebrow, title, subtitle, actions }) {
  return (
    <div className="mb-5 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div>
        {eyebrow && (
          <div className="text-[11px] font-bold uppercase tracking-widest text-teal-600 dark:text-teal-400">
            {eyebrow}
          </div>
        )}
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900 dark:text-white sm:text-[28px]">
          {title}
        </h1>
        {subtitle && (
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">{subtitle}</p>
        )}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

const BUTTON_STYLES = {
  primary: 'border border-teal-600 bg-teal-600 text-white shadow-sm hover:border-teal-700 hover:bg-teal-700 disabled:border-teal-400 disabled:bg-teal-400',
  secondary: 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800',
  danger: 'border border-rose-600 bg-rose-600 text-white shadow-sm hover:border-rose-700 hover:bg-rose-700 disabled:border-rose-400 disabled:bg-rose-400',
  subtle: 'border border-transparent text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
};
const BUTTON_SIZES = { xs: 'min-h-8 rounded-lg px-2.5 text-[11px]', sm: 'min-h-9 rounded-xl px-3.5 text-xs', md: 'min-h-10 rounded-xl px-4 text-sm' };

export function Button({ variant = 'secondary', size = 'sm', className = '', type = 'button', children, ...props }) {
  return (
    <button
      type={type}
      className={`inline-flex items-center justify-center gap-2 font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500/60 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-55 dark:focus-visible:ring-offset-slate-950 ${BUTTON_SIZES[size] || BUTTON_SIZES.sm} ${BUTTON_STYLES[variant] || BUTTON_STYLES.secondary} ${className}`}
      {...props}
    >
      {children}
    </button>
  );
}

export function Card({ children, className = '' }) {
  return (
    <div className={`rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900/90 ${className}`}>
      {children}
    </div>
  );
}

export function CardHeader({ title, subtitle, action }) {
  return (
    <div className="flex items-center justify-between gap-4 px-5 py-4 border-b border-slate-100 dark:border-slate-800">
      <div>
        <h2 className="text-sm font-semibold text-slate-900 dark:text-white">{title}</h2>
        {subtitle && <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{subtitle}</p>}
      </div>
      {action}
    </div>
  );
}

export function ClassificationBadge({ value, raw = false }) {
  const key = value || 'UNKNOWN';
  const style = CLASSIFICATION_BADGES[key] || CLASSIFICATION_BADGES.UNKNOWN;
  return (
    <span className={`inline-flex items-center px-2 py-0.5 text-[11px] font-semibold rounded-md border whitespace-nowrap ${style}`}>
      {raw ? key : formatLeadStatusLabel(key)}
    </span>
  );
}

export function StatusPill({ tone = 'slate', children, className = '' }) {
  const tones = {
    emerald: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800',
    teal: 'bg-teal-50 text-teal-700 border-teal-200 dark:bg-teal-950/50 dark:text-teal-300 dark:border-teal-800',
    amber: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800',
    rose: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800',
    sky: 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/50 dark:text-sky-300 dark:border-sky-800',
    indigo: 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/50 dark:text-indigo-300 dark:border-indigo-800',
    slate: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700'
  };
  return (
    <span className={`inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold rounded-full border whitespace-nowrap ${tones[tone] || tones.slate} ${className}`}>
      {children}
    </span>
  );
}

export function KpiCard({ label, value, hint, tooltip, icon: Icon, tone = 'slate', onClick }) {
  const iconTones = {
    teal: 'bg-teal-50 text-teal-700 dark:bg-teal-950/50 dark:text-teal-300',
    rose: 'bg-rose-50 text-rose-700 dark:bg-rose-950/50 dark:text-rose-300',
    emerald: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300',
    amber: 'bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300',
    violet: 'bg-violet-50 text-violet-700 dark:bg-violet-950/50 dark:text-violet-300',
    sky: 'bg-sky-50 text-sky-700 dark:bg-sky-950/50 dark:text-sky-300',
    slate: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
  };
  const Tag = onClick ? 'button' : 'div';
  return (
    <Tag
      type={onClick ? 'button' : undefined}
      onClick={onClick}
      title={tooltip || undefined}
      aria-label={onClick ? `${label}: ${value}${hint ? `. ${hint}` : ''}` : undefined}
      className={`group flex h-full w-full items-start justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 text-left shadow-sm dark:border-slate-800 dark:bg-slate-900/90 ${
        onClick ? 'cursor-pointer transition hover:border-teal-300 hover:bg-teal-50/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500/50 dark:hover:border-teal-800 dark:hover:bg-slate-800/70' : ''
      }`}
    >
        <div className="flex h-full min-w-0 flex-col justify-between">
        <div className="flex items-center gap-1 text-xs font-medium text-slate-500 dark:text-slate-400">
          <span className="truncate">{label}</span>
          {tooltip && <Info className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />}
        </div>
        <div className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white mt-1.5">
          {value}
        </div>
        {hint && <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 line-clamp-1">{hint}</div>}
      </div>
      {Icon && (
        <div className={`w-9 h-9 rounded-lg grid place-items-center shrink-0 ${iconTones[tone] || iconTones.slate}`}>
          <Icon className="w-4 h-4" />
        </div>
      )}
    </Tag>
  );
}

const DATE_PRESETS = [
  { id: 'all', label: 'All Time' },
  { id: 'today', label: 'Today' },
  { id: 'yesterday', label: 'Yesterday' },
  { id: '7d', label: 'Last 7 Days' },
  { id: '30d', label: 'Last 30 Days' },
  { id: 'custom', label: 'Custom' }
];

export function DateRangeBar({ preset, dateFrom, dateTo, onChange, className = '' }) {
  const selectPreset = (nextPreset) => onChange({
    preset: nextPreset,
    dateFrom: nextPreset === 'custom' ? dateFrom : '',
    dateTo: nextPreset === 'custom' ? dateTo : ''
  });
  return (
    <div className={`flex min-w-0 flex-wrap items-center gap-2 ${className}`}>
      <div className="hidden items-center gap-1 rounded-xl border border-slate-200 bg-white p-1 dark:border-slate-700 dark:bg-slate-900 sm:inline-flex">
        <Calendar className="ml-1.5 h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
        {DATE_PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            aria-pressed={preset === p.id}
            onClick={() => selectPreset(p.id)}
            className={`px-2.5 py-1 rounded-lg text-xs font-medium transition ${
              preset === p.id
                ? 'bg-teal-600 text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            {p.label}
          </button>
        ))}
      </div>
      <label className="relative block w-full sm:hidden">
        <Calendar className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" aria-hidden="true" />
        <select
          aria-label="Date range"
          value={preset}
          onChange={(event) => selectPreset(event.target.value)}
          className="h-9 w-full appearance-none rounded-xl border border-slate-200 bg-white pl-8 pr-3 text-xs font-medium text-slate-700 outline-none focus:border-teal-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
        >
          {DATE_PRESETS.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
        </select>
      </label>
      {preset === 'custom' && (
        <div className="flex w-full items-center gap-1.5 text-xs sm:w-auto">
          <input
            type="date"
            value={dateFrom || ''}
            onChange={(e) => onChange({ preset: 'custom', dateFrom: e.target.value, dateTo })}
            aria-label="Start date"
            className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900 sm:flex-none"
          />
          <span className="text-slate-400">to</span>
          <input
            type="date"
            value={dateTo || ''}
            onChange={(e) => onChange({ preset: 'custom', dateFrom, dateTo: e.target.value })}
            aria-label="End date"
            className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900 sm:flex-none"
          />
        </div>
      )}
    </div>
  );
}

export function PaginationBar({ page, total, limit, onPageChange }) {
  if (!total || total <= limit) return null;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const start = (page - 1) * limit + 1;
  const end = Math.min(total, page * limit);
  return (
    <div className="flex items-center justify-between gap-3 px-4 py-3 border-t border-slate-100 dark:border-slate-800 text-xs text-slate-500">
      <span>Showing {start}–{end} of {total}</span>
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          disabled={page <= 1}
          onClick={() => onPageChange(page - 1)}
          className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 disabled:opacity-40 hover:bg-slate-50 dark:hover:bg-slate-800 font-medium"
        >
          Previous
        </button>
        <span className="px-2 font-medium text-slate-700 dark:text-slate-200">Page {page} / {totalPages}</span>
        <button
          type="button"
          disabled={page >= totalPages}
          onClick={() => onPageChange(page + 1)}
          className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 disabled:opacity-40 hover:bg-slate-50 dark:hover:bg-slate-800 font-medium"
        >
          Next
        </button>
      </div>
    </div>
  );
}

export function ConfirmActionModal({ open, onClose, onConfirm, title, message, confirmLabel = 'Confirm', confirmTone = 'danger', busy = false }) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      maxWidth="max-w-md"
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onConfirm}
            className={`px-4 py-2 rounded-lg text-xs font-semibold text-white disabled:opacity-50 ${
              confirmTone === 'danger' ? 'bg-rose-600 hover:bg-rose-700' : 'bg-teal-600 hover:bg-teal-700'
            }`}
          >
            {busy ? 'Please wait...' : confirmLabel}
          </button>
        </>
      }
    >
      <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">{message}</p>
    </Modal>
  );
}

export function StatusNotice({ type = 'info', title, children }) {
  const styles = {
    info: 'bg-teal-50/70 border-teal-200 text-teal-900 dark:bg-teal-950/40 dark:border-teal-800/80 dark:text-teal-200',
    warning: 'bg-amber-50 border-amber-200 text-amber-900 dark:bg-amber-950/40 dark:border-amber-800/80 dark:text-amber-200',
    error: 'bg-rose-50 border-rose-200 text-rose-900 dark:bg-rose-950/40 dark:border-rose-800/80 dark:text-rose-200',
    success: 'bg-emerald-50 border-emerald-200 text-emerald-900 dark:bg-emerald-950/40 dark:border-emerald-800/80 dark:text-emerald-200'
  };
  return (
    <div className={`flex items-start gap-2.5 rounded-lg border px-3.5 py-2.5 text-xs ${styles[type]}`}>
      {type === 'success' ? <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" /> : <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />}
      <div>
        {title && <div className="font-semibold">{title}</div>}
        <div className="opacity-90 leading-relaxed">{children}</div>
      </div>
    </div>
  );
}

export function LoadingState({ label = 'Loading...' }) {
  return (
    <div className="flex items-center justify-center gap-2 py-12 text-sm text-slate-500 dark:text-slate-400">
      <Loader2 className="w-4 h-4 animate-spin text-teal-600" />
      <span>{label}</span>
    </div>
  );
}

export function SkeletonKpiGrid({ count = 8 }) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4" aria-busy="true" aria-label="Loading summary cards">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-2.5 animate-pulse">
          <div className="h-3 w-24 rounded bg-slate-200 dark:bg-slate-800" />
          <div className="h-7 w-16 rounded bg-slate-200 dark:bg-slate-800" />
          <div className="h-2.5 w-32 rounded bg-slate-100 dark:bg-slate-800/70" />
        </div>
      ))}
    </div>
  );
}

export function SkeletonTable({ rows = 6 }) {
  return (
    <div className="divide-y divide-slate-100 dark:divide-slate-800 p-4 space-y-3 animate-pulse" aria-busy="true" aria-label="Loading table">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="pt-3 first:pt-0 flex items-center justify-between gap-4">
          <div className="space-y-1.5 flex-1">
            <div className="h-3.5 w-40 rounded bg-slate-200 dark:bg-slate-800" />
            <div className="h-2.5 w-56 rounded bg-slate-100 dark:bg-slate-800/70" />
          </div>
          <div className="h-6 w-20 rounded-md bg-slate-200 dark:bg-slate-800" />
          <div className="h-7 w-24 rounded-lg bg-slate-100 dark:bg-slate-800/70" />
        </div>
      ))}
    </div>
  );
}

export function EmptyState({ icon: Icon, title, description, action }) {
  return (
    <div className="flex flex-col items-center justify-center text-center py-12 px-4">
      {Icon && (
        <div className="w-11 h-11 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-300 grid place-items-center mb-3">
          <Icon className="w-5 h-5" />
        </div>
      )}
      <h3 className="text-sm font-semibold text-slate-900 dark:text-white">{title}</h3>
      {description && <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-sm">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function Modal({ open, onClose, title, subtitle, maxWidth = 'max-w-2xl', children, footer }) {
  const dialogRef = useRef(null);
  const onCloseRef = useRef(onClose);
  const titleId = useId();
  useEffect(() => { onCloseRef.current = onClose; }, [onClose]);
  useEffect(() => {
    if (!open) return undefined;
    const previousFocus = document.activeElement;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const focusable = () => Array.from(dialogRef.current?.querySelectorAll(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    ) || []).filter((element) => !element.hasAttribute('hidden'));
    requestAnimationFrame(() => (focusable()[0] || dialogRef.current)?.focus());
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onCloseRef.current?.();
        return;
      }
      if (event.key !== 'Tab') return;
      const elements = focusable();
      if (!elements.length) {
        event.preventDefault();
        dialogRef.current?.focus();
      } else if (event.shiftKey && document.activeElement === elements[0]) {
        event.preventDefault();
        elements[elements.length - 1].focus();
      } else if (!event.shiftKey && document.activeElement === elements[elements.length - 1]) {
        event.preventDefault();
        elements[0].focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', onKeyDown);
      if (previousFocus instanceof HTMLElement) previousFocus.focus();
    };
  }, [open]);
  if (!open) return null;
  const dialog = (
    <div
      className="app-dialog-enter fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-3 backdrop-blur-[2px] sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby={title ? titleId : undefined}
      aria-label={title ? undefined : 'Dialog'}
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose?.(); }}
    >
      <div ref={dialogRef} tabIndex={-1} className={`flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl outline-none dark:border-slate-800 dark:bg-slate-900 ${maxWidth}`}>
        <div className="flex items-start justify-between gap-4 px-5 py-4 border-b border-slate-100 dark:border-slate-800">
          <div>
            {title && <h2 id={titleId} className="text-base font-semibold text-slate-900 dark:text-white">{title}</h2>}
            {subtitle && <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{subtitle}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {footer && (
          <div className="px-5 py-3.5 border-t border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 flex flex-wrap items-center justify-end gap-2">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
  return typeof document !== 'undefined' ? createPortal(dialog, document.body) : dialog;
}

export function CollapsibleSection({ title, subtitle, defaultOpen = false, badge, children, className = '' }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className={`rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/30 ${className}`}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="w-full px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-100/60 dark:hover:bg-slate-800/40 rounded-xl transition"
      >
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">{title}</span>
            {badge}
          </div>
          {subtitle && <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">{subtitle}</p>}
        </div>
        {open ? (
          <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
        ) : (
          <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
        )}
      </button>
      {open && <div className="px-4 pb-4 pt-1 border-t border-slate-200/70 dark:border-slate-800">{children}</div>}
    </div>
  );
}

export function FriendlyErrorNotice({ error, showAdvanced = false, onDismiss }) {
  const [showTech, setShowTech] = useState(false);
  if (!error) return null;
  const info = typeof error === 'object' && error.title ? error : { title: 'Notice', message: String(error), actionHint: '', technicalDetail: '' };
  return (
    <div className="rounded-xl border border-rose-200 dark:border-rose-900/70 bg-rose-50/80 dark:bg-rose-950/40 px-4 py-3 text-xs text-rose-900 dark:text-rose-200">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600 dark:text-rose-400" />
          <div className="space-y-1">
            <div className="font-semibold">{info.title}</div>
            <p className="leading-relaxed opacity-90">{info.message}</p>
            {info.actionHint && (
              <p className="text-[11px] font-medium text-rose-800 dark:text-rose-300">
                Next step: {info.actionHint}
              </p>
            )}
            {showAdvanced && info.technicalDetail && (
              <div className="pt-1">
                <button
                  type="button"
                  onClick={() => setShowTech((s) => !s)}
                  className="text-[11px] underline text-rose-700 dark:text-rose-300 hover:no-underline"
                >
                  {showTech ? 'Hide Technical Details' : 'View Technical Details (Admin)'}
                </button>
                {showTech && (
                  <pre className="mt-1.5 rounded-lg bg-slate-900 text-slate-100 p-2 text-[10px] overflow-x-auto font-mono">
                    {info.technicalDetail}
                  </pre>
                )}
              </div>
            )}
          </div>
        </div>
        {onDismiss && (
          <button type="button" onClick={onDismiss} className="text-rose-500 hover:text-rose-700 p-0.5" aria-label="Dismiss message">
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    </div>
  );
}


