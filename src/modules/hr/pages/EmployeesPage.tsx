import { useEffect, useMemo, useState } from 'react';
import { Banknote, Copy, ExternalLink, Link2, Pencil, Plus, Power, RefreshCw, ShieldOff, UserX } from 'lucide-react';
import type { Employee } from '../types';
import { BANKS } from '../constants';
import { validateEmployee } from '../engine/validators';
import { fmtDateId, fmtDateTime, idr } from '../utils/format';
import { changeWage, createEmployee, nextAvailableFingerprintPin, setEmployeeActive, updateEmployee } from '../services/employeeService';
import { buildPortalUrl, ensureAllEmployeePortals, getOrCreatePortal, regeneratePortal, revokePortal, type EmployeePortal } from '../services/portalService';
import { useHr } from '../hooks/HrProvider';
import { FileInput, KeyVal, SearchInput, SectionTitle } from '../components/shared';
import { Alert, Avatar, Badge, Button, Card, Drawer, EmptyState, Field, Input, Modal, PageHeader, Pagination, Select, Table, Td, Textarea, Th, useAction, usePagination } from '@/components/ui';
import { todayWib } from '../engine/dateUtils';

interface FormState {
  fullName: string;
  phone: string;
  address: string;
  position: string;
  departmentId: string;
  startDate: string;
  fingerprintId: string;
  attendanceMethod: 'DEVICE' | 'TELEGRAM';
  telegramChatId: string;
  customStartTime: string;
  customEndTime: string;
  dailyWage: string;
  bankName: string;
  accountNumber: string;
  accountName: string;
  photoUrl: string | null;
}

const blank = (dept: string, fingerprintId = ''): FormState => ({ fullName: '', phone: '', address: '', position: '', departmentId: dept, startDate: todayWib(), fingerprintId, attendanceMethod: 'DEVICE', telegramChatId: '', customStartTime: '', customEndTime: '', dailyWage: '', bankName: 'BCA', accountNumber: '', accountName: '', photoUrl: null });

