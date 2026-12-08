import type {
  AttendanceRecord,
  Department,
  Employee,
  Holiday,
  HrSettings,
  LeaveRequest,
  OvertimeRequest,
  PayrollAdjustment,
  PayrollDay,
  PayrollLine,
  PayrollRecord,
  PayrollRun,
  PayrollStatus,
  WageChange,
  WorkSchedule,
} from '../types';
import { addDays, formatDuration, saturdayOf, toWib, weekDates, wibToIso } from './dateUtils';
import { getDayType, holidayMap, netWorkMinutes, STATUS_META } from './AttendanceEngine';
import { calculateOvertime, payableMinutes } from './OvertimeEngine';
import { leaveDef } from '../constants';

/**
 * PayrollEngine — SATU-SATUNYA pusat perhitungan gaji mingguan HOMYPACK (Senin–Sabtu).
 *
 *   Gaji Pokok     = Σ (Upah Harian pada tanggal tsb × Hak Bayar Hari tsb)
 *   Total Pendapatan = Gaji Pokok + Lembur + Tunjangan + Bonus + Insentif
 *   Gaji Bersih    = Total Pendapatan − Potongan yang sah
 *
 * Fungsi murni & deterministik: dipakai oleh UI (pratinjau) maupun Cloud Functions (otoritatif).
 */

export interface PayrollInput {
  periodStart: string; // Senin
  employees: Employee[];
  departments: Department[];
  records: AttendanceRecord[];
  leaves: LeaveRequest[];
  overtimes: OvertimeRequest[];
  adjustments: PayrollAdjustment[];
  settings: HrSettings;
  schedule: WorkSchedule;
  holidays: Holiday[];
  nowIso: string;
}

export interface PayrollCalculation {
  runId: string;
  periodStart: string;
  periodEnd: string;
  records: PayrollRecord[];
  totals: Pick<PayrollRun, 'employeeCount' | 'totalBase' | 'totalOvertime' | 'totalAllowance' | 'totalBonus' | 'totalIncentive' | 'totalGross' | 'totalDeductions' | 'totalNet'>;
  saturdayVerified: boolean;
  blockers: string[];
  warnings: string[];
}

export const payrollRunId = (periodStart: string) => `PR-${periodStart}`;

/** Upah harian yang berlaku pada tanggal tertentu (berdasar histori upah). */
export function wageOn(emp: Pick<Employee, 'dailyWage' | 'wageHistory'>, date: string): number {
  const hist = [...(emp.wageHistory ?? [])].sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate));
  if (!hist.length) return emp.dailyWage;
  let w: WageChange = hist[0];
  for (const h of hist) if (h.effectiveDate <= date) w = h;
  return w.dailyWage;
}

const isEmployedDuring = (e: Employee, start: string, end: string) => e.startDate <= end && (e.endDate ? e.endDate >= start : e.active);

