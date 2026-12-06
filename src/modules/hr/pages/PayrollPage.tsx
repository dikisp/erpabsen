import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Banknote, Calculator, Check, CheckCircle2, Circle, Lock, Plus, RotateCcw, Send, Trash2 } from 'lucide-react';
import type { AdjustmentType, PayrollAdjustment, PayrollRecord, PayrollRun, PayrollSlip } from '../types';
import { ADJ_LABEL, payrollRunId, type PayrollCalculation } from '../engine/PayrollEngine';
import { addDays, dowOf, hhmmToMin, mondayOf, saturdayOf } from '../engine/dateUtils';
import { addAdjustment, approveRun, calculateRun, markPaid, previewPayroll, returnToDraft, submitForReview, voidAdjustment } from '../services/payrollService';
import { COL } from '../services/db';
import { fmtDateId, fmtDateTime, idr } from '../utils/format';
import { useCollection } from '../hooks/useCollection';
import { useHr } from '../hooks/HrProvider';
import { HistoryTimeline, PayrollBadge, PeriodNav, SectionTitle } from '../components/shared';
import { SlipModal } from './SlipsPage';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, Modal, PageHeader, Pagination, Select, Spinner, StatCard, Table, Td, Textarea, Th, useAction, usePagination } from '@/components/ui';
import { cn } from '@/utils/cn';

const STEPS = ['DRAFT', 'REVIEW', 'APPROVED', 'PAID'] as const;
const STEP_LABEL = { DRAFT: 'Draft', REVIEW: 'Review Owner', APPROVED: 'Disetujui & Terkunci', PAID: 'Dibayar' };

