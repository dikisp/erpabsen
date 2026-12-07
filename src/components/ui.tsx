import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ButtonHTMLAttributes, type ChangeEvent, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { AlertTriangle, CheckCircle2, ChevronLeft, ChevronRight, Info, Loader2, X, XCircle, Inbox } from 'lucide-react';
import { cn } from '@/utils/cn';

/** Hook transisi enter/exit yang interruptible tanpa keyframe untuk Modal & Drawer. */
export function useAnimatedPresence(open: boolean, exitMs = 160) {
  const [mounted, setMounted] = useState(open);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (open) {
      setMounted(true);
      const raf = requestAnimationFrame(() => {
        void document.body.offsetHeight;
        setVisible(true);
      });
      return () => cancelAnimationFrame(raf);
    }
    setVisible(false);
    const t = setTimeout(() => setMounted(false), exitMs);
    return () => clearTimeout(t);
  }, [open, exitMs]);

  return { mounted, visible };
}

// ---------- Button ----------
type BtnVariant = 'primary' | 'accent' | 'secondary' | 'danger' | 'success' | 'ghost';
const BTN: Record<BtnVariant, string> = {
  primary: 'bg-navy-800 text-white hover:bg-navy-900 shadow-[0_1px_2px_rgba(11,20,40,0.22),inset_0_1px_0_rgba(255,255,255,0.12)]',
  accent: 'bg-kraft-600 text-white hover:bg-kraft-700 shadow-[0_1px_2px_rgba(180,71,9,0.22),inset_0_1px_0_rgba(255,255,255,0.18)]',
  secondary: 'bg-white text-slate-700 border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.04)] hover:bg-slate-50 hover:border-slate-300 dark:bg-slate-800/90 dark:text-slate-100 dark:border-white/10 dark:hover:bg-slate-800',
  danger: 'bg-red-600 text-white hover:bg-red-700 shadow-[0_1px_2px_rgba(185,28,28,0.22),inset_0_1px_0_rgba(255,255,255,0.12)]',
  success: 'bg-emerald-600 text-white hover:bg-emerald-700 shadow-[0_1px_2px_rgba(5,150,105,0.22),inset_0_1px_0_rgba(255,255,255,0.12)]',
  ghost: 'text-slate-600 hover:bg-slate-100/80 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-white',
};

export function Button({ variant = 'primary', size = 'md', loading, icon, className, children, disabled, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: BtnVariant; size?: 'sm' | 'md'; loading?: boolean; icon?: ReactNode }) {
  return (
    <button
      {...p}
      disabled={disabled || loading}
      className={cn('inline-flex select-none items-center justify-center gap-1.5 rounded-xl font-medium transition-[transform,background-color,border-color,color,box-shadow,opacity] duration-150 ease-[var(--ease-out)] active:scale-[0.96] disabled:active:scale-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-kraft-500 focus-visible:ring-offset-1 disabled:cursor-not-allowed disabled:opacity-50', size === 'sm' ? 'px-3 py-1.5 text-xs' : 'px-4 py-2 text-sm', BTN[variant], className)}
    >
      {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : icon}
      {children}
    </button>
  );
}

// ---------- Badge ----------
export type Tone = 'gray' | 'green' | 'red' | 'amber' | 'blue' | 'purple' | 'orange' | 'navy';
const TONES: Record<Tone, string> = {
  gray: 'bg-slate-100/90 text-slate-700 ring-slate-200/80',
  green: 'bg-emerald-50 text-emerald-700 ring-emerald-200/80',
  red: 'bg-red-50 text-red-700 ring-red-200/80',
  amber: 'bg-amber-50 text-amber-800 ring-amber-200/80',
  blue: 'bg-sky-50 text-sky-700 ring-sky-200/80',
  purple: 'bg-violet-50 text-violet-700 ring-violet-200/80',
  orange: 'bg-orange-50 text-orange-700 ring-orange-200/80',
  navy: 'bg-navy-800 text-white ring-navy-800',
};
export function Badge({ tone = 'gray', children, className }: { tone?: Tone; children: ReactNode; className?: string }) {
  return <span className={cn('inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-0.5 text-[11px] font-semibold ring-1 ring-inset', TONES[tone], className)}>{children}</span>;
}

