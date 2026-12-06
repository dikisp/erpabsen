import type { AttendanceLog, AttendanceLogDeletion, EmployeeProfile, HrUser, OvertimeAttendanceStatus, OvertimeRequest, PayrollRun } from '../types';
import { assertCan, ForbiddenError } from '../auth/permissions';
import { addDays, hhmmToMin, isDateStr, minToHhmm, minutesBetween, wibToIso } from '../engine/dateUtils';
import { getDayType, holidayMap } from '../engine/AttendanceEngine';
import { buildOvertimeSchedule, evaluateOvertimeAttendance, overtimeLimitWarnings } from '../engine/OvertimeEngine';
import { validateOvertimeRequest } from '../engine/validators';
import { COL, SERVER_TS, db, type Doc } from './db';
import { audit, fail, hist, uid } from './common';
import { loadConfig } from './settingsService';

export interface OvertimeInput {
  employeeId: string;
  date: string;
  plannedStart: string;
  plannedEnd: string;
  reason: string;
}

export function plannedMinutesOf(start: string, end: string): number {
  const s = hhmmToMin(start);
  const e = hhmmToMin(end);
  return e > s ? e - s : e + 1440 - s; // melewati tengah malam
}

export async function createOvertime(user: HrUser, input: OvertimeInput): Promise<{ id: string; warnings: string[] }> {
  assertCan(user, 'overtime.request');
  const errs = validateOvertimeRequest(input);
  if (errs.length) fail(errs);
  const emp = await db.get<EmployeeProfile>(COL.employees, input.employeeId);
  if (!emp || !emp.active) fail('Karyawan tidak ditemukan atau nonaktif.');
  if (user.role === 'EMPLOYEE' && emp.id !== user.employeeId) throw new ForbiddenError('overtime.request', user.role);
  if (user.role === 'KEPALA_BAGIAN' && emp.departmentId !== user.departmentId) throw new ForbiddenError('overtime.request', user.role);
  if (input.date < emp.startDate) fail('Tanggal lembur sebelum karyawan mulai bekerja.');
  const locked = (await db.list<PayrollRun>(COL.runs)).find((r) => r.locked && input.date >= r.periodStart && input.date <= r.periodEnd);
  if (locked) fail(`Tanggal ${input.date} termasuk payroll ${locked.id} (${locked.status}) yang sudah terkunci.`);
  const cfg = await loadConfig();
  const minutes = plannedMinutesOf(input.plannedStart, input.plannedEnd);
  const existing = await db.list<OvertimeRequest>(COL.overtime, [{ field: 'employeeId', op: '==', value: emp.id }]);
  const dayType = getDayType(input.date, cfg.schedule, holidayMap(cfg.holidays));
  const warnings = overtimeLimitWarnings({ employeeId: emp.id, date: input.date, plannedMinutes: minutes, dayType, existing, settings: cfg.settings });
  if (minutes < cfg.settings.overtime.minMinutes) warnings.push(`Durasi ${minutes} menit di bawah minimum ${cfg.settings.overtime.minMinutes} menit — tidak akan dibayar.`);
  const id = uid('OT-');
  const requestNo = `OT-${input.date.replace(/-/g, '')}-${String(Math.floor(Math.random() * 900) + 100)}`;
  const doc: Doc = {
    id,
    requestNo,
    employeeId: emp.id,
    employeeName: emp.fullName,
    departmentId: emp.departmentId,
    date: input.date,
    plannedStart: input.plannedStart,
    plannedEnd: input.plannedEnd,
    plannedMinutes: minutes,
    reason: input.reason.trim(),
    requestedBy: user.uid,
    requestedByName: user.displayName,
    requestedByRole: user.role,
    status: 'PENDING',
    verification: 'NONE',
    payrollRunId: null,
    history: [hist(user, 'REQUESTED', input.reason)],
    createdAt: SERVER_TS,
    updatedAt: SERVER_TS,
  };
  await db.set(COL.overtime, id, doc);
  await audit(user, 'OVERTIME_REQUEST', 'overtime_requests', id, `Lembur ${emp.fullName} ${input.date} ${input.plannedStart}–${input.plannedEnd} diajukan (${requestNo})`);
  return { id, warnings };
}

