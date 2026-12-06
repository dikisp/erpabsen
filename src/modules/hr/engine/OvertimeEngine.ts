import type { AttendanceLog, DayType, HrSettings, OvertimeAttendanceStatus, OvertimeRequest, OvertimeScheduleWindow, OvertimeTier } from '../types';
import { addDays, hhmmToMin, minutesBetween, mondayOf, toWib, wibToIso } from './dateUtils';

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

export const OVERTIME_ATTENDANCE_META: Record<OvertimeAttendanceStatus, { label: string; tone: 'gray' | 'green' | 'red' | 'amber' | 'orange' | 'blue' }> = {
  MENUNGGU_ABSENSI: { label: 'Menunggu Absensi', tone: 'gray' },
  HADIR_LEMBUR: { label: 'Hadir Lembur', tone: 'blue' },
  TIDAK_HADIR_LEMBUR: { label: 'Tidak Hadir Lembur', tone: 'red' },
  TERLAMBAT_LEMBUR: { label: 'Terlambat Lembur', tone: 'amber' },
  BELUM_TAP_PULANG: { label: 'Belum Tap Pulang', tone: 'orange' },
  LEMBUR_SELESAI: { label: 'Lembur Selesai', tone: 'green' },
  PERLU_PEMERIKSAAN: { label: 'Perlu Pemeriksaan', tone: 'amber' },
};

export interface OvertimeAttendanceEvaluation {
  scheduleActive: boolean;
  schedule: OvertimeScheduleWindow | null;
  attendanceStatus: OvertimeAttendanceStatus | null;
  actualStart: string | null;
  actualEnd: string | null;
  actualMinutes: number;
  outOfRangeTaps: string[];
  claimedLogIds: string[];
  note: string | null;
}

/** Hitung jadwal jendela absensi lembur secara dinamis dari jam mulai & selesai pengajuan yang disetujui. */
export function buildOvertimeSchedule(
  req: Pick<OvertimeRequest, 'date' | 'plannedStart' | 'plannedEnd'>,
  opts: { checkInGraceMinutes?: number; checkOutWindowMinutes?: number } = {},
): OvertimeScheduleWindow {
  const grace = opts.checkInGraceMinutes ?? 30;
  const outWindow = opts.checkOutWindowMinutes ?? 360;
  const startIso = wibToIso(req.date, req.plannedStart);
  const startMs = Date.parse(startIso);
  const endDate = hhmmToMin(req.plannedEnd) > hhmmToMin(req.plannedStart) ? req.date : addDays(req.date, 1);
  const endIso = wibToIso(endDate, req.plannedEnd);
  const endMs = Date.parse(endIso);
  return {
    date: req.date,
    checkInStart: startIso,
    checkInEnd: new Date(startMs + grace * 60_000 + 59_000).toISOString(),
    checkOutStart: new Date(endMs + 60_000).toISOString(),
    checkOutEnd: new Date(endMs + outWindow * 60_000).toISOString(),
  };
}

/**
 * Evaluasi absensi lembur berdasarkan pengajuan yang disetujui Owner dan raw fingerprint events.
 * - Pengajuan belum disetujui tidak membentuk jadwal absensi lembur aktif.
 * - Tap pertama dalam rentang masuk (mulai..mulai+30m) = jam masuk resmi.
 * - Tap sebelum jam selesai+1 menit tidak dihitung sebagai pulang.
 * - Tap pulang valid pertama setelah jam selesai = jam pulang resmi (mendukung lewat tengah malam).
 */
