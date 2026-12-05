import type { Department, Holiday, HrSettings, HrUser, WorkSchedule } from '../types';
import { DEFAULT_SCHEDULE, DEFAULT_SETTINGS, defaultHolidays } from '../constants';
import { assertCan } from '../auth/permissions';
import { validateSchedule } from '../engine/validators';
import { isDateStr, todayWib } from '../engine/dateUtils';
import { COL, SERVER_TS, db, type BatchOp, type Doc } from './db';
import { audit, fail } from './common';

export function mergeSettings(s?: Partial<HrSettings> | null): HrSettings {
  const d = DEFAULT_SETTINGS;
  return {
    ...d,
    ...s,
    id: 'main',
    overtime: { ...d.overtime, ...s?.overtime },
    leave: { ...d.leave, ...s?.leave },
    latePenalty: { ...d.latePenalty, ...s?.latePenalty },
    legal: { ...d.legal, ...s?.legal },
  } as HrSettings;
}

export interface HrConfig {
  settings: HrSettings;
  schedule: WorkSchedule;
  holidays: Holiday[];
}

export async function loadConfig(): Promise<HrConfig> {
  const [s, schedules, hol] = await Promise.all([
    db.get<HrSettings>(COL.settings, 'main'),
    db.list<WorkSchedule>(COL.schedules),
    db.get<{ items: Holiday[] }>(COL.settings, 'holidays'),
  ]);
  const schedule = schedules.find((x) => x.isDefault && x.active) ?? schedules.find((x) => x.active) ?? DEFAULT_SCHEDULE;
  return { settings: mergeSettings(s), schedule, holidays: hol?.items ?? [] };
}

export async function saveSettings(user: HrUser, settings: HrSettings) {
  assertCan(user, 'settings.write');
  const s = settings;
  const errs: string[] = [];
  if (!(s.lateToleranceMinutes >= 0 && s.lateToleranceMinutes <= 180)) errs.push('Toleransi keterlambatan harus 0–180 menit.');
  if (!(s.dayCutoffHour >= 0 && s.dayCutoffHour <= 12)) errs.push('Jam cut-off hari bisnis harus 0–12.');
  if (!(s.overtime.monthlyDivisor > 0) || !(s.overtime.dailyToMonthlyFactor > 0)) errs.push('Pembagi/faktor upah lembur harus > 0.');
  for (const t of [...s.overtime.workdayTiers, ...s.overtime.restDayTiers]) if (!(t.multiplier > 0)) errs.push('Pengali lembur harus > 0.');
  if (s.latePenalty.enabled && (!(s.latePenalty.amount > 0) || s.latePenalty.basis.trim().length < 5)) errs.push('Denda keterlambatan wajib memiliki nominal dan dasar aturan tertulis (PK/PP/PKB).');
  if (errs.length) fail(errs);
  await db.set(COL.settings, 'main', { ...(s as unknown as Doc), id: 'main', updatedAt: SERVER_TS });
  await audit(user, 'SETTINGS_UPDATE', 'hr_settings', 'main', `Pengaturan HR diperbarui (toleransi ${s.lateToleranceMinutes} menit)`);
}

export async function saveSchedule(user: HrUser, sch: WorkSchedule) {
  assertCan(user, 'schedule.write');
  const errs = validateSchedule(sch);
  if (errs.length) fail(errs);
  const ops: BatchOp[] = [];
  if (sch.isDefault) {
    for (const o of await db.list<WorkSchedule>(COL.schedules)) {
      if (o.id !== sch.id && o.isDefault) ops.push({ op: 'set', col: COL.schedules, id: o.id, data: { isDefault: false }, merge: true });
    }
  }
  ops.push({ op: 'set', col: COL.schedules, id: sch.id, data: { ...(sch as unknown as Doc), updatedAt: SERVER_TS } });
  await db.batch(ops);
  await audit(user, 'SCHEDULE_SAVE', 'work_schedules', sch.id, `Jadwal "${sch.name}" disimpan: ${sch.startTime}–${sch.endTime}, ${sch.breaks.length} istirahat`);
}

export async function saveHolidays(user: HrUser, items: Holiday[]) {
  assertCan(user, 'holiday.write');
  if (items.some((h) => !isDateStr(h.date) || h.name.trim().length < 3)) fail('Tanggal/nama hari libur tidak valid.');
  const uniq = new Map(items.map((h) => [h.date, { date: h.date, name: h.name.trim() }]));
  const sorted = [...uniq.values()].sort((a, b) => a.date.localeCompare(b.date));
  await db.set(COL.settings, 'holidays', { id: 'holidays', items: sorted, updatedAt: SERVER_TS });
  await audit(user, 'HOLIDAYS_SAVE', 'hr_settings', 'holidays', `Daftar hari libur diperbarui (${sorted.length} hari)`);
}

export async function saveDepartment(user: HrUser, dept: Department) {
  assertCan(user, 'employee.write');
  if (dept.name.trim().length < 2) fail('Nama departemen minimal 2 karakter.');
  await db.set(COL.departments, dept.id, { ...dept, name: dept.name.trim() } as unknown as Doc);
  await audit(user, 'DEPARTMENT_SAVE', 'departments', dept.id, `Departemen "${dept.name}" disimpan`);
}

/** Inisialisasi konfigurasi awal HOMYPACK pada proyek Firestore kosong (Owner). */
export async function initDefaults(user: HrUser) {
  assertCan(user, 'settings.write');
  const ops: BatchOp[] = [
    { op: 'set', col: COL.settings, id: 'main', data: { ...(DEFAULT_SETTINGS as unknown as Doc), updatedAt: SERVER_TS } },
    { op: 'set', col: COL.schedules, id: DEFAULT_SCHEDULE.id, data: { ...(DEFAULT_SCHEDULE as unknown as Doc), updatedAt: SERVER_TS } },
    { op: 'set', col: COL.settings, id: 'holidays', data: { id: 'holidays', items: defaultHolidays(Number(todayWib().slice(0, 4))) } },
    { op: 'set', col: COL.settings, id: 'counters', data: { id: 'counters', employee: 0 } },
    { op: 'set', col: COL.departments, id: 'DEP-UMUM', data: { id: 'DEP-UMUM', name: 'Umum' } },
  ];
  await db.batch(ops);
  await audit(user, 'INIT_DEFAULTS', 'hr_settings', 'main', 'Konfigurasi awal HR HOMYPACK diinisialisasi');
}
