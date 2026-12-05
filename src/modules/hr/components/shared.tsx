import { useRef, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, Paperclip, Upload } from 'lucide-react';
import type { AttendanceStatus, Employee, HistoryEntry, OvertimeRequest, PayrollStatus } from '../types';
import { STATUS_META } from '../engine/AttendanceEngine';
import { addDays, mondayOf, saturdayOf } from '../engine/dateUtils';
import { fmtDateId, fmtDateTime, monthLabel } from '../utils/format';
import { Badge, Button, Input, Select, useToast } from '@/components/ui';
import { uploadFile, type UploadResult } from '../services/uploadService';
import { cn } from '@/utils/cn';

export function AttendanceBadge({ status, minutes }: { status: AttendanceStatus; minutes?: number }) {
  const m = STATUS_META[status];
  return <Badge tone={m.tone}>{m.label}{status === 'LATE' && minutes ? ` ${minutes}m` : ''}</Badge>;
}

export const PAYROLL_META: Record<PayrollStatus, { label: string; tone: 'gray' | 'blue' | 'amber' | 'green' }> = {
  DRAFT: { label: 'Draft', tone: 'gray' },
  REVIEW: { label: 'Review Owner', tone: 'amber' },
  APPROVED: { label: 'Disetujui', tone: 'blue' },
  PAID: { label: 'Dibayar', tone: 'green' },
};
export const PayrollBadge = ({ status }: { status: PayrollStatus }) => <Badge tone={PAYROLL_META[status].tone}>{PAYROLL_META[status].label}</Badge>;

export function OvertimeStateBadge({ r }: { r: OvertimeRequest }) {
  if (r.status === 'REJECTED') return <Badge tone="red">Ditolak</Badge>;
  if (r.status === 'PENDING') return <Badge tone="amber">Menunggu Owner</Badge>;
  if (r.verification === 'VERIFIED') return <Badge tone="green">Terverifikasi</Badge>;
  if (r.verification === 'REJECTED') return <Badge tone="red">Verifikasi Ditolak</Badge>;
  return <Badge tone="blue">Menunggu Verifikasi</Badge>;
}

export function EmployeeSelect({ employees, value, onChange, placeholder = 'Pilih karyawan…', activeOnly = true, disabled }: { employees: Employee[]; value: string; onChange: (v: string) => void; placeholder?: string; activeOnly?: boolean; disabled?: boolean }) {
  const list = activeOnly ? employees.filter((e) => e.active) : employees;
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled}>
      <option value="">{placeholder}</option>
      {list.map((e) => (
        <option key={e.id} value={e.id}>{e.code} — {e.fullName}</option>
      ))}
    </Select>
  );
}

/** Navigasi periode: hari / pekan (Senin–Sabtu) / bulan. */
export function PeriodNav({ mode, value, onChange, max }: { mode: 'day' | 'week' | 'month'; value: string; onChange: (v: string) => void; max?: string }) {
  const step = (dir: number) => {
    if (mode === 'day') onChange(addDays(value, dir));
    else if (mode === 'week') onChange(addDays(mondayOf(value), dir * 7));
    else {
      const [y, m] = value.split('-').map(Number);
      const d = new Date(Date.UTC(y, m - 1 + dir, 1));
      onChange(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
    }
  };
  const label = mode === 'day' ? fmtDateId(value, true) : mode === 'week' ? `${fmtDateId(mondayOf(value))} – ${fmtDateId(saturdayOf(mondayOf(value)))}` : monthLabel(value);
  return (
    <div className="flex items-center gap-1.5">
      <Button variant="secondary" size="sm" onClick={() => step(-1)} aria-label="Sebelumnya"><ChevronLeft className="h-4 w-4" /></Button>
      {mode === 'month' ? (
        <Input type="month" value={value} onChange={(e) => e.target.value && onChange(e.target.value)} className="w-40 py-1.5" max={max?.slice(0, 7)} />
      ) : (
        <Input type="date" value={value} onChange={(e) => e.target.value && onChange(e.target.value)} className="w-40 py-1.5" max={max} />
      )}
      <Button variant="secondary" size="sm" onClick={() => step(1)} aria-label="Berikutnya"><ChevronRight className="h-4 w-4" /></Button>
      <span className="ml-1 hidden text-sm font-medium text-slate-700 md:inline">{label}</span>
    </div>
  );
}

export function FileInput({ folder, onUploaded, accept = 'image/*,application/pdf', label = 'Pilih berkas', maxDim }: { folder: 'employees' | 'leave'; onUploaded: (r: UploadResult | null) => void; accept?: string; label?: string; maxDim?: number }) {
  const ref = useRef<HTMLInputElement>(null);
  const [name, setName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  return (
    <div className="flex items-center gap-2">
      <input
        ref={ref}
        type="file"
        accept={accept}
        className="hidden"
        onChange={async (e) => {
          const f = e.target.files?.[0];
          if (!f) return;
          setBusy(true);
          try {
            const r = await uploadFile(f, folder, { maxDim });
            setName(r.name);
            onUploaded(r);
          } catch (x) {
            toast.error((x as Error).message);
            onUploaded(null);
            setName(null);
          } finally {
            setBusy(false);
            if (ref.current) ref.current.value = '';
          }
        }}
      />
      <Button type="button" variant="secondary" size="sm" loading={busy} icon={<Upload className="h-3.5 w-3.5" />} onClick={() => ref.current?.click()}>{label}</Button>
      {name && <span className="flex min-w-0 items-center gap-1 text-xs text-slate-600"><Paperclip className="h-3 w-3 shrink-0" /><span className="truncate">{name}</span></span>}
    </div>
  );
}

export function HistoryTimeline({ items }: { items: HistoryEntry[] }) {
  if (!items?.length) return <p className="text-sm text-slate-400">Belum ada riwayat.</p>;
  return (
    <ol className="space-y-3 border-l border-slate-200 pl-4">
      {items.map((h, i) => (
        <li key={i} className="relative">
          <span className="absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full bg-kraft-500 ring-2 ring-white" />
          <p className="text-sm font-medium text-slate-800">{ACTION_LABEL[h.action] ?? h.action}</p>
          <p className="text-xs text-slate-500">{h.byName} · {fmtDateTime(h.at)}</p>
          {h.note && <p className="mt-0.5 text-xs text-slate-600">“{h.note}”</p>}
        </li>
      ))}
    </ol>
  );
}

const ACTION_LABEL: Record<string, string> = {
  REQUESTED: 'Diajukan',
  APPROVED: 'Disetujui',
  REJECTED: 'Ditolak',
  VERIFIED: 'Diverifikasi Admin',
  VERIFY_REJECTED: 'Verifikasi ditolak',
  CALCULATED: 'Dihitung',
  AUTO_CALCULATED: 'Dihitung otomatis (absensi Sabtu terverifikasi)',
  SUBMITTED: 'Diajukan ke Owner',
  RETURNED: 'Dikembalikan ke Draft',
  PAID: 'Pembayaran dicatat',
};

export function KeyVal({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn('min-w-0', className)}>
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className="mt-0.5 break-words text-sm font-medium text-slate-900">{children}</dd>
    </div>
  );
}

export function SearchInput({ value, onChange, placeholder = 'Cari…' }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  return <Input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} className="w-full sm:w-64" />;
}

export function SectionTitle({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <div className="mb-3 flex items-center justify-between gap-2">
      <h3 className="text-sm font-semibold text-slate-800">{children}</h3>
      {right}
    </div>
  );
}
