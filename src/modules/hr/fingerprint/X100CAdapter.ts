import type { DeviceUser } from '../types';
import type { FingerprintAdapter, RawPunch } from './FingerprintAdapter';
import { HttpApiFingerprintAdapter } from './HttpApiFingerprintAdapter';

export interface X100CDeviceInfo {
  device: string;
  serialNumber: string | null;
  firmware: string | null;
  userCounts: number | null;
  logCounts: number | null;
  logCapacity: number | null;
  time: string | null;
  supports: {
    attendancePull: boolean;
    userPull: boolean;
    userPush: boolean;
    userDelete: boolean;
    remoteEnroll: boolean;
  };
}

export const X100C_ENROLL_INSTRUCTIONS = [
  'Pendaftaran sidik jari Solution X100-C dilakukan langsung pada keypad mesin (protokol TCP tidak mengaktifkan registrasi jarak jauh secara seragam di semua firmware).',
  '1. Pastikan karyawan sudah memiliki ID/PIN (buat di ERP lalu dorong ke mesin, atau buat langsung di mesin).',
  '2. Pada mesin Solution X100-C: tekan M/OK → User Mgt → All Users → pilih ID karyawan → Edit → Fingerprint.',
  '3. Tempelkan jari karyawan 3 kali hingga mesin menampilkan pesan berhasil.',
  '4. Kembali ke ERP → buka tab Sinkronisasi Karyawan → klik Tarik Pengguna Mesin untuk memverifikasi statusnya.',
];

/**
 * Adapter khusus Solution X100-C melalui local bridge HTTP (TCP port 4370).
 * Mendukung tarik log absensi, baca info perangkat, dan sinkronisasi pengguna dua arah
 * tanpa menyimpan template biometrik di Firestore.
 */
export class X100CAdapter implements FingerprintAdapter {
  readonly kind = 'X100C' as const;
  readonly label = 'Solution X100-C (Bridge LAN)';
  readonly capabilities = {
    pull: true,
    push: false,
    fileImport: false,
    browserCompatible: true,
    userSync: true,
    remoteEnroll: false,
  };

  private http: HttpApiFingerprintAdapter;
  private baseUrl: string;
  private token?: string;

  constructor(cfg: { baseUrl: string; token?: string }) {
    this.baseUrl = cfg.baseUrl.replace(/\/+$/, '');
    this.token = cfg.token;
    this.http = new HttpApiFingerprintAdapter({ baseUrl: this.baseUrl, token: cfg.token, path: '/attendance/logs' });
  }

  private headers(): HeadersInit {
    const h: Record<string, string> = { Accept: 'application/json', 'Content-Type': 'application/json' };
    if (this.token) h.Authorization = `Bearer ${this.token}`;
    return h;
  }

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    if (!this.baseUrl) throw new Error('Endpoint bridge Solution X100-C belum diisi (contoh: http://localhost:8787).');
    const res = await fetch(`${this.baseUrl}${path}`, { ...init, headers: { ...this.headers(), ...init?.headers } });
    const body = (await res.json().catch(() => ({}))) as T & { ok?: boolean; error?: string };
    if (!res.ok || body.ok === false) {
      throw new Error(body.error || `Bridge menjawab HTTP ${res.status}`);
    }
    return body;
  }

  async testConnection(): Promise<{ ok: boolean; message: string }> {
    try {
      const info = await this.getDeviceInfo();
      return {
        ok: true,
        message: `Terhubung ke ${info.device}${info.serialNumber ? ` (SN: ${info.serialNumber})` : ''} · ${info.userCounts ?? 0} pengguna, ${info.logCounts ?? 0} log.`,
      };
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : 'Tidak dapat terhubung ke bridge Solution X100-C.' };
    }
  }

  pullEvents(since?: string): Promise<RawPunch[]> {
    return this.http.pullEvents(since);
  }

  getDeviceInfo(): Promise<X100CDeviceInfo> {
    return this.request<X100CDeviceInfo>('/device/info', { method: 'GET' });
  }

  async listUsers(): Promise<DeviceUser[]> {
    const res = await this.request<{ users: DeviceUser[] }>('/users', { method: 'GET' });
    return Array.isArray(res.users) ? res.users : [];
  }

  async upsertUser(input: { uid?: number; pin: string; name: string; role?: number }): Promise<DeviceUser> {
    const res = await this.request<{ user: DeviceUser }>('/users', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    return res.user;
  }

  async deleteUser(uid: number): Promise<void> {
    await this.request(`/users/${uid}`, { method: 'DELETE' });
  }
}
