import type { AttendanceRecord, EmployeeProfile, HrUser, OvertimeRequest, PayrollRun } from '../types';
import { assertCan, ForbiddenError } from '../auth/permissions';
import { hhmmToMin, isDateStr, minToHhmm, todayWib } from '../engine/dateUtils';
import { getDayType, holidayMap } from '../engine/AttendanceEngine';
import { overtimeLimitWarnings } from '../engine/OvertimeEngine';
import { validateOvertimeRequest } from '../engine/validators';
import { COL, SERVER_TS, db, type Doc } from './db';
import { audit, fail, hist, uid } from './common';
import { loadConfig } from './settingsService';
import { processRange } from './attendanceService';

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
  await db.set(
    COL.overtime,
    req.id,
    {
      status: decision,
      decidedBy: user.uid,
      decidedByName: user.displayName,
      decidedAt: new Date().toISOString(),
      decisionNote: note.trim(),
      verification: decision === 'APPROVED' ? 'AWAITING' : 'NONE',
      history: [...req.history, hist(user, decision, note)],
      updatedAt: SERVER_TS,
    },
    true,
  );
  await audit(user, `OVERTIME_${decision}`, 'overtime_requests', req.id, `Lembur ${req.employeeName} ${req.date} (${req.requestNo}) ${decision === 'APPROVED' ? 'disetujui' : 'ditolak'}${note ? `: ${note}` : ''}`);
}

/** Ambil jam aktual OT Start/End dari rekap absensi hari tersebut. */
export async function loadActualOvertime(req: OvertimeRequest, actor: HrUser) {
  if (req.date <= todayWib()) await processRange(actor, req.date, req.date, { employeeIds: [req.employeeId] });
  const rec = await db.get<AttendanceRecord>(COL.records, `${req.employeeId}_${req.date}`);
  return { otStart: rec?.otStart ?? null, otEnd: rec?.otEnd ?? null, otMinutes: rec?.otMinutes ?? 0 };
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
  if (args.action === 'REJECT') {
    await db.set(COL.overtime, req.id, { verification: 'REJECTED', verifiedMinutes: 0, actualStart: actual.otStart, actualEnd: actual.otEnd, actualMinutes: actual.otMinutes, verifiedBy: user.uid, verifiedByName: user.displayName, verifiedAt: new Date().toISOString(), verifyNote: args.note, history: [...req.history, hist(user, 'VERIFY_REJECTED', args.note)], updatedAt: SERVER_TS }, true);
    await audit(user, 'OVERTIME_VERIFY_REJECT', 'overtime_requests', req.id, `Verifikasi lembur ${req.employeeName} ${req.date} ditolak: ${args.note}`);
    return;
  }
  if (!actual.otStart || !actual.otEnd) fail('Belum ada fingerprint Overtime Start & Overtime End yang lengkap untuk lembur ini.');
  const minutes = Math.round(Number(args.verifiedMinutes ?? actual.otMinutes));
  if (!(minutes > 0) || minutes > actual.otMinutes) fail(`Durasi terverifikasi harus 1–${actual.otMinutes} menit (durasi fingerprint).`);
  await db.set(COL.overtime, req.id, { verification: 'VERIFIED', verifiedMinutes: minutes, actualStart: actual.otStart, actualEnd: actual.otEnd, actualMinutes: actual.otMinutes, verifiedBy: user.uid, verifiedByName: user.displayName, verifiedAt: new Date().toISOString(), verifyNote: args.note, history: [...req.history, hist(user, 'VERIFIED', `${minToHhmm(minutes)} — ${args.note}`)], updatedAt: SERVER_TS }, true);
  await audit(user, 'OVERTIME_VERIFY', 'overtime_requests', req.id, `Lembur ${req.employeeName} ${req.date} diverifikasi ${minutes} menit`);
}

export const isValidOvertimeDate = isDateStr;
