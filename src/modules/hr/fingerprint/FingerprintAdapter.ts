import type { DeviceAdapterKind, PunchType } from '../types';

/**
 * Kontrak adapter mesin fingerprint — vendor-agnostic.
 * Adapter hanya menghasilkan RawPunch (ID pengguna di mesin + waktu + jenis).
 * Template/biometrik TIDAK PERNAH melewati lapisan ini dan tidak disimpan di Firestore.
 */
export interface RawPunch {
  deviceUserId: string; // ID/PIN karyawan di mesin
  timestamp: string; // ISO UTC
  type?: PunchType; // bila mesin membedakan; jika tidak → 'PUNCH' (diinferensi AttendanceEngine)
  rawStatus?: string | null;
  deviceEventId?: string | null; // ID event unik dari mesin bila ada
}

export interface AdapterCapabilities {
  pull: boolean; // aplikasi menarik data dari mesin/API
  push: boolean; // mesin mengirim ke endpoint (ADMS) — butuh backend
  fileImport: boolean;
  browserCompatible: boolean;
  userSync?: boolean; // sinkronisasi daftar pengguna dua arah
  remoteEnroll?: boolean; // mulai registrasi sidik jari dari ERP
}

export interface FingerprintAdapter {
  readonly kind: DeviceAdapterKind;
  readonly label: string;
  readonly capabilities: AdapterCapabilities;
  testConnection(): Promise<{ ok: boolean; message: string }>;
  pullEvents(since?: string): Promise<RawPunch[]>;
}

export const ADAPTER_INFO: Record<DeviceAdapterKind, { label: string; description: string; phase: string }> = {
  MOCK: { label: 'Simulasi (Mock)', description: 'Menghasilkan punch simulasi untuk uji coba tanpa perangkat.', phase: 'Fase 3 — aktif' },
  CSV: { label: 'Import CSV / Excel', description: 'Unggah file ekspor dari software/mesin fingerprint apa pun.', phase: 'Fase 3 — aktif' },
  HTTP_API: { label: 'REST API / Middleware', description: 'Tarik log dari API vendor atau middleware (JSON). Atur URL & pemetaan field.', phase: 'Fase 4 — siap pakai' },
  X100C: { label: 'Solution X100-C (Bridge LAN)', description: 'Terhubung via bridge lokal TCP 4370: tarik log absensi & sinkronisasi pengguna dua arah.', phase: 'Fase 4 — aktif' },
  ADMS: { label: 'ADMS / Push Server', description: 'Mesin mengirim log ke endpoint Cloud Function (hrAdmsPush). Perlu deploy functions.', phase: 'Fase 4 — backend' },
  LAN_SDK: { label: 'LAN / SDK Vendor', description: 'Koneksi langsung TCP/SDK. Browser tidak bisa — jalankan agent lokal yang memanggil hrIngestPunches.', phase: 'Fase 4 — agent lokal' },
};
