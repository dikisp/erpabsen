import type { PunchType } from '../types';
import { pad2, wibToIso } from '../engine/dateUtils';
import { parseCsv } from '../utils/csv';
import type { FingerprintAdapter, RawPunch } from './FingerprintAdapter';

/** Import berkas ekspor mesin fingerprint (CSV / XLSX). Pemetaan kolom otomatis + dapat diubah. */

export interface ColumnMapping {
  userId: number;
  timestamp: number; // kolom tanggal+jam, atau tanggal saja bila `time` diisi
  time: number; // -1 bila tidak terpisah
  type: number; // -1 bila tidak ada
}

export type Cell = string | number | boolean | Date | null | undefined;

const HEAD = {
  userId: /(^|\b)(pin|user ?id|userid|id ?(karyawan|fingerprint|mesin|pegawai)|badge|no\.? ?id|enroll|person ?id|emp(loyee)? ?(id|no)|nik|id)(\b|$)/i,
  timestamp: /(date ?time|datetime|check ?time|waktu|timestamp|tanggal|date|time|jam)/i,
  time: /^(jam|time|waktu)$/i,
  type: /(status|state|punch|type|tipe|jenis|verify ?type|keterangan|in\/out)/i,
};

export function autoMap(headers: string[]): ColumnMapping {
  const find = (re: RegExp, skip: number[] = []) => headers.findIndex((h, i) => !skip.includes(i) && re.test(h));
  const userId = find(HEAD.userId);
  let timestamp = find(/(date ?time|datetime|check ?time|timestamp)/i, [userId]);
  if (timestamp < 0) timestamp = find(/(tanggal|date|waktu|time)/i, [userId]);
  const time = timestamp >= 0 ? find(HEAD.time, [userId, timestamp]) : -1;
  const type = find(HEAD.type, [userId, timestamp, time]);
  return { userId, timestamp, time, type };
}

function pickDate(v: Cell): { date: string; time?: string } | null {
  if (v instanceof Date) {
    // Excel menyimpan tanpa zona waktu — gunakan komponen UTC agar nilai sel dipertahankan
    return { date: `${v.getUTCFullYear()}-${pad2(v.getUTCMonth() + 1)}-${pad2(v.getUTCDate())}`, time: `${pad2(v.getUTCHours())}:${pad2(v.getUTCMinutes())}:${pad2(v.getUTCSeconds())}` };
  }
  const s = String(v ?? '').trim();
  if (!s) return null;
  let m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?)?/);
  if (m) return { date: `${m[1]}-${pad2(+m[2])}-${pad2(+m[3])}`, time: m[4] ? `${pad2(+m[4])}:${m[5]}:${m[6] ?? '00'}` : undefined };
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})(?:[ T](\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?)?/);
  if (m) return { date: `${m[3]}-${pad2(+m[2])}-${pad2(+m[1])}`, time: m[4] ? `${pad2(+m[4])}:${m[5]}:${m[6] ?? '00'}` : undefined };
  return null;
}

function pickTime(v: Cell): string | null {
  if (v instanceof Date) return `${pad2(v.getUTCHours())}:${pad2(v.getUTCMinutes())}:${pad2(v.getUTCSeconds())}`;
  const m = String(v ?? '').trim().match(/^(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?/);
  return m ? `${pad2(+m[1])}:${m[2]}:${m[3] ?? '00'}` : null;
}

/** Pemetaan nilai status mesin → jenis pencatatan (kode ZKTeco: 0 in, 1 out, 4 OT-in, 5 OT-out). */
export function mapPunchType(v: Cell): PunchType {
  const s = String(v ?? '').trim().toLowerCase();
  if (!s) return 'PUNCH';
  if (/(ot|lembur|overtime).*(in|start|mulai|masuk)|^4$|^ot-?in$/.test(s)) return 'OT_START';
  if (/(ot|lembur|overtime).*(out|end|selesai|pulang)|^5$|^ot-?out$/.test(s)) return 'OT_END';
  if (/^(0|i|in|c\/in|check-?in|masuk|clock ?in|datang)$/.test(s)) return 'CLOCK_IN';
  if (/^(1|o|out|c\/out|check-?out|pulang|clock ?out)$/.test(s)) return 'CLOCK_OUT';
  return 'PUNCH';
}

export interface ParsedImport {
  punches: RawPunch[];
  invalidRows: { row: number; reason: string }[];
}

export function rowsToPunches(rows: Cell[][], map: ColumnMapping, hasHeader = true): ParsedImport {
  const punches: RawPunch[] = [];
  const invalidRows: ParsedImport['invalidRows'] = [];
  rows.slice(hasHeader ? 1 : 0).forEach((r, idx) => {
    const rowNo = idx + (hasHeader ? 2 : 1);
    const uid = String(r[map.userId] ?? '').trim();
    if (!uid) return invalidRows.push({ row: rowNo, reason: 'ID pengguna kosong' });
    const d = pickDate(r[map.timestamp]);
    const t = d?.time ?? (map.time >= 0 ? pickTime(r[map.time]) : null);
    if (!d || !t) return invalidRows.push({ row: rowNo, reason: 'Tanggal/jam tidak dikenali' });
    const iso = wibToIso(d.date, t);
    if (Number.isNaN(new Date(iso).getTime())) return invalidRows.push({ row: rowNo, reason: 'Tanggal/jam tidak valid' });
    const raw = map.type >= 0 ? r[map.type] : null;
    punches.push({ deviceUserId: uid.replace(/^0+(?=\d)/, ''), timestamp: iso, type: mapPunchType(raw), rawStatus: raw == null ? null : String(raw) });
  });
  return { punches, invalidRows };
}

export async function readImportFile(file: File): Promise<Cell[][]> {
  if (/\.xlsx$/i.test(file.name)) {
    const { readSheet } = await import('read-excel-file/browser');
    return (await readSheet(file)) as Cell[][];
  }
  if (/\.xls$/i.test(file.name)) throw new Error('Format .xls lama tidak didukung — simpan sebagai .xlsx atau .csv.');
  return parseCsv(await file.text());
}

/** Adapter berkas: data sudah diparse di UI, adapter hanya mengembalikannya. */
export class CsvImportAdapter implements FingerprintAdapter {
  readonly kind = 'CSV' as const;
  readonly label = 'Import CSV / Excel';
  readonly capabilities = { pull: false, push: false, fileImport: true, browserCompatible: true };
  constructor(private punches: RawPunch[] = []) {}
  async testConnection() {
    return { ok: true, message: `${this.punches.length} baris siap diimpor.` };
  }
  async pullEvents() {
    return this.punches;
  }
}
