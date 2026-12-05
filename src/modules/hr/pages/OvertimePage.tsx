import { useEffect, useMemo, useState } from 'react';
import { Check, Plus, ShieldCheck, X } from 'lucide-react';
import type { OvertimeRequest } from '../types';
import { getDayType } from '../engine/AttendanceEngine';
import { calculateOvertime, overtimeLimitWarnings, payableMinutes } from '../engine/OvertimeEngine';
import { wageOn } from '../engine/PayrollEngine';
import { formatDuration, todayWib } from '../engine/dateUtils';
import { createOvertime, decideOvertime, loadActualOvertime, plannedMinutesOf, verifyOvertime } from '../services/overtimeService';
import { COL } from '../services/db';
import { fmtDateId, fmtTime, idr } from '../utils/format';
import { useHr, useScoped } from '../hooks/HrProvider';
import { EmployeeSelect, HistoryTimeline, OvertimeStateBadge } from '../components/shared';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, Modal, PageHeader, Spinner, Table, Tabs, Td, Textarea, Th, useAction, useToast } from '@/components/ui';

type Tab = 'ALL' | 'PENDING' | 'VERIFY' | 'VERIFIED' | 'REJECTED';

export default function OvertimePage() {
  const { can, user, employeeById, settings, schedule, holidayMap } = useHr();
  const { data, loading } = useScoped<OvertimeRequest>(COL.overtime);
  const [tab, setTab] = useState<Tab>(user.role === 'OWNER' ? 'PENDING' : user.role === 'ADMIN_HR' ? 'VERIFY' : 'ALL');
  const [form, setForm] = useState(false);
  const [decide, setDecide] = useState<{ r: OvertimeRequest; d: 'APPROVED' | 'REJECTED' } | null>(null);
  const [verify, setVerify] = useState<OvertimeRequest | null>(null);
  const [detail, setDetail] = useState<OvertimeRequest | null>(null);
  const sorted = useMemo(() => [...data].sort((a, b) => b.date.localeCompare(a.date) || b.requestNo.localeCompare(a.requestNo)), [data]);
  const f: Record<Tab, (r: OvertimeRequest) => boolean> = {
    ALL: () => true,
    PENDING: (r) => r.status === 'PENDING',
    VERIFY: (r) => r.status === 'APPROVED' && r.verification === 'AWAITING',
    VERIFIED: (r) => r.status === 'APPROVED' && r.verification === 'VERIFIED',
    REJECTED: (r) => r.status === 'REJECTED' || r.verification === 'REJECTED',
  };
  const list = sorted.filter(f[tab]);
  const showPay = can('employee.wage');
  const estimate = (r: OvertimeRequest) => {
    const emp = employeeById.get(r.employeeId);
    if (!showPay || !emp?.hasCompensation) return null;
    const minutes = r.verification === 'VERIFIED' ? payableMinutes(r.verifiedMinutes ?? 0, r.plannedMinutes, settings) : r.plannedMinutes;
    return calculateOvertime({ dailyWage: wageOn(emp, r.date), dayType: getDayType(r.date, schedule, holidayMap), minutes, settings });
  };

  return (
    <>
      <PageHeader title="Lembur" subtitle="Alur: pengajuan → persetujuan Owner → fingerprint Overtime Start/End → verifikasi Admin → hitung otomatis → payroll mingguan." actions={can('overtime.request') && <Button icon={<Plus className="h-4 w-4" />} onClick={() => setForm(true)}>Ajukan Lembur</Button>} />
      <Alert tone="info" className="mb-4">Pulang lewat jam 21.00 <b>tidak otomatis lembur</b>. Hanya lembur yang disetujui Owner <i>dan</i> memiliki fingerprint Overtime Start &amp; End yang diverifikasi Admin yang masuk payroll.</Alert>
      <Tabs<Tab> value={tab} onChange={setTab} tabs={[{ key: 'ALL', label: 'Semua' }, { key: 'PENDING', label: 'Menunggu Persetujuan', count: data.filter(f.PENDING).length }, { key: 'VERIFY', label: 'Menunggu Verifikasi', count: data.filter(f.VERIFY).length }, { key: 'VERIFIED', label: 'Terverifikasi' }, { key: 'REJECTED', label: 'Ditolak' }]} />
      <Card pad={false}>
        {loading ? <Spinner /> : list.length === 0 ? <EmptyState title="Tidak ada data lembur" hint="Pengajuan lembur akan tampil di sini." /> : (
          <Table className="min-w-[820px]">
            <thead><tr><Th>No.</Th><Th>Karyawan</Th><Th>Tanggal</Th><Th>Rencana</Th><Th>Aktual (FP)</Th>{showPay && <Th right>Estimasi</Th>}<Th>Status</Th><Th /></tr></thead>
            <tbody>
              {list.map((r) => {
                const est = estimate(r);
                return (
                  <tr key={r.id} className="hover:bg-slate-50">
                    <Td className="font-mono text-xs">{r.requestNo}</Td>
                    <Td><p className="font-medium text-slate-900">{r.employeeName}</p><p className="text-xs text-slate-500">oleh {r.requestedByName}</p></Td>
                    <Td>{fmtDateId(r.date, true)}</Td>
                    <Td>{r.plannedStart}–{r.plannedEnd}<p className="text-xs text-slate-500">{formatDuration(r.plannedMinutes)}</p></Td>
                    <Td>{r.verification === 'VERIFIED' || r.actualStart ? <>{fmtTime(r.actualStart)}–{fmtTime(r.actualEnd)}<p className="text-xs text-emerald-700">dibayar {formatDuration(r.verifiedMinutes ?? 0)}</p></> : <span className="text-slate-300">—</span>}</Td>
                    {showPay && <Td right>{est ? <span title={est.basis}>{idr(est.total)}</span> : '—'}</Td>}
                    <Td><OvertimeStateBadge r={r} /></Td>
                    <Td right>
                      <div className="flex justify-end gap-1.5">
                        {r.status === 'PENDING' && can('overtime.approve') && <>
                          <Button size="sm" variant="success" icon={<Check className="h-3.5 w-3.5" />} onClick={() => setDecide({ r, d: 'APPROVED' })}>Setujui</Button>
                          <Button size="sm" variant="secondary" icon={<X className="h-3.5 w-3.5" />} onClick={() => setDecide({ r, d: 'REJECTED' })}>Tolak</Button>
                        </>}
                        {r.status === 'APPROVED' && r.verification !== 'VERIFIED' && can('overtime.verify') && <Button size="sm" icon={<ShieldCheck className="h-3.5 w-3.5" />} onClick={() => setVerify(r)}>Verifikasi</Button>}
                        <Button size="sm" variant="ghost" onClick={() => setDetail(r)}>Detail</Button>
                      </div>
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        )}
      </Card>
      {form && <OvertimeForm existing={data} onClose={() => setForm(false)} />}
      {decide && <DecideModal {...decide} onClose={() => setDecide(null)} />}
      {verify && <VerifyModal req={verify} onClose={() => setVerify(null)} />}
      <Modal open={!!detail} onClose={() => setDetail(null)} title="Detail Lembur" subtitle={detail ? `${detail.requestNo} · ${detail.employeeName}` : ''}>
        {detail && (
          <div className="space-y-4 text-sm">
            <p><b>Pekerjaan/alasan:</b> {detail.reason}</p>
            {detail.decisionNote && <p><b>Catatan Owner:</b> {detail.decisionNote}</p>}
            {detail.verifyNote && <p><b>Catatan verifikasi:</b> {detail.verifyNote}</p>}
            {(() => { const e = estimate(detail); return e && (
              <div className="rounded-lg bg-slate-50 p-3">
                <p className="mb-1 text-xs text-slate-500">{e.basis}</p>
                {e.segments.map((s) => <p key={s.label}>{formatDuration(s.minutes)} · {s.label} = <b>{idr(s.amount)}</b></p>)}
                <p className="mt-1 font-semibold">Total {idr(e.total)} {detail.verification !== 'VERIFIED' && <Badge tone="amber">estimasi</Badge>}</p>
              </div>
            ); })()}
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Histori persetujuan</p>
            <HistoryTimeline items={detail.history} />
          </div>
        )}
      </Modal>
    </>
  );
}

function OvertimeForm({ existing, onClose }: { existing: OvertimeRequest[]; onClose: () => void }) {
  const { user, employees, settings, schedule, holidayMap } = useHr();
  const self = user.role === 'EMPLOYEE';
  const [f, setF] = useState({ employeeId: self ? user.employeeId ?? '' : '', date: todayWib(), plannedStart: '21:00', plannedEnd: '23:00', reason: '' });
  const { busy, run } = useAction();
  const toast = useToast();
  const minutes = plannedMinutesOf(f.plannedStart, f.plannedEnd);
  const dayType = getDayType(f.date, schedule, holidayMap);
  const warnings = f.employeeId ? overtimeLimitWarnings({ employeeId: f.employeeId, date: f.date, plannedMinutes: minutes, dayType, existing, settings }) : [];
  return (
    <Modal open onClose={onClose} title="Ajukan Lembur" subtitle="Menunggu persetujuan Owner sebelum dapat dilaksanakan"
      footer={<><Button variant="secondary" onClick={onClose}>Batal</Button><Button loading={busy} onClick={async () => {
        const r = await run(() => createOvertime(user, f), 'Pengajuan lembur dikirim ke Owner');
        if (r) { r.warnings.forEach((w) => toast.info(w)); onClose(); }
      }}>Kirim Pengajuan</Button></>}>
      <div className="space-y-4">
        <Field label="Karyawan" required><EmployeeSelect employees={employees} value={f.employeeId} onChange={(v) => setF({ ...f, employeeId: v })} disabled={self} /></Field>
        <div className="grid grid-cols-3 gap-3">
          <Field label="Tanggal" required className="col-span-3 sm:col-span-1"><Input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
          <Field label="Mulai" required><Input type="time" value={f.plannedStart} onChange={(e) => setF({ ...f, plannedStart: e.target.value })} /></Field>
          <Field label="Selesai" required><Input type="time" value={f.plannedEnd} onChange={(e) => setF({ ...f, plannedEnd: e.target.value })} /></Field>
        </div>
        <Field label="Pekerjaan / alasan lembur" required><Textarea value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
        <div className="rounded-lg bg-slate-50 p-3 text-sm">
          Durasi rencana <b>{formatDuration(minutes)}</b> · tarif <Badge tone={dayType === 'WORKDAY' ? 'blue' : 'purple'}>{dayType === 'WORKDAY' ? 'Hari kerja' : dayType === 'HOLIDAY' ? 'Libur resmi' : 'Hari istirahat mingguan'}</Badge>
        </div>
        {warnings.map((w) => <Alert key={w} tone="warning">{w}</Alert>)}
      </div>
    </Modal>
  );
}

function DecideModal({ r, d, onClose }: { r: OvertimeRequest; d: 'APPROVED' | 'REJECTED'; onClose: () => void }) {
  const { user } = useHr();
  const [note, setNote] = useState('');
  const { busy, run } = useAction();
  return (
    <Modal open onClose={onClose} size="sm" title={d === 'APPROVED' ? 'Setujui Lembur' : 'Tolak Lembur'} subtitle={`${r.employeeName} · ${fmtDateId(r.date)} · ${r.plannedStart}–${r.plannedEnd}`}
      footer={<><Button variant="secondary" onClick={onClose}>Batal</Button><Button variant={d === 'APPROVED' ? 'success' : 'danger'} loading={busy} onClick={async () => (await run(() => decideOvertime(user, r, d, note).then(() => true), d === 'APPROVED' ? 'Lembur disetujui' : 'Lembur ditolak')) && onClose()}>{d === 'APPROVED' ? 'Setujui' : 'Tolak'}</Button></>}>
      <p className="mb-3 text-sm text-slate-600">“{r.reason}” — diajukan {r.requestedByName}</p>
      <Field label={d === 'APPROVED' ? 'Catatan (opsional)' : 'Alasan penolakan'} required={d === 'REJECTED'}><Textarea value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      {d === 'APPROVED' && <p className="mt-3 text-xs text-slate-500">Pembayaran dibatasi maksimal {formatDuration(r.plannedMinutes)} (durasi yang disetujui).</p>}
    </Modal>
  );
}

function VerifyModal({ req, onClose }: { req: OvertimeRequest; onClose: () => void }) {
  const { user, settings } = useHr();
  const [actual, setActual] = useState<{ otStart: string | null; otEnd: string | null; otMinutes: number } | null>(null);
  const [minutes, setMinutes] = useState('');
  const [note, setNote] = useState('');
  const { busy, run } = useAction();
  useEffect(() => {
    loadActualOvertime(req, user).then((a) => { setActual(a); setMinutes(String(Math.min(a.otMinutes, req.plannedMinutes))); }).catch(() => setActual({ otStart: null, otEnd: null, otMinutes: 0 }));
  }, [req, user]);
  const complete = !!actual?.otStart && !!actual?.otEnd;
  return (
    <Modal open onClose={onClose} title="Verifikasi Durasi Lembur" subtitle={`${req.employeeName} · ${fmtDateId(req.date)} · ${req.requestNo}`}
      footer={<>
        <Button variant="secondary" onClick={onClose}>Batal</Button>
        <Button variant="danger" loading={busy} onClick={async () => (await run(() => verifyOvertime(user, req, { action: 'REJECT', note }).then(() => true), 'Verifikasi ditolak')) && onClose()}>Tolak</Button>
        <Button variant="success" loading={busy} disabled={!complete} onClick={async () => (await run(() => verifyOvertime(user, req, { action: 'VERIFY', verifiedMinutes: Number(minutes), note }).then(() => true), 'Lembur terverifikasi — masuk payroll')) && onClose()}>Verifikasi</Button>
      </>}>
      {!actual ? <Spinner label="Membaca log fingerprint…" /> : (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 text-sm">
            <div className="rounded-lg bg-slate-50 p-3"><p className="text-xs text-slate-500">Disetujui Owner</p><p className="font-semibold">{req.plannedStart}–{req.plannedEnd}</p><p className="text-xs text-slate-500">{formatDuration(req.plannedMinutes)}</p></div>
            <div className="rounded-lg bg-slate-50 p-3"><p className="text-xs text-slate-500">Fingerprint aktual</p><p className="font-semibold">{actual.otStart ? fmtTime(actual.otStart) : '—'}–{actual.otEnd ? fmtTime(actual.otEnd) : '—'}</p><p className="text-xs text-slate-500">{formatDuration(actual.otMinutes)}</p></div>
          </div>
          {!complete && <Alert tone="warning">Overtime Start dan/atau Overtime End belum tercatat. Minta karyawan melapor, atau Admin dapat memasukkan log manual / koreksi absensi, lalu buka ulang dialog ini.</Alert>}
          {complete && (
            <>
              <Field label="Durasi dibayar (menit)" hint={`Maks. ${actual.otMinutes} menit (fingerprint). Dibayar maksimal ${req.plannedMinutes} menit (disetujui); minimum ${settings.overtime.minMinutes} menit.`}><Input type="number" min={1} max={actual.otMinutes} value={minutes} onChange={(e) => setMinutes(e.target.value)} /></Field>
              {Number(minutes) > req.plannedMinutes && <Alert tone="warning">Melebihi durasi yang disetujui — kelebihan {formatDuration(Number(minutes) - req.plannedMinutes)} tidak akan dibayar (kebijakan batas persetujuan aktif).</Alert>}
            </>
          )}
          <Field label="Catatan verifikasi" required><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Mis. sesuai log fingerprint OT Start/End" /></Field>
        </div>
      )}
    </Modal>
  );
}
