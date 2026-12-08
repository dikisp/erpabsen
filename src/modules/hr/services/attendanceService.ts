import type {
  AttendanceCorrection,
  AttendanceLog,
  AttendanceLogDeletion,
  AttendanceRecord,
  EmployeeProfile,
  HrUser,
  LeaveRequest,
  OvertimeRequest,
  PayrollRun,
  PunchType,
} from '../types';
import { assertCan, ForbiddenError } from '../auth/permissions';
import { addDays, daysBetween, dowOf, hhmmToMin, mondayOf, pad2, toWib, todayWib, wibToIso } from '../engine/dateUtils';
import { businessDate, deriveDay, getDayType, holidayMap, sameRecord } from '../engine/AttendanceEngine';
import { evaluateOvertimeAttendance } from '../engine/OvertimeEngine';
import { buildEventId } from '../engine/eventId';
import { validateCorrection, validateManualPunch } from '../engine/validators';
import { COL, SERVER_TS, db, type BatchOp, type Doc } from './db';
import { audit, auditOp, fail, hist, uid } from './common';
import { loadConfig } from './settingsService';
import { autoPrepare } from './payrollService';

/**
 * Memproses raw log (immutable) → attendance_records (turunan, dapat dihitung ulang).
 * Hari yang termasuk payroll terkunci (APPROVED/PAID) tidak pernah dihitung ulang.
 */
