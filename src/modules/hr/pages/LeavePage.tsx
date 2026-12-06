import { useEffect, useMemo, useState } from 'react';
import { Check, ExternalLink, Plus, X } from 'lucide-react';
import type { LeaveRequest, LeaveSubType, LeaveType } from '../types';
import { LEAVE_SUBTYPES, DAY_SHORT, leaveDef } from '../constants';
import { resolveLeavePay, type LeavePayResolution } from '../engine/LeaveEngine';
import { daysBetween, dowOf, monthDates, mondayOf, todayWib } from '../engine/dateUtils';
import { createLeave, decideLeave, previewLeavePay } from '../services/leaveService';
import { COL } from '../services/db';
import { fmtDateId, idr } from '../utils/format';
import { useHr, useScoped } from '../hooks/HrProvider';
import { EmployeeSelect, FileInput, HistoryTimeline, PeriodNav } from '../components/shared';
import { Alert, ApprovalBadge, Badge, Button, Card, EmptyState, Field, Input, Modal, PageHeader, Pagination, Select, Spinner, Table, Tabs, Td, Textarea, Th, useAction, usePagination } from '@/components/ui';
import { cn } from '@/utils/cn';

type Tab = 'PENDING' | 'APPROVED' | 'REJECTED' | 'ALL' | 'CALENDAR';
const TYPE_TONE = { SAKIT: 'blue', IZIN: 'purple', CUTI: 'orange' } as const;
const TYPE_LABEL: Record<LeaveType, string> = { SAKIT: 'Sakit', IZIN: 'Izin', CUTI: 'Cuti' };