export default function EmployeesPage() {
  const { user, can, employees, departments, deptName, schedule } = useHr();
  const [q, setQ] = useState('');
  const [dept, setDept] = useState('');
  const [status, setStatus] = useState<'active' | 'inactive' | 'all'>('active');
  const [form, setForm] = useState<{ id: string | null; data: FormState } | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [wageFor, setWageFor] = useState<Employee | null>(null);
  const [deactFor, setDeactFor] = useState<Employee | null>(null);
  const [portalFor, setPortalFor] = useState<Employee | null>(null);
  const [allPortals, setAllPortals] = useState(false);
  const showWage = can('employee.wage');
  const canWrite = can('employee.write');

  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return employees.filter(
      (e) => (status === 'all' || (status === 'active') === e.active) && (!dept || e.departmentId === dept) && (!s || [e.fullName, e.code, e.position, e.fingerprintId, e.phone].some((x) => x?.toLowerCase().includes(s))),
    );
  }, [employees, q, dept, status]);
  const empPg = usePagination(list, 10);
  const detail = employees.find((e) => e.id === detailId) ?? null;

  return (
    <>
      <PageHeader
        title="Master Karyawan"
        subtitle={user.role === 'KEPALA_BAGIAN' ? `Karyawan departemen ${deptName(user.departmentId)}` : `${employees.filter((e) => e.active).length} karyawan aktif dari ${employees.length} terdaftar`}
        actions={canWrite && (
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" icon={<Link2 className="h-4 w-4" />} onClick={() => setAllPortals(true)}>Link Semua Karyawan</Button>
            <Button icon={<Plus className="h-4 w-4" />} onClick={() => setForm({ id: null, data: blank(departments[0]?.id ?? '', nextAvailableFingerprintPin(employees.map((e) => e.fingerprintId))) })}>Tambah Karyawan</Button>
          </div>
        )}
      />
      <Card pad={false}>
        <div className="flex flex-col gap-2 border-b border-slate-200 p-3 sm:flex-row sm:items-center">
          <SearchInput value={q} onChange={setQ} placeholder="Cari nama, ID, jabatan, ID fingerprint…" />
          <Select value={dept} onChange={(e) => setDept(e.target.value)} className="sm:w-52">
            <option value="">Semua departemen</option>
            {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </Select>
          <Select value={status} onChange={(e) => setStatus(e.target.value as typeof status)} className="sm:w-40">
            <option value="active">Aktif</option>
            <option value="inactive">Nonaktif</option>
            <option value="all">Semua status</option>
          </Select>
        </div>

        {list.length === 0 ? (
          <EmptyState title="Karyawan tidak ditemukan" hint="Ubah kata kunci atau filter, atau tambahkan karyawan baru." />
        ) : (
          <>
            <div className="hidden md:block">
              <Table>
                <thead><tr><Th>Karyawan</Th><Th>Jabatan</Th><Th>Departemen</Th><Th>Mulai Kerja</Th><Th>ID Fingerprint</Th>{showWage && <Th right>Upah Harian</Th>}<Th>Status</Th><Th /></tr></thead>
                <tbody>
                  {empPg.sliced.map((e) => (
                    <tr key={e.id} className="cursor-pointer hover:bg-slate-50" onClick={() => setDetailId(e.id)}>
                      <Td><div className="flex items-center gap-3"><Avatar name={e.fullName} src={e.photoUrl} /><div><p className="font-medium text-slate-900">{e.fullName}</p><p className="text-xs text-slate-500">{e.code}</p></div></div></Td>
                      <Td>{e.position}</Td>
                      <Td>{deptName(e.departmentId)}</Td>
                      <Td>{fmtDateId(e.startDate)}</Td>
                      <Td>
                        {e.attendanceMethod === 'TELEGRAM'
                          ? <Badge tone="blue">Telegram{e.fingerprintId ? ` · #${e.fingerprintId}` : ''}</Badge>
                          : (e.fingerprintId || <Badge tone="amber">Belum diisi</Badge>)}
                      </Td>
                      {showWage && <Td right>{e.hasCompensation ? idr(e.dailyWage) : '—'}</Td>}
                      <Td>{e.active ? <Badge tone="green">Aktif</Badge> : <Badge tone="gray">Nonaktif</Badge>}</Td>
                      <Td right><Button variant="ghost" size="sm" onClick={(ev) => { ev.stopPropagation(); setDetailId(e.id); }}>Detail</Button></Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </div>
            <ul className="divide-y divide-slate-100 md:hidden">
              {empPg.sliced.map((e) => (
                <li key={e.id} className="flex items-center gap-3 p-3 active:bg-slate-50" onClick={() => setDetailId(e.id)}>
                  <Avatar name={e.fullName} src={e.photoUrl} size={42} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium text-slate-900">{e.fullName}</p>
                    <p className="truncate text-xs text-slate-500">{e.code} · {e.position} · {deptName(e.departmentId)}</p>
                  </div>
                  {e.active ? <Badge tone="green">Aktif</Badge> : <Badge>Nonaktif</Badge>}
                </li>
              ))}
            </ul>
            <Pagination page={empPg.page} total={empPg.total} pageSize={empPg.pageSize} onChange={empPg.setPage} />
          </>
        )}
      </Card>

      <Drawer
        open={!!detail}
        onClose={() => setDetailId(null)}
        title="Profil Karyawan"
        footer={detail && canWrite && (
          <>
            {detail.active && <Button variant="secondary" icon={<Link2 className="h-4 w-4" />} onClick={() => setPortalFor(detail)}>Link Pengajuan</Button>}
            {can('wage.change') && detail.active && <Button variant="secondary" icon={<Banknote className="h-4 w-4" />} onClick={() => setWageFor(detail)}>Ubah Upah</Button>}
            <Button variant="secondary" icon={<Pencil className="h-4 w-4" />} onClick={() => setForm({ id: detail.id, data: { fullName: detail.fullName, phone: detail.phone, address: detail.address, position: detail.position, departmentId: detail.departmentId, startDate: detail.startDate, fingerprintId: detail.fingerprintId, attendanceMethod: detail.attendanceMethod === 'TELEGRAM' ? 'TELEGRAM' : 'DEVICE', telegramChatId: detail.telegramChatId ?? '', customStartTime: detail.customStartTime ?? '', customEndTime: detail.customEndTime ?? '', dailyWage: String(detail.dailyWage), bankName: detail.bank?.bankName ?? 'BCA', accountNumber: detail.bank?.accountNumber ?? '', accountName: detail.bank?.accountName ?? '', photoUrl: detail.photoUrl ?? null } })}>Edit</Button>
            {detail.active ? <Button variant="danger" icon={<UserX className="h-4 w-4" />} onClick={() => setDeactFor(detail)}>Nonaktifkan</Button> : <ReactivateButton emp={detail} />}
          </>
        )}
      >
        {detail && (
          <div className="space-y-6">
            <div className="flex items-center gap-4">
              <Avatar name={detail.fullName} src={detail.photoUrl} size={72} />
              <div>
                <h3 className="text-lg font-semibold text-slate-900">{detail.fullName}</h3>
                <p className="text-sm text-slate-500">{detail.position} · {deptName(detail.departmentId)}</p>
                <div className="mt-1.5">{detail.active ? <Badge tone="green">Aktif</Badge> : <Badge>Nonaktif sejak {fmtDateId(detail.endDate)}</Badge>}</div>
              </div>
            </div>
            <dl className="grid grid-cols-2 gap-4">
              <KeyVal label="ID Karyawan">{detail.code}</KeyVal>
              <KeyVal label="ID Mesin Fingerprint">{detail.fingerprintId || '—'}</KeyVal>
              <KeyVal label="Metode Absensi">{detail.attendanceMethod === 'TELEGRAM' ? <Badge tone="blue">Telegram (Tanpa Mesin)</Badge> : 'Mesin Fingerprint (X100-C)'}</KeyVal>
              <KeyVal label="Telegram Chat ID">{detail.telegramChatId || '—'}</KeyVal>
              <KeyVal label="Nomor Telepon">{detail.phone}</KeyVal>
              <KeyVal label="Mulai Bekerja">{fmtDateId(detail.startDate)}</KeyVal>
              <KeyVal label="Jadwal Kerja">
                {detail.customStartTime || detail.customEndTime
                  ? <Badge tone="blue">Khusus: {detail.customStartTime || schedule.startTime}–{detail.customEndTime || schedule.endTime} WIB</Badge>
                  : `Ikut jadwal utama (${schedule.startTime}–${schedule.endTime})`}
              </KeyVal>
              <KeyVal label="Alamat" className="col-span-2">{detail.address || '—'}</KeyVal>
              {showWage && <KeyVal label="Upah Harian Saat Ini">{detail.hasCompensation ? idr(detail.dailyWage) : '—'}</KeyVal>}
              {showWage && <KeyVal label="Rekening Pembayaran">{detail.bank?.accountNumber ? `${detail.bank.bankName} ${detail.bank.accountNumber} a.n. ${detail.bank.accountName}` : '—'}</KeyVal>}
            </dl>
            {showWage && (
              <div>
                <SectionTitle>Riwayat Perubahan Upah</SectionTitle>
                {detail.wageHistory.length === 0 ? <p className="text-sm text-slate-400">Belum ada riwayat.</p> : (
                  <ol className="space-y-3 border-l border-slate-200 pl-4">
                    {[...detail.wageHistory].reverse().map((h, i) => (
                      <li key={i} className="relative">
                        <span className="absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full bg-kraft-500 ring-2 ring-white" />
                        <p className="text-sm font-semibold text-slate-900">{idr(h.dailyWage)} <span className="font-normal text-slate-500">/ hari · efektif {fmtDateId(h.effectiveDate)}</span></p>
                        <p className="text-xs text-slate-500">{h.reason} · {h.changedByName} · {fmtDateTime(h.changedAt)}</p>
                      </li>
                    ))}
                  </ol>
                )}
                <p className="mt-3 text-xs text-slate-400">Perubahan upah tidak memengaruhi payroll periode yang sudah terkunci — snapshot upah disimpan di setiap payroll.</p>
              </div>
            )}
          </div>
        )}
      </Drawer>

      {form && <EmployeeForm state={form} onClose={() => setForm(null)} />}
      {wageFor && <WageModal emp={wageFor} onClose={() => setWageFor(null)} />}
      {deactFor && <DeactivateModal emp={deactFor} onClose={() => { setDeactFor(null); setDetailId(null); }} />}
      {portalFor && <PortalLinkModal emp={portalFor} onClose={() => setPortalFor(null)} />}
      {allPortals && <AllPortalsModal onClose={() => setAllPortals(false)} />}
    </>
  );
}

function PortalLinkModal({ emp, onClose }: { emp: Employee; onClose: () => void }) {
  const { user } = useHr();
  const [portal, setPortal] = useState<EmployeePortal | null>(null);
  const [copied, setCopied] = useState(false);
  const { busy, run } = useAction();

  const ensure = async () => {
    const p = await run(() => getOrCreatePortal(user, emp));
    if (p) setPortal(p);
  };

  useEffect(() => {
    void ensure();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [emp.id]);
  const url = portal ? buildPortalUrl(portal.token) : '';

  return (
    <Modal
      open
      onClose={onClose}
      title={`Link Khusus — ${emp.fullName}`}
      subtitle="Bagikan link ini ke karyawan untuk mengajukan izin, sakit, cuti, atau lembur tanpa perlu login."
      footer={<Button variant="secondary" onClick={onClose}>Tutup</Button>}
    >
      {!portal ? (
        <p className="text-sm text-slate-500">Menyiapkan link…</p>
      ) : (
        <div className="space-y-4">
          <Alert tone="info">Siapa pun yang memegang link ini dapat mengirim pengajuan atas nama <b>{emp.fullName}</b>. Jika link bocor, klik <b>Buat Ulang</b>.</Alert>
          <Field label="Link Pengajuan Pribadi">
            <Input readOnly value={url} onFocus={(e) => e.target.select()} />
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button icon={<Copy className="h-4 w-4" />} onClick={async () => { await navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 2000); }}>
              {copied ? 'Tersalin!' : 'Salin Link'}
            </Button>
            <Button variant="secondary" icon={<ExternalLink className="h-4 w-4" />} onClick={() => window.open(url, '_blank')}>Buka</Button>
            <Button variant="secondary" icon={<RefreshCw className="h-4 w-4" />} loading={busy} onClick={async () => {
              const p = await run(() => regeneratePortal(user, emp), 'Link baru dibuat (link lama dinonaktifkan)');
              if (p) setPortal(p);
            }}>Buat Ulang</Button>
            <Button variant="danger" icon={<ShieldOff className="h-4 w-4" />} loading={busy} onClick={async () => {
              const ok = await run(() => revokePortal(user, portal.token).then(() => true), 'Link dinonaktifkan');
              if (ok) onClose();
            }}>Nonaktifkan</Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

function AllPortalsModal({ onClose }: { onClose: () => void }) {
  const { user, employees } = useHr();
  const [list, setList] = useState<EmployeePortal[] | null>(null);
  const [copiedAll, setCopiedAll] = useState(false);
  const { busy, run } = useAction();

  useEffect(() => {
    void run(() => ensureAllEmployeePortals(user, employees)).then((res) => { if (res) setList(res); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const allText = (list ?? []).map((p) => `${p.employeeName} (${p.employeeCode}): ${buildPortalUrl(p.token)}`).join('\n');

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title="Daftar Link Khusus Karyawan Aktif"
      subtitle="Setiap karyawan memiliki token acak unik untuk mengajukan izin, sakit, cuti, atau lembur."
      footer={<>
        <Button variant="secondary" onClick={onClose}>Tutup</Button>
        {list && list.length > 0 && (
          <Button icon={<Copy className="h-4 w-4" />} onClick={async () => { await navigator.clipboard.writeText(allText); setCopiedAll(true); setTimeout(() => setCopiedAll(false), 2000); }}>
            {copiedAll ? 'Semua Tersalin!' : 'Salin Semua Link'}
          </Button>
        )}
      </>}
    >
      {busy || !list ? (
        <p className="text-sm text-slate-500">Menyiapkan link untuk semua karyawan aktif…</p>
      ) : list.length === 0 ? (
        <p className="text-sm text-slate-500">Belum ada karyawan aktif.</p>
      ) : (
        <div className="max-h-96 overflow-y-auto rounded-lg border border-slate-200">
          <Table>
            <thead><tr><Th>Karyawan</Th><Th>Link Portal</Th><Th /></tr></thead>
            <tbody>
              {list.map((p) => {
                const url = buildPortalUrl(p.token);
                return (
                  <tr key={p.id}>
                    <Td><p className="font-medium text-slate-900">{p.employeeName}</p><p className="text-xs text-slate-500">{p.employeeCode}</p></Td>
                    <Td className="max-w-[260px] truncate font-mono text-xs text-slate-600">{url}</Td>
                    <Td right><Button size="sm" variant="secondary" icon={<Copy className="h-3.5 w-3.5" />} onClick={() => void navigator.clipboard.writeText(url)}>Salin</Button></Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        </div>
      )}
    </Modal>
  );
}

function ReactivateButton({ emp }: { emp: Employee }) {
  const { user } = useHr();
  const { busy, run } = useAction();
  return <Button variant="success" icon={<Power className="h-4 w-4" />} loading={busy} onClick={() => run(() => setEmployeeActive(user, emp, true), 'Karyawan diaktifkan kembali')}>Aktifkan Kembali</Button>;
}

function EmployeeForm({ state, onClose }: { state: { id: string | null; data: FormState }; onClose: () => void }) {
  const { user, departments, employees, schedule } = useHr();
  const [f, setF] = useState(state.data);
  const [errs, setErrs] = useState<string[]>([]);
  const { busy, run } = useAction();
  const editing = state.id !== null;
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setF((s) => ({ ...s, [k]: v }));

  const submit = async () => {
    const bank = f.accountNumber ? { bankName: f.bankName, accountNumber: f.accountNumber, accountName: f.accountName || f.fullName } : null;
    const input = { fullName: f.fullName, phone: f.phone, address: f.address, position: f.position, departmentId: f.departmentId, startDate: f.startDate, fingerprintId: f.fingerprintId, attendanceMethod: f.attendanceMethod, telegramChatId: f.telegramChatId || null, customStartTime: f.customStartTime || null, customEndTime: f.customEndTime || null, dailyWage: Number(f.dailyWage || 0), bank, photoUrl: f.photoUrl };
    const v = validateEmployee(input);
    if (!editing && !(Number(f.dailyWage) > 0)) v.push('Upah harian wajib diisi.');
    setErrs(v);
    if (v.length) return;
    const ok = await run(async () => {
      if (editing) await updateEmployee(user, state.id!, input);
      else await createEmployee(user, input);
      return true;
    }, editing ? 'Data karyawan diperbarui' : 'Karyawan ditambahkan');
    if (ok) onClose();
  };
  const dupFp = f.fingerprintId && employees.some((e) => e.fingerprintId === f.fingerprintId && e.id !== state.id && e.active);
  const cleanTg = f.telegramChatId.trim();
  const prevTgOwner = cleanTg ? employees.find((e) => (e.telegramChatId?.trim() || '') === cleanTg && e.id !== state.id) : undefined;

  return (
    <Modal open onClose={onClose} size="lg" title={editing ? 'Edit Karyawan' : 'Tambah Karyawan'} subtitle={editing ? state.id! : 'ID karyawan dibuat otomatis (HMP-0000)'}
      footer={<><Button variant="secondary" onClick={onClose}>Batal</Button><Button loading={busy} onClick={submit}>{editing ? 'Simpan Perubahan' : 'Simpan Karyawan'}</Button></>}>
      <div className="space-y-4">
        {errs.length > 0 && <Alert tone="error" title="Periksa isian">{errs.map((e) => <div key={e}>• {e}</div>)}</Alert>}
        <div className="flex items-center gap-4">
          <Avatar name={f.fullName || 'Foto'} src={f.photoUrl} size={64} />
          <FileInput folder="employees" accept="image/*" label="Unggah foto" maxDim={320} onUploaded={(r) => set('photoUrl', r?.url ?? f.photoUrl)} />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Nama lengkap" required className="sm:col-span-2"><Input value={f.fullName} onChange={(e) => set('fullName', e.target.value)} /></Field>
          <Field label="Nomor telepon" required><Input value={f.phone} onChange={(e) => set('phone', e.target.value)} inputMode="tel" /></Field>
          <Field label="Tanggal mulai bekerja" required><Input type="date" value={f.startDate} onChange={(e) => set('startDate', e.target.value)} /></Field>
          <Field label="Alamat" className="sm:col-span-2"><Textarea value={f.address} onChange={(e) => set('address', e.target.value)} rows={2} /></Field>
          <Field label="Jabatan" required><Input value={f.position} onChange={(e) => set('position', e.target.value)} /></Field>
          <Field label="Departemen" required>
            <Select value={f.departmentId} onChange={(e) => set('departmentId', e.target.value)}>{departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Select>
          </Field>
          <Field label="Metode Absensi" hint="Pilih Telegram jika karyawan bekerja di lokasi tanpa mesin fingerprint.">
            <Select value={f.attendanceMethod} onChange={(e) => set('attendanceMethod', e.target.value as 'DEVICE' | 'TELEGRAM')}>
              <option value="DEVICE">Mesin Fingerprint (X100-C)</option>
              <option value="TELEGRAM">Telegram (Tanpa Mesin)</option>
            </Select>
          </Field>
          <Field label="ID karyawan di mesin fingerprint" hint="PIN/User ID di perangkat. Harus unik." error={dupFp ? 'ID ini sudah dipakai karyawan aktif lain.' : undefined}>
            <Input value={f.fingerprintId} onChange={(e) => set('fingerprintId', e.target.value)} />
          </Field>
          <Field
            label="Telegram Chat ID (opsional)"
            hint={
              prevTgOwner
                ? `Sedang dipakai oleh ${prevTgOwner.fullName}; jika disimpan, tautan lama dilepas (1 Chat ID = 1 karyawan).`
                : '1 Chat ID hanya untuk 1 karyawan. Jika dipakai lagi, otomatis pindah ke karyawan terbaru.'
            }
          >
            <Input value={f.telegramChatId} onChange={(e) => set('telegramChatId', e.target.value)} placeholder="Contoh: 8328599820" />
          </Field>
          <Field label="Upah harian (Rp)" required={!editing} hint={editing ? 'Ubah upah lewat tombol "Ubah Upah" (khusus Owner, tercatat di riwayat).' : 'Tercatat sebagai upah awal di riwayat.'}>
            <Input type="number" min={0} value={f.dailyWage} onChange={(e) => set('dailyWage', e.target.value)} disabled={editing} />
          </Field>
        </div>
        <div className="rounded-lg border border-slate-200 p-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Jam Kerja Khusus / Spesial (opsional)</p>
            {(f.customStartTime || f.customEndTime) && (
              <button type="button" className="text-xs text-kraft-700 hover:underline dark:text-kraft-400" onClick={() => { set('customStartTime', ''); set('customEndTime', ''); }}>
                Reset ke jadwal utama
              </button>
            )}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Jam masuk khusus" hint={`Kosongkan = ikut utama (${schedule.startTime})`}>
              <Input type="time" value={f.customStartTime} onChange={(e) => set('customStartTime', e.target.value)} />
            </Field>
            <Field label="Jam pulang khusus" hint={`Kosongkan = ikut utama (${schedule.endTime})`}>
              <Input type="time" value={f.customEndTime} onChange={(e) => set('customEndTime', e.target.value)} />
            </Field>
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 p-3">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Rekening pembayaran (opsional)</p>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Bank"><Select value={f.bankName} onChange={(e) => set('bankName', e.target.value)}>{BANKS.map((b) => <option key={b}>{b}</option>)}</Select></Field>
            <Field label="No. rekening"><Input value={f.accountNumber} onChange={(e) => set('accountNumber', e.target.value)} inputMode="numeric" /></Field>
            <Field label="Atas nama"><Input value={f.accountName} onChange={(e) => set('accountName', e.target.value)} placeholder={f.fullName} /></Field>
          </div>
        </div>
      </div>
    </Modal>
  );
}

function WageModal({ emp, onClose }: { emp: Employee; onClose: () => void }) {
  const { user } = useHr();
  const [wage, setWage] = useState(String(emp.dailyWage));
  const [date, setDate] = useState(todayWib());
  const [reason, setReason] = useState('');
  const { busy, run } = useAction();
  return (
    <Modal open onClose={onClose} size="sm" title="Ubah Upah Harian" subtitle={`${emp.fullName} · saat ini ${idr(emp.dailyWage)}`}
      footer={<><Button variant="secondary" onClick={onClose}>Batal</Button><Button loading={busy} onClick={async () => (await run(() => changeWage(user, emp, { dailyWage: Number(wage), effectiveDate: date, reason }).then(() => true), 'Upah diperbarui')) && onClose()}>Simpan</Button></>}>
      <div className="space-y-4">
        <Alert tone="info">Upah baru berlaku mulai tanggal efektif. Payroll periode yang sudah disetujui/dibayar tidak berubah.</Alert>
        <Field label="Upah harian baru (Rp)" required><Input type="number" value={wage} onChange={(e) => setWage(e.target.value)} /></Field>
        <Field label="Tanggal efektif" required><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        <Field label="Alasan perubahan" required><Textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Mis. penyesuaian tahunan, promosi…" /></Field>
      </div>
    </Modal>
  );
}

function DeactivateModal({ emp, onClose }: { emp: Employee; onClose: () => void }) {
  const { user } = useHr();
  const [date, setDate] = useState(todayWib());
  const { busy, run } = useAction();
  return (
    <Modal open onClose={onClose} size="sm" title="Nonaktifkan Karyawan" subtitle={emp.fullName}
      footer={<><Button variant="secondary" onClick={onClose}>Batal</Button><Button variant="danger" loading={busy} onClick={async () => (await run(() => setEmployeeActive(user, emp, false, date).then(() => true), 'Karyawan dinonaktifkan')) && onClose()}>Nonaktifkan</Button></>}>
      <div className="space-y-4">
        <Alert tone="warning">Data karyawan tidak dihapus. Seluruh histori absensi, lembur, payroll, dan slip tetap tersimpan. Karyawan tidak lagi masuk payroll setelah tanggal berhenti.</Alert>
        <Field label="Tanggal berhenti / nonaktif"><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}