export async function processRange(actor: HrUser, start: string, end: string, opts: { employeeIds?: string[] } = {}) {
  assertCan(actor, 'attendance.manage');
  const cfg = await loadConfig();
  const holidays = holidayMap(cfg.holidays);
  const cut = `${pad2(cfg.settings.dayCutoffHour)}:00`;
  const today = todayWib();
  const [profiles, logs, deletions, leaves, corrections, overtimes, existing, runs] = await Promise.all([
    db.list<EmployeeProfile>(COL.employees),
    db.list<AttendanceLog>(COL.logs, [{ field: 'timestamp', op: '>=', value: wibToIso(addDays(start, -1), '00:00') }, { field: 'timestamp', op: '<=', value: wibToIso(addDays(end, 1), '12:00') }]),
    db.list<AttendanceLogDeletion>(COL.logDeletions),
    db.list<LeaveRequest>(COL.leaves, [{ field: 'endDate', op: '>=', value: start }]),
    db.list<AttendanceCorrection>(COL.corrections, [{ field: 'date', op: '>=', value: start }, { field: 'date', op: '<=', value: end }]),
    db.list<OvertimeRequest>(COL.overtime, [{ field: 'date', op: '>=', value: addDays(start, -1) }, { field: 'date', op: '<=', value: end }]),
    db.list<AttendanceRecord>(COL.records, [{ field: 'date', op: '>=', value: start }, { field: 'date', op: '<=', value: end }]),
    db.list<PayrollRun>(COL.runs),
  ]);
  const deletedIds = new Set(deletions.map((d) => d.eventId));
  const deletedKeys = new Set(deletions.map((d) => `${d.deviceId}|${d.fingerprintId}|${d.timestamp}`));
  const fpMap = new Map<string, string>();
  for (const p of profiles) if (p.fingerprintId && (p.active || !fpMap.has(p.fingerprintId))) fpMap.set(p.fingerprintId, p.id);

  const validLogs = logs.filter((l) => !deletedIds.has(l.id) && !deletedKeys.has(`${l.deviceId}|${l.fingerprintId}|${l.timestamp}`));
  const logsByEmp = new Map<string, AttendanceLog[]>();
  for (const l of validLogs) {
    const empId = l.employeeId ?? fpMap.get(l.fingerprintId);
    if (!empId) continue;
    (logsByEmp.get(empId) ?? logsByEmp.set(empId, []).get(empId)!).push({ ...l, employeeId: empId });
  }

  const lockedRuns = runs.filter((r) => r.locked);
  const nowIso = new Date().toISOString();
  const ops: BatchOp[] = [];

  // Evaluasi pengajuan lembur disetujui Owner & kumpulkan log lembur agar tidak merusak absensi reguler / hari kerja berikutnya.
  const claimedByOvertime = new Set<string>();
  for (const ot of overtimes) {
    if (ot.status !== 'APPROVED') continue;
    if (opts.employeeIds && !opts.employeeIds.includes(ot.employeeId)) continue;
    const ev = evaluateOvertimeAttendance({ request: ot, logs: logsByEmp.get(ot.employeeId) ?? [], nowIso });
    for (const id of ev.claimedLogIds) claimedByOvertime.add(id);
    if (
      ot.verification !== 'VERIFIED' &&
      !lockedRuns.some((r) => ot.date >= r.periodStart && ot.date <= r.periodEnd) &&
      (ot.attendanceStatus !== ev.attendanceStatus ||
        ot.actualStart !== ev.actualStart ||
        ot.actualEnd !== ev.actualEnd ||
        ot.attendanceNote !== ev.note)
    ) {
      ops.push({
        op: 'set',
        col: COL.overtime,
        id: ot.id,
        merge: true,
        data: {
          overtimeSchedule: ev.schedule,
          attendanceStatus: ev.attendanceStatus,
          attendanceNote: ev.note,
          outOfRangeTaps: ev.outOfRangeTaps,
          actualStart: ev.actualStart,
          actualEnd: ev.actualEnd,
          actualMinutes: ev.actualMinutes,
          attendanceEvaluatedAt: nowIso,
        },
      });
    }
  }

  const rangeMinIso = wibToIso(start, cut);
  const rangeMaxIso = wibToIso(addDays(end, 1), cut);
  const byKey = new Map<string, AttendanceLog[]>();
  for (const l of validLogs) {
    if (claimedByOvertime.has(l.id)) continue;
    if (l.timestamp < rangeMinIso || l.timestamp > rangeMaxIso) continue;
    const empId = l.employeeId ?? fpMap.get(l.fingerprintId);
    if (!empId) continue;
    const k = `${empId}|${businessDate(l.timestamp, cfg.settings.dayCutoffHour)}`;
    (byKey.get(k) ?? byKey.set(k, []).get(k)!).push(l);
  }
  const recMap = new Map(existing.map((r) => [r.id, r]));
  for (const emp of profiles) {
    if (opts.employeeIds && !opts.employeeIds.includes(emp.id)) continue;
    for (const date of daysBetween(start, end)) {
      if (date > today || date < emp.startDate || (emp.endDate && date > emp.endDate)) continue;
      if (lockedRuns.some((r) => date >= r.periodStart && date <= r.periodEnd)) continue;
      const rec = deriveDay({
        employee: emp,
        date,
        logs: byKey.get(`${emp.id}|${date}`) ?? [],
        corrections: corrections.filter((c) => c.employeeId === emp.id && c.date === date && c.status === 'APPROVED'),
        leave: leaves.find((l) => l.employeeId === emp.id && l.status === 'APPROVED' && l.startDate <= date && l.endDate >= date) ?? null,
        hasApprovedOvertime: overtimes.some((o) => o.employeeId === emp.id && o.date === date && o.status === 'APPROVED'),
        schedule: cfg.schedule,
        settings: cfg.settings,
        holidays,
        nowIso,
      });
      const old = recMap.get(rec.id);
      if (!old && rec.dayType !== 'WORKDAY' && rec.status === 'OFF') continue; // tidak perlu record untuk hari libur tanpa aktivitas
      if (old && sameRecord(old, rec)) continue;
      ops.push({ op: 'set', col: COL.records, id: rec.id, data: rec as unknown as Doc });
      if (old) {
        const fmt = (iso: string | null) => (iso ? toWib(iso).time : '—');
        ops.push(auditOp(actor, 'ATTENDANCE_CALC', COL.records, rec.id, `Rekap ${emp.fullName} (${date}) diperbarui: masuk ${fmt(old.clockIn)}→${fmt(rec.clockIn)}, pulang ${fmt(old.clockOut)}→${fmt(rec.clockOut)}, status ${old.status}→${rec.status}`));
      }
    }
  }
  if (ops.length) await db.batch(ops);
  return { changed: ops.length };
}