export const APPROVAL_TONE = { PENDING: 'amber', APPROVED: 'green', REJECTED: 'red' } as const;
export const APPROVAL_LABEL = { PENDING: 'Menunggu', APPROVED: 'Disetujui', REJECTED: 'Ditolak' } as const;
export function ApprovalBadge({ status }: { status: keyof typeof APPROVAL_TONE }) {
  return <Badge tone={APPROVAL_TONE[status]}>{APPROVAL_LABEL[status]}</Badge>;
}

// ---------- Layout ----------
export function Card({ children, className, pad = true }: { children: ReactNode; className?: string; pad?: boolean }) {
  return <div className={cn('ui-surface rounded-2xl', pad && 'p-5 sm:p-6', className)}>{children}</div>;
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        <h1 className="text-2xl font-semibold tracking-[-0.02em] text-slate-900 sm:text-[26px]">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-slate-500">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function StatCard({ label, value, hint, icon, tone = 'navy' }: { label: string; value: ReactNode; hint?: ReactNode; icon?: ReactNode; tone?: 'navy' | 'green' | 'amber' | 'red' | 'blue' | 'purple' | 'kraft' }) {
  const bg = {
    navy: 'bg-slate-100 text-slate-700 ring-slate-900/[0.06]',
    green: 'bg-emerald-50 text-emerald-600 ring-emerald-600/15',
    amber: 'bg-amber-50 text-amber-600 ring-amber-600/15',
    red: 'bg-red-50 text-red-600 ring-red-600/15',
    blue: 'bg-sky-50 text-sky-600 ring-sky-600/15',
    purple: 'bg-violet-50 text-violet-600 ring-violet-600/15',
    kraft: 'bg-kraft-50 text-kraft-600 ring-kraft-600/15',
  }[tone];
  return (
    <Card className="flex items-start justify-between gap-3.5" pad={false}>
      <div className="flex w-full items-start justify-between gap-3.5 p-5">
        <div className="min-w-0">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">{label}</p>
          <p className="mt-2 truncate text-2xl font-semibold tracking-tight text-slate-900 tabular-nums sm:text-[26px]">{value}</p>
          {hint && <p className="mt-1 text-xs text-slate-500">{hint}</p>}
        </div>
        {icon && <div className={cn('flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ring-1 ring-inset', bg)}>{icon}</div>}
      </div>
    </Card>
  );
}

export function Alert({ tone = 'info', title, children, className }: { tone?: 'info' | 'warning' | 'error' | 'success'; title?: string; children?: ReactNode; className?: string }) {
  const m = {
    info: ['bg-sky-50/80 border-sky-200/80 text-sky-950', <Info key="i" className="h-4 w-4 text-sky-600" />],
    warning: ['bg-amber-50/80 border-amber-200/80 text-amber-950', <AlertTriangle key="i" className="h-4 w-4 text-amber-600" />],
    error: ['bg-red-50/80 border-red-200/80 text-red-950', <XCircle key="i" className="h-4 w-4 text-red-600" />],
    success: ['bg-emerald-50/80 border-emerald-200/80 text-emerald-950', <CheckCircle2 key="i" className="h-4 w-4 text-emerald-600" />],
  }[tone];
  return (
    <div className={cn('flex gap-3 rounded-xl border p-3.5 text-sm', m[0] as string, className)}>
      <span className="mt-0.5 shrink-0">{m[1]}</span>
      <div className="min-w-0">
        {title && <p className="font-semibold">{title}</p>}
        {children && <div className={cn(title && 'mt-0.5', 'text-[13px] leading-relaxed')}>{children}</div>}
      </div>
    </div>
  );
}

export function Spinner({ label = 'Memuat data…' }: { label?: string }) {
  return (
    <div className="flex items-center justify-center gap-2 py-12 text-sm text-slate-500">
      <Loader2 className="h-4 w-4 animate-spin" /> {label}
    </div>
  );
}

