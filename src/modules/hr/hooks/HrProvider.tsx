import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Compensation, Department, Employee, EmployeeProfile, Holiday, HrSettings, HrUser, WorkSchedule } from '../types';
import { DEFAULT_SCHEDULE } from '../constants';
import { can as canRole, scopeFor, type Permission } from '../auth/permissions';
import { holidayMap } from '../engine/AttendanceEngine';
import { todayWib } from '../engine/dateUtils';
import { COL, type Where } from '../services/db';
import { mergeEmployees } from '../services/employeeService';
import { initDefaults, mergeSettings } from '../services/settingsService';
import { Alert, Button, Card, Spinner, useAction } from '@/components/ui';
import { useCollection } from './useCollection';

interface HrCtx {
  user: HrUser;
  can: (p: Permission) => boolean;
  settings: HrSettings;
  schedule: WorkSchedule;
  schedules: WorkSchedule[];
  holidays: Holiday[];
  holidayMap: Map<string, string>;
  departments: Department[];
  deptName: (id?: string | null) => string;
  employees: Employee[];
  employeeById: Map<string, Employee>;
  today: string;
  now: Date;
}

const Ctx = createContext<HrCtx | null>(null);

export function useHr(): HrCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error('useHr harus di dalam HrProvider');
  return v;
}

/** Koleksi dengan cakupan data sesuai peran (harus selaras dengan firestore.rules). */
export function useScoped<T extends { id?: string }>(col: string, extra: Where[] = [], enabled = true) {
  const { user } = useHr();
  const scope = scopeFor(user);
  const where: Where[] | null =
    !enabled || scope === null ? null : scope === 'ALL' ? extra : [...scope.map((s) => ({ field: s.field, op: '==' as const, value: s.value })), ...extra];
  return useCollection<T>(col, where);
}

export function HrProvider({ user, children }: { user: HrUser; children: ReactNode }) {
  const settingsDocs = useCollection<Record<string, unknown> & { id: string }>(COL.settings);
  const schedulesQ = useCollection<WorkSchedule>(COL.schedules);
  const deptQ = useCollection<Department>(COL.departments);
  const role = user.role;
  const empWhere: Where[] | null = role === 'OWNER' || role === 'ADMIN_HR' || role === 'FINANCE' ? [] : role === 'KEPALA_BAGIAN' ? (user.departmentId ? [{ field: 'departmentId', op: '==', value: user.departmentId }] : null) : user.employeeId ? [{ field: 'id', op: '==', value: user.employeeId }] : null;
  const compWhere: Where[] | null = canRole(role, 'employee.wage') ? [] : role === 'EMPLOYEE' && user.employeeId ? [{ field: 'id', op: '==', value: user.employeeId }] : null;
  const profiles = useCollection<EmployeeProfile>(COL.employees, empWhere);
  const comps = useCollection<Compensation>(COL.compensation, compWhere);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(t);
  }, []);

  const canFn = useCallback((p: Permission) => canRole(role, p), [role]);

  const value = useMemo<HrCtx | null>(() => {
    const main = settingsDocs.data.find((d) => d.id === 'main') as unknown as HrSettings | undefined;
    const hol = (settingsDocs.data.find((d) => d.id === 'holidays') as unknown as { items?: Holiday[] } | undefined)?.items ?? [];
    const schedules = schedulesQ.data;
    const schedule = schedules.find((s) => s.isDefault && s.active) ?? schedules.find((s) => s.active) ?? DEFAULT_SCHEDULE;
    const employees = mergeEmployees(profiles.data, comps.data).sort((a, b) => a.code.localeCompare(b.code));
    const depts = deptQ.data;
    return {
      user,
      can: canFn,
      settings: mergeSettings(main),
      schedule,
      schedules,
      holidays: hol,
      holidayMap: holidayMap(hol),
      departments: [...depts].sort((a, b) => a.name.localeCompare(b.name)),
      deptName: (id) => depts.find((d) => d.id === id)?.name ?? '—',
      employees,
      employeeById: new Map(employees.map((e) => [e.id, e])),
      today: todayWib(now),
      now,
    };
  }, [settingsDocs.data, schedulesQ.data, deptQ.data, profiles.data, comps.data, user, canFn, now]);

  const loading = settingsDocs.loading || schedulesQ.loading || profiles.loading;
  const err = settingsDocs.error || profiles.error || schedulesQ.error;
  if (err) {
    return (
      <div className="mx-auto max-w-xl p-6">
        <Alert tone="error" title="Tidak dapat membaca data HR">
          {err}. Pastikan Security Rules sudah di-deploy dan akun Anda memiliki dokumen <code>users/{'{uid}'}</code> dengan peran yang benar.
        </Alert>
      </div>
    );
  }
  if (loading) return <Spinner label="Memuat modul HR…" />;
  const needsInit = !settingsDocs.data.some((d) => d.id === 'main');
  if (needsInit) return <InitScreen user={user} />;
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

function InitScreen({ user }: { user: HrUser }) {
  const { busy, run } = useAction();
  return (
    <div className="mx-auto max-w-lg p-6">
      <Card>
        <h2 className="text-lg font-semibold">Inisialisasi Modul HR</h2>
        <p className="mt-1 text-sm text-slate-500">Proyek Firestore ini belum memiliki konfigurasi HR (jadwal Senin–Sabtu 09.00–21.00 WIB, toleransi 10 menit, aturan lembur).</p>
        {user.role === 'OWNER' ? (
          <Button className="mt-4" loading={busy} onClick={() => run(() => initDefaults(user), 'Konfigurasi awal dibuat')}>
            Buat konfigurasi awal HOMYPACK
          </Button>
        ) : (
          <Alert tone="warning" className="mt-4">Hubungi Owner untuk menginisialisasi modul HR.</Alert>
        )}
      </Card>
    </div>
  );
}