/** Persetujuan lembur — hanya Owner. Lembur yang belum disetujui tidak pernah masuk payroll. */
export async function decideOvertime(user: HrUser, stale: OvertimeRequest, decision: 'APPROVED' | 'REJECTED', note: string) {
  assertCan(user, 'overtime.approve');
  const req = await db.get<OvertimeRequest>(COL.overtime, stale.id); // baca ulang: hindari keputusan ganda dari tampilan basi
  if (!req) fail('Pengajuan lembur tidak ditemukan.');
  if (req.status !== 'PENDING') fail('Pengajuan lembur ini sudah diputuskan.');
  if (decision === 'REJECTED' && note.trim().length < 3) fail('Alasan penolakan wajib diisi.');
  const approved = decision === 'APPROVED';
  const scheduleWin = approved ? buildOvertimeSchedule(req) : null;
  await db.set(
    COL.overtime,
    req.id,
    {
      status: decision,
      decidedBy: user.uid,
      decidedByName: user.displayName,
      decidedAt: new Date().toISOString(),
      decisionNote: note.trim(),
      verification: approved ? 'AWAITING' : 'NONE',
      overtimeSchedule: scheduleWin,
      attendanceStatus: approved ? 'MENUNGGU_ABSENSI' : null,
      attendanceNote: approved ? 'Jadwal absensi lembur aktif setelah persetujuan Owner.' : null,
      history: [...req.history, hist(user, decision, note)],
      updatedAt: SERVER_TS,
    },
    true,
  );
  await audit(user, `OVERTIME_${decision}`, 'overtime_requests', req.id, `Lembur ${req.employeeName} ${req.date} (${req.requestNo}) ${approved ? 'disetujui' : 'ditolak'}${note ? `: ${note}` : ''}`);
}

/** Evaluasi absensi lembur berdasarkan pengajuan disetujui & raw fingerprint logs (termasuk lintas tengah malam). */
export async function loadActualOvertime(req: OvertimeRequest, _actor?: HrUser) {
  const from = wibToIso(req.date, '00:00');
  const to = wibToIso(addDays(req.date, 1), '12:00');
  const [logs, deletions] = await Promise.all([
    db.list<AttendanceLog>(COL.logs, [
      { field: 'timestamp', op: '>=', value: from },
      { field: 'timestamp', op: '<=', value: to },
    ]),
    db.list<AttendanceLogDeletion>(COL.logDeletions),
  ]);
  const delIds = new Set(deletions.map((d) => d.eventId));
  const delKeys = new Set(deletions.map((d) => `${d.deviceId}|${d.fingerprintId}|${d.timestamp}`));
  const validLogs = logs.filter((l) => !delIds.has(l.id) && !delKeys.has(`${l.deviceId}|${l.fingerprintId}|${l.timestamp}`));
  const ev = evaluateOvertimeAttendance({ request: req, logs: validLogs, nowIso: new Date().toISOString() });
  return {
    otStart: ev.actualStart,
    otEnd: ev.actualEnd,
    otMinutes: ev.actualMinutes,
    evaluation: ev,
  };
}

