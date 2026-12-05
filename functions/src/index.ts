/**
 * HOMYPACK ERP — Cloud Functions modul HR & Payroll
 *
 * - hrPayrollAction     (callable)  hitung / ajukan / kembalikan / setujui / bayar payroll — OTORITATIF
 * - hrIngestPunches     (HTTP)      endpoint agent LAN/SDK/middleware (header x-device-key) — dedup event ID
 * - hrAdmsPush          (HTTP)      endpoint push protokol ADMS (referensi; uji dengan perangkat Anda)
 * - hrWeeklyPayrollDraft(schedule)  Sabtu 21:30 WIB menyiapkan DRAFT payroll pekan berjalan
 * - hrSetUserRole       (callable)  Owner menetapkan peran pengguna (users/{uid})
 *
 * Payroll ditulis HANYA di sini (Security Rules menolak tulis dari klien). Angka dihitung ulang oleh
 * PayrollEngine (disalin dari src/modules/hr/engine via `npm run sync-engine`) — angka dari UI tidak dipercaya.
 */
import { createHash } from 'node:crypto';
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore, Timestamp, type DocumentData } from 'firebase-admin/firestore';
import { HttpsError, onCall, onRequest } from 'firebase-functions/v2/https';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { DEFAULT_SCHEDULE, DEFAULT_SETTINGS } from './hr/constants';
import { addDays, dowOf, mondayOf, saturdayOf, todayWib } from './hr/engine/dateUtils';
import { buildEventId } from './hr/engine/eventId';
import { calculatePayroll, canTransition, payrollRunId, type PayrollCalculation } from './hr/engine/PayrollEngine';
import type { Employee, HrSettings, PayrollRecord, PayrollRun, PayrollStatus, WorkSchedule } from './hr/types';

initializeApp();
const db = getFirestore();
const REGION = 'asia-southeast2';

type Role = 'OWNER' | 'ADMIN_HR' | 'FINANCE' | 'KEPALA_BAGIAN' | 'EMPLOYEE';
interface Actor { uid: string; name: string; role: Role | 'SYSTEM' }
const SYSTEM: Actor = { uid: 'system', name: 'Sistem (Scheduler)', role: 'SYSTEM' };

// ---------------------------------------------------------------- util
const iso = (v: unknown): unknown => (v instanceof Timestamp ? v.toDate().toISOString() : v);
function clean<T = DocumentData>(d: DocumentData): T {
  const walk = (x: unknown): unknown => (x instanceof Timestamp ? x.toDate().toISOString() : Array.isArray(x) ? x.map(walk) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, walk(v)])) : x);
  return walk(d) as T;
}

async function requireRole(uid: string | undefined, allowed: Role[]): Promise<Actor> {
  if (!uid) throw new HttpsError('unauthenticated', 'Harus login.');
  const s = await db.doc(`users/${uid}`).get();
  const d = s.data();
  if (!d || d.active === false || !allowed.includes(d.role)) throw new HttpsError('permission-denied', `Peran tidak diizinkan (${allowed.join('/')}).`);
  return { uid, name: d.displayName ?? uid, role: d.role as Role };
}

async function writeAll(ops: ((b: FirebaseFirestore.WriteBatch) => void)[]) {
  for (let i = 0; i < ops.length; i += 400) {
    const b = db.batch();
    ops.slice(i, i + 400).forEach((f) => f(b));
    await b.commit();
  }
}

const audit = (a: Actor, action: string, entity: string, entityId: string, summary: string) =>
  db.collection('hr_audit_logs').add({ at: FieldValue.serverTimestamp(), actorId: a.uid, actorName: a.name, actorRole: a.role, action, entity, entityId, summary, meta: null });

const hist = (a: Actor, action: string, note?: string) => ({ at: new Date().toISOString(), by: a.uid, byName: a.name, action, ...(note ? { note } : {}) });

