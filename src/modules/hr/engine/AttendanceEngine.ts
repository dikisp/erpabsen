import type {
  AttendanceCorrection,
  AttendanceLog,
  AttendanceRecord,
  AttendanceStatus,
  DayType,
  Employee,
  Holiday,
  HrSettings,
  LeaveRequest,
  PunchSessionWindows,
  WorkSchedule,
} from '../types';
import { addDays, dowOf, hhmmToMin, minToHhmm, minutesBetween, toWib, wibToIso } from './dateUtils';

/**
 * AttendanceEngine — mengubah raw log fingerprint (immutable) + koreksi yang disetujui +
 * izin/cuti yang disetujui menjadi rekap harian. Fungsi murni, tanpa efek samping.
 */

export const holidayMap = (holidays: Holiday[]): Map<string, string> => new Map(holidays.map((h) => [h.date, h.name]));

export function getDayType(date: string, schedule: WorkSchedule, holidays: Map<string, string>): DayType {
  if (holidays.has(date)) return 'HOLIDAY';
  return schedule.workDays.includes(dowOf(date)) ? 'WORKDAY' : 'WEEKLY_REST';
}

/** Tanggal bisnis sebuah kejadian — kejadian sebelum jam cutoff dihitung ke hari sebelumnya. */
export function businessDate(iso: string, cutoffHour: number): string {
  const w = toWib(iso);
  return w.hour < cutoffHour ? addDays(w.date, -1) : w.date;
}

export function breakMinutes(schedule: WorkSchedule): number {
  return schedule.breaks.reduce((s, b) => s + Math.max(0, hhmmToMin(b.end) - hhmmToMin(b.start)), 0);
}

export function netWorkMinutes(schedule: WorkSchedule): number {
  return Math.max(0, hhmmToMin(schedule.endTime) - hhmmToMin(schedule.startTime) - breakMinutes(schedule));
}

/** Peringatan kepatuhan jadwal terhadap konfigurasi & batas waktu kerja (UU 13/2003 Ps.77 / PP 35/2021 Ps.21). */
export function checkScheduleCompliance(schedule: WorkSchedule, settings: HrSettings): { level: 'warning' | 'error'; message: string }[] {
  const out: { level: 'warning' | 'error'; message: string }[] = [];
  if (hhmmToMin(schedule.endTime) <= hhmmToMin(schedule.startTime)) out.push({ level: 'error', message: 'Jam pulang harus setelah jam masuk.' });
  if (!schedule.breaksConfigured) {
    out.push({ level: 'warning', message: 'Jam istirahat belum dikonfirmasi. Sistem tidak mengasumsikan durasi istirahat — atur di Master Jadwal Kerja.' });
  }
  const sorted = [...schedule.breaks].sort((a, b) => hhmmToMin(a.start) - hhmmToMin(b.start));
  sorted.forEach((b, i) => {
    if (hhmmToMin(b.end) <= hhmmToMin(b.start)) out.push({ level: 'error', message: `Istirahat "${b.label}": jam selesai harus setelah jam mulai.` });
    if (hhmmToMin(b.start) < hhmmToMin(schedule.startTime) || hhmmToMin(b.end) > hhmmToMin(schedule.endTime)) {
      out.push({ level: 'error', message: `Istirahat "${b.label}" berada di luar jam kerja.` });
    }
    if (i > 0 && hhmmToMin(b.start) < hhmmToMin(sorted[i - 1].end)) out.push({ level: 'error', message: `Istirahat "${b.label}" tumpang tindih dengan istirahat lain.` });
  });
  const net = netWorkMinutes(schedule) / 60;
  const weekly = net * schedule.workDays.length;
  if (net > settings.legal.maxDailyHours) {
    out.push({
      level: 'warning',
      message: `Jam kerja bersih ${net.toFixed(1)} jam/hari melebihi batas waktu kerja normal ${settings.legal.maxDailyHours} jam/hari. Kelebihan jam kerja di luar ketentuan harus diperlakukan sebagai lembur (PP 35/2021) — konsultasikan dengan penasihat hukum/Disnaker dan pastikan perjanjian kerja sesuai.`,
    });
  }
  if (weekly > settings.legal.maxWeeklyHours) {
    out.push({ level: 'warning', message: `Total ${weekly.toFixed(1)} jam/minggu melebihi batas ${settings.legal.maxWeeklyHours} jam/minggu.` });
  }
  return out;
}

