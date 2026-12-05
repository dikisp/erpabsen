/**
 * Event ID deterministik untuk deduplikasi log fingerprint.
 * Format: deviceId_fingerprintId_epochDetik_jenis — dokumen dibuat dengan createIfAbsent,
 * sehingga pengiriman ulang (re-sync, import dua kali, retry perangkat) tidak menggandakan data.
 */
export function buildEventId(deviceId: string, fingerprintId: string, timestampIso: string, type: string, deviceEventId?: string | null): string {
  const clean = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, '-');
  if (deviceEventId) return clean(`${deviceId}_E${deviceEventId}`);
  return clean(`${deviceId}_${fingerprintId}_${Math.floor(new Date(timestampIso).getTime() / 1000)}_${type}`);
}