// ---------------------------------------------------------------- data loader (padanan loadInputs di klien)
async function loadInputs(periodStart: string) {
  const end = saturdayOf(periodStart);
  const [emp, comp, dept, recs, leaves, ots, adjs, main, hol, schedules] = await Promise.all([
    db.collection('employees').get(),
    db.collection('employee_compensation').get(),
    db.collection('departments').get(),
    db.collection('attendance_records').where('date', '>=', periodStart).where('date', '<=', end).get(),
    db.collection('leave_requests').where('endDate', '>=', periodStart).get(),
    db.collection('overtime_requests').where('date', '>=', addDays(periodStart, -1)).where('date', '<=', end).get(),
    db.collection('payroll_adjustments').where('targetPeriodStart', '==', periodStart).get(),
    db.doc('hr_settings/main').get(),
    db.doc('hr_settings/holidays').get(),
    db.collection('work_schedules').get(),
  ]);
  const cm = new Map(comp.docs.map((d) => [d.id, clean(d.data())]));
  const employees = emp.docs.map((d) => {
    const p = clean<Record<string, unknown>>(d.data());
    const c = cm.get(d.id) as Record<string, unknown> | undefined;
    return { ...p, id: d.id, dailyWage: (c?.dailyWage as number) ?? 0, wageHistory: (c?.wageHistory as unknown[]) ?? [], bank: c?.bank ?? null, hasCompensation: !!c } as unknown as Employee;
  });
  const s = clean<Partial<HrSettings>>(main.data() ?? {});
  const settings: HrSettings = { ...DEFAULT_SETTINGS, ...s, overtime: { ...DEFAULT_SETTINGS.overtime, ...s.overtime }, leave: { ...DEFAULT_SETTINGS.leave, ...s.leave }, latePenalty: { ...DEFAULT_SETTINGS.latePenalty, ...s.latePenalty }, legal: { ...DEFAULT_SETTINGS.legal, ...s.legal } };
  const sch = schedules.docs.map((d) => clean<WorkSchedule>(d.data()));
  const schedule = sch.find((x) => x.isDefault && x.active) ?? sch.find((x) => x.active) ?? DEFAULT_SCHEDULE;
  return {
    periodStart,
    employees,
    departments: dept.docs.map((d) => ({ id: d.id, ...clean<{ name: string }>(d.data()) })),
    records: recs.docs.map((d) => clean(d.data())),
    leaves: leaves.docs.map((d) => clean(d.data())).filter((l) => l.status === 'APPROVED' && l.startDate <= end),
    overtimes: ots.docs.map((d) => ({ ...clean(d.data()), id: d.id })),
    adjustments: adjs.docs.map((d) => ({ ...clean(d.data()), id: d.id })),
    settings,
    schedule,
    holidays: (clean<{ items?: { date: string; name: string }[] }>(hol.data() ?? {}).items ?? []),
  } as unknown as Parameters<typeof calculatePayroll>[0] extends infer I ? Omit<I & object, 'nowIso'> : never;
}

const compute = async (periodStart: string): Promise<PayrollCalculation> => calculatePayroll({ ...(await loadInputs(periodStart)), nowIso: new Date().toISOString() } as Parameters<typeof calculatePayroll>[0]);