function workedMinutes(inIso: string, outIso: string, date: string, schedule: WorkSchedule): number {
  const total = minutesBetween(inIso, outIso);
  if (total <= 0) return 0;
  let brk = 0;
  for (const b of schedule.breaks) {
    const s = Math.max(new Date(inIso).getTime(), new Date(wibToIso(date, b.start)).getTime());
    const e = Math.min(new Date(outIso).getTime(), new Date(wibToIso(date, b.end)).getTime());
    if (e > s) brk += (e - s) / 60000;
  }
  return Math.max(0, Math.round(total - brk));
}

type ConcreteType = 'CLOCK_IN' | 'CLOCK_OUT' | 'OT_START' | 'OT_END';
export interface ResolvedPunch {
  type: ConcreteType;
  timestamp: string;
  logId: string;
}

/** Mengembalikan rentang sesi masuk & sesi pulang efektif (default mulai pulang = 15 menit sebelum jam selesai). */
export function resolveSessionWindows(schedule: WorkSchedule, dayCutoffHour = 5): PunchSessionWindows {
  if (schedule.sessions?.checkInStart && schedule.sessions?.checkInEnd && schedule.sessions?.checkOutStart && schedule.sessions?.checkOutEnd) {
    return schedule.sessions;
  }
  const s = hhmmToMin(schedule.startTime);
  const e = hhmmToMin(schedule.endTime);
  const outStartMin = Math.max(s + 60, e - 15);
  const cut = Math.max(0, Math.min(23, Math.floor(dayCutoffHour)));
  const inStart = `${String(cut).padStart(2, '0')}:00`;
  const outEnd = minToHhmm((cut * 60 + 1439) % 1440);
  return {
    checkInStart: inStart,
    checkInEnd: minToHhmm(outStartMin - 1),
    checkOutStart: minToHhmm(outStartMin),
    checkOutEnd: outEnd,
  };
}

function inSessionWindow(min: number, startHhmm: string, endHhmm: string): boolean {
  const s = hhmmToMin(startHhmm);
  const e = hhmmToMin(endHhmm);
  return s <= e ? min >= s && min <= e : min >= s || min <= e;
}

/** Menentukan jenis punch generik: tap PERTAMA di sesi masuk = masuk, tap PERTAMA di sesi pulang = pulang. */
export function classifyPunches(logs: AttendanceLog[], schedule: WorkSchedule, dayCutoffHour = 5): ResolvedPunch[] {
  const sorted = [...logs].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  // Mesin fingerprint (mis. Solution X100-C) mengirim status default '0' untuk semua tap jika operator tidak menekan tombol Check-Out.
  // Log DEVICE bertipe CLOCK_IN lama maupun PUNCH diklasifikasikan berdasarkan sesi masuk/pulang agar tap sore tetap terbaca pulang.
  const isGeneric = (l: AttendanceLog) => l.type === 'PUNCH' || (l.source === 'DEVICE' && l.type === 'CLOCK_IN');
  const explicit = sorted.filter((l) => !isGeneric(l));
  const generic = sorted.filter(isGeneric);
  const out: ResolvedPunch[] = explicit.map((l) => ({ type: l.type as ConcreteType, timestamp: l.timestamp, logId: l.id }));
  const hasIn = explicit.some((l) => l.type === 'CLOCK_IN');
  const hasOut = explicit.some((l) => l.type === 'CLOCK_OUT');

  if (generic.length > 0) {
    const win = resolveSessionWindows(schedule, dayCutoffHour);
    const inPunches = generic.filter((g) => inSessionWindow(toWib(g.timestamp).minutes, win.checkInStart, win.checkInEnd));
    const outPunches = generic.filter((g) => inSessionWindow(toWib(g.timestamp).minutes, win.checkOutStart, win.checkOutEnd));

    // Aturan A: fingerprint PERTAMA di sesi masuk menjadi jam masuk resmi; tap berikutnya diabaikan.
    if (!hasIn && inPunches.length > 0) {
      const firstIn = inPunches[0];
      out.push({ type: 'CLOCK_IN', timestamp: firstIn.timestamp, logId: firstIn.id });
    }
    // Aturan B: hanya diproses setelah masuk sesi pulang; fingerprint PERTAMA di sesi pulang menjadi jam pulang resmi.
    if (!hasOut && outPunches.length > 0) {
      const firstOut = outPunches[0];
      out.push({ type: 'CLOCK_OUT', timestamp: firstOut.timestamp, logId: firstOut.id });
    }
  }
  return out.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
}