export async function addManualLog(user: HrUser, input: { employeeId: string; type: PunchType; date: string; time: string; note: string }) {
  assertCan(user, 'attendance.manage');
  const errs = validateManualPunch(input);
  if (errs.length) fail(errs);
  const emp = await db.get<EmployeeProfile>(COL.employees, input.employeeId);
  if (!emp) fail('Karyawan tidak ditemukan.');
  const ts = wibToIso(input.date, input.time);
  if (ts > new Date().toISOString()) fail('Waktu pencatatan tidak boleh di masa depan.');
  const fp = emp.fingerprintId || emp.id;
  const id = buildEventId('MANUAL', fp, ts, input.type);
  const doc: Doc = { id, deviceId: 'MANUAL', fingerprintId: fp, employeeId: emp.id, type: input.type, timestamp: ts, source: 'MANUAL', rawStatus: null, note: input.note.trim(), createdBy: user.uid, receivedAt: SERVER_TS };
  if (!(await db.createIfAbsent(COL.logs, id, doc))) fail('Log identik (karyawan, jenis, waktu) sudah ada — dianggap duplikat.');
  await audit(user, 'ATTENDANCE_MANUAL', 'attendance_logs', id, `Input manual ${input.type} ${emp.fullName} ${input.date} ${input.time}: ${input.note}`);
  const bd = businessDate(ts, (await loadConfig()).settings.dayCutoffHour);
  await processRange(user, bd, bd, { employeeIds: [emp.id] });
}

export async function verifyDay(user: HrUser, date: string) {
  assertCan(user, 'attendance.manage');
  const cfg = await loadConfig();
  const now = toWib(new Date().toISOString());
  const type = getDayType(date, cfg.schedule, holidayMap(cfg.holidays));
  if (date > now.date || (date === now.date && type === 'WORKDAY' && now.minutes < hhmmToMin(cfg.schedule.endTime))) {
    fail(`Absensi ${date} belum dapat diverifikasi sebelum jam kerja selesai (${cfg.schedule.endTime} WIB).`);
  }
  await processRange(user, date, date);
  const recs = await db.list<AttendanceRecord>(COL.records, [{ field: 'date', op: '==', value: date }]);
  const ops: BatchOp[] = recs
    .filter((r) => !r.verified)
    .map((r) => ({ op: 'set', col: COL.records, id: r.id, merge: true, data: { verified: true, verifiedBy: user.uid, verifiedByName: user.displayName, verifiedAt: SERVER_TS } }));
  if (ops.length) await db.batch(ops);
  const incomplete = recs.filter((r) => r.status === 'INCOMPLETE').length;
  await audit(user, 'ATTENDANCE_VERIFY', 'attendance_records', date, `Absensi ${date} diverifikasi (${recs.length} record, ${incomplete} tidak lengkap)`);
  let autoPayroll = false;
  if (dowOf(date) === 6) {
    try {
      await autoPrepare(user, mondayOf(date));
      autoPayroll = true;
    } catch (e) {
      if (e instanceof ForbiddenError) autoPayroll = false;
      else console.warn('[HR] auto-prepare payroll gagal', e);
    }
  }
  return { verified: ops.length, total: recs.length, incomplete, autoPayroll };
}

// ---------------- Koreksi absensi ----------------
export async function submitCorrection(
  user: HrUser,
  input: { employeeId: string; employeeName: string; departmentId: string; date: string; clockIn?: string | null; clockOut?: string | null; otStart?: string | null; otEnd?: string | null; reason: string },
) {
  assertCan(user, 'correction.request');
  if (user.role === 'EMPLOYEE' && input.employeeId !== user.employeeId) throw new ForbiddenError('correction.request', user.role);
  if (user.role === 'KEPALA_BAGIAN' && input.departmentId !== user.departmentId) throw new ForbiddenError('correction.request', user.role);
  const errs = validateCorrection(input);
  if (errs.length) fail(errs);
  if (input.date > todayWib()) fail('Tanggal koreksi tidak boleh di masa depan.');
  const locked = (await db.list<PayrollRun>(COL.runs)).find((r) => r.locked && input.date >= r.periodStart && input.date <= r.periodEnd);
  if (locked) fail(`Absensi ${input.date} termasuk payroll ${locked.id} (${locked.status}) yang sudah terkunci. Ajukan adjustment payroll, bukan koreksi absensi.`);
  const id = uid('COR-');
  const doc: Doc = { ...input, id, status: 'PENDING', requestedBy: user.uid, requestedByName: user.displayName, history: [hist(user, 'REQUESTED', input.reason)], createdAt: SERVER_TS, updatedAt: SERVER_TS };
  await db.set(COL.corrections, id, doc);
  await audit(user, 'CORRECTION_REQUEST', 'attendance_corrections', id, `Koreksi absensi ${input.employeeName} ${input.date} diajukan: ${input.reason}`);
  return id;
}

