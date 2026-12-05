import type { EmployeeProfile, HrUser, LeaveRequest, LeaveSubType } from '../types';
import { assertCan, ForbiddenError } from '../auth/permissions';
import { leaveDef } from '../constants';
import { todayWib } from '../engine/dateUtils';
import { holidayMap } from '../engine/AttendanceEngine';
import { priorContinuousSickDays, resolveLeavePay, type LeavePayResolution } from '../engine/LeaveEngine';
import { validateLeave } from '../engine/validators';
import { COL, SERVER_TS, db, type Doc } from './db';
import { audit, fail, hist, uid } from './common';
import { loadConfig } from './settingsService';
import { processRange } from './attendanceService';

export interface LeaveInput {
  employeeId: string;
  subType: LeaveSubType;
  startDate: string;
  endDate: string;
  reason: string;
  attachmentUrl?: string | null;
  attachmentName?: string | null;
}

export async function createLeave(user: HrUser, input: LeaveInput): Promise<string> {
  assertCan(user, 'leave.request');
  const errs = validateLeave(input);
  if (errs.length) fail(errs);
  const emp = await db.get<EmployeeProfile>(COL.employees, input.employeeId);
  if (!emp || !emp.active) fail('Karyawan tidak ditemukan atau nonaktif.');
  if (user.role === 'EMPLOYEE' && emp.id !== user.employeeId) throw new ForbiddenError('leave.request', user.role);
  if (user.role === 'KEPALA_BAGIAN' && emp.departmentId !== user.departmentId) throw new ForbiddenError('leave.request', user.role);
  const cfg = await loadConfig();
  const holidays = holidayMap(cfg.holidays);
  const res = resolveLeavePay({ subType: input.subType, startDate: input.startDate, endDate: input.endDate, settings: cfg.settings, schedule: cfg.schedule, holidays, hasAttachment: !!input.attachmentUrl });
  if (res.workingDates.length === 0) fail('Rentang tanggal tidak mencakup hari kerja (Senin–Sabtu non-libur).');
  const overlap = (await db.list<LeaveRequest>(COL.leaves, [{ field: 'employeeId', op: '==', value: emp.id }])).find(
    (l) => l.status !== 'REJECTED' && l.startDate <= input.endDate && l.endDate >= input.startDate,
  );
  if (overlap) fail(`Tanggal bertumpuk dengan pengajuan ${overlap.id} (${overlap.status}).`);
  const def = leaveDef(input.subType);
  const id = uid('LV-');
  const doc: Doc = {
    id,
    employeeId: emp.id,
    employeeName: emp.fullName,
    departmentId: emp.departmentId,
    type: def.type,
    subType: input.subType,
    startDate: input.startDate,
    endDate: input.endDate,
    workingDays: res.workingDates.length,
    reason: input.reason.trim(),
    attachmentUrl: input.attachmentUrl ?? null,
    attachmentName: input.attachmentName ?? null,
    status: 'PENDING',
    requestedBy: user.uid,
    requestedByName: user.displayName,
    history: [hist(user, 'REQUESTED', input.reason)],
    createdAt: SERVER_TS,
    updatedAt: SERVER_TS,
  };
  await db.set(COL.leaves, id, doc);
  await audit(user, 'LEAVE_REQUEST', 'leave_requests', id, `${def.label} ${emp.fullName} ${input.startDate}–${input.endDate} diajukan`);
  return id;
}

/** Pratinjau hak upah (untuk dialog persetujuan). */
export async function previewLeavePay(req: Pick<LeaveRequest, 'employeeId' | 'subType' | 'startDate' | 'endDate' | 'attachmentUrl' | 'id'>, overridePercent?: number | null): Promise<LeavePayResolution> {
  const cfg = await loadConfig();
  const holidays = holidayMap(cfg.holidays);
  const [emp, mine] = await Promise.all([db.get<EmployeeProfile>(COL.employees, req.employeeId), db.list<LeaveRequest>(COL.leaves, [{ field: 'employeeId', op: '==', value: req.employeeId }])]);
  const year = req.startDate.slice(0, 4);
  const annualUsed = mine.filter((l) => l.id !== req.id && l.status === 'APPROVED' && l.subType === 'CUTI_TAHUNAN' && l.startDate.startsWith(year)).reduce((s, l) => s + (l.paidDays ?? 0), 0);
  return resolveLeavePay({
    subType: req.subType,
    startDate: req.startDate,
    endDate: req.endDate,
    settings: cfg.settings,
    schedule: cfg.schedule,
    holidays,
    priorSickDays: priorContinuousSickDays(mine.filter((l) => l.id !== req.id), req.startDate, cfg.schedule, holidays),
    annualUsedDays: annualUsed,
    employeeStartDate: emp?.startDate,
    hasAttachment: !!req.attachmentUrl,
    overridePercent,
  });
}

export async function decideLeave(user: HrUser, stale: LeaveRequest, decision: 'APPROVED' | 'REJECTED', opts: { note?: string; overridePercent?: number | null } = {}) {
  assertCan(user, 'leave.decide');
  const req = await db.get<LeaveRequest>(COL.leaves, stale.id); // baca ulang: hindari keputusan ganda dari tampilan basi
  if (!req) fail('Pengajuan tidak ditemukan.');
  if (req.status !== 'PENDING') fail('Pengajuan ini sudah diputuskan.');
  if (req.requestedBy === user.uid && user.role !== 'OWNER') fail('Anda tidak dapat menyetujui pengajuan Anda sendiri.');
  const note = (opts.note ?? '').trim();
  if (decision === 'REJECTED' && note.length < 3) fail('Alasan penolakan wajib diisi.');
  const patch: Doc = { status: decision, decidedBy: user.uid, decidedByName: user.displayName, decidedAt: new Date().toISOString(), decisionNote: note, history: [...req.history, hist(user, decision, note)], updatedAt: SERVER_TS };
  let summary = '';
  if (decision === 'APPROVED') {
    if (opts.overridePercent != null && (opts.overridePercent < 0 || opts.overridePercent > 100)) fail('Persentase upah harus 0–100.');
    if (opts.overridePercent != null && note.length < 5) fail('Penetapan hak upah manual wajib disertai catatan dasar (min. 5 karakter).');
    const res = await previewLeavePay(req, opts.overridePercent);
    patch.paidByDate = res.byDate;
    patch.paidDays = Number(res.paidDays.toFixed(2));
    patch.payBasis = res.basis;
    patch.payOverridePercent = opts.overridePercent ?? null;
    summary = ` — hak upah ${patch.paidDays} dari ${res.workingDates.length} hari kerja`;
  }
  await db.set(COL.leaves, req.id, patch, true);
  await audit(user, `LEAVE_${decision}`, 'leave_requests', req.id, `${req.employeeName} ${req.startDate}–${req.endDate} ${decision === 'APPROVED' ? 'disetujui' : 'ditolak'}${summary}`);
  if (decision === 'APPROVED' && req.startDate <= todayWib()) {
    await processRange(user, req.startDate, req.endDate < todayWib() ? req.endDate : todayWib(), { employeeIds: [req.employeeId] });
  }
}