/** Mengembalikan jadwal efektif karyawan (menggunakan jam khusus jika diisi, atau jadwal utama perusahaan). */
export function resolveEmployeeSchedule(
  base: WorkSchedule,
  emp: Pick<Employee, 'customStartTime' | 'customEndTime'>,
  dayCutoffHour = 5,
): WorkSchedule {
  const customIn = emp.customStartTime?.trim() || '';
  const customOut = emp.customEndTime?.trim() || '';
  if (!customIn && !customOut) return base;
  const startTime = /^\d{2}:\d{2}$/.test(customIn) ? customIn : base.startTime;
  const endTime = /^\d{2}:\d{2}$/.test(customOut) ? customOut : base.endTime;
  const merged: WorkSchedule = { ...base, startTime, endTime, sessions: undefined };
  return { ...merged, sessions: resolveSessionWindows(merged, dayCutoffHour) };
}

export interface DeriveInput {
  employee: Pick<Employee, 'id' | 'fullName' | 'departmentId' | 'startDate' | 'endDate' | 'customStartTime' | 'customEndTime'>;
  date: string;
  logs: AttendanceLog[]; // log milik karyawan & tanggal bisnis ini
  corrections: AttendanceCorrection[]; // koreksi APPROVED untuk tanggal ini
  leave?: LeaveRequest | null; // izin/cuti APPROVED yang mencakup tanggal ini
  hasApprovedOvertime?: boolean; // false → tap OT_START/OT_END tanpa pengajuan lembur disetujui tidak dicatat sebagai lembur
  schedule: WorkSchedule;
  settings: HrSettings;
  holidays: Map<string, string>;
  nowIso: string;
}

export function deriveDay(i: DeriveInput): AttendanceRecord {
  const { employee, settings } = i;
  const date = i.date;
  const schedule = resolveEmployeeSchedule(i.schedule, employee, settings.dayCutoffHour);
  const dayType = getDayType(date, schedule, i.holidays);
  const now = toWib(i.nowIso);
  const punches = classifyPunches(i.logs, schedule, settings.dayCutoffHour);

  const first = (t: ConcreteType) => punches.find((p) => p.type === t)?.timestamp ?? null;
  const last = (t: ConcreteType) => [...punches].reverse().find((p) => p.type === t)?.timestamp ?? null;
  let clockIn = first('CLOCK_IN');
  let clockOut = last('CLOCK_OUT');
  const allowOtFromTaps = i.hasApprovedOvertime ?? true;
  let otStart = allowOtFromTaps ? first('OT_START') : null;
  let otEnd = allowOtFromTaps ? last('OT_END') : null;

  // Koreksi yang disetujui menimpa hasil turunan (raw log tidak diubah)
  const corrIds: string[] = [];
  const corrections = [...i.corrections].sort((a, b) => (a.decidedAt ?? '').localeCompare(b.decidedAt ?? ''));
  for (const c of corrections) {
    corrIds.push(c.id);
    if (c.clockIn) clockIn = wibToIso(date, c.clockIn);
    if (c.clockOut) clockOut = wibToIso(date, c.clockOut);
    if (c.otStart) otStart = wibToIso(date, c.otStart);
    if (c.otEnd) {
      let iso = wibToIso(date, c.otEnd);
      if (otStart && iso < otStart) iso = wibToIso(addDays(date, 1), c.otEnd);
      otEnd = iso;
    }
  }

  const startMin = hhmmToMin(schedule.startTime);
  const endMin = hhmmToMin(schedule.endTime);
  let lateMinutes = 0;
  let earlyLeaveMinutes = 0;
  let worked = 0;
  if (dayType === 'WORKDAY') {
    if (clockIn) {
      const diff = toWib(clockIn).minutes - startMin;
      lateMinutes = diff > settings.lateToleranceMinutes ? diff : 0;
    }
    if (clockOut) {
      const diff = endMin - toWib(clockOut).minutes;
      earlyLeaveMinutes = diff > 0 && toWib(clockOut).hour >= settings.dayCutoffHour ? diff : 0;
    }
  }
  if (clockIn && clockOut) {
    // Tap sebelum jam masuk jadwal tetap dicatat hadir, namun jam kerja dihitung mulai jam masuk jadwal (mis. 09:00).
    const schedStartIso = wibToIso(date, schedule.startTime);
    const effectiveIn = dayType === 'WORKDAY' && clockIn < schedStartIso ? schedStartIso : clockIn;
    worked = workedMinutes(effectiveIn, clockOut, date, schedule);
  }
  const otMinutes = otStart && otEnd ? Math.max(0, minutesBetween(otStart, otEnd)) : 0;

  const dayOver = date < now.date || (date === now.date && now.minutes >= endMin);
  let status: AttendanceStatus;
  if (date < employee.startDate || (employee.endDate && date > employee.endDate)) status = 'OFF';
  else if (dayType !== 'WORKDAY') status = clockIn || otStart ? 'PRESENT' : 'OFF';
  else if (date > now.date) status = 'PENDING';
  else if (!clockIn && !clockOut) {
    if (i.leave) status = i.leave.type === 'SAKIT' ? 'SICK' : i.leave.type === 'IZIN' ? 'IZIN' : 'CUTI';
    else status = dayOver ? 'ABSENT' : 'PENDING';
  } else if (clockIn && !clockOut) status = dayOver ? 'INCOMPLETE' : lateMinutes > 0 ? 'LATE' : 'PRESENT';
  else if (!clockIn && clockOut) status = 'INCOMPLETE';
  else status = lateMinutes > 0 ? 'LATE' : 'PRESENT';

  return {
    id: `${employee.id}_${date}`,
    employeeId: employee.id,
    employeeName: employee.fullName,
    departmentId: employee.departmentId,
    date,
    dayType,
    status,
    clockIn,
    clockOut,
    otStart,
    otEnd,
    lateMinutes,
    earlyLeaveMinutes,
    workedMinutes: worked,
    otMinutes,
    leaveRequestId: i.leave?.id ?? null,
    correctionIds: corrIds,
    logIds: punches.map((p) => p.logId),
    verified: false,
    computedAt: i.nowIso,
  };
}

