import type { BankInfo, Compensation, Employee, EmployeeProfile, HrUser, PayrollRun, WageChange } from '../types';
import { assertCan } from '../auth/permissions';
import { validateEmployee } from '../engine/validators';
import { isDateStr, todayWib } from '../engine/dateUtils';
import { wageOn } from '../engine/PayrollEngine';
import { COL, SERVER_TS, db, type Doc } from './db';
import { audit, fail } from './common';

export function mergeEmployees(profiles: EmployeeProfile[], comps: Compensation[]): Employee[] {
  const cm = new Map(comps.map((c) => [c.id, c]));
  return profiles.map((p) => {
    const c = cm.get(p.id);
    return { ...p, dailyWage: c?.dailyWage ?? 0, wageHistory: c?.wageHistory ?? [], bank: c?.bank ?? null, hasCompensation: !!c };
  });
}

/** Menghasilkan ID Fingerprint (PIN) numerik berikutnya yang belum terpakai. */
export function nextAvailableFingerprintPin(usedPins: Iterable<string | null | undefined>): string {
  let max = 0;
  const used = new Set<string>();
  for (const raw of usedPins) {
    const clean = String(raw ?? '').trim().replace(/^0+(?=\d)/, '');
    if (!clean) continue;
    used.add(clean);
    if (/^\d+$/.test(clean)) {
      const n = Number(clean);
      if (Number.isSafeInteger(n) && n > max) max = n;
    }
  }
  let candidate = max + 1;
  while (used.has(String(candidate))) candidate++;
  return String(candidate);
}

/** Menetapkan ID Fingerprint otomatis pada karyawan yang belum memilikinya. */
export async function assignFingerprintPin(user: HrUser, employeeId: string, pin: string): Promise<void> {
  assertCan(user, 'employee.write');
  await assertFingerprintUnique(pin, employeeId);
  await db.set(COL.employees, employeeId, { fingerprintId: pin, updatedAt: SERVER_TS }, true);
}

export async function loadEmployeesFull(): Promise<Employee[]> {
  const [p, c] = await Promise.all([db.list<EmployeeProfile>(COL.employees), db.list<Compensation>(COL.compensation).catch(() => [] as Compensation[])]);
  return mergeEmployees(p, c);
}

export interface EmployeeInput {
  fullName: string;
  photoUrl?: string | null;
  phone: string;
  address: string;
  position: string;
  departmentId: string;
  startDate: string;
  fingerprintId: string;
  attendanceMethod?: 'DEVICE' | 'TELEGRAM' | null;
  telegramChatId?: string | null;
  customStartTime?: string | null;
  customEndTime?: string | null;
  dailyWage: number;
  bank?: BankInfo | null;
}

const profileOf = (i: EmployeeInput) => ({
  fullName: i.fullName.trim(),
  photoUrl: i.photoUrl ?? null,
  phone: i.phone.trim(),
  address: i.address.trim(),
  position: i.position.trim(),
  departmentId: i.departmentId,
  startDate: i.startDate,
  fingerprintId: i.fingerprintId.trim(),
  attendanceMethod: i.attendanceMethod === 'TELEGRAM' ? 'TELEGRAM' : 'DEVICE',
  telegramChatId: i.telegramChatId?.trim() || null,
  customStartTime: i.customStartTime?.trim() || null,
  customEndTime: i.customEndTime?.trim() || null,
});

async function assertFingerprintUnique(fp: string, exceptId?: string) {
  if (!fp) return;
  const all = await db.list<EmployeeProfile>(COL.employees);
  if (all.some((e) => e.fingerprintId === fp && e.id !== exceptId && e.active)) fail(`ID fingerprint ${fp} sudah dipakai karyawan aktif lain.`);
}

/** Aturan 1 Chat ID = 1 karyawan: lepaskan tautan Chat ID dari karyawan lain agar hanya karyawan terbaru yang menerima laporan. */
async function releaseDuplicateTelegramChatId(chatId: string | null | undefined, keepEmpId: string) {
  const clean = chatId?.trim() || null;
  if (!clean) return;
  const all = await db.list<EmployeeProfile>(COL.employees);
  for (const e of all) {
    if (e.id !== keepEmpId && (e.telegramChatId?.trim() || null) === clean) {
      await db.set(COL.employees, e.id, { telegramChatId: null, telegramLinkedAt: null, updatedAt: SERVER_TS }, true);
    }
  }
}

