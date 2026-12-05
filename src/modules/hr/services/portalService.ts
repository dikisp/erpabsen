import { assertCan } from '../auth/permissions';
import { leaveDef } from '../constants';
import { daysBetween } from '../engine/dateUtils';
import { validateLeave, validateOvertimeRequest } from '../engine/validators';
import type { EmployeeProfile, HrUser, LeaveRequest, LeaveSubType, OvertimeRequest } from '../types';
import { audit, fail, uid } from './common';
import { COL, SERVER_TS, db, type Doc } from './db';
import { plannedMinutesOf } from './overtimeService';

export interface EmployeePortal {
  id: string;
  token: string;
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  departmentId: string;
  active: boolean;
  createdBy?: string;
  createdAt?: string;
  updatedAt?: string;
}

function randomToken(bytes = 12): string {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function buildPortalUrl(token: string): string {
  return `${window.location.origin}${window.location.pathname}#/portal/${token}`;
}

export async function getOrCreatePortal(actor: HrUser, emp: Pick<EmployeeProfile, 'id' | 'code' | 'fullName' | 'departmentId'>): Promise<EmployeePortal> {
  assertCan(actor, 'employee.write');
  const existing = await db.list<EmployeePortal>(COL.portals, [{ field: 'employeeId', op: '==', value: emp.id }]);
  const active = existing.find((p) => p.active);
  if (active) return active;

  const token = randomToken(12);
  const portal: EmployeePortal = {
    id: token,
    token,
    employeeId: emp.id,
    employeeCode: emp.code,
    employeeName: emp.fullName,
    departmentId: emp.departmentId,
    active: true,
    createdBy: actor.uid,
  };
  await db.set(COL.portals, token, { ...portal, createdAt: SERVER_TS, updatedAt: SERVER_TS } as unknown as Doc);
  await audit(actor, 'PORTAL_CREATE', 'employee_portals', token, `Link portal dibuat untuk ${emp.fullName} (${emp.code})`);
  return portal;
}

export async function regeneratePortal(actor: HrUser, emp: Pick<EmployeeProfile, 'id' | 'code' | 'fullName' | 'departmentId'>): Promise<EmployeePortal> {
  assertCan(actor, 'employee.write');
  const existing = await db.list<EmployeePortal>(COL.portals, [{ field: 'employeeId', op: '==', value: emp.id }]);
  for (const p of existing) {
    if (p.active) await db.set(COL.portals, p.id, { active: false, updatedAt: SERVER_TS }, true);
  }
  return getOrCreatePortal(actor, emp);
}

export async function revokePortal(actor: HrUser, token: string): Promise<void> {
  assertCan(actor, 'employee.write');
  await db.set(COL.portals, token, { active: false, updatedAt: SERVER_TS }, true);
  await audit(actor, 'PORTAL_REVOKE', 'employee_portals', token, 'Link portal karyawan dinonaktifkan');
}

export async function ensureAllEmployeePortals(actor: HrUser, employees: EmployeeProfile[]): Promise<EmployeePortal[]> {
  assertCan(actor, 'employee.write');
  const all = await db.list<EmployeePortal>(COL.portals);
  const byEmp = new Map<string, EmployeePortal>();
  for (const p of all) if (p.active) byEmp.set(p.employeeId, p);
  const out: EmployeePortal[] = [];
  for (const emp of employees.filter((e) => e.active)) {
    const cur = byEmp.get(emp.id);
    out.push(cur ?? (await getOrCreatePortal(actor, emp)));
  }
  return out;
}

export async function getPortalByToken(token: string): Promise<EmployeePortal | null> {
  const clean = token.trim();
  if (!clean || clean.length < 12) return null;
  const p = await db.get<EmployeePortal>(COL.portals, clean);
  if (!p || !p.active) return null;
  return p;
}

export async function submitPortalLeave(
  token: string,
  input: { subType: LeaveSubType; startDate: string; endDate: string; reason: string; attachmentUrl?: string | null; attachmentName?: string | null },
): Promise<string> {
  const portal = await getPortalByToken(token);
  if (!portal) fail('Link pengajuan tidak valid atau sudah dinonaktifkan. Hubungi Admin HR.');
  const errs = validateLeave({ ...input, employeeId: portal.employeeId });
  if (errs.length) fail(errs);
  const workingDays = daysBetween(input.startDate, input.endDate).filter((d) => new Date(`${d}T00:00:00Z`).getUTCDay() !== 0).length;
  if (workingDays === 0) fail('Rentang tanggal tidak mencakup hari kerja (Senin–Sabtu).');
  const def = leaveDef(input.subType);
  const id = uid('LV-');
  const nowIso = new Date().toISOString();
  const doc: Doc = {
    id,
    employeeId: portal.employeeId,
    employeeName: portal.employeeName,
    departmentId: portal.departmentId,
    type: def.type,
    subType: input.subType,
    startDate: input.startDate,
    endDate: input.endDate,
    workingDays,
    reason: input.reason.trim(),
    attachmentUrl: input.attachmentUrl ?? null,
    attachmentName: input.attachmentName ?? null,
    status: 'PENDING',
    portalToken: portal.token,
    requestedBy: `portal:${portal.employeeId}`,
    requestedByName: portal.employeeName,
    history: [{ at: nowIso, by: `portal:${portal.employeeId}`, byName: portal.employeeName, action: 'REQUESTED', note: input.reason.trim() }],
    createdAt: SERVER_TS,
    updatedAt: SERVER_TS,
  };
  await db.set(COL.leaves, id, doc);
  return id;
}

export async function submitPortalOvertime(
  token: string,
  input: { date: string; plannedStart: string; plannedEnd: string; reason: string },
): Promise<{ id: string; requestNo: string }> {
  const portal = await getPortalByToken(token);
  if (!portal) fail('Link pengajuan tidak valid atau sudah dinonaktifkan. Hubungi Admin HR.');
  const errs = validateOvertimeRequest({ ...input, employeeId: portal.employeeId });
  if (errs.length) fail(errs);
  const minutes = plannedMinutesOf(input.plannedStart, input.plannedEnd);
  const id = uid('OT-');
  const requestNo = `OT-${input.date.replace(/-/g, '')}-${String(Math.floor(Math.random() * 900) + 100)}`;
  const nowIso = new Date().toISOString();
  const doc: Doc = {
    id,
    requestNo,
    employeeId: portal.employeeId,
    employeeName: portal.employeeName,
    departmentId: portal.departmentId,
    date: input.date,
    plannedStart: input.plannedStart,
    plannedEnd: input.plannedEnd,
    plannedMinutes: minutes,
    reason: input.reason.trim(),
    portalToken: portal.token,
    requestedBy: `portal:${portal.employeeId}`,
    requestedByName: portal.employeeName,
    requestedByRole: 'EMPLOYEE',
    status: 'PENDING',
    verification: 'NONE',
    payrollRunId: null,
    history: [{ at: nowIso, by: `portal:${portal.employeeId}`, byName: portal.employeeName, action: 'REQUESTED', note: input.reason.trim() }],
    createdAt: SERVER_TS,
    updatedAt: SERVER_TS,
  };
  await db.set(COL.overtime, id, doc);
  return { id, requestNo };
}

export async function fetchPortalRequests(leaveIds: string[], overtimeIds: string[]) {
  const [leaves, overtimes] = await Promise.all([
    Promise.all(leaveIds.map((id) => db.get<LeaveRequest>(COL.leaves, id).catch(() => null))),
    Promise.all(overtimeIds.map((id) => db.get<OvertimeRequest>(COL.overtime, id).catch(() => null))),
  ]);
  return {
    leaves: leaves.filter((x): x is LeaveRequest => !!x),
    overtimes: overtimes.filter((x): x is OvertimeRequest => !!x),
  };
}
