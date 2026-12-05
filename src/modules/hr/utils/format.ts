import { DAY_NAMES, MONTH_NAMES } from '../constants';
import { parseDate, toWib } from '../engine/dateUtils';

const nf = new Intl.NumberFormat('id-ID');

export const idr = (n: number | null | undefined) => `Rp ${nf.format(Math.round(n ?? 0))}`;
export const num = (n: number | null | undefined) => nf.format(n ?? 0);

export function fmtDateId(date?: string | null, withDay = false): string {
  if (!date) return '—';
  const d = parseDate(date.slice(0, 10));
  const base = `${String(d.getUTCDate()).padStart(2, '0')} ${MONTH_NAMES[d.getUTCMonth()].slice(0, 3)} ${d.getUTCFullYear()}`;
  return withDay ? `${DAY_NAMES[d.getUTCDay()]}, ${base}` : base;
}

export function fmtTime(iso?: string | null): string {
  if (!iso) return '—';
  return toWib(iso).time;
}

export function fmtDateTime(iso?: string | null): string {
  if (!iso) return '—';
  const w = toWib(iso);
  return `${fmtDateId(w.date)} ${w.time}`;
}

export function monthLabel(ym: string): string {
  const [y, m] = ym.split('-').map(Number);
  return `${MONTH_NAMES[m - 1]} ${y}`;
}

export function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((s) => s[0]?.toUpperCase())
    .join('');
}

export function errMsg(e: unknown): string {
  if (e instanceof Error) return e.message;
  return typeof e === 'string' ? e : 'Terjadi kesalahan tak terduga';
}