export default function LeavePage() {
  const { can, user } = useHr();
  const { data, loading } = useScoped<LeaveRequest>(COL.leaves);
  const [tab, setTab] = useState<Tab>('PENDING');
  const [form, setForm] = useState(false);
  const [decide, setDecide] = useState<LeaveRequest | null>(null);
  const [detail, setDetail] = useState<LeaveRequest | null>(null);
  const sorted = useMemo(() => [...data].sort((a, b) => b.startDate.localeCompare(a.startDate)), [data]);
  const list = useMemo(() => (tab === 'ALL' || tab === 'CALENDAR' ? sorted : sorted.filter((l) => l.status === tab)), [sorted, tab]);
  const pg = usePagination(list, 10);
  const personal = user.role === 'EMPLOYEE';

  return (
    <>
      <PageHeader title={personal ? 'Izin, Sakit & Cuti Saya' : 'Izin, Sakit & Cuti'} subtitle="Hak upah mengikuti jenis ketidakhadiran dan UU Ketenagakerjaan — tidak semua izin/sakit otomatis tidak dibayar." actions={can('leave.request') && <Button icon={<Plus className="h-4 w-4" />} onClick={() => setForm(true)}>Buat Pengajuan</Button>} />
      <Tabs<Tab> value={tab} onChange={setTab} tabs={[{ key: 'PENDING', label: 'Menunggu', count: data.filter((l) => l.status === 'PENDING').length }, { key: 'APPROVED', label: 'Disetujui' }, { key: 'REJECTED', label: 'Ditolak' }, { key: 'ALL', label: 'Riwayat' }, { key: 'CALENDAR', label: 'Kalender' }]} />
      {tab === 'CALENDAR' ? <LeaveCalendar data={data} /> : (
        <Card pad={false}>
          {loading ? <Spinner /> : list.length === 0 ? <EmptyState title="Tidak ada pengajuan" hint="Pengajuan izin, sakit, dan cuti akan tampil di sini." /> : (
            <>
              <Table className="min-w-[760px]">
                <thead><tr><Th>Karyawan</Th><Th>Jenis</Th><Th>Tanggal</Th><Th className="text-center">Hari Kerja</Th><Th className="text-center">Hak Upah</Th><Th>Bukti</Th><Th>Status</Th><Th /></tr></thead>
                <tbody>
                  {pg.sliced.map((l) => (
                    <tr key={l.id} className="hover:bg-slate-50">
                      <Td><p className="font-medium text-slate-900">{l.employeeName}</p><p className="text-xs text-slate-500">{l.employeeId}</p></Td>
                      <Td><Badge tone={TYPE_TONE[l.type]}>{TYPE_LABEL[l.type]}</Badge><p className="mt-0.5 text-xs text-slate-500">{leaveDef(l.subType).label}</p></Td>
                      <Td>{l.startDate === l.endDate ? fmtDateId(l.startDate) : `${fmtDateId(l.startDate)} – ${fmtDateId(l.endDate)}`}</Td>
                      <Td className="text-center">{l.workingDays}</Td>
                      <Td className="text-center">{l.status === 'APPROVED' ? <span className={l.paidDays === l.workingDays ? 'font-medium text-emerald-700' : 'font-medium text-amber-700'}>{l.paidDays} hari</span> : '—'}</Td>
                      <Td>{l.attachmentUrl ? <a href={l.attachmentUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-sky-700 hover:underline"><ExternalLink className="h-3 w-3" />{l.attachmentName ?? 'Lihat'}</a> : <span className="text-slate-300">—</span>}</Td>
                      <Td><ApprovalBadge status={l.status} /></Td>
                      <Td right>
                        <div className="flex justify-end gap-1.5">
                          {l.status === 'PENDING' && can('leave.decide') && <Button size="sm" onClick={() => setDecide(l)}>Proses</Button>}
                          <Button size="sm" variant="ghost" onClick={() => setDetail(l)}>Detail</Button>
                        </div>
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
              <Pagination page={pg.page} total={pg.total} pageSize={pg.pageSize} onChange={pg.setPage} />
            </>
          )}
        </Card>
      )}
      {form && <LeaveForm onClose={() => setForm(false)} />}
      {decide && <DecideModal req={decide} onClose={() => setDecide(null)} />}
      <Modal open={!!detail} onClose={() => setDetail(null)} title="Detail Pengajuan" subtitle={detail ? `${detail.employeeName} · ${leaveDef(detail.subType).label}` : ''}>
        {detail && (
          <div className="space-y-4 text-sm">
            <p><b>Alasan:</b> {detail.reason}</p>
            <p className="text-slate-600"><b>Dasar hak upah:</b> {detail.payBasis ?? leaveDef(detail.subType).legalBasis}</p>
            {detail.paidByDate && (
              <div className="flex flex-wrap gap-1.5">{Object.entries(detail.paidByDate).map(([d, p]) => <span key={d} className={cn('rounded-md px-2 py-1 text-xs', p === 100 ? 'bg-emerald-50 text-emerald-700' : p > 0 ? 'bg-amber-50 text-amber-700' : 'bg-slate-100 text-slate-500')}>{fmtDateId(d)} · {p}%</span>)}</div>
            )}
            {detail.decisionNote && <p className="text-slate-600"><b>Catatan keputusan:</b> {detail.decisionNote}</p>}
            {detail.attachmentUrl?.startsWith('data:image') && <img src={detail.attachmentUrl} alt="Bukti" className="max-h-64 rounded-lg border border-slate-200" />}
            <HistoryTimeline items={detail.history} />
          </div>
        )}
      </Modal>
    </>
  );
}

function LeaveForm({ onClose }: { onClose: () => void }) {
  const { user, employees, settings, schedule, holidayMap, can } = useHr();
  const self = user.role === 'EMPLOYEE';
  const today = todayWib();
  const [f, setF] = useState({ employeeId: self ? user.employeeId ?? '' : '', type: 'SAKIT' as LeaveType, subType: 'SAKIT_SURAT_DOKTER' as LeaveSubType, startDate: today, endDate: today, reason: '' });
  const [att, setAtt] = useState<{ url: string; name: string } | null>(null);
  const { busy, run } = useAction();
  const def = leaveDef(f.subType);
  const emp = employees.find((e) => e.id === f.employeeId);
  const preview = useMemo(() => (f.endDate >= f.startDate ? resolveLeavePay({ subType: f.subType, startDate: f.startDate, endDate: f.endDate, settings, schedule, holidays: holidayMap, hasAttachment: !!att, employeeStartDate: emp?.startDate }) : null), [f, settings, schedule, holidayMap, att, emp]);
  const setType = (t: LeaveType) => setF({ ...f, type: t, subType: LEAVE_SUBTYPES.find((l) => l.type === t)!.key });

  return (
    <Modal open onClose={onClose} title="Pengajuan Izin / Sakit / Cuti"
      footer={<><Button variant="secondary" onClick={onClose}>Batal</Button><Button loading={busy} onClick={async () => (await run(() => createLeave(user, { ...f, attachmentUrl: att?.url ?? null, attachmentName: att?.name ?? null }).then(() => true), 'Pengajuan dikirim')) && onClose()}>Kirim Pengajuan</Button></>}>
      <div className="space-y-4">
        <Field label="Karyawan" required><EmployeeSelect employees={employees} value={f.employeeId} onChange={(v) => setF({ ...f, employeeId: v })} disabled={self} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Kategori" required><Select value={f.type} onChange={(e) => setType(e.target.value as LeaveType)}><option value="SAKIT">Sakit</option><option value="IZIN">Izin</option><option value="CUTI">Cuti</option></Select></Field>
          <Field label="Jenis" required><Select value={f.subType} onChange={(e) => setF({ ...f, subType: e.target.value as LeaveSubType })}>{LEAVE_SUBTYPES.filter((l) => l.type === f.type).map((l) => <option key={l.key} value={l.key}>{l.label}</option>)}</Select></Field>
          <Field label="Mulai" required><Input type="date" value={f.startDate} onChange={(e) => setF({ ...f, startDate: e.target.value, endDate: e.target.value > f.endDate ? e.target.value : f.endDate })} /></Field>
          <Field label="Selesai" required><Input type="date" min={f.startDate} value={f.endDate} onChange={(e) => setF({ ...f, endDate: e.target.value })} /></Field>
        </div>
        <Field label="Alasan" required><Textarea value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
        <Field label={`Bukti pendukung${def.needsAttachment ? '' : ' (opsional)'}`} required={def.needsAttachment} hint="Foto/scan surat dokter (JPG, PNG, PDF; maks. 5 MB)"><FileInput folder="leave" onUploaded={(r) => setAtt(r)} label="Unggah bukti" /></Field>
        <Alert tone="info" title="Dasar hak upah">{def.legalBasis}</Alert>
        {preview && (
          <div className="rounded-lg bg-slate-50 p-3 text-sm">
            <p><b>{preview.workingDates.length}</b> hari kerja terpengaruh · estimasi hak upah <b>{Number(preview.paidDays.toFixed(2))}</b> hari{can('employee.wage') && emp?.dailyWage ? ` (± ${idr(preview.paidDays * emp.dailyWage)})` : ''}</p>
            {preview.warnings.map((w) => <p key={w} className="mt-1 text-xs text-amber-700">⚠ {w}</p>)}
            <p className="mt-1 text-xs text-slate-500">Nilai final ditetapkan saat persetujuan.</p>
          </div>
        )}
      </div>
    </Modal>
  );
}

function DecideModal({ req, onClose }: { req: LeaveRequest; onClose: () => void }) {
  const { user } = useHr();
  const [override, setOverride] = useState('');
  const [note, setNote] = useState('');
  const [res, setRes] = useState<LeavePayResolution | null>(null);
  const { busy, run } = useAction();
  useEffect(() => {
    let alive = true;
    previewLeavePay(req, override === '' ? null : Number(override)).then((r) => alive && setRes(r)).catch(() => undefined);
    return () => { alive = false; };
  }, [req, override]);
  return (
    <Modal open onClose={onClose} size="lg" title="Proses Pengajuan" subtitle={`${req.employeeName} · ${leaveDef(req.subType).label} · ${fmtDateId(req.startDate)} – ${fmtDateId(req.endDate)}`}
      footer={<>
        <Button variant="secondary" onClick={onClose}>Batal</Button>
        <Button variant="danger" icon={<X className="h-4 w-4" />} loading={busy} onClick={async () => (await run(() => decideLeave(user, req, 'REJECTED', { note }).then(() => true), 'Pengajuan ditolak')) && onClose()}>Tolak</Button>
        <Button variant="success" icon={<Check className="h-4 w-4" />} loading={busy} onClick={async () => (await run(() => decideLeave(user, req, 'APPROVED', { note, overridePercent: override === '' ? null : Number(override) }).then(() => true), 'Pengajuan disetujui')) && onClose()}>Setujui</Button>
      </>}>
      <div className="space-y-4 text-sm">
        <p><b>Alasan:</b> {req.reason}</p>
        {req.attachmentUrl ? (
          <div>
            <p className="mb-1 font-medium">Bukti:</p>
            {req.attachmentUrl.startsWith('data:image') ? <img src={req.attachmentUrl} alt="Bukti" className="max-h-52 rounded-lg border border-slate-200" /> : <a href={req.attachmentUrl} target="_blank" rel="noreferrer" className="text-sky-700 underline">{req.attachmentName ?? 'Buka berkas'}</a>}
          </div>
        ) : <Alert tone="warning">Tidak ada bukti terlampir.</Alert>}
        {res ? (
          <div>
            <p className="mb-1.5 font-medium">Hak upah yang akan ditetapkan</p>
            <p className="mb-2 text-xs text-slate-500">{res.basis}</p>
            <div className="flex flex-wrap gap-1.5">{res.workingDates.map((d) => <span key={d} className={cn('rounded-md px-2 py-1 text-xs', res.byDate[d] === 100 ? 'bg-emerald-50 text-emerald-700' : res.byDate[d] > 0 ? 'bg-amber-50 text-amber-700' : 'bg-slate-100 text-slate-500')}>{fmtDateId(d)} · {res.byDate[d]}%</span>)}</div>
            <p className="mt-2 font-medium">Total: {Number(res.paidDays.toFixed(2))} dari {res.workingDates.length} hari kerja dibayar</p>
            {res.warnings.map((w) => <p key={w} className="mt-1 text-xs text-amber-700">⚠ {w}</p>)}
          </div>
        ) : <Spinner label="Menghitung hak upah…" />}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Tetapkan manual persentase upah (opsional)" hint="Kosongkan untuk memakai ketentuan baku. Wajib disertai catatan."><Input type="number" min={0} max={100} value={override} onChange={(e) => setOverride(e.target.value)} placeholder="mis. 100" /></Field>
          <Field label="Catatan keputusan" hint="Wajib bila menolak / menetapkan manual"><Input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        </div>
      </div>
    </Modal>
  );
}

function LeaveCalendar({ data }: { data: LeaveRequest[] }) {
  const { today, schedule, holidayMap } = useHr();
  const [month, setMonth] = useState(today.slice(0, 7));
  const dates = monthDates(month);
  const offset = (dowOf(dates[0]) + 6) % 7; // Senin = 0
  const byDate = useMemo(() => {
    const m = new Map<string, LeaveRequest[]>();
    data.filter((l) => l.status !== 'REJECTED').forEach((l) => daysBetween(l.startDate, l.endDate).forEach((d) => d.startsWith(month) && (m.get(d) ?? m.set(d, []).get(d)!).push(l)));
    return m;
  }, [data, month]);
  const cells: (string | null)[] = [...Array(offset).fill(null), ...dates];
  return (
    <div className="space-y-3">
      <PeriodNav mode="month" value={month} onChange={setMonth} />
      <Card pad={false} className="overflow-hidden">
        <div className="grid grid-cols-7 border-b border-slate-200 bg-slate-50 text-center text-xs font-semibold uppercase text-slate-500">
          {[1, 2, 3, 4, 5, 6, 0].map((i) => <div key={i} className="py-2">{DAY_SHORT[i]}</div>)}
        </div>
        <div className="grid grid-cols-7">
          {cells.map((d, i) => {
            const items = d ? byDate.get(d) ?? [] : [];
            const off = d && (!schedule.workDays.includes(dowOf(d)) || holidayMap.has(d));
            return (
              <div key={i} className={cn('min-h-[84px] border-b border-r border-slate-100 p-1.5', !d && 'bg-slate-50/50', off && 'bg-slate-50', d === today && 'ring-2 ring-inset ring-kraft-400')}>
                {d && <>
                  <p className={cn('text-xs font-medium', off ? 'text-slate-400' : 'text-slate-700')} title={holidayMap.get(d)}>{Number(d.slice(8))}{holidayMap.has(d) && ' 🔴'}</p>
                  <div className="mt-1 space-y-0.5">
                    {items.slice(0, 3).map((l) => (
                      <p key={l.id} title={`${l.employeeName} — ${leaveDef(l.subType).label} (${l.status})`} className={cn('truncate rounded px-1 py-0.5 text-[10px] font-medium', l.type === 'SAKIT' ? 'bg-sky-100 text-sky-800' : l.type === 'IZIN' ? 'bg-violet-100 text-violet-800' : 'bg-orange-100 text-orange-800', l.status === 'PENDING' && 'border border-dashed border-current opacity-70')}>{l.employeeName.split(' ')[0]}</p>
                    ))}
                    {items.length > 3 && <p className="text-[10px] text-slate-500">+{items.length - 3} lagi</p>}
                  </div>
                </>}
              </div>
            );
          })}
        </div>
      </Card>
      <div className="flex flex-wrap gap-4 text-xs text-slate-600">
        <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded bg-sky-200" />Sakit</span>
        <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded bg-violet-200" />Izin</span>
        <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded bg-orange-200" />Cuti</span>
        <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded border border-dashed border-slate-500" />Menunggu persetujuan</span>
        <span>🔴 Libur resmi</span>
      </div>
      <p className="hidden">{mondayOf(today)}</p>
    </div>
  );
}
