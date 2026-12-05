import type { HrSettings, LeaveRequest, LeaveSubType, WorkSchedule } from '../types';
import { LEAVE_SUBTYPES, leaveDef } from '../constants';
import { addDays, addMonthsStr, daysBetween, diffDays } from './dateUtils';
import { getDayType } from './AttendanceEngine';

/**
 * LeaveEngine — menetapkan hak upah (persentase per tanggal) untuk izin/sakit/cuti
 * mengikuti UU 13/2003 Ps.79, 81, 82, 93 & PP 35/2021. Hasilnya disimpan sebagai snapshot
 * saat persetujuan sehingga payroll transparan dan tidak berubah di kemudian hari.
 */

export function leaveWorkingDates(startDate: string, endDate: string, schedule: WorkSchedule, holidays: Map<string, string>): string[] {
  return daysBetween(startDate, endDate).filter((d) => getDayType(d, schedule, holidays) === 'WORKDAY');
}

/** Panjang rantai sakit berturut-turut (hari kalender) sebelum startDate — untuk tingkat 100/75/50/25%. */
export function priorContinuousSickDays(approved: LeaveRequest[], startDate: string, schedule: WorkSchedule, holidays: Map<string, string>): number {
  const sick = new Set<string>();
  for (const r of approved) {
    if (r.type === 'SAKIT' && r.status === 'APPROVED' && r.endDate < startDate) daysBetween(r.startDate, r.endDate).forEach((d) => sick.add(d));
  }
  let d = addDays(startDate, -1);
  let count = 0;
  for (let guard = 0; guard < 400; guard++) {
    if (sick.has(d)) count++;
    else if (getDayType(d, schedule, holidays) === 'WORKDAY') break;
    d = addDays(d, -1);
  }
  return count;
}

export interface LeavePayResolution {
  workingDates: string[];
  byDate: Record<string, number>;
  paidDays: number;
  basis: string;
  warnings: string[];
}

export function resolveLeavePay(args: {
  subType: LeaveSubType;
  startDate: string;
  endDate: string;
  settings: HrSettings;
  schedule: WorkSchedule;
  holidays: Map<string, string>;
  priorSickDays?: number;
  annualUsedDays?: number;
  employeeStartDate?: string;
  hasAttachment?: boolean;
  overridePercent?: number | null;
}): LeavePayResolution {
  const def = leaveDef(args.subType);
  const dates = leaveWorkingDates(args.startDate, args.endDate, args.schedule, args.holidays);
  const byDate: Record<string, number> = {};
  const warnings: string[] = [];
  let basis = def.legalBasis;

  if (args.overridePercent != null) {
    dates.forEach((d) => (byDate[d] = args.overridePercent as number));
    basis = `Ditetapkan approver: ${args.overridePercent}% dari upah harian. Ketentuan baku: ${def.legalBasis}`;
  } else {
    switch (def.mode) {
      case 'SICK_TIER': {
        const prior = args.priorSickDays ?? 0;
        dates.forEach((d) => {
          const offset = prior + diffDays(d, args.startDate);
          const tier = args.settings.leave.sickPayTiers.find((t) => t.upToDays == null || offset < t.upToDays);
          byDate[d] = tier?.percent ?? 25;
        });
        if (!args.hasAttachment) {
          warnings.push('Surat keterangan dokter belum dilampirkan — hak upah sakit mensyaratkan bukti dokter. Lampirkan bukti, atau ubah jenis menjadi "tanpa surat dokter".');
        }
        if (prior > 0) basis += ` (rantai sakit sebelumnya ${prior} hari)`;
        break;
      }
      case 'SICK_NO_NOTE':
        dates.forEach((d) => (byDate[d] = args.settings.leave.sickWithoutNotePaidPercent));
        basis += ` — ${args.settings.leave.sickWithoutNotePaidPercent}% sesuai Pengaturan HR`;
        break;
      case 'PAID_FIXED':
      case 'MATERNITY': {
        const max = def.maxPaidDays ?? dates.length;
        dates.forEach((d, i) => (byDate[d] = i < max ? 100 : 0));
        if (dates.length > max) warnings.push(`Durasi ${dates.length} hari kerja melebihi hak berbayar ${max} hari — kelebihan hari tidak dibayar.`);
        if (def.mode === 'MATERNITY' && !args.hasAttachment) warnings.push('Lampirkan surat keterangan dokter/bidan.');
        break;
      }
      case 'ANNUAL': {
        const eligibleFrom = args.employeeStartDate ? addMonthsStr(args.employeeStartDate, 12) : null;
        const quota = Math.max(0, args.settings.leave.annualLeaveDays - (args.annualUsedDays ?? 0));
        dates.forEach((d, i) => {
          const eligible = !eligibleFrom || d >= eligibleFrom;
          byDate[d] = eligible && i < quota ? 100 : 0;
        });
        if (eligibleFrom && args.startDate < eligibleFrom) warnings.push(`Hak cuti tahunan baru timbul setelah 12 bulan bekerja (mulai ${eligibleFrom}).`);
        if (dates.length > quota) warnings.push(`Sisa kuota cuti tahunan ${quota} hari; kelebihan hari tidak dibayar.`);
        break;
      }
      case 'UNPAID':
        dates.forEach((d) => (byDate[d] = 0));
        break;
    }
  }
  const paidDays = dates.reduce((s, d) => s + (byDate[d] ?? 0) / 100, 0);
  if (dates.length === 0) warnings.push('Rentang tanggal tidak mencakup hari kerja.');
  return { workingDates: dates, byDate, paidDays, basis, warnings };
}

export const leaveTypeOf = (sub: LeaveSubType) => leaveDef(sub).type;
export const subTypesOf = (t: LeaveRequest['type']) => LEAVE_SUBTYPES.filter((l) => l.type === t);
