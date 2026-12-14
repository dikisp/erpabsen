import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeftRight, Cable, FileUp, Fingerprint, Link2, Pencil, Play, Plus, RefreshCw, Trash2, UploadCloud, Users, Zap } from 'lucide-react';
import type { AuditLog, DeviceAdapterKind, DeviceUser, Employee, FingerprintDevice, PunchType } from '../types';
import { autoMap, CsvImportAdapter, readImportFile, rowsToPunches, type Cell, type ColumnMapping } from '../fingerprint/CsvImportAdapter';
import { ADAPTER_INFO, type FingerprintAdapter } from '../fingerprint/FingerprintAdapter';
import { admsAdapter, HttpApiFingerprintAdapter, lanSdkAdapter } from '../fingerprint/HttpApiFingerprintAdapter';
import { X100CAdapter, X100C_ENROLL_INSTRUCTIONS, type X100CDeviceInfo } from '../fingerprint/X100CAdapter';
import { fetchDeviceInfo, linkDevicePinToEmployee, pullUsersAndImportMissing, removeUserFromDevice, syncEmployeesToDevice, type PullAndImportResult, type TwoWaySyncReport } from '../fingerprint/DeviceConnectionService';
import { MockFingerprintAdapter } from '../fingerprint/MockFingerprintAdapter';
import { ingestPunches, syncFromAdapter, type IngestStats } from '../fingerprint/FingerprintSyncService';
import { COL, SERVER_TS, db, type Doc } from '../services/db';
import { audit, uid } from '../services/common';
import { fmtDateTime } from '../utils/format';
import { useCollection } from '../hooks/useCollection';
import { useHr } from '../hooks/HrProvider';
import { EmployeeSelect } from '../components/shared';
import { Alert, Badge, Button, Card, Checkbox, EmptyState, Field, Input, Modal, PageHeader, Pagination, Select, Spinner, Table, Tabs, Td, Th, useAction, usePagination } from '@/components/ui';
import { assertCan } from '../auth/permissions';

type Tab = 'devices' | 'users' | 'history' | 'simulate' | 'import' | 'guide';

export default function DevicesPage() {
  const [tab, setTab] = useState<Tab>('devices');
  return (
    <>
      <PageHeader title="Mesin Fingerprint" subtitle="Integrasi bertahap & tidak terkunci merek: Solution X100-C, import CSV/Excel, dan sinkronisasi dua arah. Data biometrik tidak disimpan." />
      <Tabs<Tab>
        value={tab}
        onChange={setTab}
        tabs={[
          { key: 'devices', label: 'Perangkat Fingerprint' },
          { key: 'users', label: 'Sinkronisasi Karyawan' },
          { key: 'history', label: 'Riwayat Sinkronisasi' },
          { key: 'simulate', label: 'Simulasi' },
          { key: 'import', label: 'Import CSV / Excel' },
          { key: 'guide', label: 'Panduan Integrasi' },
        ]}
      />
      {tab === 'devices' && <DeviceList />}
      {tab === 'users' && <UserSyncTab />}
      {tab === 'history' && <SyncHistoryTab />}
      {tab === 'simulate' && <Simulate />}
      {tab === 'import' && <ImportTab />}
      {tab === 'guide' && <Guide />}
    </>
  );
}

function StatsCard({ s, title = 'Hasil proses' }: { s: IngestStats; title?: string }) {
  return (
    <Card className="border-emerald-200 bg-emerald-50/40">
      <p className="mb-3 text-sm font-semibold text-slate-800">{title}</p>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        {[['Diterima', s.received], ['Baru disimpan', s.inserted], ['Duplikat diabaikan', s.duplicates], ['Tak valid', s.invalid], ['ID tak terpetakan', s.unmapped]].map(([k, v]) => (
          <div key={k as string}><dt className="text-xs text-slate-500">{k}</dt><dd className="text-xl font-semibold text-slate-900">{v}</dd></div>
        ))}
      </dl>
      {s.received === 0 && <p className="mt-3 text-xs text-slate-600">Status: Terhubung, data absensi masih kosong (0 log baru).</p>}
      {s.unmappedIds.length > 0 && <p className="mt-3 text-xs text-amber-700">ID fingerprint tak terpetakan: {s.unmappedIds.join(', ')} — isi ID ini pada Master Karyawan lalu proses ulang.</p>}
      {s.duplicates > 0 && <p className="mt-2 text-xs text-slate-500">Deduplikasi aktif: event yang sama (perangkat + ID + waktu + jenis) tidak pernah disimpan dua kali.</p>}
    </Card>
  );
}