export function EmptyState({ title, hint, action, icon }: { title: string; hint?: string; action?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-4 py-12 text-center">
      <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-100 text-slate-400 ring-1 ring-inset ring-slate-900/[0.05]">{icon ?? <Inbox className="h-6 w-6" />}</div>
      <p className="font-semibold text-slate-700">{title}</p>
      {hint && <p className="mt-1 max-w-sm text-sm text-slate-500">{hint}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function Avatar({ name, src, size = 36 }: { name: string; src?: string | null; size?: number }) {
  const ini = name.split(/\s+/).filter(Boolean).slice(0, 2).map((s) => s[0]?.toUpperCase()).join('');
  const hue = [...name].reduce((a, c) => a + c.charCodeAt(0), 0) % 360;
  if (src) return <img src={src} alt={name} style={{ width: size, height: size }} className="shrink-0 rounded-full object-cover outline outline-1 -outline-offset-1 outline-black/10" />;
  return (
    <div style={{ width: size, height: size, background: `hsl(${hue} 55% 92%)`, color: `hsl(${hue} 50% 30%)`, fontSize: size * 0.38 }} className="flex shrink-0 items-center justify-center rounded-full font-semibold ring-1 ring-inset ring-black/[0.06]">
      {ini}
    </div>
  );
}

// ---------- Tabs (Segmented Pill ala Apple) ----------
export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: { key: T; label: string; count?: number }[]; value: T; onChange: (k: T) => void }) {
  const btnRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [pill, setPill] = useState<{ left: number; width: number; ready: boolean }>({ left: 0, width: 0, ready: false });

  useEffect(() => {
    const el = btnRefs.current[value];
    if (!el) return;
    setPill({ left: el.offsetLeft, width: el.offsetWidth, ready: true });
  }, [value, tabs]);

  return (
    <div className="scroll-thin mb-5 overflow-x-auto">
      <div className="relative inline-flex min-w-max items-center gap-0.5 rounded-xl bg-slate-200/70 p-1 ring-1 ring-inset ring-slate-900/[0.05] dark:bg-slate-800/80 dark:ring-white/[0.06]">
        {pill.ready && (
          <span
            aria-hidden="true"
            style={{ width: pill.width, transform: `translateX(${pill.left - 4}px)` }}
            className="pointer-events-none absolute bottom-1 left-1 top-1 rounded-lg bg-white shadow-[0_1px_3px_rgba(15,23,42,0.08),0_0_0_1px_rgba(15,23,42,0.04)] transition-[transform,width] duration-200 ease-[var(--ease-out)] dark:bg-slate-700 dark:shadow-[0_1px_3px_rgba(0,0,0,0.35)]"
          />
        )}
        {tabs.map((t) => {
          const active = value === t.key;
          return (
            <button
              key={t.key}
              ref={(el) => {
                btnRefs.current[t.key] = el;
              }}
              onClick={() => onChange(t.key)}
              className={cn(
                'relative z-10 flex select-none items-center gap-1.5 whitespace-nowrap rounded-lg px-3.5 py-1.5 text-sm font-medium transition-[color,transform] duration-150 ease-[var(--ease-out)] active:scale-[0.97]',
                active
                  ? (pill.ready ? 'text-slate-900 dark:text-white' : 'bg-white text-slate-900 shadow-sm dark:bg-slate-700 dark:text-white')
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100',
              )}
            >
              {t.label}
              {t.count != null && t.count > 0 && (
                <span className={cn('rounded-full px-1.5 py-0.2 text-[11px] font-semibold tabular-nums transition-colors duration-150', active ? 'bg-kraft-100 text-kraft-700 dark:bg-kraft-500/20 dark:text-kraft-300' : 'bg-white/80 text-slate-600 dark:bg-slate-700/80 dark:text-slate-300')}>
                  {t.count}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ---------- Tabel ----------
export function Table({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn('scroll-thin overflow-x-auto rounded-xl border border-slate-200/75 bg-white dark:border-white/[0.08] dark:bg-[#131a29]', className)}>
      <table className="w-full min-w-[640px] text-left text-sm">{children}</table>
    </div>
  );
}
export const Th = ({ children, className, right }: { children?: ReactNode; className?: string; right?: boolean }) => (
  <th className={cn('whitespace-nowrap border-b border-slate-200/80 bg-slate-50/90 px-3.5 py-2.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:border-white/[0.08] dark:bg-slate-800/70 dark:text-slate-400', right && 'text-right', className)}>{children}</th>
);
export const Td = ({ children, className, right, colSpan }: { children?: ReactNode; className?: string; right?: boolean; colSpan?: number }) => (
  <td colSpan={colSpan} className={cn('border-b border-slate-100 px-3.5 py-3 align-middle text-slate-700 dark:border-white/[0.06] dark:text-slate-200', right && 'text-right tabular-nums', className)}>{children}</td>
);

// ---------- Form ----------
const inputCls = 'w-full rounded-xl border border-slate-300/90 bg-white px-3.5 py-2 text-sm text-slate-900 shadow-[inset_0_1px_2px_rgba(15,23,42,0.03)] placeholder:text-slate-400 transition-[border-color,box-shadow,background-color] duration-150 ease-[var(--ease-out)] focus:border-kraft-500 focus:outline-none focus:ring-[3px] focus:ring-kraft-500/15 disabled:bg-slate-50 disabled:text-slate-500 dark:border-white/15 dark:bg-slate-900/80 dark:text-slate-100 dark:placeholder:text-slate-500 dark:disabled:bg-slate-800/60 dark:disabled:text-slate-500';

export function Field({ label, hint, error, required, children, className }: { label: string; hint?: string; error?: string; required?: boolean; children: ReactNode; className?: string }) {
  return (
    <label className={cn('block', className)}>
      <span className="mb-1 block text-xs font-medium text-slate-600">
        {label} {required && <span className="text-red-500">*</span>}
      </span>
      {children}
      {hint && !error && <span className="mt-1 block text-xs text-slate-400">{hint}</span>}
      {error && <span className="mt-1 block text-xs text-red-600">{error}</span>}
    </label>
  );
}
const HOURS_24 = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'));
const MINS_60 = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0'));

function Time24Input({ className, value, onChange, disabled, required }: Pick<InputHTMLAttributes<HTMLInputElement>, 'className' | 'value' | 'onChange' | 'disabled' | 'required'>) {
  const str = typeof value === 'string' ? value : '';
  const valid = /^\d{2}:\d{2}/.test(str);
  const hh = valid ? str.slice(0, 2) : '';
  const mm = valid ? str.slice(3, 5) : '';
  const emit = (next: string) => onChange?.({ target: { value: next } } as ChangeEvent<HTMLInputElement>);
  return (
    <div className={cn(inputCls, 'flex items-center gap-1 px-2 py-1.5 tabular-nums', disabled && 'bg-slate-50 text-slate-500', className)}>
      <select
        aria-label="Jam (24 jam)"
        value={hh}
        disabled={disabled}
        required={required}
        onChange={(e) => {
          const h = e.target.value;
          emit(h ? `${h}:${mm || '00'}` : '');
        }}
        className="w-full cursor-pointer bg-transparent text-center text-sm focus:outline-none disabled:cursor-not-allowed"
      >
        <option value="">--</option>
        {HOURS_24.map((h) => <option key={h} value={h}>{h}</option>)}
      </select>
      <span className="font-semibold text-slate-400">:</span>
      <select
        aria-label="Menit"
        value={mm}
        disabled={disabled}
        required={required}
        onChange={(e) => {
          const m = e.target.value;
          emit(m ? `${hh || '00'}:${m}` : '');
        }}
        className="w-full cursor-pointer bg-transparent text-center text-sm focus:outline-none disabled:cursor-not-allowed"
      >
        <option value="">--</option>
        {MINS_60.map((m) => <option key={m} value={m}>{m}</option>)}
      </select>
    </div>
  );
}

export const Input = ({ className, type, ...p }: InputHTMLAttributes<HTMLInputElement>) =>
  type === 'time' ? <Time24Input className={className} {...p} /> : <input type={type} {...p} className={cn(inputCls, className)} />;
export const Select = ({ className, children, ...p }: SelectHTMLAttributes<HTMLSelectElement>) => (
  <select {...p} className={cn(inputCls, 'pr-8', className)}>
    {children}
  </select>
);
export const Textarea = ({ className, ...p }: TextareaHTMLAttributes<HTMLTextAreaElement>) => <textarea rows={3} {...p} className={cn(inputCls, className)} />;

export function Checkbox({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; disabled?: boolean }) {
  return (
    <label className={cn('flex cursor-pointer items-start gap-2 text-sm text-slate-700', disabled && 'cursor-not-allowed opacity-60')}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} className="mt-0.5 h-4 w-4 rounded border-slate-300 text-kraft-600 transition-[background-color,border-color,box-shadow,transform] duration-150 ease-[var(--ease-out)] active:scale-95 focus:ring-kraft-500" />
      <span>{label}</span>
    </label>
  );
}

// ---------- Modal ----------
export function Modal({ open, onClose, title, subtitle, children, footer, size = 'md' }: { open: boolean; onClose: () => void; title: string; subtitle?: ReactNode; children: ReactNode; footer?: ReactNode; size?: 'sm' | 'md' | 'lg' | 'xl' }) {
  const { mounted, visible } = useAnimatedPresence(open, 140);
  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', h);
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', h);
      document.body.style.overflow = '';
    };
  }, [open, onClose]);
  if (!mounted) return null;
  const w = { sm: 'sm:max-w-md', md: 'sm:max-w-xl', lg: 'sm:max-w-3xl', xl: 'sm:max-w-5xl' }[size];
  return (
    <div
      className={cn('no-print fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4', visible ? 'pointer-events-auto' : 'pointer-events-none')}
      role="dialog"
      aria-modal="true"
    >
      <div
        className={cn('absolute inset-0 bg-slate-950/35 backdrop-blur-[2px] transition-opacity ease-[var(--ease-out)]', visible ? 'opacity-100 duration-[180ms]' : 'opacity-0 duration-[130ms]')}
        onClick={onClose}
      />
      <div
        className={cn(
          'relative flex max-h-[92vh] w-full origin-center flex-col rounded-t-3xl bg-white shadow-[0_24px_64px_rgba(15,23,42,0.22),0_0_0_1px_rgba(15,23,42,0.06)] transition-[transform,opacity] ease-[var(--ease-out)] dark:bg-[#131a29] dark:shadow-[0_24px_64px_rgba(0,0,0,0.55),0_0_0_1px_rgba(255,255,255,0.1)] sm:rounded-2xl',
          visible ? 'translate-y-0 scale-100 opacity-100 duration-[180ms]' : 'translate-y-4 opacity-0 duration-[130ms] sm:translate-y-0 sm:scale-[0.97]',
          w,
        )}
      >
        <div className="flex items-start justify-between gap-3 border-b border-slate-200/80 px-6 py-4 dark:border-white/[0.08]">
          <div className="min-w-0">
            <h2 className="text-base font-semibold tracking-tight text-slate-900 dark:text-white">{title}</h2>
            {subtitle && <p className="mt-0.5 text-sm text-slate-500 dark:text-slate-400">{subtitle}</p>}
          </div>
          <button onClick={onClose} aria-label="Tutup" className="rounded-xl p-1.5 text-slate-400 transition-[transform,background-color,color] duration-150 ease-[var(--ease-out)] hover:bg-slate-100 hover:text-slate-700 active:scale-[0.96] dark:hover:bg-white/10 dark:hover:text-white">
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="scroll-thin flex-1 overflow-y-auto overscroll-contain px-6 py-5">{children}</div>
        {footer && <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-200/80 bg-slate-50/75 px-6 py-3.5 dark:border-white/[0.08] dark:bg-slate-900/60 sm:rounded-b-2xl">{footer}</div>}
      </div>
    </div>
  );
}

/** Drawer sisi kanan (detail profil). */
export function Drawer({ open, onClose, title, children, footer }: { open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode }) {
  const { mounted, visible } = useAnimatedPresence(open, 170);
  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', h);
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', h);
      document.body.style.overflow = '';
    };
  }, [open, onClose]);
  if (!mounted) return null;
  return (
    <div className={cn('no-print fixed inset-0 z-50 flex justify-end', visible ? 'pointer-events-auto' : 'pointer-events-none')}>
      <div
        className={cn('absolute inset-0 bg-slate-950/30 backdrop-blur-[2px] transition-opacity ease-[var(--ease-out)]', visible ? 'opacity-100 duration-[200ms]' : 'opacity-0 duration-[150ms]')}
        onClick={onClose}
      />
      <div
        className={cn(
          'relative flex h-full w-full max-w-lg flex-col bg-white shadow-[-16px_0_48px_rgba(15,23,42,0.16)] transition-transform ease-[var(--ease-drawer)] dark:bg-[#131a29] dark:shadow-[-16px_0_48px_rgba(0,0,0,0.55)]',
          visible ? 'translate-x-0 duration-[240ms]' : 'translate-x-full duration-[160ms]',
        )}
      >
        <div className="flex items-center justify-between border-b border-slate-200/80 px-6 py-4 dark:border-white/[0.08]">
          <h2 className="text-base font-semibold tracking-tight text-slate-900 dark:text-white">{title}</h2>
          <button onClick={onClose} aria-label="Tutup" className="rounded-xl p-1.5 text-slate-400 transition-[transform,background-color,color] duration-150 ease-[var(--ease-out)] hover:bg-slate-100 hover:text-slate-700 active:scale-[0.96] dark:hover:bg-white/10 dark:hover:text-white">
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="scroll-thin flex-1 overflow-y-auto overscroll-contain p-6">{children}</div>
        {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-slate-200/80 bg-slate-50/75 px-6 py-3.5 dark:border-white/[0.08] dark:bg-slate-900/60">{footer}</div>}
      </div>
    </div>
  );
}

// ---------- Toast ----------
interface ToastItem {
  id: number;
  tone: 'success' | 'error' | 'info';
  text: string;
  exiting?: boolean;
}
const ToastCtx = createContext<{ push: (tone: ToastItem['tone'], text: string) => void }>({ push: () => undefined });

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const idRef = useRef(0);
  const push = useCallback((tone: ToastItem['tone'], text: string) => {
    const id = ++idRef.current;
    const dur = tone === 'error' ? 7000 : 4000;
    setItems((s) => [...s, { id, tone, text }]);
    setTimeout(() => setItems((s) => s.map((x) => (x.id === id ? { ...x, exiting: true } : x))), dur);
    setTimeout(() => setItems((s) => s.filter((x) => x.id !== id)), dur + 160);
  }, []);
  return (
    <ToastCtx.Provider value={useMemo(() => ({ push }), [push])}>
      {children}
      <div className="no-print pointer-events-none fixed inset-x-0 bottom-4 z-[60] flex flex-col items-center gap-2 px-4">
        {items.map((t) => (
          <div key={t.id} data-exiting={t.exiting ? 'true' : undefined} className={cn('ui-toast pointer-events-auto flex max-w-md items-start gap-2.5 rounded-xl px-4 py-3 text-sm text-white shadow-xl ring-1 ring-inset ring-white/15', t.tone === 'success' ? 'bg-emerald-600' : t.tone === 'error' ? 'bg-red-600' : 'bg-slate-900/95 backdrop-blur-md')}>
            {t.tone === 'success' ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" /> : t.tone === 'error' ? <XCircle className="mt-0.5 h-4 w-4 shrink-0" /> : <Info className="mt-0.5 h-4 w-4 shrink-0" />}
            <span>{t.text}</span>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

export function useToast() {
  const { push } = useContext(ToastCtx);
  return useMemo(() => ({ success: (m: string) => push('success', m), error: (m: string) => push('error', m), info: (m: string) => push('info', m) }), [push]);
}

/** Jalankan aksi async dengan loading + toast. */
export function useAction() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = useCallback(
    async <T,>(fn: () => Promise<T>, successMsg?: string): Promise<T | undefined> => {
      setBusy(true);
      try {
        const r = await fn();
        if (successMsg) toast.success(successMsg);
        return r;
      } catch (e) {
        toast.error(e instanceof Error ? e.message : 'Terjadi kesalahan');
        return undefined;
      } finally {
        setBusy(false);
      }
    },
    [toast],
  );
  return { busy, run };
}

export function ConfirmModal({ open, title, message, confirmLabel = 'Ya, lanjutkan', danger, busy, onConfirm, onClose }: { open: boolean; title: string; message: ReactNode; confirmLabel?: string; danger?: boolean; busy?: boolean; onConfirm: () => void; onClose: () => void }) {
  return (
    <Modal open={open} onClose={onClose} title={title} size="sm" footer={<><Button variant="secondary" onClick={onClose}>Batal</Button><Button variant={danger ? 'danger' : 'primary'} loading={busy} onClick={onConfirm}>{confirmLabel}</Button></>}>
      <div className="text-sm text-slate-600">{message}</div>
    </Modal>
  );
}

// ---------- Pagination ----------
export function usePagination<T>(items: T[], pageSize = 10) {
  const [page, setPage] = useState(1);
  const totalPages = Math.max(1, Math.ceil(items.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const sliced = useMemo(
    () => items.slice((safePage - 1) * pageSize, safePage * pageSize),
    [items, safePage, pageSize],
  );
  return { page: safePage, setPage, totalPages, total: items.length, pageSize, sliced };
}

export function Pagination({
  page,
  total,
  pageSize = 10,
  onChange,
  className,
}: {
  page: number;
  total: number;
  pageSize?: number;
  onChange: (page: number) => void;
  className?: string;
}) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  if (total <= pageSize) return null;

  const start = (page - 1) * pageSize + 1;
  const end = Math.min(page * pageSize, total);

  const pages: (number | '...')[] = [];
  for (let i = 1; i <= totalPages; i++) {
    if (i === 1 || i === totalPages || Math.abs(i - page) <= 1) {
      pages.push(i);
    } else if (pages[pages.length - 1] !== '...') {
      pages.push('...');
    }
  }

  return (
    <div className={cn('flex flex-col gap-2 border-t border-slate-200 px-4 py-3 text-xs text-slate-500 sm:flex-row sm:items-center sm:justify-between', className)}>
      <span>
        Menampilkan <b className="text-slate-700">{start}–{end}</b> dari <b className="text-slate-700">{total}</b> data
      </span>
      <div className="flex flex-wrap items-center gap-1">
        <Button size="sm" variant="secondary" disabled={page <= 1} onClick={() => onChange(page - 1)} aria-label="Halaman sebelumnya" icon={<ChevronLeft className="h-3.5 w-3.5" />}>
          Prev
        </Button>
        {pages.map((p, idx) =>
          p === '...' ? (
            <span key={`dots-${idx}`} className="px-1.5 text-slate-400">…</span>
          ) : (
            <button
              key={p}
              type="button"
              onClick={() => onChange(p)}
              className={cn(
                'min-w-[28px] rounded-lg px-2 py-1 text-xs font-medium transition-[transform,background-color,border-color,color] duration-150 ease-[var(--ease-out)] active:scale-[0.96]',
                p === page ? 'bg-navy-800 text-white shadow-sm' : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50',
              )}
            >
              {p}
            </button>
          ),
        )}
        <Button size="sm" variant="secondary" disabled={page >= totalPages} onClick={() => onChange(page + 1)} aria-label="Halaman berikutnya">
          Next <ChevronRight className="h-3.5 w-3.5" />
        </Button>
      </div>
    </div>
  );
}
