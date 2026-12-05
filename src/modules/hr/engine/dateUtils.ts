// Utilitas tanggal/waktu — semua perhitungan bisnis memakai WIB (UTC+7, tanpa DST).

const MS_MIN = 60_000;
export const WIB_OFFSET_MIN = 7 * 60;

export const pad2 = (n: number) => String(n).padStart(2, '0');

export interface WibParts {
  date: string;
  time: string;
  minutes: number;
  hour: number;
  dow: number; // 0=Minggu
}

export function toWib(iso: string): WibParts {
  const d = new Date(new Date(iso).getTime() + WIB_OFFSET_MIN * MS_MIN);
  const hour = d.getUTCHours();
  const min = d.getUTCMinutes();
  return {
    date: `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`,
    time: `${pad2(hour)}:${pad2(min)}`,
    minutes: hour * 60 + min,
    hour,
    dow: d.getUTCDay(),
  };
}

export function wibToIso(date: string, time: string): string {
  const t = time.length === 5 ? `${time}:00` : time;
  return new Date(`${date}T${t}+07:00`).toISOString();
}

export function parseDate(date: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

export function fmtDate(d: Date): string {
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

export const isDateStr = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(parseDate(s).getTime());
export const isTimeStr = (s: unknown): s is string => typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);

export function dowOf(date: string): number {
  return parseDate(date).getUTCDay();
}

export function addDays(date: string, n: number): string {
  const d = parseDate(date);
  d.setUTCDate(d.getUTCDate() + n);
  return fmtDate(d);
}

/** a - b dalam hari */
export function diffDays(a: string, b: string): number {
  return Math.round((parseDate(a).getTime() - parseDate(b).getTime()) / 86_400_000);
}

export function daysBetween(start: string, end: string): string[] {
  const out: string[] = [];
  for (let d = start, i = 0; d <= end && i < 800; d = addDays(d, 1), i++) out.push(d);
  return out;
}

export function mondayOf(date: string): string {
  const dow = dowOf(date);
  return addDays(date, dow === 0 ? -6 : 1 - dow);
}

/** Senin–Sabtu */
export function weekDates(monday: string): string[] {
  return [0, 1, 2, 3, 4, 5].map((i) => addDays(monday, i));
}

export const saturdayOf = (monday: string) => addDays(monday, 5);

export function todayWib(now: Date = new Date()): string {
  return toWib(now.toISOString()).date;
}

export function hhmmToMin(t: string): number {
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
}

export function minToHhmm(m: number): string {
  return `${pad2(Math.floor(m / 60))}:${pad2(m % 60)}`;
}

export function minutesBetween(isoA: string, isoB: string): number {
  return Math.round((new Date(isoB).getTime() - new Date(isoA).getTime()) / MS_MIN);
}

export function monthDates(ym: string): string[] {
  const first = `${ym}-01`;
  const d = parseDate(first);
  d.setUTCMonth(d.getUTCMonth() + 1);
  d.setUTCDate(0);
  return daysBetween(first, fmtDate(d));
}

export function addMonthsStr(date: string, n: number): string {
  const d = parseDate(date);
  d.setUTCMonth(d.getUTCMonth() + n);
  return fmtDate(d);
}

export function formatDuration(min: number): string {
  const m = Math.max(0, Math.round(min));
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (h && r) return `${h}j ${r}m`;
  if (h) return `${h}j`;
  return `${r}m`;
}

export const nowIso = () => new Date().toISOString();
