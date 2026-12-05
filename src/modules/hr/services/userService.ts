import { createSecondaryAuthUser, isFirebaseConfigured } from '@/lib/firebase';
import { ROLE_LABEL } from '../constants';
import type { HrUser, Role } from '../types';
import { COL, SERVER_TS, db, type Doc } from './db';
import { audit, fail, uid } from './common';

export interface LoginUserDoc {
  id: string;
  uid: string;
  email: string;
  displayName: string;
  role: Role;
  employeeId?: string | null;
  departmentId?: string | null;
  active?: boolean;
}

const VALID_ROLES: Role[] = ['OWNER', 'ADMIN_HR', 'FINANCE', 'KEPALA_BAGIAN', 'EMPLOYEE'];

function assertOwner(actor: HrUser) {
  if (actor.role !== 'OWNER') fail('Hanya Owner yang dapat mengelola akun pengguna.');
}

export async function createLoginUser(
  actor: HrUser,
  input: { displayName: string; email: string; password: string; role: Role; employeeId?: string | null; departmentId?: string | null },
): Promise<string> {
  assertOwner(actor);
  const displayName = input.displayName.trim();
  const email = input.email.trim().toLowerCase();
  if (displayName.length < 3) fail('Nama minimal 3 karakter.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail('Format email tidak valid.');
  if (input.password.length < 6) fail('Password minimal 6 karakter.');
  if (!VALID_ROLES.includes(input.role)) fail('Role tidak valid.');

  const newUid = isFirebaseConfigured ? await createSecondaryAuthUser(email, input.password) : uid('user-');
  const doc: Doc = {
    uid: newUid,
    email,
    displayName,
    role: input.role,
    employeeId: input.employeeId || null,
    departmentId: input.departmentId || null,
    active: true,
    createdAt: SERVER_TS,
    updatedAt: SERVER_TS,
  };
  await db.set(COL.users, newUid, doc);
  await audit(actor, 'USER_CREATE', 'users', newUid, `Akun login ${displayName} (${email}) dibuat dengan peran ${ROLE_LABEL[input.role]}`);
  return newUid;
}

export async function updateLoginUser(
  actor: HrUser,
  targetUid: string,
  patch: { role?: Role; employeeId?: string | null; departmentId?: string | null; active?: boolean },
): Promise<void> {
  assertOwner(actor);
  if (targetUid === actor.uid && patch.active === false) fail('Tidak dapat menonaktifkan akun sendiri.');
  if (patch.role && !VALID_ROLES.includes(patch.role)) fail('Role tidak valid.');
  await db.set(COL.users, targetUid, { ...patch, updatedAt: SERVER_TS }, true);
  await audit(actor, 'USER_UPDATE', 'users', targetUid, `Akun pengguna ${targetUid} diperbarui`);
}
