import type {
  AdjustmentType,
  AttendanceRecord,
  Department,
  HrUser,
  LeaveRequest,
  OvertimeRequest,
  PayrollAdjustment,
  PayrollRecord,
  PayrollRun,
  PayrollSlip,
  PayrollStatus,
} from '../types';
import { assertCan } from '../auth/permissions';
import { addDays, dowOf, saturdayOf } from '../engine/dateUtils';
import { calculatePayroll, canTransition, payrollRunId, type PayrollCalculation } from '../engine/PayrollEngine';
import { validateAdjustment } from '../engine/validators';
import { getFirebaseApp, useCloudFunctions } from '@/lib/firebase';
import { COL, SERVER_TS, db, type BatchOp, type Doc } from './db';
import { audit, auditOp, fail, hist, uid } from './common';
import { loadConfig } from './settingsService';
import { loadEmployeesFull } from './employeeService';

/**
 * Orkestrasi payroll. Perhitungan SELALU memakai PayrollEngine (tidak mempercayai angka dari UI).
 * Di mode Firebase, tulis ke payroll_* hanya boleh dari Cloud Functions (lihat functions/src/index.ts);
 * mode demo menjalankan alur yang sama secara lokal.
 */

async function viaCloud<T>(action: string, payload: Record<string, unknown>): Promise<T> {
  const { getFunctions, httpsCallable } = await import('firebase/functions');
  const region = (import.meta.env.VITE_FIREBASE_FUNCTIONS_REGION as string | undefined) || 'asia-southeast2';
  const fn = httpsCallable<Record<string, unknown>, T>(getFunctions(getFirebaseApp(), region), 'hrPayrollAction');
  return (await fn({ action, ...payload })).data;
}

async function loadInputs(periodStart: string) {
  const end = saturdayOf(periodStart);
  const [employees, departments, records, leaves, overtimes, adjustments, cfg] = await Promise.all([
    loadEmployeesFull(),
    db.list<Department>(COL.departments),
    db.list<AttendanceRecord>(COL.records, [{ field: 'date', op: '>=', value: periodStart }, { field: 'date', op: '<=', value: end }]),
    db.list<LeaveRequest>(COL.leaves, [{ field: 'endDate', op: '>=', value: periodStart }]),
    db.list<OvertimeRequest>(COL.overtime, [{ field: 'date', op: '>=', value: addDays(periodStart, -1) }, { field: 'date', op: '<=', value: end }]),
    db.list<PayrollAdjustment>(COL.adjustments, [{ field: 'targetPeriodStart', op: '==', value: periodStart }]),
    loadConfig(),
  ]);
  return {
    periodStart,
    employees,
    departments,
    records,
    leaves: leaves.filter((l) => l.status === 'APPROVED' && l.startDate <= end),
    overtimes,
    adjustments,
    settings: cfg.settings,
    schedule: cfg.schedule,
    holidays: cfg.holidays,
  };
}

function assertMonday(periodStart: string) {
  if (dowOf(periodStart) !== 1) fail('Periode payroll harus dimulai hari Senin (Senin–Sabtu).');
}

/** Pratinjau tanpa menyimpan (dashboard: estimasi payroll mingguan). */
export async function previewPayroll(user: HrUser, periodStart: string): Promise<PayrollCalculation> {
  assertCan(user, 'payroll.view');
  assertMonday(periodStart);
  return calculatePayroll({ ...(await loadInputs(periodStart)), nowIso: new Date().toISOString() });
}

