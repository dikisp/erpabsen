import { useState } from 'react';
import { KeyRound, Megaphone, Pencil, Plus, RotateCcw, Send, Trash2, UserPlus } from 'lucide-react';
import type { FingerprintDevice, Holiday, HrSettings, OvertimeTier, Role, TelegramSettings } from '../types';
import { DEFAULT_SETTINGS, ROLE_LABEL } from '../constants';
import { fmtDateId } from '../utils/format';
import { saveHolidays, saveSettings } from '../services/settingsService';
import { createLoginUser, sendUserPasswordReset, updateLoginUser, type LoginUserDoc } from '../services/userService';
import { resetDemo } from '../services/seed';
import { COL, isDemoMode } from '../services/db';
import { useCollection } from '../hooks/useCollection';
import { useHr } from '../hooks/HrProvider';
import { Alert, Badge, Button, Card, Checkbox, Field, Input, Modal, PageHeader, Select, Spinner, Table, Tabs, Td, Textarea, Th, useAction } from '@/components/ui';
import { EmployeeSelect, SectionTitle } from '../components/shared';

type Tab = 'general' | 'overtime' | 'leave' | 'penalty' | 'telegram' | 'holidays' | 'users' | 'data';

export default function SettingsPage() {
  const { settings, holidays, can, user } = useHr();
  const [tab, setTab] = useState<Tab>('general');
  const [s, setS] = useState<HrSettings>(settings);
  const [hol, setHol] = useState<Holiday[]>(holidays);
  const [newH, setNewH] = useState<Holiday>({ date: '', name: '' });
  const { busy, run } = useAction();
  const canEdit = can('settings.write');
  const canHol = can('holiday.write');
  const dirty = JSON.stringify(s) !== JSON.stringify(settings);
  const upd = <K extends keyof HrSettings>(k: K, patch: Partial<HrSettings[K]> | HrSettings[K]) => setS((x) => ({ ...x, [k]: typeof patch === 'object' && patch !== null && !Array.isArray(patch) ? { ...(x[k] as object), ...patch } : patch }));
  const num = (v: string) => (v === '' ? 0 : Number(v));

  const tierEditor = (key: 'workdayTiers' | 'restDayTiers', title: string, hint: string) => (
    <div>
      <SectionTitle>{title}</SectionTitle>
      <p className="mb-2 text-xs text-slate-500">{hint}</p>
      <Table className="rounded-lg border border-slate-200">
        <thead><tr><Th>Hingga jam ke- (kumulatif)</Th><Th>Pengali upah sejam</Th></tr></thead>
        <tbody>
          {s.overtime[key].map((t, i) => (
            <tr key={i}>
              <Td><Input type="number" min={1} disabled={!canEdit} value={t.upToHours ?? ''} placeholder="∞ (seterusnya)" onChange={(e) => upd('overtime', { [key]: s.overtime[key].map((x: OvertimeTier, k: number) => (k === i ? { ...x, upToHours: e.target.value === '' ? null : Number(e.target.value) } : x)) })} className="w-44" /></Td>
              <Td><Input type="number" step="0.5" min={0.5} disabled={!canEdit} value={t.multiplier} onChange={(e) => upd('overtime', { [key]: s.overtime[key].map((x: OvertimeTier, k: number) => (k === i ? { ...x, multiplier: num(e.target.value) } : x)) })} className="w-28" /></Td>
            </tr>
          ))}
        </tbody>
      </Table>
    </div>
  );

  return (
    <>
      <PageHeader
        title="Pengaturan HR"
        subtitle="Aturan kerja HOMYPACK. Perubahan hanya berlaku untuk perhitungan berikutnya — payroll terkunci tidak berubah."
        actions={canEdit && tab !== 'holidays' && tab !== 'data' && tab !== 'users' && <><Button variant="secondary" disabled={!dirty} onClick={() => setS(settings)}>Batalkan</Button><Button disabled={!dirty} loading={busy} onClick={() => run(() => saveSettings(user, s), 'Pengaturan disimpan')}>Simpan Pengaturan</Button></>}
      />
      {!canEdit && <Alert className="mb-4">Mode lihat saja — hanya Owner yang dapat mengubah pengaturan HR.</Alert>}
      <Tabs<Tab> value={tab} onChange={setTab} tabs={[{ key: 'general', label: 'Umum' }, { key: 'overtime', label: 'Lembur' }, { key: 'leave', label: 'Izin, Sakit & Cuti' }, { key: 'penalty', label: 'Denda Keterlambatan' }, { key: 'telegram', label: 'Laporan Telegram' }, { key: 'holidays', label: 'Hari Libur' }, ...(user.role === 'OWNER' ? [{ key: 'users' as Tab, label: 'Akun & Peran' }] : []), ...(isDemoMode ? [{ key: 'data' as Tab, label: 'Data Demo' }] : [])]} />

      {tab === 'general' && (
        <Card className="max-w-2xl space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Toleransi keterlambatan (menit)" hint="Masuk ≤ jam masuk + toleransi tidak dianggap terlambat. Jika lewat, keterlambatan dihitung dari jam masuk."><Input type="number" min={0} max={180} disabled={!canEdit} value={s.lateToleranceMinutes} onChange={(e) => upd('lateToleranceMinutes', num(e.target.value))} /></Field>
            <Field label="Cut-off hari bisnis (jam WIB)" hint="Log sebelum jam ini dihitung ke hari sebelumnya (mis. lembur lewat tengah malam)."><Input type="number" min={0} max={12} disabled={!canEdit} value={s.dayCutoffHour} onChange={(e) => upd('dayCutoffHour', num(e.target.value))} /></Field>
          </div>
          <dl className="grid gap-3 rounded-lg bg-slate-50 p-4 text-sm sm:grid-cols-2">
            <div><dt className="text-xs text-slate-500">Zona waktu</dt><dd className="font-medium">Asia/Jakarta (WIB, UTC+7)</dd></div>
            <div><dt className="text-xs text-slate-500">Sistem upah</dt><dd className="font-medium">Harian — dibayar tiap Sabtu setelah jam kerja</dd></div>
            <div><dt className="text-xs text-slate-500">Periode payroll</dt><dd className="font-medium">Senin – Sabtu</dd></div>
            <div><dt className="text-xs text-slate-500">Batas waktu kerja normal (referensi)</dt><dd className="font-medium">{s.legal.maxDailyHours} jam/hari · {s.legal.maxWeeklyHours} jam/minggu</dd></div>
          </dl>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Batas jam kerja normal / hari (kepatuhan)"><Input type="number" min={1} disabled={!canEdit} value={s.legal.maxDailyHours} onChange={(e) => upd('legal', { maxDailyHours: num(e.target.value) })} /></Field>
            <Field label="Batas jam kerja normal / minggu"><Input type="number" min={1} disabled={!canEdit} value={s.legal.maxWeeklyHours} onChange={(e) => upd('legal', { maxWeeklyHours: num(e.target.value) })} /></Field>
          </div>
        </Card>
      )}

      {tab === 'overtime' && (
        <div className="space-y-4">
          <Alert tone="info" title="Dasar perhitungan">Upah sejam = (upah sehari × faktor) ÷ pembagi (Kepmenakertrans 102/2004). Pengali sesuai PP 35/2021. Semua angka dapat disesuaikan bila regulasi/perjanjian kerja berubah — konsultasikan dengan penasihat hukum.</Alert>
          <Card className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Pembagi upah sejam"><Input type="number" disabled={!canEdit} value={s.overtime.monthlyDivisor} onChange={(e) => upd('overtime', { monthlyDivisor: num(e.target.value) })} /></Field>
              <Field label="Faktor upah sehari → sebulan" hint="25 untuk 6 hari kerja/minggu"><Input type="number" disabled={!canEdit} value={s.overtime.dailyToMonthlyFactor} onChange={(e) => upd('overtime', { dailyToMonthlyFactor: num(e.target.value) })} /></Field>
              <Field label="Durasi minimum dibayar (menit)"><Input type="number" min={0} disabled={!canEdit} value={s.overtime.minMinutes} onChange={(e) => upd('overtime', { minMinutes: num(e.target.value) })} /></Field>
              <Field label="Batas lembur / hari (jam)"><Input type="number" disabled={!canEdit} value={s.overtime.maxHoursPerDay} onChange={(e) => upd('overtime', { maxHoursPerDay: num(e.target.value) })} /></Field>
              <Field label="Batas lembur / minggu (jam)"><Input type="number" disabled={!canEdit} value={s.overtime.maxHoursPerWeek} onChange={(e) => upd('overtime', { maxHoursPerWeek: num(e.target.value) })} /></Field>
            </div>
            <Checkbox disabled={!canEdit} checked={s.overtime.capToApproved} onChange={(v) => upd('overtime', { capToApproved: v })} label="Batasi pembayaran maksimal sebesar durasi yang disetujui Owner (pulang lebih lama tidak otomatis dibayar)" />
          </Card>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card>{tierEditor('workdayTiers', 'Hari kerja', 'PP 35/2021 Ps.31: jam pertama 1,5×, jam berikutnya 2×.')}</Card>
            <Card>{tierEditor('restDayTiers', 'Hari istirahat mingguan / libur resmi', '6 hari kerja/minggu: 7 jam pertama 2×, jam ke-8 3×, jam ke-9 dst 4×.')}</Card>
          </div>
        </div>
      )}

      {tab === 'leave' && (
        <Card className="max-w-3xl space-y-5">
          <Checkbox disabled={!canEdit} checked={s.leave.paidPublicHoliday} onChange={(v) => upd('leave', { paidPublicHoliday: v })} label={<><b>Hari libur resmi dibayar</b> untuk pekerja harian yang tidak bekerja (sesuaikan dengan perjanjian kerja/peraturan perusahaan).</>} />
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Hak upah sakit tanpa surat dokter (%)" hint="UU 13/2003 Ps.93 mensyaratkan bukti dokter; isi 0 bila tidak dibayar."><Input type="number" min={0} max={100} disabled={!canEdit} value={s.leave.sickWithoutNotePaidPercent} onChange={(e) => upd('leave', { sickWithoutNotePaidPercent: num(e.target.value) })} /></Field>
            <Field label="Kuota cuti tahunan (hari/tahun)" hint="Ps.79(2)(c): minimal 12 hari setelah 12 bulan bekerja."><Input type="number" min={0} disabled={!canEdit} value={s.leave.annualLeaveDays} onChange={(e) => upd('leave', { annualLeaveDays: num(e.target.value) })} /></Field>
          </div>
          <div>
            <SectionTitle>Tingkat upah sakit (sakit berkelanjutan, hari kalender)</SectionTitle>
            <Table className="rounded-lg border border-slate-200">
              <thead><tr><Th>Hingga hari ke-</Th><Th>Dibayar (%)</Th></tr></thead>
              <tbody>
                {s.leave.sickPayTiers.map((t, i) => (
                  <tr key={i}>
                    <Td><Input type="number" disabled={!canEdit} value={t.upToDays ?? ''} placeholder="∞" onChange={(e) => upd('leave', { sickPayTiers: s.leave.sickPayTiers.map((x, k) => (k === i ? { ...x, upToDays: e.target.value === '' ? null : Number(e.target.value) } : x)) })} className="w-32" /></Td>
                    <Td><Input type="number" min={0} max={100} disabled={!canEdit} value={t.percent} onChange={(e) => upd('leave', { sickPayTiers: s.leave.sickPayTiers.map((x, k) => (k === i ? { ...x, percent: num(e.target.value) } : x)) })} className="w-28" /></Td>
                  </tr>
                ))}
              </tbody>
            </Table>
            <p className="mt-2 text-xs text-slate-500">Bawaan: 4 bulan pertama 100%, 4 bulan kedua 75%, 4 bulan ketiga 50%, selanjutnya 25% (UU 13/2003 Ps.93(3)).</p>
          </div>
        </Card>
      )}

      {tab === 'penalty' && (
        <Card className="max-w-2xl space-y-4">
          <Alert tone="warning" title="Potongan harus memiliki dasar">Denda keterlambatan hanya sah bila diatur dalam perjanjian kerja, peraturan perusahaan, atau PKB (PP 36/2021). Default: nonaktif.</Alert>
          <Checkbox disabled={!canEdit} checked={s.latePenalty.enabled} onChange={(v) => upd('latePenalty', { enabled: v })} label="Aktifkan potongan keterlambatan otomatis" />
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Mode"><Select disabled={!canEdit} value={s.latePenalty.mode} onChange={(e) => upd('latePenalty', { mode: e.target.value as HrSettings['latePenalty']['mode'] })}><option value="PER_MINUTE">Per menit terlambat</option><option value="FLAT_PER_DAY">Tetap per hari terlambat</option></Select></Field>
            <Field label="Nominal (Rp)"><Input type="number" min={0} disabled={!canEdit} value={s.latePenalty.amount} onChange={(e) => upd('latePenalty', { amount: num(e.target.value) })} /></Field>
          </div>
          <Field label="Dasar aturan (wajib bila aktif)" required={s.latePenalty.enabled}><Input disabled={!canEdit} value={s.latePenalty.basis} onChange={(e) => upd('latePenalty', { basis: e.target.value })} placeholder="Mis. Peraturan Perusahaan Pasal 12 ayat 3" /></Field>
        </Card>
      )}

      {tab === 'telegram' && (
        <TelegramTab
          tg={s.telegram ?? DEFAULT_SETTINGS.telegram!}
          canEdit={canEdit}
          onChange={(patch) => upd('telegram', { ...(s.telegram ?? DEFAULT_SETTINGS.telegram!), ...patch })}
        />
      )}

      {tab === 'holidays' && (
        <Card className="max-w-2xl">
          <Alert tone="info" className="mb-4">Hari libur nasional bergerak (Idul Fitri, Nyepi, cuti bersama, dll.) harus diinput sesuai SKB 3 Menteri tahun berjalan. Lembur di hari libur resmi memakai tarif hari libur.</Alert>
          {canHol && (
            <div className="mb-4 grid gap-2 sm:grid-cols-[160px_1fr_auto]">
              <Input type="date" value={newH.date} onChange={(e) => setNewH({ ...newH, date: e.target.value })} />
              <Input value={newH.name} onChange={(e) => setNewH({ ...newH, name: e.target.value })} placeholder="Nama hari libur" />
              <Button icon={<Plus className="h-4 w-4" />} disabled={!newH.date || newH.name.trim().length < 3} onClick={() => { setHol([...hol.filter((h) => h.date !== newH.date), newH].sort((a, b) => a.date.localeCompare(b.date))); setNewH({ date: '', name: '' }); }}>Tambah</Button>
            </div>
          )}
          <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
            {hol.length === 0 && <li className="p-4 text-sm text-slate-500">Belum ada hari libur.</li>}
            {hol.map((h) => (
              <li key={h.date} className="flex items-center justify-between px-3 py-2.5 text-sm">
                <span><b>{fmtDateId(h.date, true)}</b> — {h.name}</span>
                {canHol && <button onClick={() => setHol(hol.filter((x) => x.date !== h.date))} className="rounded p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600" aria-label="Hapus"><Trash2 className="h-4 w-4" /></button>}
              </li>
            ))}
          </ul>
          {canHol && <Button className="mt-4" loading={busy} disabled={JSON.stringify(hol) === JSON.stringify(holidays)} onClick={() => run(() => saveHolidays(user, hol), 'Hari libur disimpan')}>Simpan Hari Libur</Button>}
        </Card>
      )}

      {tab === 'users' && user.role === 'OWNER' && <UsersTab />}

      {tab === 'data' && (
        <Card className="max-w-xl">
          <p className="text-sm text-slate-600">Mode demo menyimpan data di <code>localStorage</code> browser ini. Reset akan menghapus semua data dan membuat ulang data contoh.</p>
          <Button variant="danger" className="mt-4" icon={<RotateCcw className="h-4 w-4" />} onClick={() => confirm('Hapus semua data demo dan buat ulang?') && resetDemo()}>Reset Data Demo</Button>
        </Card>
      )}
    </>
  );
}