export async function decideCorrection(user: HrUser, stale: AttendanceCorrection, decision: 'APPROVED' | 'REJECTED', note: string) {
  assertCan(user, 'correction.decide');
  const c = await db.get<AttendanceCorrection>(COL.corrections, stale.id); // baca ulang: hindari keputusan ganda dari tampilan basi
  if (!c) fail('Koreksi tidak ditemukan.');
  if (c.status !== 'PENDING') fail('Koreksi ini sudah diputuskan.');
  if (c.requestedBy === user.uid && user.role !== 'OWNER') fail('Anda tidak dapat menyetujui koreksi yang Anda ajukan sendiri.');
  if (decision === 'REJECTED' && note.trim().length < 3) fail('Alasan penolakan wajib diisi.');
  await db.set(COL.corrections, c.id, { status: decision, decidedBy: user.uid, decidedByName: user.displayName, decidedAt: new Date().toISOString(), decisionNote: note.trim(), history: [...c.history, hist(user, decision, note)], updatedAt: SERVER_TS }, true);
  await audit(user, `CORRECTION_${decision}`, 'attendance_corrections', c.id, `Koreksi ${c.employeeName} ${c.date} ${decision === 'APPROVED' ? 'disetujui' : 'ditolak'}${note ? `: ${note}` : ''}`);
  if (decision === 'APPROVED') await processRange(user, c.date, c.date, { employeeIds: [c.employeeId] });
}

/** Edit jam masuk/pulang pada processed attendance (HR/Owner), tetap menjaga raw log immutable & mencatat before/after. */
export async function editAttendanceLogTime(
  user: HrUser,
  input: { employeeId: string; employeeName: string; departmentId: string; date: string; clockIn?: string | null; clockOut?: string | null; reason: string },
) {
  assertCan(user, 'attendance.manage');
  const errs = validateCorrection(input);
  if (errs.length) fail(errs);
  const locked = (await db.list<PayrollRun>(COL.runs)).find((r) => r.locked && input.date >= r.periodStart && input.date <= r.periodEnd);
  if (locked) fail(`Absensi ${input.date} termasuk payroll ${locked.id} (${locked.status}) yang sudah terkunci.`);

  const oldRec = await db.get<AttendanceRecord>(COL.records, `${input.employeeId}_${input.date}`);
  const before = oldRec ? { clockIn: oldRec.clockIn ? toWib(oldRec.clockIn).time : null, clockOut: oldRec.clockOut ? toWib(oldRec.clockOut).time : null, status: oldRec.status } : null;
  const id = uid('COR-');
  const nowIso = new Date().toISOString();
  const doc: Doc = {
    ...input,
    id,
    status: 'APPROVED',
    requestedBy: user.uid,
    requestedByName: user.displayName,
    decidedBy: user.uid,
    decidedByName: user.displayName,
    decidedAt: nowIso,
    decisionNote: input.reason.trim(),
    history: [hist(user, 'REQUESTED', input.reason), hist(user, 'APPROVED', 'Edit langsung oleh HR/Owner')],
    createdAt: SERVER_TS,
    updatedAt: SERVER_TS,
  };
  await db.set(COL.corrections, id, doc);
  await processRange(user, input.date, input.date, { employeeIds: [input.employeeId] });
  const afterRec = await db.get<AttendanceRecord>(COL.records, `${input.employeeId}_${input.date}`);
  const after = afterRec ? { clockIn: afterRec.clockIn ? toWib(afterRec.clockIn).time : null, clockOut: afterRec.clockOut ? toWib(afterRec.clockOut).time : null, status: afterRec.status } : null;
  await audit(user, 'ATTENDANCE_EDIT', COL.records, `${input.employeeId}_${input.date}`, `Edit absensi ${input.employeeName} (${input.date}): ${input.reason}`, { before, after, role: user.role });
}

