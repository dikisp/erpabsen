import type { HistoryEntry, HrUser } from '../types';
import { COL, SERVER_TS, db, type BatchOp } from './db';

export const SYSTEM_USER: HrUser = { uid: 'system', email: 'system@homypack.local', displayName: 'Sistem', role: 'OWNER' };

export const uid = (prefix = '') => `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

export const hist = (u: HrUser, action: string, note?: string): HistoryEntry => ({
  at: new Date().toISOString(),
  by: u.uid,
  byName: u.displayName,
  action,
  ...(note ? { note } : {}),
});

export function fail(messages: string | string[]): never {
  throw new Error(Array.isArray(messages) ? messages.join(' ') : messages);
}

export function auditOp(user: HrUser, action: string, entity: string, entityId: string, summary: string, meta?: Record<string, unknown>): BatchOp {
  const id = uid('AL-');
  return {
    op: 'set',
    col: COL.audit,
    id,
    data: { id, at: SERVER_TS, actorId: user.uid, actorName: user.displayName, actorRole: user.uid === 'system' ? 'SYSTEM' : user.role, action, entity, entityId, summary, meta: meta ?? null },
  };
}

/** Semua aktivitas penting masuk hr_audit_logs (append-only). */
export async function audit(user: HrUser, action: string, entity: string, entityId: string, summary: string, meta?: Record<string, unknown>) {
  const op = auditOp(user, action, entity, entityId, summary, meta);
  if (op.op === 'set') await db.set(op.col, op.id, op.data);
}

/** Jalankan tugas paralel dengan batas konkurensi. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length) {
        const idx = i++;
        out[idx] = await fn(items[idx]);
      }
    }),
  );
  return out;
}