export function evaluateOvertimeAttendance(args: {
  request: OvertimeRequest;
  logs: AttendanceLog[];
  nowIso: string;
  checkInGraceMinutes?: number;
  checkOutWindowMinutes?: number;
}): OvertimeAttendanceEvaluation {
  const { request, nowIso } = args;
  if (request.status !== 'APPROVED') {
    return {
      scheduleActive: false,
      schedule: null,
      attendanceStatus: null,
      actualStart: null,
      actualEnd: null,
      actualMinutes: 0,
      outOfRangeTaps: [],
      claimedLogIds: [],
      note: 'Pengajuan belum disetujui Owner.',
    };
  }

  const schedule = buildOvertimeSchedule(request, {
    checkInGraceMinutes: args.checkInGraceMinutes,
    checkOutWindowMinutes: args.checkOutWindowMinutes,
  });

  const empLogs = args.logs
    .filter((l) => !l.employeeId || l.employeeId === request.employeeId)
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp));

  const inCandidates = empLogs.filter((l) => l.timestamp >= schedule.checkInStart && l.timestamp <= schedule.checkInEnd);
  const midCandidates = empLogs.filter((l) => l.timestamp > schedule.checkInEnd && l.timestamp < schedule.checkOutStart);
  const outCandidates = empLogs.filter((l) => l.timestamp >= schedule.checkOutStart && l.timestamp <= schedule.checkOutEnd);
  const claimable = (l: AttendanceLog) =>
    l.type === 'OT_START' || l.type === 'OT_END' || l.type === 'PUNCH' || toWib(l.timestamp).date > request.date;

  // Jika HR/Owner sudah melakukan koreksi manual eksplisit, hormati hasil koreksi agar re-sync tidak menimpa.
  if (request.manualOverride) {
    const mStart = request.manualOverride.actualStart ?? null;
    const mEnd = request.manualOverride.actualEnd ?? null;
    const mMin = mStart && mEnd ? Math.max(0, minutesBetween(mStart, mEnd)) : 0;
    const mStatus: OvertimeAttendanceStatus =
      request.manualOverride.status ??
      (mStart && mEnd ? 'LEMBUR_SELESAI' : mStart ? 'BELUM_TAP_PULANG' : 'TIDAK_HADIR_LEMBUR');
    return {
      scheduleActive: true,
      schedule,
      attendanceStatus: mStatus,
      actualStart: mStart,
      actualEnd: mEnd,
      actualMinutes: mMin,
      outOfRangeTaps: [],
      claimedLogIds: [...inCandidates, ...outCandidates].filter(claimable).map((l) => l.id),
      note: `Koreksi manual (${request.manualOverride.byName}): ${request.manualOverride.reason}`,
    };
  }

  const firstIn = inCandidates.find((l) => l.type === 'OT_START') ?? inCandidates[0] ?? null;
  if (!firstIn) {
    const postMidnightOutIds = outCandidates
      .filter((l) => toWib(l.timestamp).date > request.date)
      .map((l) => l.id);

    if (midCandidates.length > 0) {
      const taps = midCandidates.map((l) => toWib(l.timestamp).time);
      return {
        scheduleActive: true,
        schedule,
        attendanceStatus: 'PERLU_PEMERIKSAAN',
        actualStart: null,
        actualEnd: null,
        actualMinutes: 0,
        outOfRangeTaps: taps,
        claimedLogIds: postMidnightOutIds,
        note: `Tap di luar rentang masuk (${taps.join(', ')}) — perlu pemeriksaan HR/Owner.`,
      };
    }

    if (nowIso > schedule.checkInEnd) {
      return {
        scheduleActive: true,
        schedule,
        attendanceStatus: 'TIDAK_HADIR_LEMBUR',
        actualStart: null,
        actualEnd: null,
        actualMinutes: 0,
        outOfRangeTaps: [],
        claimedLogIds: postMidnightOutIds,
        note: outCandidates.length
          ? `Tidak ada tap masuk dalam rentang; tap pulang (${toWib(outCandidates[0].timestamp).time}) tidak dihitung.`
          : 'Tidak ada tap masuk dalam rentang lembur.',
      };
    }

    return {
      scheduleActive: true,
      schedule,
      attendanceStatus: 'MENUNGGU_ABSENSI',
      actualStart: null,
      actualEnd: null,
      actualMinutes: 0,
      outOfRangeTaps: [],
      claimedLogIds: [],
      note: `Menunggu tap masuk ${toWib(schedule.checkInStart).time}–${toWib(schedule.checkInEnd).time} WIB.`,
    };
  }

  const actualStart = firstIn.timestamp;
  const firstOut = outCandidates.find((l) => l.type === 'OT_END') ?? outCandidates[0] ?? null;
  const claimedLogIds = [...inCandidates, ...outCandidates].filter(claimable).map((l) => l.id);

  if (firstOut) {
    const actualEnd = firstOut.timestamp;
    return {
      scheduleActive: true,
      schedule,
      attendanceStatus: 'LEMBUR_SELESAI',
      actualStart,
      actualEnd,
      actualMinutes: Math.max(0, minutesBetween(actualStart, actualEnd)),
      outOfRangeTaps: [],
      claimedLogIds,
      note: null,
    };
  }

  if (nowIso >= schedule.checkOutStart) {
    return {
      scheduleActive: true,
      schedule,
      attendanceStatus: 'BELUM_TAP_PULANG',
      actualStart,
      actualEnd: null,
      actualMinutes: 0,
      outOfRangeTaps: [],
      claimedLogIds,
      note: `Tap masuk ${toWib(actualStart).time} WIB tercatat, belum ada tap pulang setelah ${request.plannedEnd} WIB.`,
    };
  }

  return {
    scheduleActive: true,
    schedule,
    attendanceStatus: 'HADIR_LEMBUR',
    actualStart,
    actualEnd: null,
    actualMinutes: 0,
    outOfRangeTaps: [],
    claimedLogIds,
    note: `Hadir lembur (masuk ${toWib(actualStart).time} WIB).`,
  };
}
