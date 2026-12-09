import { getAuth, sendPasswordResetEmail } from 'firebase/auth';
import { createSecondaryAuthUser, getFirebaseApp, isFirebaseConfigured } from '@/lib/firebase';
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
  patch: { displayName?: string; role?: Role; employeeId?: string | null; departmentId?: string | null; active?: boolean },
): Promise<void> {
  assertOwner(actor);
  if (targetUid === actor.uid && patch.active === false) fail('Tidak dapat menonaktifkan akun sendiri.');
  if (targetUid === actor.uid && patch.role && patch.role !== actor.role) fail('Tidak dapat mengubah peran akun yang sedang login.');
  const next: Record<string, unknown> = { ...patch, updatedAt: SERVER_TS };
  if (patch.displayName !== undefined) {
    const cleanName = patch.displayName.trim();
    if (cleanName.length < 3) fail('Nama minimal 3 karakter.');
    next.displayName = cleanName;
  }
  if (patch.role && !VALID_ROLES.includes(patch.role)) fail('Role tidak valid.');
  await db.set(COL.users, targetUid, next, true);
  await audit(actor, 'USER_UPDATE', 'users', targetUid, `Akun pengguna ${patch.displayName ? `${patch.displayName.trim()} (${targetUid})` : targetUid} diperbarui`);
}

export async function sendUserPasswordReset(actor: HrUser, targetUid: string, targetEmail: string): Promise<void> {
  assertOwner(actor);
  const email = targetEmail.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail('Email pengguna tidak valid.');
  if (isFirebaseConfigured) {
    await sendPasswordResetEmail(getAuth(getFirebaseApp()), email);
  }
  await audit(actor, 'USER_PASSWORD_RESET', 'users', targetUid, `Link reset password dikirim ke ${email}`);
}