export async function calculateRun(user: HrUser, periodStart: string, opts: { auto?: boolean } = {}): Promise<PayrollRun | null> {
  assertCan(user, 'payroll.prepare');
  assertMonday(periodStart);
  if (useCloudFunctions) return viaCloud<PayrollRun | null>('calculate', { periodStart, auto: !!opts.auto });
  const runId = payrollRunId(periodStart);
  const existing = await db.get<PayrollRun>(COL.runs, runId);
  if (existing && existing.status !== 'DRAFT') {
    if (opts.auto) return existing;
    fail(`Payroll ${runId} berstatus ${existing.status} dan terkunci dari perhitungan ulang. Gunakan adjustment di periode berikutnya untuk koreksi.`);
  }
  const nowIso = new Date().toISOString();
  const calc = calculatePayroll({ ...(await loadInputs(periodStart)), nowIso });
  const run: Doc = {
    id: runId,
    periodStart,
    periodEnd: calc.periodEnd,
    payDate: calc.periodEnd,
    status: 'DRAFT',
    locked: false,
    version: (existing?.version ?? 0) + 1,
    ...calc.totals,
    saturdayVerified: calc.saturdayVerified,
    blockers: calc.blockers,
    warnings: calc.warnings,
    calculatedAt: nowIso,
    calculatedBy: user.uid,
    calculatedByName: user.displayName,
    history: [...(existing?.history ?? []), hist(user, opts.auto ? 'AUTO_CALCULATED' : 'CALCULATED', `v${(existing?.version ?? 0) + 1}`)],
    updatedAt: SERVER_TS,
    ...(existing ? {} : { createdAt: SERVER_TS }),
  };
  const [oldRecs, otList] = await Promise.all([
    db.list<PayrollRecord>(COL.payrollRecords, [{ field: 'runId', op: '==', value: runId }]),
    db.list<OvertimeRequest>(COL.overtime, [{ field: 'payrollRunId', op: '==', value: runId }]),
  ]);
  const ops: BatchOp[] = [{ op: 'set', col: COL.runs, id: runId, data: run, merge: true }];
  const keep = new Set(calc.records.map((r) => r.id));
  for (const r of oldRecs) if (!keep.has(r.id)) ops.push({ op: 'delete', col: COL.payrollRecords, id: r.id });
  for (const r of calc.records) ops.push({ op: 'set', col: COL.payrollRecords, id: r.id, data: r as unknown as Doc });
  const included = new Set(calc.records.flatMap((r) => r.overtimeIds));
  for (const id of included) ops.push({ op: 'set', col: COL.overtime, id, data: { payrollRunId: runId }, merge: true });
  for (const o of otList) if (!included.has(o.id)) ops.push({ op: 'set', col: COL.overtime, id: o.id, data: { payrollRunId: null }, merge: true });
  ops.push(auditOp(user, opts.auto ? 'PAYROLL_AUTO_CALC' : 'PAYROLL_CALC', 'payroll_runs', runId, `Payroll ${periodStart}–${calc.periodEnd} dihitung: ${calc.records.length} karyawan, neto Rp ${calc.totals.totalNet.toLocaleString('id-ID')}`));
  await db.batch(ops);
  return { ...(run as unknown as PayrollRun), createdAt: existing?.createdAt };
}

/** Dipanggil otomatis setelah absensi Sabtu diverifikasi. */
export async function autoPrepare(user: HrUser, periodStart: string) {
  return calculateRun(user, periodStart, { auto: true });
}

async function mustRun(runId: string): Promise<PayrollRun> {
  const run = await db.get<PayrollRun>(COL.runs, runId);
  if (!run) fail(`Payroll ${runId} tidak ditemukan.`);
  return run;
}

async function transition(user: HrUser, run: PayrollRun, to: PayrollStatus, action: string, extra: Doc, note?: string, slips?: PayrollSlip[]) {
  if (!canTransition(run.status, to)) fail(`Transisi status ${run.status} → ${to} tidak diizinkan.`);
  const recs = await db.list<PayrollRecord>(COL.payrollRecords, [{ field: 'runId', op: '==', value: run.id }]);
  await db.transaction(async (tx) => {
    const cur = await tx.get<PayrollRun>(COL.runs, run.id);
    if (!cur || cur.status !== run.status) throw new Error('Status payroll telah berubah oleh pengguna lain. Muat ulang halaman.');
    tx.set(COL.runs, run.id, { status: to, ...extra, history: [...cur.history, hist(user, action, note)], updatedAt: SERVER_TS }, true);
    for (const r of recs) tx.set(COL.payrollRecords, r.id, { runStatus: to }, true);
    for (const s of slips ?? []) tx.set(COL.slips, s.id, s as unknown as Doc);
  });
}

export async function submitForReview(user: HrUser, runId: string) {
  assertCan(user, 'payroll.prepare');
  if (useCloudFunctions) return void (await viaCloud('submit', { runId }));
  const run = await mustRun(runId);
  if (run.status !== 'DRAFT') fail('Hanya payroll berstatus DRAFT yang dapat diajukan.');
  const fresh = await calculateRun(user, run.periodStart);
  if (fresh && fresh.blockers.length) fail(`Payroll belum dapat diajukan: ${fresh.blockers.join(' ')}`);
  await transition(user, run, 'REVIEW', 'SUBMITTED', { submittedAt: new Date().toISOString(), submittedByName: user.displayName });
  await audit(user, 'PAYROLL_SUBMIT', 'payroll_runs', runId, `Payroll ${run.periodStart} diajukan ke Owner`);
}

export async function returnToDraft(user: HrUser, runId: string, note: string) {
  assertCan(user, 'payroll.approve');
  if (useCloudFunctions) return void (await viaCloud('return', { runId, note }));
  if (note.trim().length < 3) fail('Catatan pengembalian wajib diisi.');
  const run = await mustRun(runId);
  await transition(user, run, 'DRAFT', 'RETURNED', { submittedAt: null }, note);
  await audit(user, 'PAYROLL_RETURN', 'payroll_runs', runId, `Payroll ${run.periodStart} dikembalikan ke Draft: ${note}`);
}