function TelegramTab({ tg, canEdit, onChange }: { tg: TelegramSettings; canEdit: boolean; onChange: (patch: Partial<TelegramSettings>) => void }) {
  const { user } = useHr();
  const { data: devices } = useCollection<FingerprintDevice>(COL.devices);
  const bridgeUrl = devices.find((d) => (d.adapter === 'X100C' || d.adapter === 'HTTP_API') && d.endpoint)?.endpoint ?? '';
  const [endpoint, setEndpoint] = useState('');
  const [token, setTokenState] = useState(() => {
    try {
      return localStorage.getItem('homypack_x100c_bridge_token') ?? '';
    } catch {
      return '';
    }
  });
  const setToken = (val: string) => {
    setTokenState(val);
    try {
      if (val) localStorage.setItem('homypack_x100c_bridge_token', val);
      else localStorage.removeItem('homypack_x100c_bridge_token');
    } catch {
      // Abaikan jika storage diblokir
    }
  };
  const [testKind, setTestKind] = useState<'morning' | 'evening'>('evening');
  const [bcTitle, setBcTitle] = useState('');
  const [bcMsg, setBcMsg] = useState('');
  const [bcGroup, setBcGroup] = useState(true);
  const { busy, run } = useAction();
  const targetUrl = (endpoint || bridgeUrl).replace(/\/+$/, '');

  return (
    <div className="max-w-3xl space-y-4">
      <Alert tone="info" title="Jadwal otomatis dijalankan oleh Bridge VPS 24/7">
        Perubahan jam kirim yang disimpan di sini langsung dibaca oleh server VPS tanpa perlu restart. Token bot (<code>TELEGRAM_BOT_TOKEN</code>) disimpan aman di file <code>.env</code> VPS, bukan di browser.
      </Alert>

      <Card className="space-y-4">
        <Checkbox disabled={!canEdit} checked={tg.enabled} onChange={(v) => onChange({ enabled: v })} label={<b>Aktifkan laporan harian otomatis ke Telegram</b>} />
        <Field label="Telegram Chat ID" hint="ID grup atau chat pribadi tujuan. Jika dikosongkan, memakai TELEGRAM_CHAT_ID di .env VPS.">
          <Input disabled={!canEdit} value={tg.chatId} onChange={(e) => onChange({ chatId: e.target.value })} placeholder="Contoh: -1001234567890 atau 987654321" />
        </Field>
      </Card>

      <Card className="space-y-4">
        <SectionTitle>Jadwal Pengiriman (WIB, 24 jam)</SectionTitle>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2 rounded-lg border border-slate-200 p-3">
            <Checkbox disabled={!canEdit} checked={tg.morningEnabled} onChange={(v) => onChange({ morningEnabled: v })} label="Kirim Laporan Pagi" />
            <Field label="Jam kirim pagi (WIB)">
              <Input type="time" disabled={!canEdit || !tg.morningEnabled} value={tg.morningTime} onChange={(e) => onChange({ morningTime: e.target.value })} />
            </Field>
          </div>
          <div className="space-y-2 rounded-lg border border-slate-200 p-3">
            <Checkbox disabled={!canEdit} checked={tg.eveningEnabled} onChange={(v) => onChange({ eveningEnabled: v })} label="Kirim Laporan Akhir Hari" />
            <Field label="Jam kirim akhir hari (WIB)">
              <Input type="time" disabled={!canEdit || !tg.eveningEnabled} value={tg.eveningTime} onChange={(e) => onChange({ eveningTime: e.target.value })} />
            </Field>
          </div>
        </div>
        <Checkbox disabled={!canEdit} checked={tg.includeHolidays} onChange={(v) => onChange({ includeHolidays: v })} label="Kirim laporan juga pada hari Minggu / hari libur resmi" />
      </Card>

      <Card className="space-y-3">
        <SectionTitle>Isi Laporan Terjadwal</SectionTitle>
        <Checkbox disabled={!canEdit} checked={tg.includeAttendance} onChange={(v) => onChange({ includeAttendance: v })} label="Ringkasan Kehadiran (hadir, terlambat + nama, sakit/izin/cuti, belum tap pulang, tidak hadir)" />
        <Checkbox disabled={!canEdit} checked={tg.includeOvertime} onChange={(v) => onChange({ includeOvertime: v })} label="Ringkasan Lembur (disetujui, hadir lembur, lembur selesai, belum tap pulang, perlu pemeriksaan)" />
        <Checkbox disabled={!canEdit} checked={tg.includeSaturdayReminder} onChange={(v) => onChange({ includeSaturdayReminder: v })} label="Pengingat Verifikasi Absensi &amp; Hitung Payroll setiap Sabtu malam" />
      </Card>

      <Card className="space-y-3">
        <SectionTitle>Notifikasi Real-Time</SectionTitle>
        <Checkbox disabled={!canEdit} checked={tg.notifyTap !== false} onChange={(v) => onChange({ notifyTap: v })} label="Notifikasi tap masuk, tap pulang, &amp; tap lembur ke Telegram masing-masing karyawan" />
        <Checkbox disabled={!canEdit} checked={tg.notifyOvertime !== false} onChange={(v) => onChange({ notifyOvertime: v })} label="Notifikasi pengajuan lembur baru, persetujuan Owner, &amp; verifikasi" />
        <Checkbox disabled={!canEdit} checked={tg.notifyLeave !== false} onChange={(v) => onChange({ notifyLeave: v })} label="Notifikasi pengajuan &amp; keputusan izin, sakit, dan cuti" />
        <Checkbox disabled={!canEdit} checked={tg.broadcastLeaveToEmployees !== false} onChange={(v) => onChange({ broadcastLeaveToEmployees: v })} label="Broadcast pengumuman ke semua karyawan saat izin, sakit, atau cuti disetujui" />
        <Checkbox disabled={!canEdit} checked={tg.notifyPayroll !== false} onChange={(v) => onChange({ notifyPayroll: v })} label="Notifikasi gajian / payroll (diajukan, disetujui Owner, dibayar)" />
      </Card>

      <Card className="space-y-3">
        <SectionTitle>Tes Kirim Laporan Sekarang</SectionTitle>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="URL Bridge VPS" className="sm:col-span-2">
            <Input value={endpoint || bridgeUrl} onChange={(e) => setEndpoint(e.target.value)} placeholder="https://... (otomatis dari perangkat X100-C)" />
          </Field>
          <Field label="Jenis laporan">
            <Select value={testKind} onChange={(e) => setTestKind(e.target.value as 'morning' | 'evening')}>
              <option value="evening">Laporan Akhir Hari</option>
              <option value="morning">Laporan Pagi</option>
            </Select>
          </Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
          <Field label="Token Bridge (opsional)" hint="Diisi bila BRIDGE_TOKEN aktif di .env VPS.">
            <Input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="Token bridge" />
          </Field>
          <Button
            icon={<Send className="h-4 w-4" />}
            loading={busy}
            disabled={!targetUrl}
            onClick={() => run(async () => {
              const res = await fetch(`${targetUrl}/telegram/test`, {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  ...(token.trim() ? { Authorization: `Bearer ${token.trim()}` } : {}),
                },
                body: JSON.stringify({ kind: testKind, chatId: tg.chatId.trim() || undefined }),
              });
              const body = await res.json().catch(() => ({}));
              if (!res.ok || body.ok === false) throw new Error(body.error || `Bridge menjawab HTTP ${res.status}`);
              return body;
            }, 'Laporan tes terkirim ke Telegram')}
          >
            Kirim Tes Sekarang
          </Button>
        </div>
      </Card>

      <Card className="space-y-3">
        <SectionTitle>Broadcast Pengumuman ke Karyawan</SectionTitle>
        <p className="text-xs text-slate-500">Kirim pengumuman langsung ke seluruh karyawan aktif yang Telegram-nya tertaut (atau ketik <code>/pengumuman pesan</code> dari Telegram Owner).</p>
        <Field label="Judul Pengumuman (opsional)">
          <Input value={bcTitle} onChange={(e) => setBcTitle(e.target.value)} placeholder="Contoh: Libur Nasional / Perubahan Jam Masuk" />
        </Field>
        <Field label="Isi Pengumuman" required>
          <Textarea rows={3} value={bcMsg} onChange={(e) => setBcMsg(e.target.value)} placeholder="Tulis pesan pengumuman untuk seluruh karyawan..." />
        </Field>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Checkbox checked={bcGroup} onChange={setBcGroup} label="Kirim juga ke Grup / Chat Owner" />
          <Button
            variant="accent"
            icon={<Megaphone className="h-4 w-4" />}
            loading={busy}
            disabled={!targetUrl || !bcMsg.trim()}
            onClick={() => run(async () => {
              const res = await fetch(`${targetUrl}/telegram/broadcast`, {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  ...(token.trim() ? { Authorization: `Bearer ${token.trim()}` } : {}),
                },
                body: JSON.stringify({
                  title: bcTitle.trim(),
                  message: bcMsg.trim(),
                  actorId: user.uid,
                  actorName: user.displayName,
                  includeGroup: bcGroup,
                  groupChatId: tg.chatId.trim() || undefined,
                }),
              });
              const body = await res.json().catch(() => ({}));
              if (!res.ok || body.ok === false) throw new Error(body.error || `Bridge menjawab HTTP ${res.status}`);
              setBcTitle('');
              setBcMsg('');
              return body;
            }, 'Pengumuman berhasil dikirim ke Telegram karyawan')}
          >
            Kirim Pengumuman
          </Button>
        </div>
      </Card>
    </div>
  );
}

