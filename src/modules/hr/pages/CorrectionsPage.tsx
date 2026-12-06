import { useState } from 'react';
import { Check, Plus, X } from 'lucide-react';
import type { AttendanceCorrection } from '../types';
import { fmtDateId, fmtDateTime } from '../utils/format';
import { decideCorrection, submitCorrection } from '../services/attendanceService';
import { COL } from '../services/db';
import { useHr, useScoped } from '../hooks/HrProvider';
import { EmployeeSelect, HistoryTimeline } from '../components/shared';
import { Alert, ApprovalBadge, Button, Card, EmptyState, Field, Input, Modal, PageHeader, Pagination, Spinner, Table, Tabs, Td, Textarea, Th, useAction, usePagination } from '@/components/ui';

type Tab = 'PENDING' | 'APPROVED' | 'REJECTED' | 'ALL';

export default function CorrectionsPage() {
  const { can, today } = useHr();
  const { data, loading } = useScoped<AttendanceCorrection>(COL.corrections);
  const [tab, setTab] = useState<Tab>('PENDING');
  const [form, setForm] = useState(false);
  const [decide, setDecide] = useState<{ c: AttendanceCorrection; d: 'APPROVED' | 'REJECTED' } | null>(null);
  const [detail, setDetail] = useState<AttendanceCorrection | null>(null);
  const sorted = [...data].sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
  const list = tab === 'ALL' ? sorted : sorted.filter((c) => c.status === tab);
  const pg = usePagination(list, 10);
  const count = (s: Tab) => (s === 'ALL' ? data.length : data.filter((c) => c.status === s).length);

  return (
    <>
      <PageHeader title="Koreksi Absensi" subtitle="Lupa scan atau mesin bermasalah? Ajukan koreksi — disetujui Admin/Owner, raw log tetap utuh." actions={can('correction.request') && <Button icon={<Plus className="h-4 w-4" />} onClick={() => setForm(true)}>Ajukan Koreksi</Button>} />
      <Tabs<Tab> value={tab} onChange={setTab} tabs={[{ key: 'PENDING', label: 'Menunggu', count: count('PENDING') }, { key: 'APPROVED', label: 'Disetujui' }, { key: 'REJECTED', label: 'Ditolak' }, { key: 'ALL', label: 'Semua' }]} />
      <Card pad={false}>
        {loading ? <Spinner /> : list.length === 0 ? <EmptyState title="Tidak ada koreksi" hint="Pengajuan koreksi absensi akan muncul di sini." /> : (
          <>
            <Table>
              <thead><tr><Th>Karyawan</Th><Th>Tanggal</Th><Th>Koreksi</Th><Th>Alasan</Th><Th>Diajukan</Th><Th>Status</Th><Th /></tr></thead>
              <tbody>
                {pg.sliced.map((c) => (
                  <tr key={c.id} className="hover:bg-slate-50">
                    <Td className="font-medium text-slate-900">{c.employeeName}</Td>
                    <Td>{fmtDateId(c.date)}</Td>
                    <Td className="text-xs">{[c.clockIn && `Masuk ${c.clockIn}`, c.clockOut && `Pulang ${c.clockOut}`, c.otStart && `OT mulai ${c.otStart}`, c.otEnd && `OT selesai ${c.otEnd}`].filter(Boolean).join(' · ')}</Td>
                    <Td className="max-w-[240px] truncate" >{c.reason}</Td>
                    <Td className="text-xs text-slate-500">{c.requestedByName}<br />{fmtDateTime(c.createdAt)}</Td>
                    <Td><ApprovalBadge status={c.status} /></Td>
                    <Td right>
                      <div className="flex justify-end gap-1.5">
                        {c.status === 'PENDING' && can('correction.decide') && <>
                          <Button size="sm" variant="success" icon={<Check className="h-3.5 w-3.5" />} onClick={() => setDecide({ c, d: 'APPROVED' })}>Setujui</Button>
                          <Button size="sm" variant="secondary" icon={<X className="h-3.5 w-3.5" />} onClick={() => setDecide({ c, d: 'REJECTED' })}>Tolak</Button>
                        </>}
                        <Button size="sm" variant="ghost" onClick={() => setDetail(c)}>Riwayat</Button>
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
      {form && <CorrectionForm today={today} onClose={() => setForm(false)} />}
      {decide && <DecideModal {...decide} onClose={() => setDecide(null)} />}
      <Modal open={!!detail} onClose={() => setDetail(null)} title="Riwayat Koreksi" subtitle={detail ? `${detail.employeeName} · ${fmtDateId(detail.date)}` : ''}>
        {detail && <HistoryTimeline items={detail.history} />}
      </Modal>
    </>
  );
}

function CorrectionForm({ today, onClose }: { today: string; onClose: () => void }) {
  const { user, employees } = useHr();
  const self = user.role === 'EMPLOYEE';
  const [f, setF] = useState({ employeeId: self ? user.employeeId ?? '' : '', date: today, clockIn: '', clockOut: '', otStart: '', otEnd: '', reason: '' });
  const { busy, run } = useAction();
  const emp = employees.find((e) => e.id === f.employeeId);
  return (
    <Modal open onClose={onClose} title="Ajukan Koreksi Absensi" subtitle="Isi hanya jam yang perlu dikoreksi (WIB)."
      footer={<><Button variant="secondary" onClick={onClose}>Batal</Button><Button loading={busy} disabled={!emp} onClick={async () => emp && (await run(() => submitCorrection(user, { employeeId: emp.id, employeeName: emp.fullName, departmentId: emp.departmentId, date: f.date, clockIn: f.clockIn || null, clockOut: f.clockOut || null, otStart: f.otStart || null, otEnd: f.otEnd || null, reason: f.reason }).then(() => true), 'Koreksi diajukan')) && onClose()}>Ajukan</Button></>}>
      <div className="space-y-4">
        <Field label="Karyawan" required><EmployeeSelect employees={employees} value={f.employeeId} onChange={(v) => setF({ ...f, employeeId: v })} disabled={self} /></Field>
        <Field label="Tanggal" required><Input type="date" max={today} value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Jam masuk"><Input type="time" value={f.clockIn} onChange={(e) => setF({ ...f, clockIn: e.target.value })} /></Field>
          <Field label="Jam pulang"><Input type="time" value={f.clockOut} onChange={(e) => setF({ ...f, clockOut: e.target.value })} /></Field>
          <Field label="Overtime start"><Input type="time" value={f.otStart} onChange={(e) => setF({ ...f, otStart: e.target.value })} /></Field>
          <Field label="Overtime end"><Input type="time" value={f.otEnd} onChange={(e) => setF({ ...f, otEnd: e.target.value })} /></Field>
        </div>
        <Field label="Alasan koreksi" required><Textarea value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="Jelaskan penyebab dan bukti pendukung" /></Field>
        <Alert tone="info">Koreksi berlaku setelah disetujui Admin/Owner. Koreksi lembur tidak otomatis membuat lembur dibayar — tetap perlu persetujuan Owner.</Alert>
      </div>
    </Modal>
  );
}

function DecideModal({ c, d, onClose }: { c: AttendanceCorrection; d: 'APPROVED' | 'REJECTED'; onClose: () => void }) {
  const { user } = useHr();
  const [note, setNote] = useState('');
  const { busy, run } = useAction();
  return (
    <Modal open onClose={onClose} size="sm" title={d === 'APPROVED' ? 'Setujui Koreksi' : 'Tolak Koreksi'} subtitle={`${c.employeeName} · ${fmtDateId(c.date)}`}
      footer={<><Button variant="secondary" onClick={onClose}>Batal</Button><Button variant={d === 'APPROVED' ? 'success' : 'danger'} loading={busy} onClick={async () => (await run(() => decideCorrection(user, c, d, note).then(() => true), d === 'APPROVED' ? 'Koreksi disetujui & rekap dihitung ulang' : 'Koreksi ditolak')) && onClose()}>{d === 'APPROVED' ? 'Setujui' : 'Tolak'}</Button></>}>
      <p className="mb-3 text-sm text-slate-600">Alasan karyawan: “{c.reason}”</p>
      <Field label={d === 'APPROVED' ? 'Catatan (opsional)' : 'Alasan penolakan'} required={d === 'REJECTED'}><Textarea value={note} onChange={(e) => setNote(e.target.value)} /></Field>
    </Modal>
  );
}
