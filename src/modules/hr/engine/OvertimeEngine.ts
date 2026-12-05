import type { DayType, HrSettings, OvertimeRequest, OvertimeTier } from '../types';
import { mondayOf } from './dateUtils';

/**
 * OvertimeEngine — perhitungan upah lembur (PP 35/2021 & Kepmenakertrans 102/2004).
 * Seluruh angka (pembagi 173, faktor 25, tarif pengali, batas jam) berasal dari HrSettings
 * sehingga dapat disesuaikan bila regulasi/kebijakan berubah.
 */

export interface OvertimeSegment {
  label: string;
  minutes: number;
  multiplier: number;
  amount: number;
}

export interface OvertimeResult {
  dayType: DayType;
  payableMinutes: number;
  hourlyRate: number;
  segments: OvertimeSegment[];
  total: number;
  basis: string;
  warnings: string[];
}

/** Upah sejam = (upah sehari × faktor) / 173 */
export function hourlyWage(dailyWage: number, s: HrSettings): number {
  return (dailyWage * s.overtime.dailyToMonthlyFactor) / s.overtime.monthlyDivisor;
}

export function payableMinutes(verifiedMinutes: number, plannedMinutes: number, s: HrSettings): number {
  const capped = s.overtime.capToApproved ? Math.min(verifiedMinutes, plannedMinutes) : verifiedMinutes;
  return capped < s.overtime.minMinutes ? 0 : Math.max(0, Math.round(capped));
}

function tierLabel(prev: number, t: OvertimeTier): string {
  return t.upToHours == null ? `jam ke-${prev + 1} dst.` : prev === 0 && t.upToHours === 1 ? 'jam ke-1' : `jam ke-${prev + 1}${t.upToHours - prev > 1 ? `–${t.upToHours}` : ''}`;
}

export function calculateOvertime(args: { dailyWage: number; dayType: DayType; minutes: number; settings: HrSettings }): OvertimeResult {
  const { dailyWage, dayType, minutes, settings } = args;
  const tiers = dayType === 'WORKDAY' ? settings.overtime.workdayTiers : settings.overtime.restDayTiers;
  const hourly = hourlyWage(dailyWage, settings);
  const warnings: string[] = [];
  const segments: OvertimeSegment[] = [];
  let remaining = Math.max(0, minutes);
  let consumed = 0;
  let prevHours = 0;
  for (const t of tiers) {
    if (remaining <= 0) break;
    const limit = t.upToHours == null ? Infinity : t.upToHours * 60;
    const seg = Math.min(remaining, limit - consumed);
    if (seg > 0) {
      segments.push({ label: `${tierLabel(prevHours, t)} × ${t.multiplier}`, minutes: seg, multiplier: t.multiplier, amount: Math.round((seg / 60) * hourly * t.multiplier) });
      consumed += seg;
      remaining -= seg;
    }
    prevHours = t.upToHours ?? prevHours;
  }
  if (dailyWage <= 0) warnings.push('Upah harian karyawan belum diisi.');
  const dayLabel = dayType === 'WORKDAY' ? 'hari kerja' : dayType === 'HOLIDAY' ? 'hari libur resmi' : 'hari istirahat mingguan';
  const basis = `Lembur ${dayLabel}: upah sejam = Rp ${Math.round(hourly).toLocaleString('id-ID')} (upah harian × ${settings.overtime.dailyToMonthlyFactor} ÷ ${settings.overtime.monthlyDivisor})`;
  return { dayType, payableMinutes: minutes, hourlyRate: hourly, segments, total: segments.reduce((s, x) => s + x.amount, 0), basis, warnings };
}

/** Peringatan batas lembur (PP 35/2021 Ps.26: maks 4 jam/hari & 18 jam/minggu). */
export function overtimeLimitWarnings(args: {
  employeeId: string;
  date: string;
  plannedMinutes: number;
  dayType: DayType;
  existing: OvertimeRequest[];
  settings: HrSettings;
  excludeId?: string;
}): string[] {
  const { settings: s } = args;
  const out: string[] = [];
  const mine = args.existing.filter((r) => r.employeeId === args.employeeId && r.status !== 'REJECTED' && r.id !== args.excludeId);
  const dayMin = mine.filter((r) => r.date === args.date).reduce((a, r) => a + r.plannedMinutes, 0) + args.plannedMinutes;
  if (args.dayType === 'WORKDAY' && dayMin > s.overtime.maxHoursPerDay * 60) {
    out.push(`Total lembur hari itu ${(dayMin / 60).toFixed(1)} jam melebihi batas ${s.overtime.maxHoursPerDay} jam/hari.`);
  }
  const wk = mondayOf(args.date);
  const weekMin = mine.filter((r) => mondayOf(r.date) === wk).reduce((a, r) => a + r.plannedMinutes, 0) + args.plannedMinutes;
  if (weekMin > s.overtime.maxHoursPerWeek * 60) {
    out.push(`Total lembur minggu ini ${(weekMin / 60).toFixed(1)} jam melebihi batas ${s.overtime.maxHoursPerWeek} jam/minggu.`);
  }
  return out;
}
