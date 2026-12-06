import type { Compensation, Department, EmployeeProfile, FingerprintDevice, HrUser, LeaveRequest, OvertimeRequest } from '../types';
import { DEFAULT_SCHEDULE, DEFAULT_SETTINGS, defaultHolidays } from '../constants';
import { addDays, daysBetween, dowOf, hhmmToMin, minToHhmm, mondayOf, todayWib } from '../engine/dateUtils';
import { generateMockDay, makeRng } from '../fingerprint/MockFingerprintAdapter';
import { ingestPunches } from '../fingerprint/FingerprintSyncService';
import type { RawPunch } from '../fingerprint/FingerprintAdapter';
import { COL, LocalDb, SERVER_TS, db, type BatchOp, type Doc } from './db';
import { SYSTEM_USER } from './common';
import { processRange, submitCorrection, verifyDay } from './attendanceService';
import { createLeave, decideLeave } from './leaveService';
import { createOvertime, decideOvertime, verifyOvertime } from './overtimeService';
import { addAdjustment, approveRun, calculateRun, markPaid, submitForReview } from './payrollService';

/**
 * Data demo (hanya mode lokal). Dibuat melalui service & engine yang sama dengan produksi
 * sehingga alur absensi → lembur → payroll → slip tervalidasi end-to-end.
 */

export const DEMO_USERS: (HrUser & { label: string; blurb: string })[] = [
  { uid: 'demo-owner', email: 'owner@homypack.id', displayName: 'Owner HOMYPACK', role: 'OWNER', label: 'Owner', blurb: 'Akses penuh, persetujuan lembur & payroll, pengaturan upah/jadwal' },
  { uid: 'demo-hr', email: 'hr@homypack.id', displayName: 'Siti Rahayu', role: 'ADMIN_HR', employeeId: 'HMP-0002', departmentId: 'DEP-ADM', label: 'Admin HR', blurb: 'Kelola karyawan, absensi, izin, verifikasi lembur, siapkan payroll' },
  { uid: 'demo-fin', email: 'finance@homypack.id', displayName: 'Dewi Lestari', role: 'FINANCE', employeeId: 'HMP-0003', departmentId: 'DEP-ADM', label: 'Finance', blurb: 'Lihat payroll disetujui, catat pembayaran, unduh slip & laporan' },
  { uid: 'demo-head', email: 'kabag@homypack.id', displayName: 'Budi Santoso', role: 'KEPALA_BAGIAN', employeeId: 'HMP-0001', departmentId: 'DEP-PROD', label: 'Kepala Bagian (Produksi)', blurb: 'Pantau tim, ajukan lembur' },
  { uid: 'demo-emp', email: 'karyawan@homypack.id', displayName: 'Agus Prasetyo', role: 'EMPLOYEE', employeeId: 'HMP-0004', departmentId: 'DEP-PROD', label: 'Karyawan', blurb: 'Absensi pribadi, ajukan izin/koreksi, slip gaji sendiri' },
];

const DEPTS: Department[] = [
  { id: 'DEP-PROD', name: 'Produksi', headEmployeeId: 'HMP-0001' },
  { id: 'DEP-GUD', name: 'Gudang', headEmployeeId: 'HMP-0007' },
  { id: 'DEP-ADM', name: 'Administrasi & Keuangan' },
  { id: 'DEP-PEM', name: 'Pemasaran' },
  { id: 'DEP-LOG', name: 'Logistik' },
];

type Seed = [code: string, name: string, pos: string, dept: string, start: string, wage: number, phone: string];
const EMPS: Seed[] = [
  ['HMP-0001', 'Budi Santoso', 'Kepala Produksi', 'DEP-PROD', '2021-02-01', 175000, '081234560001'],
  ['HMP-0002', 'Siti Rahayu', 'Admin HR', 'DEP-ADM', '2022-06-15', 165000, '081234560002'],
  ['HMP-0003', 'Dewi Lestari', 'Staf Keuangan', 'DEP-ADM', '2022-09-01', 170000, '081234560003'],
  ['HMP-0004', 'Agus Prasetyo', 'Operator Mesin', 'DEP-PROD', '2023-01-09', 140000, '081234560004'],
  ['HMP-0005', 'Rina Marlina', 'Operator Packing', 'DEP-PROD', '2023-03-20', 130000, '081234560005'],
  ['HMP-0006', 'Joko Susilo', 'Staf Gudang', 'DEP-GUD', '2023-07-03', 135000, '081234560006'],
  ['HMP-0007', 'Hendra Wijaya', 'Kepala Gudang', 'DEP-GUD', '2021-11-15', 160000, '081234560007'],
  ['HMP-0008', 'Lina Kartika', 'Staf Pemasaran', 'DEP-PEM', '2023-02-06', 150000, '081234560008'],
  ['HMP-0009', 'Eko Nugroho', 'Driver', 'DEP-LOG', '2024-01-08', 125000, '081234560009'],
  ['HMP-0010', 'Maya Sari', 'Operator Packing', 'DEP-PROD', '2024-04-01', 130000, '081234560010'],
  ['HMP-0011', 'Rudi Hermawan', 'Operator Mesin', 'DEP-PROD', '2022-03-01', 135000, '081234560011'],
];