// ---------------------------------------------------------------- aksi payroll
async function calculateRun(a: Actor, periodStart: string, auto: boolean) {
  if (dowOf(periodStart) !== 1) throw new HttpsError('invalid-argument', 'Periode payroll harus dimulai hari Senin.');
  const id = payrollRunId(periodStart);
  const ref = db.doc(`payroll_runs/${id}`);
  const cur = (await ref.get()).data() as PayrollRun | undefined;
  if (cur && cur.status !== 'DRAFT') {
    if (auto) return cur;
    throw new HttpsError('failed-precondition', `Payroll ${id} berstatus ${cur.status} dan terkunci dari perhitungan ulang.`);
  }
  const calc = await compute(periodStart);
  const nowIso = new Date().toISOString();
  const version = (cur?.version ?? 0) + 1;
  const old = await db.collection('payroll_records').where('runId', '==', id).get();
  const keep = new Set(calc.records.map((r) => r.id));
  const included = new Set(calc.records.flatMap((r) => r.overtimeIds));
  const boundOt = await db.collection('overtime_requests').where('payrollRunId', '==', id).get();
  const ops: ((b: FirebaseFirestore.WriteBatch) => void)[] = [
    (b) => b.set(ref, { id, periodStart, periodEnd: calc.periodEnd, payDate: calc.periodEnd, status: 'DRAFT', locked: false, version, ...calc.totals, saturdayVerified: calc.saturdayVerified, blockers: calc.blockers, warnings: calc.warnings, calculatedAt: nowIso, calculatedBy: a.uid, calculatedByName: a.name, history: [...(cur?.history ?? []), hist(a, auto ? 'AUTO_CALCULATED' : 'CALCULATED', `v${version}`)], updatedAt: FieldValue.serverTimestamp(), ...(cur ? {} : { createdAt: FieldValue.serverTimestamp() }) }, { merge: true }),
    ...old.docs.filter((d) => !keep.has(d.id)).map((d) => (b: FirebaseFirestore.WriteBatch) => b.delete(d.ref)),
    ...calc.records.map((r) => (b: FirebaseFirestore.WriteBatch) => b.set(db.doc(`payroll_records/${r.id}`), r as unknown as DocumentData)),
    ...[...included].map((oid) => (b: FirebaseFirestore.WriteBatch) => b.set(db.doc(`overtime_requests/${oid}`), { payrollRunId: id }, { merge: true })),
    ...boundOt.docs.filter((d) => !included.has(d.id)).map((d) => (b: FirebaseFirestore.WriteBatch) => b.set(d.ref, { payrollRunId: null }, { merge: true })),
  ];
  await writeAll(ops);
  await audit(a, auto ? 'PAYROLL_AUTO_CALC' : 'PAYROLL_CALC', 'payroll_runs', id, `Payroll ${periodStart}–${calc.periodEnd} dihitung: ${calc.records.length} karyawan, neto Rp ${calc.totals.totalNet.toLocaleString('id-ID')}`);
  return { id, status: 'DRAFT', version, ...calc.totals, blockers: calc.blockers, warnings: calc.warnings, saturdayVerified: calc.saturdayVerified };
}