export default function PayrollPage() {
  const { user, can, today, now, schedule, employees } = useHr();
  const finance = user.role === 'FINANCE';
  const nowMin = ((now.getUTCHours() * 60 + now.getUTCMinutes() + 420) % 1440);
  const weekEnded = dowOf(today) === 0 || (dowOf(today) === 6 && nowMin >= hhmmToMin(schedule.endTime));
  const [period, setPeriod] = useState(() => (weekEnded ? mondayOf(today) : addDays(mondayOf(today), -7)));
  const monday = mondayOf(period);
  const runId = payrollRunId(monday);
  const runsQ = useCollection<PayrollRun>(COL.runs, finance ? [{ field: 'status', op: 'in', value: ['APPROVED', 'PAID'] }] : []);
  const run = runsQ.data.find((r) => r.id === runId) ?? null;
  const recsQ = useCollection<PayrollRecord>(COL.payrollRecords, run ? [{ field: 'runId', op: '==', value: runId }, ...(finance ? [{ field: 'runStatus', op: 'in' as const, value: ['APPROVED', 'PAID'] }] : [])] : null);
  const adjQ = useCollection<PayrollAdjustment>(COL.adjustments, [{ field: 'targetPeriodStart', op: '==', value: monday }]);
  const slipsQ = useCollection<PayrollSlip>(COL.slips, run?.status === 'PAID' ? [{ field: 'runId', op: '==', value: runId }] : null);
  const { busy, run: act } = useAction();
  const [preview, setPreview] = useState<PayrollCalculation | null>(null);
  const [detail, setDetail] = useState<PayrollRecord | null>(null);
  const [modal, setModal] = useState<'return' | 'pay' | 'adjust' | 'approve' | null>(null);
  const [slip, setSlip] = useState<PayrollSlip | null>(null);

  useEffect(() => {
    setPreview(null);
    if (!run && can('payroll.view') && !finance) previewPayroll(user, monday).then(setPreview).catch(() => undefined);
  }, [run, monday, user, can, finance]);

  const recs = useMemo(() => [...recsQ.data].sort((a, b) => a.employeeCode.localeCompare(b.employeeCode)), [recsQ.data]);
  const recsPg = usePagination(recs, 10);
  const warnCount = recs.reduce((s, r) => s + r.warnings.length, 0);
  const sorted = [...runsQ.data].sort((a, b) => b.periodStart.localeCompare(a.periodStart));
  const historyPg = usePagination(sorted, 10);
  const processPg = usePagination(run?.history ?? [], 10);
  const stepIdx = run ? STEPS.indexOf(run.status) : -1;
  const adjustments = adjQ.data.filter((a) => a.status === 'ACTIVE');

  return (
    <>
      <PageHeader title="Payroll Mingguan" subtitle="Upah harian · periode Senin–Sabtu · dibayar Sabtu setelah jam kerja. Perhitungan dilakukan PayrollEngine di sisi backend, bukan dari angka UI." actions={<PeriodNav mode="week" value={period} onChange={setPeriod} />} />

      {runsQ.loading ? <Spinner /> : !run ? (
        <Card>
          {finance ? (
            <EmptyState icon={<Banknote className="h-6 w-6" />} title="Belum ada payroll disetujui untuk pekan ini" hint="Finance hanya melihat payroll yang sudah disetujui Owner." />
          ) : (
            <div className="space-y-4">
              <div className="flex flex-col items-start justify-between gap-3 sm:flex-row sm:items-center">
                <div><h3 className="font-semibold text-slate-900">Belum ada payroll {fmtDateId(monday)} – {fmtDateId(saturdayOf(monday))}</h3><p className="text-sm text-slate-500">Payroll dibuat otomatis (DRAFT) setelah absensi Sabtu diverifikasi, atau hitung sekarang untuk pratinjau.</p></div>
                {can('payroll.prepare') && <Button icon={<Calculator className="h-4 w-4" />} loading={busy} onClick={() => act(() => calculateRun(user, monday), 'Draft payroll dibuat')}>Hitung Payroll</Button>}
              </div>
              {preview && (
                <>
                  {preview.blockers.map((b) => <Alert key={b} tone="warning" title="Belum dapat difinalisasi">{b}</Alert>)}
                  <div className="grid gap-3 sm:grid-cols-3"><StatCard label="Estimasi gaji pokok" value={idr(preview.totals.totalBase)} /><StatCard label="Estimasi lembur disetujui" value={idr(preview.totals.totalOvertime)} /><StatCard label="Estimasi neto" value={idr(preview.totals.totalNet)} hint={`${preview.totals.employeeCount} karyawan`} tone="kraft" /></div>
                </>
              )}
            </div>
          )}
        </Card>
      ) : (
        <div className="space-y-4">
          <Card>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2"><h2 className="text-lg font-semibold text-slate-900">{run.id}</h2><PayrollBadge status={run.status} />{run.locked && <Badge tone="navy"><Lock className="h-3 w-3" />Terkunci</Badge>}</div>
                <p className="mt-0.5 text-sm text-slate-500">{fmtDateId(run.periodStart, true)} – {fmtDateId(run.periodEnd, true)} · bayar {fmtDateId(run.payDate, true)} · versi hitung v{run.version}</p>
              </div>
              <div className="flex flex-wrap gap-2">
                {run.status === 'DRAFT' && can('payroll.prepare') && <>
                  <Button variant="secondary" icon={<Calculator className="h-4 w-4" />} loading={busy} onClick={() => act(() => calculateRun(user, monday), 'Payroll dihitung ulang')}>Hitung Ulang</Button>
                  <Button icon={<Send className="h-4 w-4" />} loading={busy} onClick={() => act(() => submitForReview(user, run.id), 'Diajukan ke Owner untuk review')}>Ajukan ke Owner</Button>
                </>}
                {run.status === 'REVIEW' && can('payroll.approve') && <>
                  <Button variant="secondary" icon={<RotateCcw className="h-4 w-4" />} onClick={() => setModal('return')}>Kembalikan ke Draft</Button>
                  <Button variant="success" icon={<Check className="h-4 w-4" />} onClick={() => setModal('approve')}>Setujui & Kunci</Button>
                </>}
                {run.status === 'APPROVED' && can('payroll.pay') && <Button variant="accent" icon={<Banknote className="h-4 w-4" />} onClick={() => setModal('pay')}>Catat Pembayaran</Button>}
              </div>
            </div>

            <ol className="mt-5 grid grid-cols-2 gap-2 sm:grid-cols-4">
              {STEPS.map((s, i) => (
                <li key={s} className={cn('flex items-center gap-2 rounded-lg border px-3 py-2 text-sm', i < stepIdx || (i === stepIdx && s === 'PAID') ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : i === stepIdx ? 'border-kraft-400 bg-kraft-50 font-semibold text-kraft-700' : 'border-slate-200 text-slate-400')}>
                  {i < stepIdx || (i === stepIdx && s === 'PAID') ? <CheckCircle2 className="h-4 w-4" /> : <Circle className="h-4 w-4" />}{STEP_LABEL[s]}
                </li>
              ))}
            </ol>

            <div className="mt-5 grid grid-cols-2 gap-3 lg:grid-cols-5">
              <StatCard label="Karyawan" value={run.employeeCount} />
              <StatCard label="Gaji Pokok" value={idr(run.totalBase)} />
              <StatCard label="Lembur" value={idr(run.totalOvertime)} tone="purple" />
              <StatCard label="Potongan" value={idr(run.totalDeductions)} tone="red" />
              <StatCard label="Total Neto" value={idr(run.totalNet)} tone="kraft" />
            </div>
          </Card>

          {run.status === 'DRAFT' && run.blockers.map((b) => <Alert key={b} tone="warning" title="Payroll belum dapat difinalisasi">{b}</Alert>)}
          {run.status !== 'PAID' && warnCount > 0 && <Alert tone="warning" title={`${warnCount} peringatan data`}>Absensi belum lengkap tidak otomatis mengunci payroll. Periksa rincian per karyawan (ikon ⚠) dan perbaiki lewat koreksi absensi, lalu hitung ulang.</Alert>}
          {run.status === 'PAID' && <Alert tone="success" title="Payroll telah dibayar">Dibayar {fmtDateTime(run.paidAt)} oleh {run.paidByName} via {run.paymentMethod}{run.paymentRef ? ` (${run.paymentRef})` : ''}. {slipsQ.data.length} slip gaji telah diterbitkan. Data terkunci — koreksi hanya melalui adjustment di periode berikutnya.</Alert>}

          <Card pad={false}>
            <div className="flex items-center justify-between border-b border-slate-200 p-4"><SectionTitle>Rincian per Karyawan</SectionTitle></div>
            {recsQ.loading ? <Spinner /> : recs.length === 0 ? <EmptyState title="Tidak ada karyawan pada payroll ini" /> : (
              <>
                <Table className="min-w-[900px]">
                  <thead><tr><Th>Karyawan</Th><Th className="text-center">Hari Dibayar</Th><Th right>Upah Harian</Th><Th right>Gaji Pokok</Th><Th right>Lembur</Th><Th right>Tunj/Bonus</Th><Th right>Potongan</Th><Th right>Gaji Bersih</Th><Th /></tr></thead>
                  <tbody>
                    {recsPg.sliced.map((r) => (
                      <tr key={r.id} className="cursor-pointer hover:bg-slate-50" onClick={() => setDetail(r)}>
                        <Td><p className="font-medium text-slate-900">{r.employeeName}</p><p className="text-xs text-slate-500">{r.employeeCode} · {r.position}</p></Td>
                        <Td className="text-center">{r.paidDays}<span className="text-xs text-slate-400">/6</span></Td>
                        <Td right>{idr(r.dailyWageSnapshot)}</Td>
                        <Td right>{idr(r.basePay)}</Td>
                        <Td right>{r.overtimePay ? idr(r.overtimePay) : '—'}</Td>
                        <Td right>{r.allowances + r.bonus + r.incentive ? idr(r.allowances + r.bonus + r.incentive) : '—'}</Td>
                        <Td right className="text-red-600">{r.deductions ? `− ${idr(r.deductions)}` : '—'}</Td>
                        <Td right className="font-semibold text-slate-900">{idr(r.net)}</Td>
                        <Td>{r.warnings.length > 0 && <span title={r.warnings.join('\n')} className="text-amber-600"><AlertTriangle className="h-4 w-4" /></span>}</Td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot><tr className="bg-slate-50 font-semibold"><Td colSpan={3}>Total</Td><Td right>{idr(run.totalBase)}</Td><Td right>{idr(run.totalOvertime)}</Td><Td right>{idr(run.totalAllowance + run.totalBonus + run.totalIncentive)}</Td><Td right className="text-red-600">− {idr(run.totalDeductions)}</Td><Td right>{idr(run.totalNet)}</Td><Td /></tr></tfoot>
                </Table>
                <Pagination page={recsPg.page} total={recsPg.total} pageSize={recsPg.pageSize} onChange={recsPg.setPage} />
              </>
            )}
          </Card>

          {run.status === 'PAID' && slipsQ.data.length > 0 && (
            <Card>
              <SectionTitle>Slip gaji diterbitkan</SectionTitle>
              <div className="flex flex-wrap gap-2">{[...slipsQ.data].sort((a, b) => a.record.employeeCode.localeCompare(b.record.employeeCode)).map((s) => <Button key={s.id} size="sm" variant="secondary" onClick={() => setSlip(s)}>{s.record.employeeName}</Button>)}</div>
            </Card>
          )}
        </div>
      )}

      {!finance && can('payroll.view') && (
        <Card className="mt-4">
          <SectionTitle right={can('payroll.adjust') && <Button size="sm" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => setModal('adjust')}>Tambah Penyesuaian</Button>}>Penyesuaian periode ini (tunjangan, bonus, insentif, potongan, koreksi)</SectionTitle>
          {adjustments.length === 0 ? <p className="text-sm text-slate-500">Belum ada penyesuaian untuk periode {fmtDateId(monday)}. Koreksi payroll yang sudah dibayar dilakukan sebagai adjustment di periode berikutnya — histori tidak diubah.</p> : (
            <ul className="divide-y divide-slate-100">
              {adjustments.map((a) => (
                <li key={a.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                  <div className="min-w-0"><p className="font-medium text-slate-900">{a.employeeName} · <Badge tone={a.type === 'DEDUCTION' ? 'red' : 'green'}>{ADJ_LABEL[a.type]}</Badge></p><p className="truncate text-xs text-slate-500">{a.reason}{a.basis && ` · dasar: ${a.basis}`}{a.refRunId && ` · koreksi ${a.refRunId}`}</p></div>
                  <div className="flex items-center gap-2"><span className={cn('font-semibold', a.type === 'DEDUCTION' && 'text-red-600')}>{a.type === 'DEDUCTION' ? '−' : '+'} {idr(a.amount)}</span>
                    {can('payroll.adjust') && (!run || run.status === 'DRAFT') && <button className="rounded p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600" aria-label="Batalkan" onClick={() => { const r = prompt('Alasan membatalkan penyesuaian ini?'); if (r) act(() => voidAdjustment(user, a, r), 'Penyesuaian dibatalkan'); }}><Trash2 className="h-4 w-4" /></button>}</div>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      {sorted.length > 0 && (
        <Card className="mt-4" pad={false}>
          <div className="border-b border-slate-200 p-4"><SectionTitle>Riwayat Payroll</SectionTitle></div>
          <Table>
            <thead><tr><Th>Periode</Th><Th>Status</Th><Th className="text-center">Karyawan</Th><Th right>Total Neto</Th><Th>Dibayar</Th></tr></thead>
            <tbody>
              {historyPg.sliced.map((r) => (
                <tr key={r.id} className={cn('cursor-pointer hover:bg-slate-50', r.id === runId && 'bg-kraft-50/50')} onClick={() => setPeriod(r.periodStart)}>
                  <Td className="font-medium">{fmtDateId(r.periodStart)} – {fmtDateId(r.periodEnd)}</Td><Td><PayrollBadge status={r.status} /></Td><Td className="text-center">{r.employeeCount}</Td><Td right className="font-semibold">{idr(r.totalNet)}</Td><Td>{r.paidAt ? fmtDateTime(r.paidAt) : '—'}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
          <Pagination page={historyPg.page} total={historyPg.total} pageSize={historyPg.pageSize} onChange={historyPg.setPage} />
        </Card>
      )}

      {run && can('payroll.view') && !finance && (
        <Card className="mt-4">
          <SectionTitle>Riwayat Proses</SectionTitle>
          <HistoryTimeline items={processPg.sliced} />
          <Pagination page={processPg.page} total={processPg.total} pageSize={processPg.pageSize} onChange={processPg.setPage} className="mt-4 px-0 pb-0" />
        </Card>
      )}

      {detail && <RecordModal r={detail} onClose={() => setDetail(null)} />}
      {slip && <SlipModal slip={slip} onClose={() => setSlip(null)} />}
      {modal === 'return' && run && <NoteModal title="Kembalikan ke Draft" label="Catatan untuk Admin" onClose={() => setModal(null)} onSubmit={(n) => returnToDraft(user, run.id, n)} cta="Kembalikan" />}
      {modal === 'approve' && run && <NoteModal title="Setujui & Kunci Payroll" label="Catatan (opsional)" optional info={`Neto ${idr(run.totalNet)} untuk ${run.employeeCount} karyawan. Setelah disetujui payroll terkunci. Backend menghitung ulang & membandingkan angka sebelum mengunci.`} onClose={() => setModal(null)} onSubmit={(n) => approveRun(user, run.id, n)} cta="Setujui & Kunci" />}
      {modal === 'pay' && run && <PayModal run={run} onClose={() => setModal(null)} />}
      {modal === 'adjust' && <AdjustModal monday={monday} run={run} employees={employees} onClose={() => setModal(null)} />}
    </>
  );
}

function NoteModal({ title, label, optional, info, cta, onClose, onSubmit }: { title: string; label: string; optional?: boolean; info?: string; cta: string; onClose: () => void; onSubmit: (note: string) => Promise<void> }) {
  const [n, setN] = useState('');
  const { busy, run } = useAction();
  return (
    <Modal open onClose={onClose} size="sm" title={title} footer={<><Button variant="secondary" onClick={onClose}>Batal</Button><Button loading={busy} onClick={async () => (await run(() => onSubmit(n).then(() => true), 'Berhasil')) && onClose()}>{cta}</Button></>}>
      <div className="space-y-3">{info && <Alert tone="info">{info}</Alert>}<Field label={label} required={!optional}><Textarea value={n} onChange={(e) => setN(e.target.value)} /></Field></div>
    </Modal>
  );
}

function PayModal({ run, onClose }: { run: PayrollRun; onClose: () => void }) {
  const { user } = useHr();
  const [f, setF] = useState({ method: 'Transfer Bank', reference: '', paidDate: run.payDate });
  const { busy, run: act } = useAction();
  return (
    <Modal open onClose={onClose} size="sm" title="Catat Pembayaran" subtitle={`${run.id} · ${idr(run.totalNet)}`} footer={<><Button variant="secondary" onClick={onClose}>Batal</Button><Button variant="accent" loading={busy} onClick={async () => (await act(() => markPaid(user, run.id, f).then(() => true), 'Pembayaran dicatat — slip gaji diterbitkan')) && onClose()}>Tandai PAID</Button></>}>
      <div className="space-y-4">
        <Alert tone="info">Setelah dicatat, status menjadi PAID, data terkunci, dan slip gaji diterbitkan untuk setiap karyawan.</Alert>
        <Field label="Metode pembayaran" required><Select value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}><option>Transfer Bank</option><option>Tunai</option><option>E-wallet</option></Select></Field>
        <Field label="Referensi / no. batch transfer"><Input value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></Field>
        <Field label="Tanggal pembayaran" required><Input type="date" value={f.paidDate} onChange={(e) => setF({ ...f, paidDate: e.target.value })} /></Field>
      </div>
    </Modal>
  );
}

function AdjustModal({ monday, run, employees, onClose }: { monday: string; run: PayrollRun | null; employees: ReturnType<typeof useHr>['employees']; onClose: () => void }) {
  const { user } = useHr();
  const locked = !!run && run.status !== 'DRAFT';
  const [f, setF] = useState({ employeeId: '', type: 'BONUS' as AdjustmentType, amount: '', reason: '', basis: '', target: locked ? addDays(monday, 7) : monday });
  const { busy, run: act } = useAction();
  const emp = employees.find((e) => e.id === f.employeeId);
  return (
    <Modal open onClose={onClose} title="Tambah Penyesuaian Payroll" footer={<><Button variant="secondary" onClick={onClose}>Batal</Button><Button loading={busy} disabled={!emp} onClick={async () => emp && (await act(() => addAdjustment(user, { employeeId: emp.id, employeeName: emp.fullName, targetPeriodStart: f.target, type: f.type, amount: Number(f.amount), reason: f.reason, basis: f.basis, refRunId: f.target !== monday && run ? run.id : null }).then(() => true), 'Penyesuaian ditambahkan')) && onClose()}>Simpan</Button></>}>
      <div className="space-y-4">
        {locked && <Alert tone="warning">Payroll {run!.id} berstatus {run!.status} (terkunci). Penyesuaian dicatat pada periode berikutnya sebagai koreksi dengan referensi ke payroll ini.</Alert>}
        <Field label="Karyawan" required><Select value={f.employeeId} onChange={(e) => setF({ ...f, employeeId: e.target.value })}><option value="">Pilih…</option>{employees.filter((e) => e.active).map((e) => <option key={e.id} value={e.id}>{e.code} — {e.fullName}</option>)}</Select></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Jenis" required><Select value={f.type} onChange={(e) => setF({ ...f, type: e.target.value as AdjustmentType })}>{(Object.keys(ADJ_LABEL) as AdjustmentType[]).map((k) => <option key={k} value={k}>{ADJ_LABEL[k]}</option>)}</Select></Field>
          <Field label="Nominal (Rp)" required><Input type="number" min={0} value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
        </div>
        <Field label="Periode tujuan" required><Select value={f.target} onChange={(e) => setF({ ...f, target: e.target.value })}>{[0, 7, 14].map((d) => <option key={d} value={addDays(monday, d)}>{fmtDateId(addDays(monday, d))} – {fmtDateId(addDays(monday, d + 5))}{d === 0 ? ' (periode ini)' : ''}</option>)}</Select></Field>
        <Field label="Keterangan" required><Input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="Mis. bonus target, kasbon, selisih lembur pekan lalu" /></Field>
        <Field label={`Dasar${f.type === 'DEDUCTION' ? ' (wajib untuk potongan)' : ''}`} required={f.type === 'DEDUCTION'}><Input value={f.basis} onChange={(e) => setF({ ...f, basis: e.target.value })} placeholder="Perjanjian kerja / peraturan perusahaan / persetujuan tertulis" /></Field>
      </div>
    </Modal>
  );
}

function RecordModal({ r, onClose }: { r: PayrollRecord; onClose: () => void }) {
  return (
    <Modal open onClose={onClose} size="lg" title={r.employeeName} subtitle={`${r.employeeCode} · ${r.position} · ${r.departmentName}`}>
      <div className="space-y-5">
        <div className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
          <div><p className="text-xs text-slate-500">Upah harian (snapshot)</p><p className="font-semibold">{idr(r.dailyWageSnapshot)}</p></div>
          <div><p className="text-xs text-slate-500">Hari dibayar</p><p className="font-semibold">{r.paidDays} hari</p></div>
          <div><p className="text-xs text-slate-500">Total pendapatan</p><p className="font-semibold">{idr(r.gross)}</p></div>
          <div><p className="text-xs text-slate-500">Gaji bersih</p><p className="font-semibold text-kraft-700">{idr(r.net)}</p></div>
        </div>
        {r.warnings.map((w) => <Alert key={w} tone="warning">{w}</Alert>)}
        <div>
          <SectionTitle>Rincian absensi & hak bayar</SectionTitle>
          <Table className="rounded-lg border border-slate-200">
            <thead><tr><Th>Tanggal</Th><Th>Keterangan</Th><Th className="text-center">Hak</Th><Th right>Jumlah</Th></tr></thead>
            <tbody>{r.days.map((d) => <tr key={d.date}><Td>{fmtDateId(d.date, true)}</Td><Td>{d.label}{d.note && <p className="text-xs text-slate-400">{d.note}</p>}</Td><Td className="text-center">{Math.round(d.paidFraction * 100)}%</Td><Td right>{idr(d.amount)}</Td></tr>)}</tbody>
          </Table>
        </div>
        <div>
          <SectionTitle>Komponen perhitungan</SectionTitle>
          <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 text-sm">
            {r.lines.map((l, i) => <li key={i} className="flex justify-between gap-4 px-3 py-2"><span><span className="text-slate-800">{l.label}</span><span className="block text-xs text-slate-400">{l.basis}</span></span><span className={cn('shrink-0 font-medium tabular-nums', l.kind === 'DEDUCTION' && 'text-red-600')}>{l.kind === 'DEDUCTION' ? '−' : ''}{idr(l.amount)}</span></li>)}
          </ul>
        </div>
        {r.bank && <p className="text-xs text-slate-500">Rekening: {r.bank.bankName} {r.bank.accountNumber} a.n. {r.bank.accountName}</p>}
      </div>
    </Modal>
  );
}