/** Sinkronkan status absensi lembur untuk semua pengajuan yang sudah disetujui Owner. */
export async function syncOvertimeAttendance(user: HrUser, requests: OvertimeRequest[]) {
  assertCan(user, 'overtime.verify');
  const approved = requests.filter((r) => r.status === 'APPROVED' && r.verification !== 'VERIFIED');
  if (!approved.length) return { updated: 0 };
  const dates = approved.map((r) => r.date).sort();
  const from = wibToIso(dates[0], '00:00');
  const to = wibToIso(addDays(dates[dates.length - 1], 1), '12:00');
  const [logs, deletions] = await Promise.all([
    db.list<AttendanceLog>(COL.logs, [
      { field: 'timestamp', op: '>=', value: from },
      { field: 'timestamp', op: '<=', value: to },
    ]),
    db.list<AttendanceLogDeletion>(COL.logDeletions),
  ]);
  const delIds = new Set(deletions.map((d) => d.eventId));
  const delKeys = new Set(deletions.map((d) => `${d.deviceId}|${d.fingerprintId}|${d.timestamp}`));
  const validLogs = logs.filter((l) => !delIds.has(l.id) && !delKeys.has(`${l.deviceId}|${l.fingerprintId}|${l.timestamp}`));
  const nowIso = new Date().toISOString();
  let updated = 0;
  for (const r of approved) {
    const ev = evaluateOvertimeAttendance({ request: r, logs: validLogs, nowIso });
    if (
      r.attendanceStatus === ev.attendanceStatus &&
      r.actualStart === ev.actualStart &&
      r.actualEnd === ev.actualEnd &&
      r.attendanceNote === ev.note
    ) {
      continue;
    }
    await db.set(
      COL.overtime,
      r.id,
      {
        overtimeSchedule: ev.schedule,
        attendanceStatus: ev.attendanceStatus,
        attendanceNote: ev.note,
        outOfRangeTaps: ev.outOfRangeTaps,
        actualStart: ev.actualStart,
        actualEnd: ev.actualEnd,
        actualMinutes: ev.actualMinutes,
        attendanceEvaluatedAt: nowIso,
        updatedAt: SERVER_TS,
      },
      true,
    );
    updated++;
  }
  return { updated };
}

/** Koreksi manual absensi lembur oleh HR/Owner dengan alasan dan audit trail. */
export async function correctOvertimeAttendance(
  user: HrUser,
  stale: OvertimeRequest,
  input: { actualStart: string | null; actualEnd: string | null; status?: OvertimeAttendanceStatus | null; reason: string },
) {
  assertCan(user, 'overtime.verify');
  const req = await db.get<OvertimeRequest>(COL.overtime, stale.id);
  if (!req) fail('Pengajuan lembur tidak ditemukan.');
  if (req.status !== 'APPROVED') fail('Hanya lembur yang sudah disetujui Owner yang dapat dikoreksi.');
  if (req.payrollRunId) {
    const run = await db.get<PayrollRun>(COL.runs, req.payrollRunId);
    if (run?.locked) fail('Lembur sudah masuk payroll terkunci.');
  }
  const cleanReason = input.reason.trim();
  if (cleanReason.length < 5) fail('Alasan koreksi minimal 5 karakter.');

  const startIso = input.actualStart ? wibToIso(req.date, input.actualStart) : null;
  let endIso: string | null = null;
  if (input.actualEnd) {
    const endDate =
      input.actualStart && hhmmToMin(input.actualEnd) <= hhmmToMin(input.actualStart)
        ? addDays(req.date, 1)
        : req.date;
    endIso = wibToIso(endDate, input.actualEnd);
  }
  const actualMinutes = startIso && endIso ? Math.max(0, minutesBetween(startIso, endIso)) : 0;
  const nextStatus: OvertimeAttendanceStatus =
    input.status ?? (startIso && endIso ? 'LEMBUR_SELESAI' : startIso ? 'BELUM_TAP_PULANG' : 'TIDAK_HADIR_LEMBUR');
  const nowIso = new Date().toISOString();

  await db.set(
    COL.overtime,
    req.id,
    {
      actualStart: startIso,
      actualEnd: endIso,
      actualMinutes,
      attendanceStatus: nextStatus,
      attendanceNote: `Koreksi manual (${user.displayName}): ${cleanReason}`,
      outOfRangeTaps: [],
      attendanceEvaluatedAt: nowIso,
      manualOverride: {
        actualStart: startIso,
        actualEnd: endIso,
        status: nextStatus,
        reason: cleanReason,
        by: user.uid,
        byName: user.displayName,
        at: nowIso,
      },
      history: [...req.history, hist(user, 'MANUAL_CORRECTION', `${input.actualStart ?? '—'}–${input.actualEnd ?? '—'} (${cleanReason})`)],
      updatedAt: SERVER_TS,
    },
    true,
  );
  await audit(
    user,
    'OVERTIME_ATTENDANCE_CORRECT',
    'overtime_requests',
    req.id,
    `Koreksi absensi lembur ${req.employeeName} (${req.date}, ${req.requestNo}): ${input.actualStart ?? '—'}–${input.actualEnd ?? '—'} [${nextStatus}] — ${cleanReason}`,
  );
}