// ---------------- Perangkat ----------------
function DeviceList() {
  const { user, can } = useHr();
  const { data, loading } = useCollection<FingerprintDevice>(COL.devices);
  const [edit, setEdit] = useState<FingerprintDevice | null>(null);
  const [sync, setSync] = useState<FingerprintDevice | null>(null);
  const [result, setResult] = useState<IngestStats | null>(null);
  const [autoSync, setAutoSync] = useState(() => {
    try { return localStorage.getItem('hr_device_autosync') === '1'; } catch { return false; }
  });
  useEffect(() => {
    try { localStorage.setItem('hr_device_autosync', autoSync ? '1' : '0'); } catch { /* ignore */ }
  }, [autoSync]);
  const [autoErr, setAutoErr] = useState<string | null>(null);
  const syncingRef = useRef(false);
  const dataRef = useRef(data);
  dataRef.current = data;
  const { busy, run } = useAction();
  const { employees, schedule } = useHr();
  const isBridgeAdapter = (a: DeviceAdapterKind) => a === 'HTTP_API' || a === 'X100C';
  const hasHttpDevice = data.some((d) => isBridgeAdapter(d.adapter) && d.active);

  useEffect(() => {
    if (!autoSync) {
      setAutoErr(null);
      return;
    }
    const tick = async () => {
      if (syncingRef.current) return;
      const targets = dataRef.current.filter((d) => isBridgeAdapter(d.adapter) && d.active);
      if (!targets.length) return;
      syncingRef.current = true;
      try {
        for (const d of targets) {
          const storedTok = readStoredBridgeToken() || undefined;
          const adapter = d.adapter === 'X100C' ? new X100CAdapter({ baseUrl: d.endpoint ?? '', token: storedTok }) : new HttpApiFingerprintAdapter({ baseUrl: d.endpoint ?? '', token: storedTok });
          const s = await syncFromAdapter(user, d, adapter);
          setResult(s);
        }
        setAutoErr(null);
      } catch (e) {
        setAutoErr(e instanceof Error ? e.message : String(e));
      } finally {
        syncingRef.current = false;
      }
    };
    void tick();
    const id = setInterval(() => void tick(), 30_000);
    return () => clearInterval(id);
  }, [autoSync, user]);

  const makeAdapter = (d: FingerprintDevice, token?: string): FingerprintAdapter => {
    if (d.adapter === 'MOCK') return new MockFingerprintAdapter(employees, schedule);
    if (d.adapter === 'X100C') return new X100CAdapter({ baseUrl: d.endpoint ?? '', token });
    if (d.adapter === 'HTTP_API') return new HttpApiFingerprintAdapter({ baseUrl: d.endpoint ?? '', token });
    if (d.adapter === 'ADMS') return admsAdapter();
    if (d.adapter === 'LAN_SDK') return lanSdkAdapter();
    return new CsvImportAdapter();
  };

  const doSync = async (d: FingerprintDevice, token?: string) => {
    const s = await run(() => syncFromAdapter(user, d, makeAdapter(d, token)));
    if (s) setResult(s);
  };
  const test = async (d: FingerprintDevice) => {
    const r = await makeAdapter(d, readStoredBridgeToken() || undefined).testConnection();
    alert(`${d.name}\n\n${r.message}`);
  };

  return (
    <div className="space-y-4">
      {can('device.manage') && (
        <div className="flex flex-wrap items-center justify-end gap-2">
          {hasHttpDevice && (
            <Button
              variant={autoSync ? 'primary' : 'secondary'}
              icon={<RefreshCw className={autoSync ? 'h-4 w-4 animate-spin' : 'h-4 w-4'} />}
              onClick={() => setAutoSync((v) => !v)}
            >
              {autoSync ? 'Auto-Sinkron Aktif (30 dtk)' : 'Aktifkan Auto-Sinkron'}
            </Button>
          )}
          <Button icon={<Plus className="h-4 w-4" />} onClick={() => setEdit({ id: uid('DEV-'), name: '', brand: '', location: '', adapter: 'MOCK', endpoint: '', serialNumber: '', active: true })}>Tambah Perangkat</Button>
        </div>
      )}
      {autoErr && <Alert tone="warning" title="Auto-sinkron gagal terhubung ke bridge">{autoErr}</Alert>}
      {result && <StatsCard s={result} title="Hasil sinkronisasi terakhir" />}
      <Card pad={false}>
        {loading ? <Spinner /> : data.length === 0 ? <EmptyState icon={<Fingerprint className="h-6 w-6" />} title="Belum ada perangkat" hint="Tambahkan perangkat atau gunakan Import CSV." /> : (
          <Table>
            <thead><tr><Th>Perangkat</Th><Th>Adapter</Th><Th>Lokasi</Th><Th>Sinkron Terakhir</Th><Th>Status</Th><Th /></tr></thead>
            <tbody>
              {data.map((d) => (
                <tr key={d.id} className="hover:bg-slate-50">
                  <Td><p className="font-medium text-slate-900">{d.name || d.id}</p><p className="text-xs text-slate-500">{d.brand || 'Merek tidak dibatasi'} · {d.id}</p></Td>
                  <Td><Badge tone="blue">{ADAPTER_INFO[d.adapter]?.label ?? d.adapter ?? 'Belum diatur'}</Badge></Td>
                  <Td>{d.location || '—'}</Td>
                  <Td className="text-xs">{d.lastSyncAt ? <>{fmtDateTime(d.lastSyncAt)}<br /><span className="text-slate-500">{d.lastSyncSummary}</span></> : '—'}</Td>
                  <Td>{d.active ? <Badge tone="green">Aktif</Badge> : <Badge>Nonaktif</Badge>}</Td>
                  <Td right>
                    <div className="flex justify-end gap-1.5">
                      <Button size="sm" variant="ghost" icon={<Cable className="h-3.5 w-3.5" />} onClick={() => test(d)}>Tes</Button>
                      {d.adapter !== 'CSV' && <Button size="sm" variant="secondary" icon={<RefreshCw className="h-3.5 w-3.5" />} loading={busy} disabled={!d.active} onClick={() => (isBridgeAdapter(d.adapter) ? setSync(d) : doSync(d))}>Tarik Log</Button>}
                      <Button size="sm" variant="ghost" icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => setEdit(d)} aria-label="Edit" />
                    </div>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      {edit && <DeviceForm device={edit} onClose={() => setEdit(null)} />}
      {sync && <TokenModal device={sync} onClose={() => setSync(null)} onGo={(t) => { const d = sync; setSync(null); void doSync(d, t); }} />}
    </div>
  );
}

const BRIDGE_TOKEN_KEY = 'homypack_x100c_bridge_token';
const readStoredBridgeToken = (): string => {
  try {
    return localStorage.getItem(BRIDGE_TOKEN_KEY) ?? '';
  } catch {
    return '';
  }
};
const saveStoredBridgeToken = (val: string) => {
  try {
    if (val) localStorage.setItem(BRIDGE_TOKEN_KEY, val);
    else localStorage.removeItem(BRIDGE_TOKEN_KEY);
  } catch {
    // Abaikan jika storage diblokir
  }
};

function TokenModal({ device, onClose, onGo }: { device: FingerprintDevice; onClose: () => void; onGo: (token?: string) => void }) {
  const [t, setT] = useState(readStoredBridgeToken);
  return (
    <Modal open onClose={onClose} size="sm" title="Sinkronisasi API" subtitle={device.endpoint ?? ''} footer={<><Button variant="secondary" onClick={onClose}>Batal</Button><Button onClick={() => { saveStoredBridgeToken(t); onGo(t || undefined); }}>Mulai Sinkronisasi</Button></>}>
      <Field label="Token API (opsional)" hint="Disimpan di browser ini saja — tidak disimpan di Firestore."><Input type="password" value={t} onChange={(e) => setT(e.target.value)} /></Field>
    </Modal>
  );
}

function DeviceForm({ device, onClose }: { device: FingerprintDevice; onClose: () => void }) {
  const { user } = useHr();
  const [d, setD] = useState<FingerprintDevice>({
    ...device,
    name: device.name ?? '',
    brand: device.brand ?? '',
    location: device.location ?? '',
    adapter: device.adapter ?? 'X100C',
    active: device.active ?? true,
  });
  const { busy, run } = useAction();
  return (
    <Modal open onClose={onClose} title="Perangkat Fingerprint"
      footer={<><Button variant="secondary" onClick={onClose}>Batal</Button><Button loading={busy} onClick={async () => {
        const ok = await run(async () => {
          assertCan(user, 'device.manage');
          if (d.name.trim().length < 3) throw new Error('Nama perangkat minimal 3 karakter.');
          if ((d.adapter === 'HTTP_API' || d.adapter === 'X100C') && !/^https?:\/\//.test(d.endpoint ?? '')) throw new Error('URL endpoint harus diawali http:// atau https://');
          await db.set(COL.devices, d.id, { ...(d as unknown as Doc), name: d.name.trim(), updatedAt: SERVER_TS, ...(device.createdAt ? {} : { createdAt: SERVER_TS }) }, true);
          await audit(user, 'DEVICE_SAVE', 'fingerprint_devices', d.id, `Perangkat "${d.name}" (${d.adapter}) disimpan`);
          return true;
        }, 'Perangkat disimpan');
        if (ok) onClose();
      }}>Simpan</Button></>}>
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Nama perangkat" required><Input value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} /></Field>
          <Field label="Merek / model" hint="Opsional — sistem tidak terkunci merek"><Input value={d.brand} onChange={(e) => setD({ ...d, brand: e.target.value })} /></Field>
          <Field label="Lokasi"><Input value={d.location} onChange={(e) => setD({ ...d, location: e.target.value })} /></Field>
          <Field label="Nomor seri"><Input value={d.serialNumber ?? ''} onChange={(e) => setD({ ...d, serialNumber: e.target.value })} /></Field>
        </div>
        <Field label="Metode integrasi" required hint={ADAPTER_INFO[d.adapter]?.description ?? ''}>
          <Select value={d.adapter} onChange={(e) => setD({ ...d, adapter: e.target.value as DeviceAdapterKind })}>
            {(Object.keys(ADAPTER_INFO) as DeviceAdapterKind[]).map((k) => <option key={k} value={k}>{ADAPTER_INFO[k].label} — {ADAPTER_INFO[k].phase}</option>)}
          </Select>
        </Field>
        {(d.adapter === 'HTTP_API' || d.adapter === 'X100C') && <Field label="URL bridge / API lokal" required hint="Contoh: http://localhost:8787 (endpoint /attendance/logs & /users)"><Input value={d.endpoint ?? ''} onChange={(e) => setD({ ...d, endpoint: e.target.value })} placeholder="http://localhost:8787" /></Field>}
        <Checkbox checked={d.active} onChange={(v) => setD({ ...d, active: v })} label="Perangkat aktif" />
        <Alert tone="info">Kunci API/rahasia perangkat jangan disimpan di dokumen ini. Gunakan secret di Cloud Functions (lihat Panduan Integrasi).</Alert>
      </div>
    </Modal>
  );
}

// ---------------- Sinkronisasi Karyawan & Pengguna Mesin ----------------
function UserSyncTab() {
  const { user, can, employees, departments } = useHr();
  const { data: devices, loading } = useCollection<FingerprintDevice>(COL.devices);
  const bridgeDevices = devices.filter((d) => (d.adapter === 'X100C' || d.adapter === 'HTTP_API') && d.active);
  const [devId, setDevId] = useState('');
  const selected = bridgeDevices.find((d) => d.id === devId) ?? bridgeDevices[0];
  const [info, setInfo] = useState<X100CDeviceInfo | null>(null);
  const [connErr, setConnErr] = useState<string | null>(null);
  const [machineUsers, setMachineUsers] = useState<DeviceUser[] | null>(null);
  const [pullReport, setPullReport] = useState<PullAndImportResult | null>(null);
  const [pushReport, setPushReport] = useState<TwoWaySyncReport | null>(null);
  const [autoCreateEmp, setAutoCreateEmp] = useState(true);
  const [removeInactive, setRemoveInactive] = useState(true);
  const [token, setTokenState] = useState(readStoredBridgeToken);
  const setToken = (val: string) => {
    setTokenState(val);
    saveStoredBridgeToken(val);
  };
  const [linking, setLinking] = useState<DeviceUser | null>(null);
  const [linkEmpId, setLinkEmpId] = useState('');
  const { busy, run } = useAction();
  const machinePg = usePagination(machineUsers ?? [], 10);

  // Deteksi duplikasi ID fingerprint pada karyawan aktif di ERP
  const dupPins = useMemo(() => {
    const counts = new Map<string, Employee[]>();
    for (const e of employees.filter((x) => x.active && x.fingerprintId)) {
      const p = String(e.fingerprintId).trim();
      counts.set(p, [...(counts.get(p) ?? []), e]);
    }
    return [...counts.entries()].filter(([, list]) => list.length > 1);
  }, [employees]);

  const empByPin = useMemo(() => {
    const m = new Map<string, Employee[]>();
    for (const e of employees) {
      const p = (e.fingerprintId ?? '').trim();
      if (p) m.set(p, [...(m.get(p) ?? []), e]);
    }
    return m;
  }, [employees]);

  if (loading) return <Spinner />;
  if (!selected) {
    return (
      <EmptyState
        icon={<ArrowLeftRight className="h-6 w-6" />}
        title="Belum ada perangkat Solution X100-C / Bridge aktif"
        hint="Tambahkan perangkat dengan adapter Solution X100-C (http://localhost:8787) di tab Perangkat Fingerprint terlebih dahulu."
      />
    );
  }

  return (
    <div className="space-y-4">
      {dupPins.length > 0 && (
        <Alert tone="warning" title="Duplikasi ID Fingerprint terdeteksi di ERP">
          {dupPins.map(([pin, list]) => (
            <div key={pin}>PIN <b>{pin}</b> dipakai oleh: {list.map((e) => `${e.fullName} (${e.code})`).join(', ')}</div>
          ))}
        </Alert>
      )}

      <Card className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-wrap items-end gap-3">
            <Field label="Perangkat aktif" className="min-w-[260px]">
              <Select value={selected.id} onChange={(e) => { setDevId(e.target.value); setInfo(null); setMachineUsers(null); setConnErr(null); }}>
                {bridgeDevices.map((d) => <option key={d.id} value={d.id}>{d.name} ({d.endpoint})</option>)}
              </Select>
            </Field>
            <Field label="Token Bridge (opsional)" className="min-w-[200px]">
              <Input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="Isi jika BRIDGE_TOKEN aktif" />
            </Field>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" icon={<Cable className="h-4 w-4" />} loading={busy} onClick={async () => {
              setConnErr(null);
              try {
                const res = await fetchDeviceInfo(user, selected, token || undefined);
                setInfo(res);
              } catch (e) {
                setInfo(null);
                setConnErr(e instanceof Error ? e.message : String(e));
              }
            }}>Cek Status Koneksi</Button>
            <Button variant="secondary" icon={<Users className="h-4 w-4" />} loading={busy} onClick={async () => {
              setConnErr(null);
              const res = await run(
                () => pullUsersAndImportMissing(user, selected, employees, departments, { autoCreate: autoCreateEmp && can('employee.write'), token: token || undefined }),
                'Daftar pengguna mesin ditarik',
              );
              if (res) {
                setMachineUsers(res.users);
                setPullReport(res);
              }
            }}>Tarik Pengguna Mesin</Button>
            {can('device.manage') && (
              <Button icon={<UploadCloud className="h-4 w-4" />} loading={busy} onClick={async () => {
                setConnErr(null);
                const r = await run(() => syncEmployeesToDevice(user, selected, employees, { removeInactive, token: token || undefined }), 'Sinkronisasi ERP → Mesin selesai');
                if (r) setPushReport(r);
              }}>Dorong Karyawan ke Mesin</Button>
            )}
          </div>
        </div>

        <div className="space-y-2">
          {can('employee.write') && <Checkbox checked={autoCreateEmp} onChange={setAutoCreateEmp} label="Otomatis daftarkan pengguna baru di mesin menjadi karyawan ERP saat Tarik Pengguna Mesin (upah awal Rp 0 — lengkapi di menu Karyawan)" />}
          <Checkbox checked={removeInactive} onChange={setRemoveInactive} label="Hapus akses di mesin untuk karyawan ERP yang sudah dinonaktifkan (histori absensi tetap utuh)" />
        </div>

        {connErr && <Alert tone="error" title="Perangkat tidak merespons">{connErr}</Alert>}

        {info && (
          <div className="grid gap-3 rounded-lg border border-emerald-200 bg-emerald-50/40 p-3 sm:grid-cols-4">
            <div><p className="text-xs text-slate-500">Perangkat / SN</p><p className="text-sm font-semibold">{info.device} {info.serialNumber ? `(${info.serialNumber})` : ''}</p></div>
            <div><p className="text-xs text-slate-500">Pengguna / Log di Mesin</p><p className="text-sm font-semibold">{info.userCounts ?? '—'} user · {info.logCounts ?? '—'} log</p></div>
            <div><p className="text-xs text-slate-500">Firmware</p><p className="text-sm font-semibold">{info.firmware ?? '—'}</p></div>
            <div><p className="text-xs text-slate-500">Registrasi Jarak Jauh</p><p className="text-sm font-semibold text-amber-700">{info.supports.remoteEnroll ? 'Didukung' : 'Manual di Mesin'}</p></div>
          </div>
        )}

        {pullReport && (
          <Alert tone={pullReport.errors.length ? 'warning' : 'success'} title="Hasil Tarik Pengguna Mesin">
            <p>{pullReport.users.length} pengguna di mesin · {pullReport.created} karyawan baru dibuat otomatis · {pullReport.skipped} sudah ada / dilewati.</p>
            {pullReport.created > 0 && <p className="mt-1 text-xs">Lengkapi departemen, jabatan, no. HP, dan upah harian karyawan baru di menu <b>Karyawan</b>.</p>}
            {pullReport.errors.length > 0 && <p className="mt-1 text-xs">{pullReport.errors.join(' | ')}</p>}
          </Alert>
        )}
        {pushReport && (
          <Alert tone={pushReport.errors.length ? 'warning' : 'success'} title="Hasil Sinkronisasi ERP → Mesin">
            <p>
              {pushReport.pushed} karyawan didorong ke mesin
              {pushReport.assigned > 0 ? ` (${pushReport.assigned} diberi ID Fingerprint otomatis)` : ''}
              {' · '}{pushReport.removed} akses nonaktif dihapus
              {pushReport.skipped > 0 ? ` · ${pushReport.skipped} gagal diberi PIN` : ''}.
            </p>
            {pushReport.errors.length > 0 && <p className="mt-1 text-xs">{pushReport.errors.join(' | ')}</p>}
          </Alert>
        )}
      </Card>

      <Card>
        <h3 className="mb-2 text-sm font-semibold text-slate-900">Registrasi Sidik Jari (Solution X100-C)</h3>
        <ul className="space-y-1 text-xs text-slate-600">
          {X100C_ENROLL_INSTRUCTIONS.map((line, i) => <li key={i}>{line}</li>)}
        </ul>
      </Card>

      {machineUsers && (
        <Card pad={false}>
          <div className="border-b border-slate-200 px-4 py-3 text-sm font-semibold text-slate-800">Daftar Pengguna di Mesin ({machineUsers.length})</div>
          {machineUsers.length === 0 ? (
            <EmptyState icon={<Users className="h-6 w-6" />} title="Belum ada pengguna di mesin" hint="Tambahkan pengguna langsung di mesin atau klik Dorong Karyawan ke Mesin." />
          ) : (
            <>
              <Table>
              <thead><tr><Th>UID</Th><Th>PIN Mesin</Th><Th>Nama di Mesin</Th><Th>Profil Karyawan ERP</Th><Th /></tr></thead>
              <tbody>
                {machinePg.sliced.map((u) => {
                  const matched = empByPin.get(u.pin) ?? [];
                  return (
                    <tr key={`${u.uid}-${u.pin}`} className="hover:bg-slate-50">
                      <Td className="font-mono text-xs">{u.uid}</Td>
                      <Td className="font-mono font-semibold">{u.pin}</Td>
                      <Td>{u.name || '—'}</Td>
                      <Td>
                        {matched.length === 0 ? (
                          <Badge tone="amber">Belum terhubung ke ERP</Badge>
                        ) : matched.length > 1 ? (
                          <Badge tone="red">Duplikat ({matched.map((m) => m.code).join(', ')})</Badge>
                        ) : (
                          <span className="text-sm text-slate-800">{matched[0].fullName} <span className="text-xs text-slate-500">({matched[0].code}{matched[0].active ? '' : ', Nonaktif'})</span></span>
                        )}
                      </Td>
                      <Td right>
                        <div className="flex justify-end gap-1.5">
                          {can('employee.write') && (
                            <Button size="sm" variant="secondary" icon={<Link2 className="h-3.5 w-3.5" />} onClick={() => { setLinking(u); setLinkEmpId(matched[0]?.id ?? ''); }}>
                              {matched.length ? 'Ubah Tautan' : 'Hubungkan'}
                            </Button>
                          )}
                          {can('device.manage') && (
                            <Button size="sm" variant="ghost" icon={<Trash2 className="h-3.5 w-3.5 text-red-600" />} onClick={async () => {
                              if (!confirm(`Hapus akses PIN ${u.pin} (${u.name}) dari mesin ${selected.name}? Histori absensi ERP tidak terhapus.`)) return;
                              const ok = await run(async () => {
                                await removeUserFromDevice(user, selected, u, token || undefined);
                                setMachineUsers((prev) => prev ? prev.filter((x) => x.uid !== u.uid) : null);
                                return true;
                              }, 'Akses pengguna dihapus dari mesin');
                              void ok;
                            }} aria-label="Hapus dari mesin" />
                          )}
                        </div>
                      </Td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
            <Pagination page={machinePg.page} total={machinePg.total} pageSize={machinePg.pageSize} onChange={machinePg.setPage} />
            </>
          )}
        </Card>
      )}

      {linking && (
        <Modal
          open
          onClose={() => setLinking(null)}
          size="sm"
          title={`Hubungkan PIN Mesin ${linking.pin}`}
          subtitle={`Nama di mesin: ${linking.name || '—'}`}
          footer={<><Button variant="secondary" onClick={() => setLinking(null)}>Batal</Button><Button loading={busy} disabled={!linkEmpId} onClick={async () => {
            const emp = employees.find((e) => e.id === linkEmpId);
            if (!emp) return;
            const ok = await run(async () => { await linkDevicePinToEmployee(user, emp, linking.pin); return true; }, 'PIN dihubungkan ke karyawan');
            if (ok) setLinking(null);
          }}>Simpan Tautan</Button></>}
        >
          <Field label="Pilih Karyawan ERP" required>
            <EmployeeSelect employees={employees} value={linkEmpId} onChange={setLinkEmpId} />
          </Field>
        </Modal>
      )}
    </div>
  );
}

// ---------------- Riwayat Sinkronisasi ----------------
function SyncHistoryTab() {
  const { data, loading } = useCollection<AuditLog>(COL.audit, [], { orderBy: { field: 'at', dir: 'desc' }, limit: 100 });
  const logs = useMemo(
    () => data.filter((a) => a.entity === 'fingerprint_devices' || a.action.startsWith('DEVICE_') || a.action === 'ATTENDANCE_INGEST'),
    [data],
  );
  const pg = usePagination(logs, 10);
  if (loading) return <Spinner />;
  if (logs.length === 0) return <EmptyState icon={<RefreshCw className="h-6 w-6" />} title="Belum ada riwayat sinkronisasi" hint="Aktivitas tes koneksi, tarik log, dan sinkronisasi pengguna tercatat di sini." />;
  return (
    <Card pad={false}>
      <Table>
        <thead><tr><Th>Waktu (WIB)</Th><Th>Aktor</Th><Th>Aktivitas</Th><Th>Ringkasan</Th></tr></thead>
        <tbody>
          {pg.sliced.map((l) => (
            <tr key={l.id} className="hover:bg-slate-50">
              <Td className="whitespace-nowrap text-xs">{fmtDateTime(l.at)}</Td>
              <Td className="text-sm">{l.actorName}</Td>
              <Td><Badge tone={l.action.includes('REMOVE') ? 'red' : l.action.includes('PUSH') ? 'blue' : 'green'}>{l.action}</Badge></Td>
              <Td className="text-sm text-slate-700">{l.summary}</Td>
            </tr>
          ))}
        </tbody>
      </Table>
      <Pagination page={pg.page} total={pg.total} pageSize={pg.pageSize} onChange={pg.setPage} />
    </Card>
  );
}

// ---------------- Simulasi ----------------
function Simulate() {
  const { user, employees, schedule, today } = useHr();
  const [empId, setEmpId] = useState('');
  const [type, setType] = useState<PunchType>('CLOCK_IN');
  const [time, setTime] = useState(() => new Date(Date.now() + 7 * 3600_000).toISOString().slice(11, 16));
  const [res, setRes] = useState<IngestStats | null>(null);
  const { busy, run } = useAction();
  const mock = useMemo(() => new MockFingerprintAdapter(employees, schedule), [employees, schedule]);
  const emp = employees.find((e) => e.id === empId);

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card className="space-y-4">
        <div><h3 className="font-semibold text-slate-900">Simulasi satu punch</h3><p className="text-sm text-slate-500">Meniru karyawan menempelkan jari di mesin. Alur sama seperti perangkat nyata (event ID, dedup, rekap).</p></div>
        <Field label="Karyawan" required><EmployeeSelect employees={employees} value={empId} onChange={setEmpId} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Jenis">
            <Select value={type} onChange={(e) => setType(e.target.value as PunchType)}>
              <option value="CLOCK_IN">Clock In</option><option value="CLOCK_OUT">Clock Out</option><option value="OT_START">Overtime Start</option><option value="OT_END">Overtime End</option><option value="PUNCH">Punch generik (tanpa jenis)</option>
            </Select>
          </Field>
          <Field label={`Jam hari ini (WIB)`}><Input type="time" value={time} onChange={(e) => setTime(e.target.value)} /></Field>
        </div>
        <Button icon={<Fingerprint className="h-4 w-4" />} disabled={!emp} loading={busy} onClick={async () => {
          if (!emp) return;
          const iso = new Date(`${today}T${time}:00+07:00`).toISOString();
          const s = await run(() => ingestPunches(user, [mock.punch(emp, type, iso)], { deviceId: 'DEV-MOCK-01', source: 'MOCK' }), 'Punch disimulasikan');
          if (s) setRes(s);
        }}>Kirim Punch</Button>
        <p className="text-xs text-slate-400">Klik dua kali dengan data sama → muncul “1 duplikat diabaikan”.</p>
      </Card>
      <Card className="space-y-4">
        <div><h3 className="font-semibold text-slate-900">Simulasi seluruh karyawan hari ini</h3><p className="text-sm text-slate-500">Mock adapter menghasilkan punch masuk/pulang semua karyawan aktif sampai jam sekarang (deterministik per hari).</p></div>
        <Button variant="accent" icon={<Zap className="h-4 w-4" />} loading={busy} onClick={async () => {
          const s = await run(async () => ingestPunches(user, await mock.pullEvents(), { deviceId: 'DEV-MOCK-01', source: 'MOCK' }), 'Simulasi selesai');
          if (s) setRes(s);
        }}>Tarik Data Simulasi</Button>
        <p className="text-xs text-slate-400">Jalankan lagi untuk melihat deduplikasi (seluruh event dilaporkan sebagai duplikat).</p>
      </Card>
      {res && <div className="lg:col-span-2"><StatsCard s={res} /></div>}
    </div>
  );
}

// ---------------- Import ----------------
function ImportTab() {
  const { user } = useHr();
  const { data: devices } = useCollection<FingerprintDevice>(COL.devices);
  const [file, setFile] = useState<string>('');
  const [rows, setRows] = useState<Cell[][]>([]);
  const [map, setMap] = useState<ColumnMapping>({ userId: -1, timestamp: -1, time: -1, type: -1 });
  const [deviceId, setDeviceId] = useState('DEV-FILE-01');
  const [res, setRes] = useState<IngestStats | null>(null);
  const { busy, run } = useAction();
  const headers = (rows[0] ?? []).map((c, i) => String(c ?? `Kolom ${i + 1}`));
  const parsed = useMemo(() => (rows.length > 1 && map.userId >= 0 && map.timestamp >= 0 ? rowsToPunches(rows, map) : null), [rows, map]);
  const colSel = (key: keyof ColumnMapping, label: string, optional = false) => (
    <Field label={label} required={!optional}>
      <Select value={map[key]} onChange={(e) => setMap({ ...map, [key]: Number(e.target.value) })}>
        <option value={-1}>{optional ? '— tidak ada —' : 'Pilih kolom…'}</option>
        {headers.map((h, i) => <option key={i} value={i}>{h}</option>)}
      </Select>
    </Field>
  );

  return (
    <div className="space-y-4">
      <Card className="space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-dashed border-slate-300 bg-slate-50 px-4 py-3 text-sm font-medium text-slate-700 hover:border-kraft-400 hover:bg-kraft-50">
            <FileUp className="h-4 w-4" /> Pilih file CSV / XLSX
            <input type="file" accept=".csv,.txt,.xlsx" className="hidden" onChange={async (e) => {
              const f = e.target.files?.[0];
              if (!f) return;
              setRes(null);
              try {
                const r = await readImportFile(f);
                setRows(r);
                setFile(f.name);
                setMap(autoMap((r[0] ?? []).map((c) => String(c ?? ''))));
              } catch (x) { alert((x as Error).message); }
              e.target.value = '';
            }} />
          </label>
          {file && <span className="text-sm text-slate-600">{file} · {Math.max(0, rows.length - 1)} baris data</span>}
        </div>
        <p className="text-xs text-slate-500">Baris pertama = judul kolom. Waktu dibaca sebagai WIB. Format tanggal: <code>2026-01-05 08:57:12</code> atau <code>05/01/2026 08:57</code>. Kolom status opsional (IN/OUT/OT-IN/OT-OUT atau kode 0/1/4/5); tanpa status, jenis ditentukan otomatis dari urutan punch harian.</p>
        {rows.length > 1 && (
          <>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {colSel('userId', 'Kolom ID/PIN karyawan')}
              {colSel('timestamp', 'Kolom tanggal(+jam)')}
              {colSel('time', 'Kolom jam (bila terpisah)', true)}
              {colSel('type', 'Kolom status/jenis', true)}
            </div>
            <Field label="Perangkat sumber"><Select value={deviceId} onChange={(e) => setDeviceId(e.target.value)} className="sm:w-80">{devices.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}<option value="IMPORT-FILE">Import file (tanpa perangkat)</option></Select></Field>
          </>
        )}
      </Card>
      {parsed && (
        <Card pad={false}>
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 p-4">
            <div className="text-sm"><b>{parsed.punches.length}</b> baris valid{parsed.invalidRows.length > 0 && <span className="text-amber-700"> · {parsed.invalidRows.length} baris dilewati</span>}</div>
            <Button icon={<Play className="h-4 w-4" />} disabled={parsed.punches.length === 0} loading={busy} onClick={async () => {
              const s = await run(() => ingestPunches(user, parsed.punches, { deviceId, source: 'CSV' }), 'Import selesai');
              if (s) setRes(s);
            }}>Impor {parsed.punches.length} Log</Button>
          </div>
          <Table>
            <thead><tr><Th>ID FP</Th><Th>Waktu (WIB)</Th><Th>Jenis terdeteksi</Th><Th>Status asli</Th></tr></thead>
            <tbody>
              {parsed.punches.slice(0, 8).map((p, i) => <tr key={i}><Td>{p.deviceUserId}</Td><Td>{fmtDateTime(p.timestamp)}</Td><Td><Badge>{p.type}</Badge></Td><Td>{p.rawStatus ?? '—'}</Td></tr>)}
            </tbody>
          </Table>
          {parsed.invalidRows.length > 0 && <p className="border-t border-slate-100 p-3 text-xs text-amber-700">Baris dilewati: {parsed.invalidRows.slice(0, 6).map((r) => `#${r.row} (${r.reason})`).join(', ')}{parsed.invalidRows.length > 6 ? '…' : ''}</p>}
        </Card>
      )}
      {res && <StatsCard s={res} title="Hasil import" />}
    </div>
  );
}

// ---------------- Panduan ----------------
function Guide() {
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {(Object.keys(ADAPTER_INFO) as DeviceAdapterKind[]).map((k) => (
        <Card key={k}>
          <div className="mb-1 flex items-center justify-between"><h3 className="font-semibold text-slate-900">{ADAPTER_INFO[k].label}</h3><Badge tone={k === 'MOCK' || k === 'CSV' ? 'green' : 'amber'}>{ADAPTER_INFO[k].phase}</Badge></div>
          <p className="text-sm text-slate-600">{ADAPTER_INFO[k].description}</p>
        </Card>
      ))}
      <Card className="lg:col-span-2">
        <h3 className="mb-2 font-semibold text-slate-900">Kontrak data (semua adapter)</h3>
        <pre className="scroll-thin overflow-x-auto rounded-lg bg-slate-900 p-4 text-xs leading-relaxed text-slate-100">{`POST  /hrIngestPunches   (Cloud Function, header: x-device-key)
{
  "deviceId": "DEV-GUDANG-01",
  "punches": [
    { "deviceUserId": "104", "timestamp": "2026-01-05T08:52:10+07:00",
      "type": "CLOCK_IN",          // atau OT_START | OT_END | CLOCK_OUT | PUNCH
      "deviceEventId": "889123" }  // opsional, memperkuat deduplikasi
  ]
}
→ { "received": 1, "inserted": 1, "duplicates": 0, "unmapped": 0 }

// Hanya field ini yang disimpan. TIDAK ada template/biometrik.
// Event ID = deviceId_fingerprintId_epochDetik_jenis → pengiriman ulang aman.`}</pre>
        <p className="mt-3 text-sm text-slate-600">Detail deploy endpoint ADMS/agent LAN ada di <code>docs/HR_MODULE.md</code> dan <code>functions/src/index.ts</code>.</p>
      </Card>
    </div>
  );
}
