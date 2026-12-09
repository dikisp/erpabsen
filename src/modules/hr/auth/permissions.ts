import type { HrUser, Role } from '../types';
import { ROLE_LABEL } from '../constants';

export type Permission =
  | 'employee.read'
  | 'employee.write'
  | 'employee.wage' // melihat upah & rekening
  | 'wage.change' // mengubah upah (hanya Owner)
  | 'schedule.write'
  | 'settings.write'
  | 'holiday.write'
  | 'attendance.manage' // input manual, proses, verifikasi
  | 'attendance.readAll'
  | 'correction.request'
  | 'correction.decide'
  | 'device.manage'
  | 'leave.request'
  | 'leave.decide'
  | 'overtime.request'
  | 'overtime.approve'
  | 'overtime.verify'
  | 'payroll.view'
  | 'payroll.prepare'
  | 'payroll.approve'
  | 'payroll.pay'
  | 'payroll.adjust'
  | 'slip.readAll'
  | 'audit.read'
  | 'report.export';

/** Matriks hak akses. Harus selaras dengan firestore.rules & Cloud Functions. */
export const PERMISSIONS: Record<Role, Permission[]> = {
  OWNER: [
    'employee.read', 'employee.write', 'employee.wage', 'wage.change', 'schedule.write', 'settings.write', 'holiday.write',
    'attendance.manage', 'attendance.readAll', 'correction.request', 'correction.decide', 'device.manage',
    'leave.request', 'leave.decide', 'overtime.request', 'overtime.approve', 'overtime.verify',
    'payroll.view', 'payroll.prepare', 'payroll.approve', 'payroll.pay', 'payroll.adjust',
    'slip.readAll', 'audit.read', 'report.export',
  ],
  ADMIN_HR: [
    'employee.read', 'employee.write', 'employee.wage', 'holiday.write', 'attendance.manage', 'attendance.readAll',
    'correction.request', 'correction.decide', 'device.manage', 'leave.request', 'leave.decide',
    'overtime.request', 'overtime.verify', 'payroll.view', 'payroll.prepare', 'payroll.pay', 'payroll.adjust',
    'slip.readAll', 'audit.read', 'report.export',
  ],
  FINANCE: ['employee.read', 'employee.wage', 'payroll.view', 'payroll.pay', 'slip.readAll', 'report.export'],
  KEPALA_BAGIAN: ['employee.read', 'attendance.readAll', 'correction.request', 'leave.request', 'overtime.request'],
  EMPLOYEE: ['correction.request', 'leave.request', 'overtime.request'],
};

export const can = (role: Role | undefined | null, perm: Permission): boolean => !!role && (PERMISSIONS[role]?.includes(perm) ?? false);

export class ForbiddenError extends Error {
  constructor(perm: Permission, role?: Role) {
    super(`Akses ditolak: peran ${role ? ROLE_LABEL[role] : 'tanpa peran'} tidak memiliki izin "${perm}".`);
    this.name = 'ForbiddenError';
  }
}

/** Guard di lapisan service (UI hanya menyembunyikan menu; guard ini + Security Rules yang menegakkan). */
export function assertCan(user: HrUser | null | undefined, perm: Permission): asserts user is HrUser {
  if (!user || !can(user.role, perm)) throw new ForbiddenError(perm, user?.role);
}

/** Cakupan data baca untuk koleksi yang punya employeeId/departmentId. */
export function scopeFor(user: HrUser): { field: string; value: string }[] | 'ALL' | null {
  switch (user.role) {
    case 'OWNER':
    case 'ADMIN_HR':
      return 'ALL';
    case 'KEPALA_BAGIAN':
      return user.departmentId ? [{ field: 'departmentId', value: user.departmentId }] : 'ALL';
    case 'EMPLOYEE':
      return user.employeeId ? [{ field: 'employeeId', value: user.employeeId }] : null;
    default:
      return null;
  }
}
