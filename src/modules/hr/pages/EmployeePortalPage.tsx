import { useEffect, useState } from 'react';
import { Boxes, CalendarOff, CheckCircle2, Clock, FileUp, History, Send, Timer } from 'lucide-react';
import { LEAVE_SUBTYPES, leaveDef } from '../constants';
import { todayWib } from '../engine/dateUtils';
import { fetchPortalRequests, getPortalByToken, submitPortalLeave, submitPortalOvertime, type EmployeePortal } from '../services/portalService';
import { uploadFile } from '../services/uploadService';
import type { LeaveRequest, LeaveSubType, OvertimeRequest } from '../types';
import { fmtDateId } from '../utils/format';
import { Alert, Badge, Button, Card, Field, Input, Select, Spinner, Tabs, Textarea, useAction } from '@/components/ui';

type PortalTab = 'leave' | 'overtime' | 'history';

interface SavedIds {
  leaves: string[];
  overtimes: string[];
}

function loadSaved(token: string): SavedIds {
  try {
    const raw = localStorage.getItem(`hmp_portal_${token}`);
    if (raw) {
      const p = JSON.parse(raw) as Partial<SavedIds>;
      return { leaves: Array.isArray(p.leaves) ? p.leaves : [], overtimes: Array.isArray(p.overtimes) ? p.overtimes : [] };
    }
  } catch {
    // Abaikan error localStorage
  }
  return { leaves: [], overtimes: [] };
}

function saveId(token: string, kind: 'leaves' | 'overtimes', id: string) {
  const cur = loadSaved(token);
  const next = { ...cur, [kind]: [id, ...cur[kind].filter((x) => x !== id)].slice(0, 30) };
  try {
    localStorage.setItem(`hmp_portal_${token}`, JSON.stringify(next));
  } catch {
    // Abaikan error localStorage
  }
  return next;
}

const STATUS_BADGE: Record<string, { label: string; tone: 'amber' | 'green' | 'red' }> = {
  PENDING: { label: 'Menunggu', tone: 'amber' },
  APPROVED: { label: 'Disetujui', tone: 'green' },
  REJECTED: { label: 'Ditolak', tone: 'red' },
};