function UsersTab() {
  const { user, employees, departments, deptName } = useHr();
  const { data, loading } = useCollection<LoginUserDoc>(COL.users);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<LoginUserDoc | null>(null);
  const [form, setForm] = useState({ displayName: '', email: '', password: '', role: 'ADMIN_HR' as Role, employeeId: '', departmentId: '' });
  const [editForm, setEditForm] = useState({ displayName: '', role: 'ADMIN_HR' as Role, employeeId: '', departmentId: '' });
  const { busy, run } = useAction();

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-slate-500">Kelola akun login HR &amp; Payroll. Hanya Owner yang dapat menambah, mengubah, atau menonaktifkan akun.</p>
        <Button icon={<UserPlus className="h-4 w-4" />} onClick={() => { setForm({ displayName: '', email: '', password: '', role: 'ADMIN_HR', employeeId: '', departmentId: '' }); setOpen(true); }}>Tambah Pengguna</Button>
      </div>
      <Card pad={false}>
        {loading ? <Spinner /> : (
          <Table>
            <thead><tr><Th>Nama</Th><Th>Email</Th><Th>Role</Th><Th>Tautan Karyawan</Th><Th>Status</Th><Th /></tr></thead>
            <tbody>
              {data.map((u) => {
                const emp = u.employeeId ? employees.find((e) => e.id === u.employeeId) : null;
                const active = u.active !== false;
                return (
                  <tr key={u.id} className="hover:bg-slate-50">
                    <Td className="font-medium text-slate-900">{u.displayName}</Td>
                    <Td className="text-sm text-slate-600">{u.email}</Td>
                    <Td><Badge tone={u.role === 'OWNER' ? 'blue' : 'gray'}>{ROLE_LABEL[u.role] ?? u.role}</Badge></Td>
                    <Td className="text-xs text-slate-500">{emp ? `${emp.fullName} (${deptName(emp.departmentId)})` : u.departmentId ? deptName(u.departmentId) : '—'}</Td>
                    <Td>{active ? <Badge tone="green">Aktif</Badge> : <Badge tone="red">Nonaktif</Badge>}</Td>
                    <Td right>
                      <div className="inline-flex items-center justify-end gap-1.5">
                        <Button
                          size="sm"
                          variant="secondary"
                          icon={<Pencil className="h-3.5 w-3.5" />}
                          onClick={() => {
                            setEditing(u);
                            setEditForm({ displayName: u.displayName, role: u.role, employeeId: u.employeeId ?? '', departmentId: u.departmentId ?? '' });
                          }}
                        >
                          Edit
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          icon={<KeyRound className="h-3.5 w-3.5" />}
                          loading={busy}
                          onClick={() => confirm(`Kirim link reset password ke ${u.email}?`) && run(() => sendUserPasswordReset(user, u.id, u.email), `Link reset password dikirim ke ${u.email}`)}
                        >
                          Reset PW
                        </Button>
                        {u.id !== user.uid && (
                          <Button size="sm" variant="secondary" loading={busy} onClick={() => run(() => updateLoginUser(user, u.id, { active: !active }), active ? 'Akun dinonaktifkan' : 'Akun diaktifkan')}>
                            {active ? 'Nonaktifkan' : 'Aktifkan'}
                          </Button>
                        )}
                      </div>
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        )}
      </Card>

      {editing && (
        <Modal
          open
          onClose={() => setEditing(null)}
          title="Edit Pengguna Login"
          subtitle={editing.email}
          footer={<><Button variant="secondary" onClick={() => setEditing(null)}>Batal</Button><Button loading={busy} onClick={async () => {
            const emp = editForm.employeeId ? employees.find((e) => e.id === editForm.employeeId) : null;
            const ok = await run(() => updateLoginUser(user, editing.id, {
              displayName: editForm.displayName,
              role: editing.id === user.uid ? editing.role : editForm.role,
              employeeId: emp?.id ?? null,
              departmentId: editForm.departmentId || emp?.departmentId || null,
            }).then(() => true), 'Data pengguna diperbarui');
            if (ok) setEditing(null);
          }}>Simpan Perubahan</Button></>}
        >
          <div className="space-y-4">
            <Field label="Nama" required><Input value={editForm.displayName} onChange={(e) => setEditForm({ ...editForm, displayName: e.target.value })} /></Field>
            <Field label="Email" hint="Email login Firebase Auth tidak diubah dari sini.">
              <Input value={editing.email} disabled />
            </Field>
            <Field label="Role / Peran" required hint={editing.id === user.uid ? 'Role akun yang sedang login tidak dapat diubah sendiri.' : undefined}>
              <Select disabled={editing.id === user.uid} value={editForm.role} onChange={(e) => setEditForm({ ...editForm, role: e.target.value as Role })}>
                {(Object.keys(ROLE_LABEL) as Role[]).map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
              </Select>
            </Field>
            <Field label="Tautkan ke Profil Karyawan (opsional)" hint="Disarankan untuk role Karyawan / Kepala Bagian agar absensi & slip gaji langsung terhubung.">
              <EmployeeSelect employees={employees} value={editForm.employeeId} onChange={(id) => {
                const emp = employees.find((e) => e.id === id);
                setEditForm({ ...editForm, employeeId: id, departmentId: emp?.departmentId ?? editForm.departmentId, displayName: editForm.displayName || emp?.fullName || '' });
              }} placeholder="— Tidak ditautkan —" />
            </Field>
            {editForm.role === 'KEPALA_BAGIAN' && (
              <Field label="Cakupan Departemen" hint="Kosongkan untuk melihat absensi semua departemen.">
                <Select value={editForm.departmentId} onChange={(e) => setEditForm({ ...editForm, departmentId: e.target.value })}>
                  <option value="">— Semua Departemen —</option>
                  {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                </Select>
              </Field>
            )}
          </div>
        </Modal>
      )}

      {open && (
        <Modal
          open
          onClose={() => setOpen(false)}
          title="Tambah Pengguna Login"
          footer={<><Button variant="secondary" onClick={() => setOpen(false)}>Batal</Button><Button loading={busy} onClick={async () => {
            const emp = form.employeeId ? employees.find((e) => e.id === form.employeeId) : null;
            const ok = await run(() => createLoginUser(user, {
              displayName: form.displayName,
              email: form.email,
              password: form.password,
              role: form.role,
              employeeId: emp?.id ?? null,
              departmentId: form.departmentId || emp?.departmentId || null,
            }).then(() => true), 'Pengguna berhasil dibuat');
            if (ok) setOpen(false);
          }}>Buat Akun</Button></>}
        >
          <div className="space-y-4">
            <Field label="Nama" required><Input value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.target.value })} placeholder="Mis. Siti Rahayu" /></Field>
            <Field label="Email" required><Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="nama@perusahaan.id" /></Field>
            <Field label="Password" required hint="Minimal 6 karakter."><Input type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} placeholder="••••••" /></Field>
            <Field label="Role" required>
              <Select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as Role })}>
                {(Object.keys(ROLE_LABEL) as Role[]).map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
              </Select>
            </Field>
            <Field label="Tautkan ke Profil Karyawan (opsional)" hint="Disarankan untuk role Karyawan / Kepala Bagian agar absensi & slip gaji langsung terhubung.">
              <EmployeeSelect employees={employees} value={form.employeeId} onChange={(id) => {
                const emp = employees.find((e) => e.id === id);
                setForm({ ...form, employeeId: id, departmentId: emp?.departmentId ?? form.departmentId, displayName: form.displayName || emp?.fullName || '' });
              }} placeholder="— Tidak ditautkan —" />
            </Field>
            {form.role === 'KEPALA_BAGIAN' && (
              <Field label="Cakupan Departemen" hint="Kosongkan untuk melihat absensi semua departemen.">
                <Select value={form.departmentId} onChange={(e) => setForm({ ...form, departmentId: e.target.value })}>
                  <option value="">— Semua Departemen —</option>
                  {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                </Select>
              </Field>
            )}
          </div>
        </Modal>
      )}
    </div>
  );
}