export function calculatePayroll(input: PayrollInput): PayrollCalculation {
  const { periodStart, settings, schedule } = input;
  const periodEnd = saturdayOf(periodStart);
  const runId = payrollRunId(periodStart);
  const holidays = holidayMap(input.holidays);
  const dates = weekDates(periodStart);
  const otFrom = addDays(periodStart, -1); // Minggu sebelum periode → lembur hari istirahat dibayar pekan berikutnya
  const deptName = new Map(input.departments.map((d) => [d.id, d.name]));
  const rec = new Map(input.records.map((r) => [`${r.employeeId}|${r.date}`, r]));
  const employees = input.employees.filter((e) => isEmployedDuring(e, periodStart, periodEnd)).sort((a, b) => a.code.localeCompare(b.code));
  const blockers: string[] = [];
  const warnings: string[] = [];

  // ---- Status kesiapan Sabtu (boleh dihitung & dibayar mulai Sabtu pagi) ----
  const nowDate = toWib(input.nowIso).date;
  const satType = getDayType(periodEnd, schedule, holidays);
  let saturdayVerified = true;
  if (nowDate < periodEnd) {
    saturdayVerified = false;
    blockers.push(`Periode payroll baru dapat difinalisasi mulai hari Sabtu ${periodEnd}.`);
  } else if (satType === 'WORKDAY') {
    const end = wibToIso(periodEnd, schedule.endTime);
    if (input.nowIso < end) {
      saturdayVerified = false;
      warnings.push(`Jam kerja Sabtu ${periodEnd} (${schedule.endTime} WIB) belum selesai — payroll tetap dapat dihitung & diproses mulai Sabtu pagi.`);
    }
    const need = employees.filter((e) => e.startDate <= periodEnd && (!e.endDate || e.endDate >= periodEnd));
    const missing = need.filter((e) => !rec.get(`${e.id}|${periodEnd}`));
    const unverified = need.filter((e) => rec.get(`${e.id}|${periodEnd}`) && !rec.get(`${e.id}|${periodEnd}`)!.verified);
    if (missing.length || unverified.length) {
      saturdayVerified = false;
      warnings.push(`Absensi Sabtu ${periodEnd} belum seluruhnya diverifikasi (${missing.length} belum diproses, ${unverified.length} belum diverifikasi).`);
    }
  }

  const out: PayrollRecord[] = [];
  for (const emp of employees) {
    const days: PayrollDay[] = [];
    const lines: PayrollLine[] = [];
    const w: string[] = [];
    let presentDays = 0, lateCount = 0, lateMinutes = 0, absentDays = 0, sickDays = 0, izinDays = 0, cutiDays = 0;

    if (!emp.hasCompensation || emp.dailyWage <= 0) w.push('Upah harian belum diatur — gaji pokok bernilai Rp 0.');
    if (!emp.fingerprintId) w.push('ID fingerprint belum diisi.');

    for (const date of dates) {
      if (date < emp.startDate || (emp.endDate && date > emp.endDate)) continue;
      const dayType = getDayType(date, schedule, holidays);
      const r = rec.get(`${emp.id}|${date}`);
      const rate = wageOn(emp, date);
      const leave = input.leaves.find((l) => l.employeeId === emp.id && l.status === 'APPROVED' && l.startDate <= date && l.endDate >= date);
      const mk = (status: PayrollDay['status'], label: string, fraction: number, note?: string): PayrollDay => ({
        date, dayType, status, label, paidFraction: fraction, rate, amount: Math.round(rate * fraction), note,
      });

      if (dayType === 'HOLIDAY') {
        const paid = settings.leave.paidPublicHoliday ? 1 : 0;
        days.push(mk('OFF', `Libur resmi: ${holidays.get(date)}`, paid, paid ? 'Dibayar sesuai kebijakan hari libur resmi' : 'Tidak bekerja — tidak dibayar (Pengaturan HR)'));
        if (r?.clockIn && !input.overtimes.some((o) => o.employeeId === emp.id && o.date === date && o.status === 'APPROVED')) {
          w.push(`${date}: hadir di hari libur resmi tanpa lembur yang disetujui Owner — tidak dibayar.`);
        }
        continue;
      }
      if (dayType === 'WEEKLY_REST') {
        days.push(mk('OFF', 'Hari istirahat', 0));
        continue;
      }
      if (leave && !r?.clockIn) {
        const pct = (leave.paidByDate?.[date] ?? 0) / 100;
        const def = leaveDef(leave.subType);
        const st = leave.type === 'SAKIT' ? 'SICK' : leave.type === 'IZIN' ? 'IZIN' : 'CUTI';
        days.push(mk(st, def.label, pct, pct < 1 ? `Hak upah ${Math.round(pct * 100)}% — ${leave.payBasis ?? def.legalBasis}` : def.legalBasis));
        if (leave.type === 'SAKIT') sickDays++;
        else if (leave.type === 'IZIN') izinDays++;
        else cutiDays++;
        continue;
      }
      if (!r) {
        if (date <= toWib(input.nowIso).date) w.push(`${date}: data absensi belum diproses — dihitung 0 hari.`);
        days.push(mk('PENDING', 'Belum ada data absensi', 0));
        continue;
      }
      switch (r.status) {
        case 'PRESENT':
        case 'LATE': {
          presentDays++;
          if (r.status === 'LATE') {
            lateCount++;
            lateMinutes += r.lateMinutes;
          }
          const schedMin = netWorkMinutes(schedule);
          const isPartialDay =
            Boolean(r.clockIn && r.clockOut) &&
            schedMin > 0 &&
            (r.earlyLeaveMinutes > 15 || leave?.type === 'SAKIT');
          if (isPartialDay) {
            const frac = Math.min(1, Math.max(0, r.workedMinutes / schedMin));
            const hrs = Number((r.workedMinutes / 60).toFixed(1));
            const schedHrs = Number((schedMin / 60).toFixed(1));
            days.push(
              mk(
                r.status,
                `${STATUS_META[r.status].label} (${hrs} jam)`,
                frac,
                `Proporsional jam kerja: ${hrs}/${schedHrs} jam (${Math.round(frac * 100)}%)`,
              ),
            );
          } else {
            days.push(mk(r.status, STATUS_META[r.status].label + (r.lateMinutes ? ` (${r.lateMinutes} mnt)` : ''), 1));
          }
          break;
        }
        case 'INCOMPLETE':
          presentDays++;
          days.push(mk('INCOMPLETE', 'Absensi tidak lengkap', 1, 'Dibayar penuh — mohon verifikasi koreksi'));
          w.push(`${date}: absensi tidak lengkap (${r.clockIn ? 'clock-out' : 'clock-in'} tidak ada) — dibayar penuh, periksa koreksi.`);
          break;
        case 'ABSENT':
          absentDays++;
          days.push(mk('ABSENT', 'Tidak hadir', 0, 'Tidak bekerja — tidak dibayar'));
          break;
        case 'SICK': case 'IZIN': case 'CUTI':
          days.push(mk(r.status, STATUS_META[r.status].label, 0, 'Tanpa izin yang disetujui'));
          break;
        default:
          days.push(mk(r.status, STATUS_META[r.status].label, 0));
      }
    }

    const paidDays = days.reduce((s, d) => s + d.paidFraction, 0);
    const basePay = days.reduce((s, d) => s + d.amount, 0);
    lines.push({
      kind: 'BASE',
      label: `Gaji pokok (${Number(paidDays.toFixed(2))} hari berhak dibayar)`,
      basis: `Σ upah harian × hak bayar per hari; upah harian berlaku Rp ${wageOn(emp, periodEnd).toLocaleString('id-ID')}`,
      amount: basePay,
    });

    // ---- Lembur: hanya yang disetujui Owner & diverifikasi Admin ----
    let overtimePay = 0, overtimeMinutes = 0;
    const overtimeIds: string[] = [];
    for (const ot of input.overtimes.filter((o) => o.employeeId === emp.id && o.date >= otFrom && o.date <= periodEnd)) {
      if (ot.payrollRunId && ot.payrollRunId !== runId) continue;
      if (ot.status === 'PENDING') w.push(`Lembur ${ot.date} (${ot.requestNo}) belum disetujui Owner — tidak masuk gaji.`);
      else if (ot.status === 'APPROVED' && ot.verification !== 'VERIFIED') {
        if (ot.verification !== 'REJECTED') w.push(`Lembur ${ot.date} (${ot.requestNo}) disetujui tetapi belum diverifikasi Admin — tidak masuk gaji.`);
      } else if (ot.status === 'APPROVED' && ot.verification === 'VERIFIED' && (ot.verifiedMinutes ?? 0) > 0) {
        const minutes = payableMinutes(ot.verifiedMinutes ?? 0, ot.plannedMinutes, settings);
        if (minutes === 0) w.push(`Lembur ${ot.date} (${ot.requestNo}) di bawah batas minimum ${settings.overtime.minMinutes} menit — tidak dibayar.`);
        const res = calculateOvertime({ dailyWage: wageOn(emp, ot.date), dayType: getDayType(ot.date, schedule, holidays), minutes, settings });
        if (res.total > 0) {
          overtimeIds.push(ot.id);
          overtimeMinutes += res.payableMinutes;
          overtimePay += res.total;
          lines.push({ kind: 'OVERTIME', label: `Lembur ${ot.date} — ${formatDuration(res.payableMinutes)}`, basis: `${res.basis}; ${res.segments.map((s) => `${formatDuration(s.minutes)} ${s.label}`).join(', ')}`, amount: res.total, refId: ot.id });
        }
      }
    }

    // ---- Tunjangan / bonus / insentif / potongan via adjustment ----
    const adj = input.adjustments.filter((a) => a.employeeId === emp.id && a.targetPeriodStart === periodStart && a.status === 'ACTIVE');
    const sum = (t: PayrollAdjustment['type']) => adj.filter((a) => a.type === t).reduce((s, a) => s + a.amount, 0);
    for (const a of adj) lines.push({ kind: a.type, label: `${ADJ_LABEL[a.type]}: ${a.reason}`, basis: a.basis || '—', amount: a.amount, refId: a.id });
    const allowances = sum('ALLOWANCE'), bonus = sum('BONUS'), incentive = sum('INCENTIVE');
    let deductions = sum('DEDUCTION');

    // ---- Potongan keterlambatan (hanya bila diaktifkan & memiliki dasar tertulis) ----
    const lp = settings.latePenalty;
    if (lp.enabled && lp.amount > 0) {
      for (const d of days.filter((x) => x.status === 'LATE')) {
        const r = rec.get(`${emp.id}|${d.date}`)!;
        const raw = lp.mode === 'PER_MINUTE' ? lp.amount * r.lateMinutes : lp.amount;
        const amt = Math.min(Math.round(raw), d.amount);
        if (amt > 0) {
          deductions += amt;
          lines.push({ kind: 'DEDUCTION', label: `Denda terlambat ${d.date} (${r.lateMinutes} mnt)`, basis: lp.basis || 'Peraturan perusahaan', amount: amt });
        }
      }
    }

    const gross = basePay + overtimePay + allowances + bonus + incentive;
    const net = gross - deductions;
    if (net < 0) w.push('Gaji bersih negatif — periksa potongan.');
    out.push({
      id: `${runId}_${emp.id}`,
      runId,
      runStatus: 'DRAFT',
      employeeId: emp.id,
      employeeCode: emp.code,
      employeeName: emp.fullName,
      position: emp.position,
      departmentId: emp.departmentId,
      departmentName: deptName.get(emp.departmentId) ?? '—',
      bank: emp.bank ?? null,
      periodStart,
      periodEnd,
      dailyWageSnapshot: wageOn(emp, periodEnd),
      days,
      paidDays: Number(paidDays.toFixed(2)),
      presentDays, lateCount, lateMinutes, absentDays, sickDays, izinDays, cutiDays,
      basePay, overtimeMinutes, overtimePay, allowances, bonus, incentive, deductions, gross, net,
      lines,
      warnings: w,
      overtimeIds,
      adjustmentIds: adj.map((a) => a.id),
      calculatedAt: input.nowIso,
    });
  }

  const tot = (f: (r: PayrollRecord) => number) => out.reduce((s, r) => s + f(r), 0);
  const totals = {
    employeeCount: out.length,
    totalBase: tot((r) => r.basePay),
    totalOvertime: tot((r) => r.overtimePay),
    totalAllowance: tot((r) => r.allowances),
    totalBonus: tot((r) => r.bonus),
    totalIncentive: tot((r) => r.incentive),
    totalGross: tot((r) => r.gross),
    totalDeductions: tot((r) => r.deductions),
    totalNet: tot((r) => r.net),
  };
  const warnCount = out.reduce((s, r) => s + r.warnings.length, 0);
  if (warnCount) warnings.push(`${warnCount} peringatan pada ${out.filter((r) => r.warnings.length).length} karyawan — periksa sebelum diajukan ke Owner.`);
  if (!out.length) warnings.push('Tidak ada karyawan aktif pada periode ini.');
  return { runId, periodStart, periodEnd, records: out, totals, saturdayVerified, blockers, warnings };
}

export const ADJ_LABEL: Record<PayrollAdjustment['type'], string> = {
  ALLOWANCE: 'Tunjangan',
  BONUS: 'Bonus',
  INCENTIVE: 'Insentif',
  DEDUCTION: 'Potongan',
};

/** State machine status payroll. Payroll PAID/APPROVED terkunci — koreksi hanya lewat adjustment periode berikutnya. */
export const PAYROLL_TRANSITIONS: Record<PayrollStatus, PayrollStatus[]> = {
  DRAFT: ['REVIEW'],
  REVIEW: ['APPROVED', 'DRAFT'],
  APPROVED: ['PAID'],
  PAID: [],
};

export const canTransition = (from: PayrollStatus, to: PayrollStatus) => PAYROLL_TRANSITIONS[from].includes(to);
