import type { AttendanceLog, AttendanceLogDeletion, EmployeeProfile, FingerprintDevice, HrUser, LogSource } from '../types';
import { assertCan } from '../auth/permissions';
import { buildEventId } from '../engine/eventId';
import { businessDate } from '../engine/AttendanceEngine';
import { COL, SERVER_TS, db, type Doc } from '../services/db';
import { audit, mapLimit } from '../services/common';
import { loadConfig } from '../services/settingsService';
import { processRange } from '../services/attendanceService';
import type { FingerprintAdapter, RawPunch } from './FingerprintAdapter';

export interface IngestStats {
  received: number;
  inserted: number;
  duplicates: number;
  unmapped: number;
  unmappedIds: string[];
  invalid: number;
  datesProcessed: number;
}

const norm = (s: string) => s.trim().replace(/^0+(?=\d)/, '');

/**
 * Pintu masuk tunggal log fingerprint (semua adapter melewati sini):
 *  1. validasi → 2. event ID deterministik → 3. createIfAbsent (dedup) → 4. proses rekap harian.
 * Hanya field whitelist yang disimpan — tidak ada data biometrik.
 */
export async function ingestPunches(actor: HrUser, punches: RawPunch[], ctx: { deviceId: string; source: LogSource; autoProcess?: boolean }): Promise<IngestStats> {
  assertCan(actor, 'attendance.manage');
  const cfg = await loadConfig();
  const [profiles, deletions] = await Promise.all([
    db.list<EmployeeProfile>(COL.employees),
    db.list<AttendanceLogDeletion>(COL.logDeletions),
  ]);
  const deletedIds = new Set(deletions.map((d) => d.eventId));
  const deletedKeys = new Set(deletions.map((d) => `${d.deviceId}|${d.fingerprintId}|${d.timestamp}`));
  const fpMap = new Map<string, string>();
  for (const p of profiles) if (p.fingerprintId && (p.active || !fpMap.has(norm(p.fingerprintId)))) fpMap.set(norm(p.fingerprintId), p.id);
  const stats: IngestStats = { received: punches.length, inserted: 0, duplicates: 0, unmapped: 0, unmappedIds: [], invalid: 0, datesProcessed: 0 };
  // Toleransi 48 jam ke depan agar selisih jam/tanggal mesin fingerprint selama pengembangan tidak ditolak.
  const limit = new Date(Date.now() + 48 * 3600_000).toISOString();
  const unmapped = new Set<string>();
  const dates = new Set<string>();

  await mapLimit(punches, 15, async (p) => {
    const t = new Date(p.timestamp);
    if (Number.isNaN(t.getTime()) || !p.deviceUserId?.trim() || t.toISOString() > limit) {
      stats.invalid++;
      return;
    }
    const iso = t.toISOString();
    const type = p.type ?? 'PUNCH';
    const empId = fpMap.get(norm(p.deviceUserId)) ?? null;
    const id = buildEventId(ctx.deviceId, norm(p.deviceUserId), iso, type, p.deviceEventId);
    if (deletedIds.has(id) || deletedKeys.has(`${ctx.deviceId}|${norm(p.deviceUserId)}|${iso}`)) {
      return void stats.duplicates++;
    }
    const doc: Doc = { id, deviceId: ctx.deviceId, fingerprintId: norm(p.deviceUserId), employeeId: empId, type, timestamp: iso, source: ctx.source, rawStatus: p.rawStatus ?? null, note: null, createdBy: actor.uid, receivedAt: SERVER_TS };
    const created = await db.createIfAbsent(COL.logs, id, doc);
    if (!created) return void stats.duplicates++;
    stats.inserted++;
    if (!empId) unmapped.add(norm(p.deviceUserId));
    else dates.add(businessDate(iso, cfg.settings.dayCutoffHour));
  });

  stats.unmapped = unmapped.size;
  stats.unmappedIds = [...unmapped].slice(0, 20);
  const device = await db.get<FingerprintDevice>(COL.devices, ctx.deviceId);
  if (device) {
    await db.set(COL.devices, ctx.deviceId, { lastSyncAt: new Date().toISOString(), lastSyncSummary: `${stats.inserted} baru, ${stats.duplicates} duplikat, ${stats.invalid} tidak valid`, updatedAt: SERVER_TS }, true);
  }
  await audit(actor, 'FINGERPRINT_INGEST', 'attendance_logs', ctx.deviceId, `Ingest ${ctx.source}: ${stats.received} diterima, ${stats.inserted} baru, ${stats.duplicates} duplikat, ${stats.unmapped} ID tak terpetakan`);
  if (ctx.autoProcess !== false && dates.size) {
    const sorted = [...dates].sort();
    await processRange(actor, sorted[0], sorted[sorted.length - 1]);
    stats.datesProcessed = dates.size;
  }
  return stats;
}

export async function syncFromAdapter(actor: HrUser, device: FingerprintDevice, adapter: FingerprintAdapter): Promise<IngestStats> {
  assertCan(actor, 'device.manage');
  const punches = await adapter.pullEvents(device.lastSyncAt ?? undefined);
  return ingestPunches(actor, punches, { deviceId: device.id, source: adapter.kind === 'MOCK' ? 'MOCK' : 'API' });
}

export type { AttendanceLog };