export async function createEmployee(user: HrUser, input: EmployeeInput): Promise<string> {
  assertCan(user, 'employee.write');
  const errs = validateEmployee(input);
  if (errs.length) fail(errs);
  await assertFingerprintUnique(input.fingerprintId);
  const existing = await db.list<EmployeeProfile>(COL.employees);
  const maxNo = existing.reduce((m, e) => Math.max(m, Number(e.code.replace(/\D/g, '')) || 0), 0);
  const now = new Date().toISOString();
  const code = await db.transaction(async (tx) => {
    const c = await tx.get<{ employee?: number }>(COL.settings, 'counters');
    const n = Math.max(c?.employee ?? 0, maxNo) + 1; // ID otomatis, bebas tabrakan
    const code = `HMP-${String(n).padStart(4, '0')}`;
    tx.set(COL.settings, 'counters', { id: 'counters', employee: n }, true);
    tx.set(COL.employees, code, {
      ...profileOf(input),
      id: code,
      code,
      active: true,
      endDate: null,
      telegramLinkedAt: input.telegramChatId?.trim() ? SERVER_TS : null,
      createdAt: SERVER_TS,
      updatedAt: SERVER_TS,
    });
    const first: WageChange = { effectiveDate: input.startDate, dailyWage: Number(input.dailyWage), reason: 'Upah awal', changedBy: user.uid, changedByName: user.displayName, changedAt: now };
    tx.set(COL.compensation, code, { id: code, dailyWage: Number(input.dailyWage), wageHistory: [first], bank: input.bank ?? null, updatedAt: SERVER_TS });
    return code;
  });
  await releaseDuplicateTelegramChatId(input.telegramChatId, code);
  await audit(user, 'EMPLOYEE_CREATE', 'employees', code, `Karyawan ${input.fullName} (${code}) ditambahkan`);
  return code;
}

/** Edit profil & rekening. Perubahan upah harus lewat changeWage (Owner + histori). */
export async function updateEmployee(user: HrUser, id: string, input: Omit<EmployeeInput, 'dailyWage'>) {
  assertCan(user, 'employee.write');
  const errs = validateEmployee({ ...input, dailyWage: 0 });
  if (errs.length) fail(errs);
  await assertFingerprintUnique(input.fingerprintId, id);
  const cleanTg = input.telegramChatId?.trim() || null;
  await db.set(
    COL.employees,
    id,
    { ...profileOf({ ...input, dailyWage: 0 }), telegramLinkedAt: cleanTg ? SERVER_TS : null, updatedAt: SERVER_TS },
    true,
  );
  await releaseDuplicateTelegramChatId(cleanTg, id);
  await db.set(COL.compensation, id, { id, bank: input.bank ?? null, updatedAt: SERVER_TS }, true);
  await audit(user, 'EMPLOYEE_UPDATE', 'employees', id, `Data karyawan ${input.fullName} (${id}) diperbarui`);
}

export async function setEmployeeActive(user: HrUser, emp: EmployeeProfile, active: boolean, endDate?: string) {
  assertCan(user, 'employee.write');
  if (!active) {
    const end = endDate ?? todayWib();
    if (!isDateStr(end)) fail('Tanggal berhenti tidak valid.');
    await db.set(COL.employees, emp.id, { active: false, endDate: end, updatedAt: SERVER_TS }, true);
    await audit(user, 'EMPLOYEE_DEACTIVATE', 'employees', emp.id, `Karyawan ${emp.fullName} dinonaktifkan per ${end} (histori tetap tersimpan)`);
  } else {
    await assertFingerprintUnique(emp.fingerprintId, emp.id);
    await db.set(COL.employees, emp.id, { active: true, endDate: null, updatedAt: SERVER_TS }, true);
    await audit(user, 'EMPLOYEE_REACTIVATE', 'employees', emp.id, `Karyawan ${emp.fullName} diaktifkan kembali`);
  }
}

/** Ubah upah harian — hanya Owner. Histori tersimpan; payroll periode terkunci tidak terpengaruh. */
export async function changeWage(user: HrUser, emp: Employee, args: { dailyWage: number; effectiveDate: string; reason: string }) {
  assertCan(user, 'wage.change');
  const wage = Number(args.dailyWage);
  if (!Number.isFinite(wage) || wage <= 0 || wage > 100_000_000) fail('Upah harian tidak valid.');
  if (!isDateStr(args.effectiveDate)) fail('Tanggal efektif tidak valid.');
  if (args.reason.trim().length < 5) fail('Alasan perubahan upah wajib diisi (min. 5 karakter).');
  const runs = await db.list<PayrollRun>(COL.runs);
  const locked = runs.filter((r) => r.locked).sort((a, b) => b.periodEnd.localeCompare(a.periodEnd))[0];
  if (locked && args.effectiveDate <= locked.periodEnd) fail(`Tanggal efektif harus setelah periode payroll terkunci terakhir (${locked.periodEnd}). Payroll periode lalu tidak boleh berubah.`);
  const entry: WageChange = { effectiveDate: args.effectiveDate, dailyWage: wage, reason: args.reason.trim(), changedBy: user.uid, changedByName: user.displayName, changedAt: new Date().toISOString() };
  const history = [...emp.wageHistory.filter((h) => h.effectiveDate !== args.effectiveDate), entry].sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate));
  const current = wageOn({ dailyWage: wage, wageHistory: history }, todayWib());
  await db.set(COL.compensation, emp.id, { id: emp.id, dailyWage: current, wageHistory: history as unknown as Doc[], updatedAt: SERVER_TS }, true);
  await audit(user, 'WAGE_CHANGE', 'employee_compensation', emp.id, `Upah harian ${emp.fullName}: Rp ${emp.dailyWage.toLocaleString('id-ID')} → Rp ${wage.toLocaleString('id-ID')} (efektif ${args.effectiveDate})`, { reason: args.reason });
}