export async function verifyOvertime(user: HrUser, stale: OvertimeRequest, args: { action: 'VERIFY' | 'REJECT'; verifiedMinutes?: number; note: string }) {
  assertCan(user, 'overtime.verify');
  const req = await db.get<OvertimeRequest>(COL.overtime, stale.id);
  if (!req) fail('Pengajuan lembur tidak ditemukan.');
  if (req.status !== 'APPROVED') fail('Hanya lembur yang sudah disetujui Owner yang dapat diverifikasi.');
  if (req.verification === 'VERIFIED' && req.payrollRunId) {
    const run = await db.get<PayrollRun>(COL.runs, req.payrollRunId);
    if (run?.locked) fail('Lembur sudah masuk payroll terkunci.');
  }
  if (args.note.trim().length < 3) fail('Catatan verifikasi wajib diisi.');
  const actual = await loadActualOvertime(req, user);
  const nowIso = new Date().toISOString();
  if (args.action === 'REJECT') {
    await db.set(COL.overtime, req.id, { verification: 'REJECTED', verifiedMinutes: 0, attendanceStatus: actual.evaluation.attendanceStatus, attendanceNote: actual.evaluation.note, actualStart: actual.otStart, actualEnd: actual.otEnd, actualMinutes: actual.otMinutes, attendanceEvaluatedAt: nowIso, verifiedBy: user.uid, verifiedByName: user.displayName, verifiedAt: nowIso, verifyNote: args.note, history: [...req.history, hist(user, 'VERIFY_REJECTED', args.note)], updatedAt: SERVER_TS }, true);
    await audit(user, 'OVERTIME_VERIFY_REJECT', 'overtime_requests', req.id, `Verifikasi lembur ${req.employeeName} ${req.date} ditolak: ${args.note}`);
    return;
  }
  if (!actual.otStart || !actual.otEnd || actual.otMinutes <= 0) {
    fail(actual.evaluation.note || 'Absensi lembur belum lengkap (butuh jam masuk & pulang aktual yang valid).');
  }
  const minutes = Math.round(Number(args.verifiedMinutes ?? actual.otMinutes));
  if (!(minutes > 0) || minutes > actual.otMinutes) fail(`Durasi terverifikasi harus 1–${actual.otMinutes} menit (durasi aktual).`);
  await db.set(COL.overtime, req.id, { verification: 'VERIFIED', verifiedMinutes: minutes, attendanceStatus: 'LEMBUR_SELESAI', attendanceNote: actual.evaluation.note, actualStart: actual.otStart, actualEnd: actual.otEnd, actualMinutes: actual.otMinutes, attendanceEvaluatedAt: nowIso, verifiedBy: user.uid, verifiedByName: user.displayName, verifiedAt: nowIso, verifyNote: args.note, history: [...req.history, hist(user, 'VERIFIED', `${minToHhmm(minutes)} — ${args.note}`)], updatedAt: SERVER_TS }, true);
  await audit(user, 'OVERTIME_VERIFY', 'overtime_requests', req.id, `Lembur ${req.employeeName} ${req.date} diverifikasi ${minutes} menit`);
}

export const isValidOvertimeDate = isDateStr;