const NOTE_IMG = `data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="#f8fafc" stroke="#cbd5e1"/><text x="160" y="80" font-size="16" text-anchor="middle" fill="#334155" font-family="sans-serif">SURAT KETERANGAN DOKTER</text><text x="160" y="110" font-size="12" text-anchor="middle" fill="#64748b" font-family="sans-serif">(contoh lampiran demo)</text></svg>')}`;

let seeding: Promise<void> | null = null;

export function ensureSeeded(): Promise<void> {
  if (db.mode !== 'local') return Promise.resolve();
  if (seeding) return seeding;
  seeding = (async () => {
    if (await db.get(COL.settings, 'main')) return;
    try {
      await seedDemo();
    } catch (e) {
      (db as LocalDb).reset();
      throw e;
    }
  })().finally(() => {
    seeding = null;
  });
  return seeding;
}

export function resetDemo() {
  if (db.mode === 'local') (db as LocalDb).reset();
  localStorage.removeItem('hmp_demo_user');
  location.reload();
}

async function seedDemo() {
  const today = todayWib();
  const nowIso = new Date().toISOString();
  const wk1 = addDays(mondayOf(today), -7);
  const wk2 = addDays(wk1, -7);
  const year = Number(today.slice(0, 4));
  const S = SYSTEM_USER;

  // ---------- Data master ----------
  const ops: BatchOp[] = [];
  const set = (col: string, id: string, data: object) => ops.push({ op: 'set', col, id, data: data as Doc });
  DEPTS.forEach((d) => set(COL.departments, d.id, d));
  EMPS.forEach(([code, name, position, departmentId, startDate, wage, phone], i) => {
    const inactive = code === 'HMP-0011';
    const p: EmployeeProfile = { id: code, code, fullName: name, photoUrl: null, phone, address: `Jl. Industri No. ${10 + i}, Kawasan Pergudangan, Tangerang`, position, departmentId, startDate, endDate: inactive ? addDays(wk2, -20) : null, active: !inactive, fingerprintId: String(101 + i) };
    set(COL.employees, code, { ...p, createdAt: SERVER_TS, updatedAt: SERVER_TS });
    const hist = [{ effectiveDate: startDate, dailyWage: code === 'HMP-0002' ? 150000 : wage, reason: 'Upah awal', changedBy: 'system', changedByName: 'Sistem', changedAt: nowIso }];
    if (code === 'HMP-0002') hist.push({ effectiveDate: '2025-01-01', dailyWage: wage, reason: 'Penyesuaian upah tahunan', changedBy: 'demo-owner', changedByName: 'Owner HOMYPACK', changedAt: nowIso });
    const c: Compensation = { id: code, dailyWage: wage, wageHistory: hist, bank: { bankName: ['BCA', 'BRI', 'Mandiri'][i % 3], accountNumber: String(1230000000 + i * 7919), accountName: name } };
    set(COL.compensation, code, { ...c, updatedAt: SERVER_TS });
  });
  const devices: FingerprintDevice[] = [
    { id: 'DEV-MOCK-01', name: 'Mesin Lobi (Simulasi)', brand: 'Generik', location: 'Lobi Pabrik', adapter: 'MOCK', active: true },
    { id: 'DEV-FILE-01', name: 'Ekspor File Mesin Gudang', brand: 'Merek bebas', location: 'Gudang', adapter: 'CSV', active: true },
  ];
  devices.forEach((d) => set(COL.devices, d.id, { ...d, createdAt: SERVER_TS }));
  set(COL.schedules, DEFAULT_SCHEDULE.id, DEFAULT_SCHEDULE);
  set(COL.settings, 'holidays', { id: 'holidays', items: [...defaultHolidays(year - 1), ...defaultHolidays(year)] });
  set(COL.settings, 'counters', { id: 'counters', employee: EMPS.length });
  DEMO_USERS.forEach((u) => set(COL.users, u.uid, { uid: u.uid, email: u.email, displayName: u.displayName, role: u.role, employeeId: u.employeeId ?? null, departmentId: u.departmentId ?? null }));
  await db.batch(ops);

  // ---------- Izin / sakit / cuti ----------
  const wkDay = (monday: string, n: number) => addDays(monday, n);
  const leaveDefs: { emp: string; sub: LeaveRequest['subType']; s: string; e: string; reason: string; approve: boolean; att?: boolean }[] = [
    { emp: 'HMP-0005', sub: 'SAKIT_SURAT_DOKTER', s: wkDay(wk1, 1), e: wkDay(wk1, 2), reason: 'Demam tinggi, istirahat sesuai anjuran dokter', approve: true, att: true },
    { emp: 'HMP-0009', sub: 'IZIN_PRIBADI', s: wkDay(wk2, 3), e: wkDay(wk2, 3), reason: 'Mengurus perpanjangan SIM', approve: true },
    { emp: 'HMP-0010', sub: 'SAKIT_TANPA_SURAT', s: wkDay(wk1, 4), e: wkDay(wk1, 4), reason: 'Sakit kepala, tidak sempat ke dokter', approve: true },
    { emp: 'HMP-0008', sub: 'CUTI_TAHUNAN', s: addDays(mondayOf(today), 7), e: addDays(mondayOf(today), 8), reason: 'Acara keluarga di luar kota', approve: false },
  ];
  const leaveCover: { emp: string; dates: string[] }[] = [];
  for (const l of leaveDefs) {
    const id = await createLeave(S, { employeeId: l.emp, subType: l.sub, startDate: l.s, endDate: l.e, reason: l.reason, attachmentUrl: l.att ? NOTE_IMG : null, attachmentName: l.att ? 'surat-dokter.svg' : null });
    if (l.approve) {
      const req = (await db.get<LeaveRequest>(COL.leaves, id))!;
      await decideLeave(S, req, 'APPROVED', { note: 'Disetujui' });
      leaveCover.push({ emp: l.emp, dates: daysBetween(l.s, l.e) });
    }
  }

  // ---------- Lembur ----------
  const otDefs: { emp: string; date: string; s: string; e: string; reason: string; by: [string, string, HrUser['role']]; decision: 'APPROVED' | 'REJECTED' | null; verify: boolean; actual?: boolean }[] = [
    { emp: 'HMP-0004', date: wkDay(wk2, 2), s: '21:00', e: '23:00', reason: 'Penyelesaian pesanan kardus export', by: ['HMP-0001', 'Budi Santoso', 'KEPALA_BAGIAN'], decision: 'APPROVED', verify: true, actual: true },
    { emp: 'HMP-0005', date: wkDay(wk1, 3), s: '21:00', e: '22:30', reason: 'Packing pesanan mendesak', by: ['HMP-0001', 'Budi Santoso', 'KEPALA_BAGIAN'], decision: 'APPROVED', verify: true, actual: true },
    { emp: 'HMP-0006', date: wkDay(wk1, 4), s: '21:00', e: '22:00', reason: 'Bongkar muat kontainer', by: ['HMP-0007', 'Hendra Wijaya', 'KEPALA_BAGIAN'], decision: 'APPROVED', verify: false, actual: true },
    { emp: 'HMP-0010', date: wkDay(wk1, 0), s: '21:00', e: '23:00', reason: 'Lembur atas inisiatif sendiri', by: ['HMP-0010', 'Maya Sari', 'EMPLOYEE'], decision: 'REJECTED', verify: false },
    { emp: 'HMP-0004', date: today, s: '21:00', e: '23:00', reason: 'Target produksi akhir bulan', by: ['HMP-0001', 'Budi Santoso', 'KEPALA_BAGIAN'], decision: null, verify: false },
    { emp: 'HMP-0005', date: today, s: '21:00', e: '22:30', reason: 'Target produksi akhir bulan', by: ['HMP-0001', 'Budi Santoso', 'KEPALA_BAGIAN'], decision: null, verify: false },
  ];
  const otCreated: { id: string; def: (typeof otDefs)[number] }[] = [];
  for (const d of otDefs) {
    const { id } = await createOvertime(S, { employeeId: d.emp, date: d.date, plannedStart: d.s, plannedEnd: d.e, reason: d.reason });
    await db.set(COL.overtime, id, { requestedBy: `demo-${d.by[0]}`, requestedByName: d.by[1], requestedByRole: d.by[2] }, true);
    if (d.decision) {
      const req = (await db.get<OvertimeRequest>(COL.overtime, id))!;
      await decideOvertime(S, req, d.decision, d.decision === 'APPROVED' ? 'Disetujui sesuai kebutuhan produksi' : 'Tidak ada permintaan atasan');
    }
    otCreated.push({ id, def: d });
  }

  // ---------- Log fingerprint (simulasi) ----------
  const rng = makeRng(20260101);
  const punches: RawPunch[] = [];
  const cfgSchedule = DEFAULT_SCHEDULE;
  const holidays = new Set(defaultHolidays(year).concat(defaultHolidays(year - 1)).map((h) => h.date));
  for (const date of daysBetween(wk2, today)) {
    if (dowOf(date) === 0 || holidays.has(date)) continue;
    for (const [code, , , , start, , ] of EMPS) {
      if (code === 'HMP-0011' || start > date) continue;
      if (leaveCover.some((l) => l.emp === code && l.dates.includes(date))) continue;
      const ot = otCreated.find((o) => o.def.emp === code && o.def.date === date && o.def.actual);
      const emp = { fingerprintId: String(101 + EMPS.findIndex((e) => e[0] === code)) };
      const isAbsent = rng() < 0.015 && date !== today && code !== 'HMP-0004';
      punches.push(...generateMockDay(emp, date, cfgSchedule, rng, { absent: isAbsent, forgetClockOut: code === 'HMP-0006' && date === wkDay(wk1, 1), overtime: ot ? { start: ot.def.s, end: minToHhmm(hhmmToMin(ot.def.e) + 1) } : null, nowIso }));
    }
  }
  await ingestPunches(S, punches, { deviceId: 'DEV-MOCK-01', source: 'MOCK', autoProcess: false });
  await processRange(S, wk2, today);

  // ---------- Verifikasi lembur & absensi (otomatis menyiapkan payroll setelah Sabtu) ----------
  for (const o of otCreated.filter((x) => x.def.verify)) {
    const req = (await db.get<OvertimeRequest>(COL.overtime, o.id))!;
    await verifyOvertime(S, req, { action: 'VERIFY', note: 'Sesuai log fingerprint OT Start/End' });
  }
  await submitCorrection(
    { uid: 'demo-emp-6', email: '', displayName: 'Joko Susilo', role: 'EMPLOYEE', employeeId: 'HMP-0006', departmentId: 'DEP-GUD' },
    { employeeId: 'HMP-0006', employeeName: 'Joko Susilo', departmentId: 'DEP-GUD', date: wkDay(wk1, 1), clockOut: '21:02', reason: 'Lupa fingerprint saat pulang karena terburu-buru' },
  );
  for (const date of daysBetween(wk2, addDays(wk1, 5))) {
    if (dowOf(date) === 0) continue;
    await verifyDay(S, date);
  }

  // ---------- Payroll pekan lalu-2: alur lengkap sampai PAID + slip ----------
  await addAdjustment(S, { employeeId: 'HMP-0003', employeeName: 'Dewi Lestari', targetPeriodStart: wk2, type: 'BONUS', amount: 100000, reason: 'Bonus target penagihan', basis: 'Kebijakan bonus bulanan' }).catch(() => undefined);
  await calculateRun(S, wk2);
  await submitForReview(S, `PR-${wk2}`);
  await approveRun(S, `PR-${wk2}`, 'Disetujui');
  await markPaid(S, `PR-${wk2}`, { method: 'Transfer Bank', reference: 'BATCH-DEMO-1', paidDate: addDays(wk2, 5) });
  // Pekan lalu: DRAFT otomatis (hasil verifikasi absensi Sabtu) — siap diproses user.
  await calculateRun(S, wk1, { auto: true });

  // Penanda seed selesai — ditulis TERAKHIR agar seed yang gagal di tengah jalan diulang dari awal.
  await db.set(COL.settings, 'main', { ...(DEFAULT_SETTINGS as unknown as Doc), updatedAt: SERVER_TS });
}