async function transition(a: Actor, runId: string, from: PayrollStatus, to: PayrollStatus, action: string, extra: Record<string, unknown>, note?: string, withSlips?: { method: string; paidDate: string }) {
  if (!canTransition(from, to)) throw new HttpsError('failed-precondition', `Transisi ${from} → ${to} tidak diizinkan.`);
  const ref = db.doc(`payroll_runs/${runId}`);
  const recs = await db.collection('payroll_records').where('runId', '==', runId).get();
  if (recs.size * 2 > 480) throw new HttpsError('resource-exhausted', 'Jumlah karyawan melebihi batas transaksi; hubungi pengembang untuk mode batch.');
  await db.runTransaction(async (tx) => {
    const cur = (await tx.get(ref)).data();
    if (!cur || cur.status !== from) throw new HttpsError('failed-precondition', 'Status payroll telah berubah. Muat ulang.');
    tx.set(ref, { status: to, ...extra, history: [...(cur.history ?? []), hist(a, action, note)], updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    for (const d of recs.docs) {
      tx.set(d.ref, { runStatus: to }, { merge: true });
      if (withSlips) {
        const r = clean<PayrollRecord>(d.data());
        tx.set(db.doc(`payroll_slips/${d.id}`), { id: d.id, slipNo: `SG-${(cur.periodEnd as string).replace(/-/g, '')}-${r.employeeCode}`, runId, employeeId: r.employeeId, periodStart: cur.periodStart, periodEnd: cur.periodEnd, paymentDate: withSlips.paidDate, status: 'PAID', issuedAt: FieldValue.serverTimestamp(), record: { ...r, runStatus: 'PAID' } });
      }
    }
  });
}

export const hrPayrollAction = onCall({ region: REGION }, async (req) => {
  const d = (req.data ?? {}) as { action?: string; periodStart?: string; runId?: string; note?: string; auto?: boolean; method?: string; reference?: string; paidDate?: string };
  const fresh = async (runId: string) => {
    const run = (await db.doc(`payroll_runs/${runId}`).get()).data() as PayrollRun | undefined;
    if (!run) throw new HttpsError('not-found', `Payroll ${runId} tidak ditemukan.`);
    return run;
  };
  switch (d.action) {
    case 'calculate': {
      const a = await requireRole(req.auth?.uid, ['OWNER', 'ADMIN_HR']);
      return calculateRun(a, String(d.periodStart), !!d.auto);
    }
    case 'submit': {
      const a = await requireRole(req.auth?.uid, ['OWNER', 'ADMIN_HR']);
      const run = await fresh(String(d.runId));
      if (run.status !== 'DRAFT') throw new HttpsError('failed-precondition', 'Hanya DRAFT yang dapat diajukan.');
      const r = (await calculateRun(a, run.periodStart, false)) as { blockers?: string[] };
      if (r.blockers?.length) throw new HttpsError('failed-precondition', `Payroll belum dapat diajukan: ${r.blockers.join(' ')}`);
      await transition(a, run.id, 'DRAFT', 'REVIEW', 'SUBMITTED', { submittedAt: new Date().toISOString(), submittedByName: a.name });
      await audit(a, 'PAYROLL_SUBMIT', 'payroll_runs', run.id, `Payroll ${run.periodStart} diajukan ke Owner`);
      return { ok: true };
    }
    case 'return': {
      const a = await requireRole(req.auth?.uid, ['OWNER']);
      if (!d.note || d.note.trim().length < 3) throw new HttpsError('invalid-argument', 'Catatan wajib.');
      const run = await fresh(String(d.runId));
      await transition(a, run.id, run.status, 'DRAFT', 'RETURNED', { submittedAt: null }, d.note);
      await audit(a, 'PAYROLL_RETURN', 'payroll_runs', run.id, `Payroll ${run.periodStart} dikembalikan ke Draft: ${d.note}`);
      return { ok: true };
    }
    case 'approve': {
      const a = await requireRole(req.auth?.uid, ['OWNER']);
      const run = await fresh(String(d.runId));
      if (run.status !== 'REVIEW') throw new HttpsError('failed-precondition', 'Payroll harus REVIEW untuk disetujui.');
      const calc = await compute(run.periodStart);
      if (calc.blockers.length) throw new HttpsError('failed-precondition', `Tidak dapat disetujui: ${calc.blockers.join(' ')}`);
      if (calc.totals.totalNet !== run.totalNet || calc.totals.employeeCount !== run.employeeCount) {
        throw new HttpsError('failed-precondition', 'Data berubah sejak diajukan (neto berbeda dari hitung ulang). Kembalikan ke Draft dan hitung ulang.');
      }
      await transition(a, run.id, 'REVIEW', 'APPROVED', 'APPROVED', { locked: true, approvedAt: new Date().toISOString(), approvedBy: a.uid, approvedByName: a.name }, d.note);
      await audit(a, 'PAYROLL_APPROVE', 'payroll_runs', run.id, `Payroll ${run.periodStart}–${run.periodEnd} disetujui & dikunci (neto Rp ${run.totalNet.toLocaleString('id-ID')})`);
      return { ok: true };
    }
    case 'pay': {
      const a = await requireRole(req.auth?.uid, ['OWNER', 'FINANCE', 'ADMIN_HR']);
      const run = await fresh(String(d.runId));
      if (run.status !== 'APPROVED') throw new HttpsError('failed-precondition', 'Pembayaran hanya dapat dicatat setelah DISETUJUI Owner.');
      if (!d.method || !d.paidDate) throw new HttpsError('invalid-argument', 'Metode dan tanggal pembayaran wajib.');
      await transition(a, run.id, 'APPROVED', 'PAID', 'PAID', { paidAt: new Date().toISOString(), paidBy: a.uid, paidByName: a.name, paymentMethod: d.method, paymentRef: d.reference ?? '' }, `${d.method} ${d.reference ?? ''}`.trim(), { method: d.method, paidDate: d.paidDate });
      await audit(a, 'PAYROLL_PAID', 'payroll_runs', run.id, `Pembayaran payroll ${run.periodStart}–${run.periodEnd} dicatat; slip diterbitkan`);
      return { ok: true };
    }
    default:
      throw new HttpsError('invalid-argument', 'Aksi tidak dikenal.');
  }
});

// ---------------------------------------------------------------- ingest fingerprint
interface PunchIn { deviceUserId: string; timestamp: string; type?: string; rawStatus?: string | number | null; deviceEventId?: string | null }
const TYPES = ['CLOCK_IN', 'CLOCK_OUT', 'OT_START', 'OT_END', 'PUNCH'];
const norm = (s: string) => s.trim().replace(/^0+(?=\d)/, '');

async function ingest(deviceId: string, source: 'DEVICE' | 'API', punches: PunchIn[]) {
  const emps = await db.collection('employees').get();
  const fp = new Map<string, string>();
  emps.docs.forEach((e) => {
    const x = e.data();
    if (x.fingerprintId && (x.active || !fp.has(norm(x.fingerprintId)))) fp.set(norm(String(x.fingerprintId)), e.id);
  });
  const stats = { received: punches.length, inserted: 0, duplicates: 0, invalid: 0, unmapped: 0 };
  const unmapped = new Set<string>();
  const limit = Date.now() + 5 * 60_000;
  for (let i = 0; i < punches.length; i += 20) {
    await Promise.all(punches.slice(i, i + 20).map(async (p) => {
      const t = new Date(p.timestamp);
      const type = p.type && TYPES.includes(p.type) ? p.type : 'PUNCH';
      if (Number.isNaN(t.getTime()) || t.getTime() > limit || !p.deviceUserId) return void stats.invalid++;
      const ts = t.toISOString();
      const fid = norm(String(p.deviceUserId));
      const id = buildEventId(deviceId, fid, ts, type, p.deviceEventId);
      try {
        // create() gagal bila sudah ada → deduplikasi atomik; log tidak pernah ditimpa
        await db.doc(`attendance_logs/${id}`).create({ id, deviceId, fingerprintId: fid, employeeId: fp.get(fid) ?? null, type, timestamp: ts, source, rawStatus: p.rawStatus == null ? null : String(p.rawStatus), note: null, createdBy: `device:${deviceId}`, receivedAt: FieldValue.serverTimestamp() });
        stats.inserted++;
        if (!fp.has(fid)) unmapped.add(fid);
      } catch (e) {
        if ((e as { code?: number }).code === 6) stats.duplicates++;
        else throw e;
      }
    }));
  }
  stats.unmapped = unmapped.size;
  await db.doc(`fingerprint_devices/${deviceId}`).set({ lastSyncAt: new Date().toISOString(), lastSyncSummary: `${stats.inserted} baru, ${stats.duplicates} duplikat, ${stats.invalid} tidak valid`, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  return stats;
}

/**
 * POST { deviceId, punches:[{deviceUserId, timestamp, type?, deviceEventId?}] }  header x-device-key
 * Kunci perangkat: simpan HANYA hash-nya di fingerprint_devices/{id}.keyHash = sha256(key).
 * Tidak ada template/biometrik yang diterima atau disimpan.
 */
export const hrIngestPunches = onRequest({ region: REGION, maxInstances: 5 }, async (req, res) => {
  if (req.method !== 'POST') return void res.status(405).json({ error: 'Gunakan POST' });
  const { deviceId, punches } = (req.body ?? {}) as { deviceId?: string; punches?: PunchIn[] };
  const key = req.get('x-device-key') ?? '';
  if (!deviceId || !Array.isArray(punches) || punches.length > 2000) return void res.status(400).json({ error: 'deviceId/punches tidak valid (maks. 2000)' });
  const dev = (await db.doc(`fingerprint_devices/${deviceId}`).get()).data();
  if (!dev || dev.active === false || !dev.keyHash || dev.keyHash !== createHash('sha256').update(key).digest('hex')) return void res.status(401).json({ error: 'Perangkat tidak dikenal / kunci salah' });
  res.json(await ingest(deviceId, 'DEVICE', punches));
});

/** Referensi push ADMS: GET handshake + POST ?table=ATTLOG (baris: PIN \t waktu \t status \t verify ...). */
export const hrAdmsPush = onRequest({ region: REGION, maxInstances: 5 }, async (req, res) => {
  const sn = String(req.query.SN ?? '');
  const q = await db.collection('fingerprint_devices').where('serialNumber', '==', sn).where('adapter', '==', 'ADMS').limit(1).get();
  if (!sn || q.empty || q.docs[0].data().active === false) return void res.status(403).type('text/plain').send('UNKNOWN DEVICE');
  const deviceId = q.docs[0].id;
  if (req.method === 'GET') {
    return void res.type('text/plain').send(`GET OPTION FROM: ${sn}\nStamp=9999\nOpStamp=9999\nErrorDelay=60\nDelay=30\nTransFlag=TransData AttLog\nRealtime=1\nEncrypt=0\n`);
  }
  if (String(req.query.table) !== 'ATTLOG') return void res.type('text/plain').send('OK');
  const map: Record<string, string> = { '0': 'CLOCK_IN', '1': 'CLOCK_OUT', '4': 'OT_START', '5': 'OT_END' };
  const punches: PunchIn[] = String((req as unknown as { rawBody?: Buffer }).rawBody ?? '')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => line.split('\t'))
    .filter((c) => c.length >= 2)
    .map((c) => ({ deviceUserId: c[0], timestamp: `${c[1].replace(' ', 'T')}+07:00`, type: map[c[2]] ?? 'PUNCH', rawStatus: c[2] }));
  const s = await ingest(deviceId, 'DEVICE', punches);
  res.type('text/plain').send(`OK: ${s.inserted}`);
});

// ---------------------------------------------------------------- terjadwal & admin
export const hrWeeklyPayrollDraft = onSchedule({ region: REGION, schedule: '30 21 * * 6', timeZone: 'Asia/Jakarta' }, async () => {
  await calculateRun(SYSTEM, mondayOf(todayWib()), true);
});

export const hrSetUserRole = onCall({ region: REGION }, async (req) => {
  const a = await requireRole(req.auth?.uid, ['OWNER']);
  const d = (req.data ?? {}) as { email?: string; role?: Role; employeeId?: string; departmentId?: string; displayName?: string; active?: boolean };
  if (!d.email || !d.role || !['OWNER', 'ADMIN_HR', 'FINANCE', 'KEPALA_BAGIAN', 'EMPLOYEE'].includes(d.role)) throw new HttpsError('invalid-argument', 'email & role wajib.');
  const user = await getAuth().getUserByEmail(d.email).catch(() => null);
  if (!user) throw new HttpsError('not-found', 'Pengguna belum terdaftar di Firebase Authentication.');
  await db.doc(`users/${user.uid}`).set({ uid: user.uid, email: d.email, displayName: d.displayName ?? user.displayName ?? d.email, role: d.role, employeeId: d.employeeId ?? null, departmentId: d.departmentId ?? null, active: d.active !== false }, { merge: true });
  await audit(a, 'USER_ROLE_SET', 'users', user.uid, `Peran ${d.email} ditetapkan: ${d.role}`);
  return { uid: user.uid };
});

void iso;