export default function EmployeePortalPage({ token }: { token: string }) {
  const [portal, setPortal] = useState<EmployeePortal | null | undefined>(undefined);
  const [tab, setTab] = useState<PortalTab>('leave');
  const [saved, setSaved] = useState<SavedIds>(() => loadSaved(token));
  const [history, setHistory] = useState<{ leaves: LeaveRequest[]; overtimes: OvertimeRequest[] }>({ leaves: [], overtimes: [] });
  const [loadingHist, setLoadingHist] = useState(false);

  const today = todayWib();
  const [leaveForm, setLeaveForm] = useState<{ subType: LeaveSubType; startDate: string; endDate: string; reason: string; attachmentUrl: string | null; attachmentName: string | null }>({
    subType: 'SAKIT_SURAT_DOKTER',
    startDate: today,
    endDate: today,
    reason: '',
    attachmentUrl: null,
    attachmentName: null,
  });
  const [otForm, setOtForm] = useState({ date: today, plannedStart: '18:00', plannedEnd: '20:00', reason: '' });
  const [uploading, setUploading] = useState(false);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const { busy, run } = useAction();

  useEffect(() => {
    setPortal(undefined);
    getPortalByToken(token).then(setPortal).catch(() => setPortal(null));
  }, [token]);

  useEffect(() => {
    if (tab !== 'history' || !portal) return;
    setLoadingHist(true);
    fetchPortalRequests(saved.leaves, saved.overtimes)
      .then(setHistory)
      .finally(() => setLoadingHist(false));
  }, [tab, portal, saved]);

  if (portal === undefined) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 p-4">
        <Spinner label="Memeriksa link karyawan…" />
      </div>
    );
  }

  if (!portal) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 p-4">
        <Card className="max-w-md space-y-3 text-center">
          <Alert tone="error" title="Link tidak valid atau sudah dinonaktifkan">
            Hubungi Admin HR atau Owner untuk mendapatkan link pengajuan baru.
          </Alert>
        </Card>
      </div>
    );
  }

  const needsAtt = leaveDef(leaveForm.subType).needsAttachment;

  return (
    <div className="min-h-screen bg-slate-50 pb-12">
      <header className="bg-navy-900 px-4 py-4 text-white shadow">
        <div className="mx-auto flex max-w-xl items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-kraft-500 text-navy-900"><Boxes className="h-5 w-5" /></div>
          <div className="min-w-0 flex-1">
            <p className="text-xs text-slate-300">Portal Pengajuan Karyawan · HOMYPACK</p>
            <h1 className="truncate text-base font-bold">{portal.employeeName} <span className="font-mono text-xs font-normal text-kraft-300">({portal.employeeCode})</span></h1>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-xl space-y-4 p-4">
        {successMsg && (
          <Alert tone="success" title="Pengajuan terkirim">
            <div className="flex items-center gap-2"><CheckCircle2 className="h-4 w-4 shrink-0" /><span>{successMsg}</span></div>
          </Alert>
        )}

        <Tabs<PortalTab>
          value={tab}
          onChange={(t) => { setSuccessMsg(null); setTab(t); }}
          tabs={[
            { key: 'leave', label: 'Izin / Sakit / Cuti' },
            { key: 'overtime', label: 'Ajukan Lembur' },
            { key: 'history', label: 'Riwayat Saya', count: saved.leaves.length + saved.overtimes.length },
          ]}
        />

        {tab === 'leave' && (
          <Card className="space-y-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <CalendarOff className="h-4 w-4 text-navy-700" /> Form Pengajuan Izin / Sakit / Tidak Masuk
            </div>
            <Field label="Jenis pengajuan" required>
              <Select value={leaveForm.subType} onChange={(e) => setLeaveForm({ ...leaveForm, subType: e.target.value as LeaveSubType })}>
                {LEAVE_SUBTYPES.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
              </Select>
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Tanggal mulai" required><Input type="date" value={leaveForm.startDate} onChange={(e) => setLeaveForm({ ...leaveForm, startDate: e.target.value, endDate: e.target.value > leaveForm.endDate ? e.target.value : leaveForm.endDate })} /></Field>
              <Field label="Tanggal selesai" required><Input type="date" value={leaveForm.endDate} min={leaveForm.startDate} onChange={(e) => setLeaveForm({ ...leaveForm, endDate: e.target.value })} /></Field>
            </div>
            <Field label="Alasan / keterangan" required>
              <Textarea rows={3} value={leaveForm.reason} onChange={(e) => setLeaveForm({ ...leaveForm, reason: e.target.value })} placeholder="Jelaskan alasan tidak masuk / izin / sakit…" />
            </Field>
            <Field label={needsAtt ? 'Foto surat dokter / bukti (wajib)' : 'Lampiran foto (opsional)'} required={needsAtt}>
              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50">
                  <FileUp className="h-4 w-4" /> {uploading ? 'Mengunggah…' : 'Pilih Foto / Surat'}
                  <input type="file" accept="image/jpeg,image/png,image/webp" className="hidden" disabled={uploading} onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    setUploading(true);
                    try {
                      const res = await uploadFile(f, 'leave');
                      setLeaveForm((x) => ({ ...x, attachmentUrl: res.url, attachmentName: res.name }));
                    } catch (err) {
                      alert((err as Error).message);
                    } finally {
                      setUploading(false);
                      e.target.value = '';
                    }
                  }} />
                </label>
                {leaveForm.attachmentName && <span className="text-xs text-emerald-700">{leaveForm.attachmentName}</span>}
              </div>
            </Field>
            <Button
              className="w-full"
              icon={<Send className="h-4 w-4" />}
              loading={busy}
              disabled={uploading}
              onClick={async () => {
                const id = await run(() => submitPortalLeave(token, leaveForm), 'Pengajuan izin terkirim');
                if (id) {
                  setSaved(saveId(token, 'leaves', id));
                  setSuccessMsg(`Pengajuan ${leaveDef(leaveForm.subType).label} (${fmtDateId(leaveForm.startDate)}–${fmtDateId(leaveForm.endDate)}) berhasil dikirim dan menunggu persetujuan Admin/Owner.`);
                  setLeaveForm({ subType: leaveForm.subType, startDate: today, endDate: today, reason: '', attachmentUrl: null, attachmentName: null });
                }
              }}
            >
              Kirim Pengajuan
            </Button>
          </Card>
        )}

        {tab === 'overtime' && (
          <Card className="space-y-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <Timer className="h-4 w-4 text-navy-700" /> Form Pengajuan Lembur
            </div>
            <Field label="Tanggal lembur" required><Input type="date" value={otForm.date} onChange={(e) => setOtForm({ ...otForm, date: e.target.value })} /></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Jam mulai (WIB)" required><Input type="time" value={otForm.plannedStart} onChange={(e) => setOtForm({ ...otForm, plannedStart: e.target.value })} /></Field>
              <Field label="Jam selesai (WIB)" required><Input type="time" value={otForm.plannedEnd} onChange={(e) => setOtForm({ ...otForm, plannedEnd: e.target.value })} /></Field>
            </div>
            <Field label="Pekerjaan / alasan lembur" required>
              <Textarea rows={3} value={otForm.reason} onChange={(e) => setOtForm({ ...otForm, reason: e.target.value })} placeholder="Contoh: Menyelesaikan target packing pesanan…" />
            </Field>
            <Alert tone="info">Pengajuan lembur harus disetujui Owner terlebih dahulu, lalu tap di mesin saat mulai &amp; selesai lembur.</Alert>
            <Button
              className="w-full"
              icon={<Send className="h-4 w-4" />}
              loading={busy}
              onClick={async () => {
                const res = await run(() => submitPortalOvertime(token, otForm), 'Pengajuan lembur terkirim');
                if (res) {
                  setSaved(saveId(token, 'overtimes', res.id));
                  setSuccessMsg(`Pengajuan lembur ${res.requestNo} (${fmtDateId(otForm.date)} ${otForm.plannedStart}–${otForm.plannedEnd}) berhasil dikirim ke Owner.`);
                  setOtForm({ date: today, plannedStart: otForm.plannedStart, plannedEnd: otForm.plannedEnd, reason: '' });
                }
              }}
            >
              Kirim Pengajuan Lembur
            </Button>
          </Card>
        )}

        {tab === 'history' && (
          <Card className="space-y-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <History className="h-4 w-4 text-navy-700" /> Pengajuan dari Perangkat Ini
            </div>
            {loadingHist ? <Spinner /> : history.leaves.length === 0 && history.overtimes.length === 0 ? (
              <p className="text-sm text-slate-500">Belum ada pengajuan yang dikirim dari browser HP ini.</p>
            ) : (
              <div className="space-y-2">
                {history.leaves.map((l) => {
                  const st = STATUS_BADGE[l.status] ?? { label: l.status, tone: 'amber' as const };
                  return (
                    <div key={l.id} className="rounded-lg border border-slate-200 p-3 text-sm">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900">{leaveDef(l.subType).label}</span>
                        <Badge tone={st.tone}>{st.label}</Badge>
                      </div>
                      <p className="text-xs text-slate-500">{fmtDateId(l.startDate)} – {fmtDateId(l.endDate)} ({l.workingDays} hari kerja)</p>
                      <p className="mt-1 text-xs text-slate-700">{l.reason}</p>
                      {l.decisionNote && <p className="mt-1 text-xs text-slate-500">Catatan: {l.decisionNote}</p>}
                    </div>
                  );
                })}
                {history.overtimes.map((o) => {
                  const st = STATUS_BADGE[o.status] ?? { label: o.status, tone: 'amber' as const };
                  return (
                    <div key={o.id} className="rounded-lg border border-slate-200 p-3 text-sm">
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-1.5 font-semibold text-slate-900"><Clock className="h-3.5 w-3.5" /> Lembur {fmtDateId(o.date)}</span>
                        <Badge tone={st.tone}>{st.label}</Badge>
                      </div>
                      <p className="text-xs text-slate-500">{o.plannedStart}–{o.plannedEnd} · {o.requestNo}</p>
                      <p className="mt-1 text-xs text-slate-700">{o.reason}</p>
                      {o.decisionNote && <p className="mt-1 text-xs text-slate-500">Catatan: {o.decisionNote}</p>}
                    </div>
                  );
                })}
              </div>
            )}
          </Card>
        )}
      </main>
    </div>
  );
}