/**
 * Soft-delete log fingerprint spesifik:
 * - Raw log tetap utuh di attendance_logs (immutable), dicatat di attendance_log_deletions agar tidak masuk ulang saat re-sync.
 * - Solution X100-C (TCP 4370 / ADMS) hanya punya CMD_CLEAR_ATTLOG (hapus seluruh log), tidak mendukung hapus 1 transaksi individual,
 *   sehingga status mesin dicatat jujur sebagai UNSUPPORTED.
 */
export async function deleteAttendanceLog(
  user: HrUser,
  log: AttendanceLog,
  reason: string,
  employeeName?: string | null,
): Promise<AttendanceLogDeletion> {
  assertCan(user, 'attendance.manage');
  const cleanReason = reason.trim();
  if (cleanReason.length < 5) fail('Alasan penghapusan minimal 5 karakter.');
  const cfg = await loadConfig();
  const bizDate = businessDate(log.timestamp, cfg.settings.dayCutoffHour);
  const locked = (await db.list<PayrollRun>(COL.runs)).find((r) => r.locked && bizDate >= r.periodStart && bizDate <= r.periodEnd);
  if (locked) fail(`Log tanggal ${bizDate} termasuk payroll ${locked.id} (${locked.status}) yang sudah terkunci.`);

  const existingDel = await db.get<AttendanceLogDeletion>(COL.logDeletions, log.id);
  if (existingDel) fail('Log ini sudah masuk daftar penghapusan.');

  const nowIso = new Date().toISOString();
  const msg =
    log.deviceId === 'MANUAL' || log.source === 'MANUAL' || log.source === 'CSV' || log.source === 'MOCK'
      ? 'Log berasal dari input manual/file/simulasi; tidak ada transaksi fisik pada mesin fingerprint.'
      : 'Protokol mesin Solution X100-C (TCP 4370 / ADMS) tidak mendukung penghapusan 1 transaksi absensi secara individual (hanya hapus seluruh log yang dilarang). Log dibatalkan di ERP dan diblokir dari sinkronisasi ulang.';

  const deletion: AttendanceLogDeletion = {
    id: log.id,
    eventId: log.id,
    deviceId: log.deviceId,
    employeeId: log.employeeId ?? null,
    employeeName: employeeName ?? null,
    fingerprintId: log.fingerprintId,
    timestamp: log.timestamp,
    type: log.type,
    reason: cleanReason,
    deletedBy: user.uid,
    deletedByName: user.displayName,
    deletedByRole: user.role,
    deletedAt: nowIso,
    deviceSyncStatus: 'UNSUPPORTED',
    deviceSyncMessage: msg,
    confirmedAt: nowIso,
  };

  await db.set(COL.logDeletions, log.id, deletion as unknown as Doc);
  await audit(
    user,
    'ATTENDANCE_LOG_DELETE',
    COL.logs,
    log.id,
    `Hapus log ${employeeName || `PIN ${log.fingerprintId}`} (${toWib(log.timestamp).date} ${toWib(log.timestamp).time} WIB): ${cleanReason} [Mesin: UNSUPPORTED]`,
    {
      role: user.role,
      before: { eventId: log.id, deviceId: log.deviceId, fingerprintId: log.fingerprintId, timestamp: log.timestamp, type: log.type },
      after: { deleted: true, deviceSyncStatus: deletion.deviceSyncStatus, deviceSyncMessage: msg, confirmedAt: nowIso },
    },
  );
  await processRange(user, bizDate, bizDate, log.employeeId ? { employeeIds: [log.employeeId] } : {});
  return deletion;
}
