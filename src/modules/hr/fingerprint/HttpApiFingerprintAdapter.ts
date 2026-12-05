import type { PunchType } from '../types';
import { mapPunchType } from './CsvImportAdapter';
import type { FingerprintAdapter, RawPunch } from './FingerprintAdapter';

/**
 * Adapter REST generik: menarik log JSON dari API vendor / middleware lokal.
 * Respons yang didukung: array, atau objek dengan `data` / `logs` / `records` berisi array.
 * Nama field dikenali otomatis (pin/userId/..., timestamp/time/checktime/..., status/type/...).
 * Token hanya disimpan di memori sesi — tidak ditulis ke Firestore.
 */
export class HttpApiFingerprintAdapter implements FingerprintAdapter {
  readonly kind = 'HTTP_API' as const;
  readonly label = 'REST API / Middleware';
  readonly capabilities = { pull: true, push: false, fileImport: false, browserCompatible: true };

  constructor(private cfg: { baseUrl: string; token?: string; path?: string }) {}

  private headers(): HeadersInit {
    return this.cfg.token ? { Authorization: `Bearer ${this.cfg.token}`, Accept: 'application/json' } : { Accept: 'application/json' };
  }

  private url(since?: string) {
    const u = new URL((this.cfg.path ?? '/attendance/logs').replace(/^\/?/, '/'), this.cfg.baseUrl);
    if (since) u.searchParams.set('since', since);
    return u.toString();
  }

  async testConnection() {
    try {
      const res = await fetch(this.url(), { headers: this.headers(), method: 'GET' });
      return { ok: res.ok, message: res.ok ? `Terhubung (HTTP ${res.status}).` : `Server menjawab HTTP ${res.status}.` };
    } catch (e) {
      return { ok: false, message: `Tidak dapat terhubung: ${(e as Error).message}. Periksa URL, CORS, dan jaringan.` };
    }
  }

  async pullEvents(since?: string): Promise<RawPunch[]> {
    const res = await fetch(this.url(since), { headers: this.headers() });
    if (!res.ok) throw new Error(`API perangkat menjawab HTTP ${res.status}`);
    const body = (await res.json()) as unknown;
    const arr = (Array.isArray(body) ? body : ((body as Record<string, unknown>)?.data ?? (body as Record<string, unknown>)?.logs ?? (body as Record<string, unknown>)?.records ?? [])) as Record<string, unknown>[];
    if (!Array.isArray(arr)) throw new Error('Format respons API tidak dikenali.');
    const pick = (o: Record<string, unknown>, keys: string[]) => {
      const k = Object.keys(o).find((x) => keys.includes(x.toLowerCase()));
      return k ? o[k] : undefined;
    };
    const out: RawPunch[] = [];
    for (const o of arr) {
      const uid = pick(o, ['pin', 'userid', 'user_id', 'fingerprintid', 'fingerprint_id', 'badge', 'enrollid']);
      const t = pick(o, ['timestamp', 'time', 'checktime', 'datetime', 'check_time']);
      if (uid == null || !t) continue;
      const d = new Date(String(t).includes('T') || String(t).includes('Z') ? String(t) : `${String(t).replace(' ', 'T')}+07:00`);
      if (Number.isNaN(d.getTime())) continue;
      const st = pick(o, ['status', 'type', 'punch', 'state', 'verifymode']);
      const id = pick(o, ['id', 'eventid', 'event_id', 'logid']);
      out.push({ deviceUserId: String(uid), timestamp: d.toISOString(), type: mapPunchType(st as never) as PunchType, rawStatus: st == null ? null : String(st), deviceEventId: id == null ? null : String(id) });
    }
    return out;
  }
}

/** Adapter yang membutuhkan backend/agent — memberi petunjuk integrasi yang jelas. */
export class BackendOnlyAdapter implements FingerprintAdapter {
  readonly capabilities = { pull: false, push: true, fileImport: false, browserCompatible: false };
  constructor(
    readonly kind: 'ADMS' | 'LAN_SDK',
    readonly label: string,
    private hint: string,
  ) {}
  async testConnection() {
    return { ok: false, message: this.hint };
  }
  async pullEvents(): Promise<RawPunch[]> {
    throw new Error(this.hint);
  }
}

export const admsAdapter = () =>
  new BackendOnlyAdapter('ADMS', 'ADMS / Push Server', 'ADMS bersifat push dari perangkat. Arahkan server-address mesin ke URL Cloud Function "hrAdmsPush" (lihat docs/HR_MODULE.md). Log akan masuk otomatis dengan deduplikasi.');
export const lanSdkAdapter = () =>
  new BackendOnlyAdapter('LAN_SDK', 'LAN / SDK Vendor', 'Koneksi LAN/SDK tidak dapat dilakukan dari browser. Jalankan agent lokal (Node/Python) yang membaca mesin lalu mengirim batch ke Cloud Function "hrIngestPunches".');