/** Bandingkan dua record tanpa computedAt/verified — untuk menghindari penulisan ulang yang tidak perlu. */
export function sameRecord(a: AttendanceRecord, b: AttendanceRecord): boolean {
  const strip = (r: AttendanceRecord) => JSON.stringify({ ...r, computedAt: 0, verified: 0, verifiedBy: 0, verifiedByName: 0, verifiedAt: 0 });
  return strip(a) === strip(b);
}

export interface AttendanceSummary {
  workdays: number;
  hadir: number;
  late: number;
  absent: number;
  sick: number;
  izin: number;
  cuti: number;
  incomplete: number;
  pending: number;
  workedMinutes: number;
  lateMinutes: number;
  otMinutes: number;
}

export function summarizeRecords(records: AttendanceRecord[]): AttendanceSummary {
  const s: AttendanceSummary = { workdays: 0, hadir: 0, late: 0, absent: 0, sick: 0, izin: 0, cuti: 0, incomplete: 0, pending: 0, workedMinutes: 0, lateMinutes: 0, otMinutes: 0 };
  for (const r of records) {
    if (r.dayType === 'WORKDAY' && r.status !== 'OFF') s.workdays++;
    if (r.dayType === 'WORKDAY' && r.clockIn && r.status !== 'INCOMPLETE') s.hadir++;
    if (r.status === 'LATE') s.late++;
    if (r.status === 'ABSENT') s.absent++;
    if (r.status === 'SICK') s.sick++;
    if (r.status === 'IZIN') s.izin++;
    if (r.status === 'CUTI') s.cuti++;
    if (r.status === 'INCOMPLETE') s.incomplete++;
    if (r.status === 'PENDING') s.pending++;
    s.workedMinutes += r.workedMinutes;
    s.lateMinutes += r.lateMinutes;
    s.otMinutes += r.otMinutes;
  }
  return s;
}

export const STATUS_META: Record<AttendanceStatus, { label: string; short: string; tone: 'green' | 'amber' | 'red' | 'blue' | 'purple' | 'gray' | 'orange' }> = {
  PRESENT: { label: 'Hadir', short: 'H', tone: 'green' },
  LATE: { label: 'Terlambat', short: 'T', tone: 'amber' },
  ABSENT: { label: 'Tidak Hadir', short: 'A', tone: 'red' },
  SICK: { label: 'Sakit', short: 'S', tone: 'blue' },
  IZIN: { label: 'Izin', short: 'I', tone: 'purple' },
  CUTI: { label: 'Cuti', short: 'C', tone: 'purple' },
  INCOMPLETE: { label: 'Belum Tap Pulang', short: '!', tone: 'orange' },
  OFF: { label: 'Libur', short: '–', tone: 'gray' },
  PENDING: { label: 'Belum Masuk', short: '·', tone: 'gray' },
};