/** Persetujuan Owner = finalisasi & penguncian. Backend menghitung ulang & membandingkan sebelum mengunci. */
export async function approveRun(user: HrUser, runId: string, note?: string) {
  assertCan(user, 'payroll.approve');
  if (useCloudFunctions) return void (await viaCloud('approve', { runId, note }));
  const run = await mustRun(runId);
  if (run.status !== 'REVIEW') fail('Payroll harus berstatus REVIEW untuk disetujui.');
  const fresh = calculatePayroll({ ...(await loadInputs(run.periodStart)), nowIso: new Date().toISOString() });
  if (fresh.blockers.length) fail(`Tidak dapat disetujui: ${fresh.blockers.join(' ')}`);
  if (fresh.totals.totalNet !== run.totalNet || fresh.totals.employeeCount !== run.employeeCount) {
    fail('Data absensi/lembur/adjustment berubah sejak diajukan (neto berbeda dari hasil hitung ulang). Kembalikan ke Draft dan hitung ulang.');
  }
  await transition(user, run, 'APPROVED', 'APPROVED', { locked: true, approvedAt: new Date().toISOString(), approvedBy: user.uid, approvedByName: user.displayName }, note);
  await audit(user, 'PAYROLL_APPROVE', 'payroll_runs', runId, `Payroll ${run.periodStart}–${run.periodEnd} disetujui & dikunci (neto Rp ${run.totalNet.toLocaleString('id-ID')})`);
}

export async function markPaid(user: HrUser, runId: string, args: { method: string; reference: string; paidDate: string }) {
  assertCan(user, 'payroll.pay');
  if (useCloudFunctions) return void (await viaCloud('pay', { runId, ...args }));
  if (args.method.trim().length < 2) fail('Metode pembayaran wajib diisi.');
  const run = await mustRun(runId);
  if (run.status !== 'APPROVED') fail('Pembayaran hanya dapat dicatat setelah payroll DISETUJUI Owner.');
  const recs = await db.list<PayrollRecord>(COL.payrollRecords, [{ field: 'runId', op: '==', value: runId }]);
  const issuedAt = new Date().toISOString();
  const slips: PayrollSlip[] = recs.map((r) => ({
    id: r.id,
    slipNo: `SG-${run.periodEnd.replace(/-/g, '')}-${r.employeeCode}`,
    runId,
    employeeId: r.employeeId,
    periodStart: run.periodStart,
    periodEnd: run.periodEnd,
    paymentDate: args.paidDate,
    status: 'PAID',
    issuedAt,
    record: { ...r, runStatus: 'PAID' },
  }));
  await transition(user, run, 'PAID', 'PAID', { paidAt: issuedAt, paidBy: user.uid, paidByName: user.displayName, paymentMethod: args.method, paymentRef: args.reference }, `${args.method} ${args.reference}`.trim(), slips);
  await audit(user, 'PAYROLL_PAID', 'payroll_runs', runId, `Pembayaran payroll ${run.periodStart}–${run.periodEnd} dicatat (${slips.length} slip diterbitkan)`);
}

export async function addAdjustment(
  user: HrUser,
  input: { employeeId: string; employeeName: string; targetPeriodStart: string; type: AdjustmentType; amount: number; reason: string; basis: string; refRunId?: string | null },
) {
  assertCan(user, 'payroll.adjust');
  const errs = validateAdjustment(input);
  if (errs.length) fail(errs);
  assertMonday(input.targetPeriodStart);
  const target = await db.get<PayrollRun>(COL.runs, payrollRunId(input.targetPeriodStart));
  if (target && target.status !== 'DRAFT') {
    fail(`Payroll periode ${input.targetPeriodStart} berstatus ${target.status} dan tidak dapat diubah. Untuk koreksi, pilih periode tujuan yang lebih baru (belum direview) dan isi referensi payroll yang dikoreksi.`);
  }
  const id = uid('ADJ-');
  const doc: Doc = { ...input, id, amount: Math.round(Number(input.amount)), status: 'ACTIVE', createdBy: user.uid, createdByName: user.displayName, createdAt: SERVER_TS, updatedAt: SERVER_TS };
  await db.set(COL.adjustments, id, doc);
  await audit(user, 'PAYROLL_ADJUST', 'payroll_adjustments', id, `${input.type} Rp ${Number(input.amount).toLocaleString('id-ID')} untuk ${input.employeeName} (periode ${input.targetPeriodStart}): ${input.reason}`);
  return id;
}

export async function voidAdjustment(user: HrUser, adj: PayrollAdjustment, reason: string) {
  assertCan(user, 'payroll.adjust');
  if (reason.trim().length < 3) fail('Alasan pembatalan wajib diisi.');
  const target = await db.get<PayrollRun>(COL.runs, payrollRunId(adj.targetPeriodStart));
  if (target && target.status !== 'DRAFT') fail('Adjustment pada payroll yang sudah diajukan/disetujui/dibayar tidak dapat dibatalkan.');
  await db.set(COL.adjustments, adj.id, { status: 'VOID', voidedByName: user.displayName, voidReason: reason, updatedAt: SERVER_TS }, true);
  await audit(user, 'PAYROLL_ADJUST_VOID', 'payroll_adjustments', adj.id, `Adjustment ${adj.type} ${adj.employeeName} dibatalkan: ${reason}`);
}
