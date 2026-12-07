import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { AlertTriangle, Banknote, CalendarOff, Clock, Hourglass, LogOut, TimerReset, UserCheck, UserMinus, Users, Wallet, Receipt, CheckCircle2, ArrowRight } from 'lucide-react';
import type { AttendanceRecord, AuditLog, LeaveRequest, OvertimeRequest, PayrollRun, PayrollSlip } from '../types';
import { checkScheduleCompliance, STATUS_META } from '../engine/AttendanceEngine';
import { addDays, daysBetween, dowOf, formatDuration, mondayOf, weekDates } from '../engine/dateUtils';
import type { PayrollCalculation } from '../engine/PayrollEngine';
import { processRange } from '../services/attendanceService';
import { previewPayroll } from '../services/payrollService';
import { COL } from '../services/db';
import { fmtDateId, fmtDateTime, fmtTime, idr } from '../utils/format';
import { useCollection } from '../hooks/useCollection';
import { useHr, useScoped } from '../hooks/HrProvider';
import { AttendanceBadge, PayrollBadge, SectionTitle } from '../components/shared';
import { Donut, Legend, StackedBars, ValueBars } from '@/components/charts';
import { Alert, Avatar, Badge, Button, Card, EmptyState, PageHeader, StatCard, Table, Td, Th } from '@/components/ui';
import { cn } from '@/utils/cn';
import { navigate } from '@/app/router';

const LEAVE_ST = ['SICK', 'IZIN', 'CUTI'];
const TONE_BG: Record<string, string> = { green: 'bg-emerald-100 text-emerald-800', amber: 'bg-amber-100 text-amber-800', red: 'bg-red-100 text-red-700', blue: 'bg-sky-100 text-sky-800', purple: 'bg-violet-100 text-violet-800', gray: 'bg-slate-100 text-slate-400', orange: 'bg-orange-100 text-orange-700' };

export default function DashboardPage() {
  const { user } = useHr();
  if (user.role === 'EMPLOYEE') return <PersonalDashboard />;
  if (user.role === 'FINANCE') return <FinanceDashboard />;
  return <ManagementDashboard />;
}

function Greeting({ children, subtitle }: { children?: ReactNode; subtitle?: string }) {
  const { user, today } = useHr();
  return <PageHeader title={`Halo, ${user.displayName.split(' ')[0]} 👋`} subtitle={subtitle ?? `Ringkasan HR HOMYPACK · ${fmtDateId(today, true)}`} actions={children} />;
}

function ManagementDashboard() {
  const { user, can, employees, today, schedule, settings, holidayMap, deptName } = useHr();
  const monday = mondayOf(today);
  const recsQ = useScoped<AttendanceRecord>(COL.records, [{ field: 'date', op: '>=', value: addDays(monday, -14) }]);
  const otQ = useScoped<OvertimeRequest>(COL.overtime);
  const leaveQ = useScoped<LeaveRequest>(COL.leaves);
  const runsQ = useCollection<PayrollRun>(COL.runs, can('payroll.view') ? [] : null);
  const auditQ = useCollection<AuditLog>(COL.audit, can('audit.read') ? [] : null, { orderBy: { field: 'at', dir: 'desc' }, limit: 8 });
  const [estimate, setEstimate] = useState<PayrollCalculation | null>(null);

  useEffect(() => {
    if (can('attendance.manage')) processRange(user, addDays(today, -6), today).catch(() => undefined);
  }, [today, user, can]);
  useEffect(() => {
    if (can('payroll.view')) previewPayroll(user, monday).then(setEstimate).catch(() => undefined);
  }, [monday, user, can, recsQ.data.length, otQ.data.length]);

  const active = employees.filter((e) => e.active);
  const isWork = schedule.workDays.includes(dowOf(today)) && !holidayMap.has(today);
  const recs = recsQ.data;
  const todayRecs = recs.filter((r) => r.date === today);
  const rm = new Map(todayRecs.map((r) => [r.employeeId, r]));
  const hadir = todayRecs.filter((r) => r.clockIn && r.dayType === 'WORKDAY');
  const late = todayRecs.filter((r) => r.lateMinutes > 0);
  const leave = todayRecs.filter((r) => LEAVE_ST.includes(r.status));
  const absent = todayRecs.filter((r) => r.status === 'ABSENT');
  const notIn = isWork ? active.filter((e) => { const r = rm.get(e.id); return !r?.clockIn && !(r && LEAVE_ST.includes(r.status)); }) : [];
  const notOut = todayRecs.filter((r) => r.clockIn && !r.clockOut && r.dayType === 'WORKDAY');
  const otPending = otQ.data.filter((o) => o.status === 'PENDING');
  const otAwaiting = otQ.data.filter((o) => o.status === 'APPROVED' && o.verification === 'AWAITING');
  const runs = runsQ.data;
  const reviewRuns = runs.filter((r) => r.status === 'REVIEW');
  const paidMonth = runs.filter((r) => r.status === 'PAID' && (r.paidAt ?? '').slice(0, 7) === today.slice(0, 7));
  const leavePending = leaveQ.data.filter((l) => l.status === 'PENDING');
  const compliance = can('settings.write') || can('schedule.write') || user.role === 'ADMIN_HR' ? checkScheduleCompliance(schedule, settings).filter((i) => i.level === 'warning') : [];

  const days = daysBetween(addDays(today, -10), today).filter((d) => schedule.workDays.includes(dowOf(d)) && !holidayMap.has(d)).slice(-7);
  const attChart = days.map((d) => {
    const rs = recs.filter((r) => r.date === d);
    const onTime = rs.filter((r) => r.clockIn && r.lateMinutes === 0 && !LEAVE_ST.includes(r.status)).length;
    const lt = rs.filter((r) => r.lateMinutes > 0).length;
    const lv = rs.filter((r) => LEAVE_ST.includes(r.status) && !r.clockIn).length;
    const ab = rs.filter((r) => r.status === 'ABSENT').length;
    return { label: fmtDateId(d).slice(0, 2), sub: ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'][dowOf(d)], segments: [{ name: 'Tepat waktu', value: onTime, color: '#10b981' }, { name: 'Terlambat', value: lt, color: '#f59e0b' }, { name: 'Izin/Sakit/Cuti', value: lv, color: '#8b5cf6' }, { name: 'Tidak hadir', value: ab, color: '#ef4444' }] };
  });
  const costData = useMemo(() => {
    const done = [...runs].sort((a, b) => a.periodStart.localeCompare(b.periodStart)).slice(-5).map((r) => ({ label: r.periodStart.slice(5).replace('-', '/'), sub: r.status === 'PAID' ? 'dibayar' : r.status.toLowerCase(), value: r.totalGross, highlight: false }));
    if (estimate && !runs.some((r) => r.periodStart === monday)) done.push({ label: monday.slice(5).replace('-', '/'), sub: 'estimasi', value: estimate.totals.totalGross, highlight: true });
    return done.slice(-6);
  }, [runs, estimate, monday]);
  const weekDays = weekDates(monday);

  return (
    <>
      <Greeting subtitle={user.role === 'KEPALA_BAGIAN' ? `Pantau tim ${deptName(user.departmentId)} · ${fmtDateId(today, true)}` : undefined}>
        <Button variant="secondary" onClick={() => navigate('/attendance')}>Lihat Absensi</Button>
        {can('payroll.view') && <Button onClick={() => navigate('/payroll')}>Payroll Mingguan</Button>}
      </Greeting>

      {compliance.slice(0, 2).map((c, i) => <Alert key={i} tone="warning" className="mb-3">{c.message} <a href="#/schedules" className="font-medium underline">Buka Jadwal Kerja</a></Alert>)}
      {!isWork && <Alert tone="info" className="mb-3">{holidayMap.has(today) ? `Hari ini libur resmi: ${holidayMap.get(today)}.` : 'Hari ini hari istirahat mingguan.'}</Alert>}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        <StatCard label="Karyawan Aktif" value={active.length} icon={<Users className="h-5 w-5" />} />
        <StatCard label="Hadir Hari Ini" value={hadir.length} hint={`dari ${active.length} karyawan`} icon={<UserCheck className="h-5 w-5" />} tone="green" />
        <StatCard label="Terlambat" value={late.length} hint={`toleransi ${settings.lateToleranceMinutes} menit`} icon={<Clock className="h-5 w-5" />} tone="amber" />
        <StatCard label="Izin / Sakit / Cuti" value={leave.length} icon={<CalendarOff className="h-5 w-5" />} tone="purple" />
        <StatCard label="Tidak Hadir" value={absent.length} hint={`${notIn.length} belum absen masuk`} icon={<UserMinus className="h-5 w-5" />} tone="red" />
        <StatCard label="Belum Clock Out" value={notOut.length} icon={<LogOut className="h-5 w-5" />} tone="kraft" />
        <StatCard label="Lembur Menunggu" value={otPending.length} hint={otPending.length ? `${formatDuration(otPending.reduce((s, o) => s + o.plannedMinutes, 0))} diajukan${otAwaiting.length ? ` · ${otAwaiting.length} perlu verifikasi` : ''}` : otAwaiting.length ? `${otAwaiting.length} perlu verifikasi` : 'persetujuan Owner'} icon={<Hourglass className="h-5 w-5" />} tone="blue" />
        {can('payroll.view') && <>
          <StatCard label="Estimasi Payroll Pekan Ini" value={estimate ? idr(estimate.totals.totalNet) : '…'} hint={estimate ? `${estimate.totals.employeeCount} karyawan · neto` : 'menghitung'} icon={<Wallet className="h-5 w-5" />} tone="kraft" />
          <StatCard label="Payroll Menunggu Persetujuan" value={reviewRuns.length} hint={reviewRuns.length ? idr(reviewRuns.reduce((s, r) => s + r.totalNet, 0)) : 'tidak ada'} icon={<TimerReset className="h-5 w-5" />} tone="amber" />
          <StatCard label="Payroll Dibayar Bulan Ini" value={idr(paidMonth.reduce((s, r) => s + r.totalNet, 0))} hint={`${paidMonth.length} pekan`} icon={<Banknote className="h-5 w-5" />} tone="green" />
        </>}
        {!can('payroll.view') && <StatCard label="Izin Menunggu" value={leavePending.length} icon={<CalendarOff className="h-5 w-5" />} tone="purple" />}
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-5">
        <Card className="lg:col-span-3">
          <SectionTitle>Grafik Kehadiran — 7 hari kerja terakhir</SectionTitle>
          {attChart.every((d) => d.segments.every((s) => s.value === 0)) ? <EmptyState title="Belum ada data kehadiran" /> : <><StackedBars data={attChart} /><Legend items={attChart[0].segments} /></>}
        </Card>
        <Card className="lg:col-span-2">
          <SectionTitle>Komposisi Kehadiran Hari Ini</SectionTitle>
          <div className="flex items-center gap-5">
            <Donut size={140} center={{ value: `${active.length ? Math.round((hadir.length / active.length) * 100) : 0}%`, label: 'hadir' }} segments={[{ name: 'Tepat waktu', value: hadir.length - late.length, color: '#10b981' }, { name: 'Terlambat', value: late.length, color: '#f59e0b' }, { name: 'Izin/Sakit/Cuti', value: leave.length, color: '#8b5cf6' }, { name: 'Tidak hadir', value: absent.length, color: '#ef4444' }, { name: 'Belum masuk', value: notIn.length, color: '#cbd5e1' }]} />
            <ul className="space-y-1.5 text-sm">
              {[['Tepat waktu', hadir.length - late.length, '#10b981'], ['Terlambat', late.length, '#f59e0b'], ['Izin/Sakit/Cuti', leave.length, '#8b5cf6'], ['Tidak hadir', absent.length, '#ef4444'], ['Belum masuk', notIn.length, '#cbd5e1']].map(([n, v, c]) => (
                <li key={n as string} className="flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: c as string }} /><span className="text-slate-600">{n}</span><b className="ml-auto pl-3">{v}</b></li>
              ))}
            </ul>
          </div>
        </Card>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        {can('payroll.view') && (
          <Card>
            <SectionTitle right={<span className="text-xs text-slate-400">gross, per pekan</span>}>Grafik Biaya Tenaga Kerja</SectionTitle>
            {costData.length === 0 ? <EmptyState title="Belum ada payroll" /> : <ValueBars data={costData} format={(n) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}jt` : `${Math.round(n / 1000)}rb`)} />}
          </Card>
        )}
        <Card className={can('payroll.view') ? '' : 'lg:col-span-2'}>
          <SectionTitle right={<a href="#/attendance" className="flex items-center gap-1 text-xs font-medium text-kraft-700 hover:underline">Detail <ArrowRight className="h-3 w-3" /></a>}>Karyawan Terlambat Hari Ini</SectionTitle>
          {late.length === 0 ? <p className="py-6 text-center text-sm text-slate-400">Tidak ada keterlambatan hari ini 🎉</p> : (
            <ul className="divide-y divide-slate-100">
              {[...late].sort((a, b) => b.lateMinutes - a.lateMinutes).map((r) => (
                <li key={r.id} className="flex items-center gap-3 py-2"><Avatar name={r.employeeName} size={32} /><div className="min-w-0 flex-1"><p className="truncate text-sm font-medium">{r.employeeName}</p><p className="text-xs text-slate-500">masuk {fmtTime(r.clockIn)}</p></div><Badge tone="amber">{r.lateMinutes} menit</Badge></li>
              ))}
            </ul>
          )}
          {notOut.length > 0 && <div className="mt-3 rounded-lg bg-orange-50 p-3 text-xs text-orange-800"><b>Belum clock out ({notOut.length}):</b> {notOut.map((r) => r.employeeName.split(' ')[0]).join(', ')}</div>}
        </Card>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-5">
        <Card pad={false} className="lg:col-span-3">
          <div className="p-4 pb-2"><SectionTitle>Rekap Absensi Mingguan ({fmtDateId(monday)} – {fmtDateId(weekDays[5])})</SectionTitle></div>
          <Table className="min-w-[520px]">
            <thead><tr><Th>Karyawan</Th>{weekDays.map((d) => <Th key={d} className="text-center">{['Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'][weekDays.indexOf(d)]}</Th>)}</tr></thead>
            <tbody>
              {active.slice(0, 10).map((e) => (
                <tr key={e.id}>
                  <Td className="font-medium">{e.fullName}</Td>
                  {weekDays.map((d) => { const r = recs.find((x) => x.employeeId === e.id && x.date === d); const m = r ? STATUS_META[r.status] : null; return <Td key={d} className="text-center">{m ? <span title={m.label} className={cn('inline-flex h-6 w-6 items-center justify-center rounded text-[11px] font-bold', TONE_BG[m.tone])}>{m.short}</span> : <span className="text-slate-200">·</span>}</Td>; })}
                </tr>
              ))}
            </tbody>
          </Table>
          {active.length > 10 && <p className="border-t border-slate-100 p-3 text-center text-xs text-slate-500"><a href="#/attendance" className="font-medium text-kraft-700 hover:underline">Lihat semua {active.length} karyawan</a></p>}
        </Card>
        <Card className="lg:col-span-2">
          <SectionTitle>Aktivitas Terbaru</SectionTitle>
          {!can('audit.read') ? <p className="text-sm text-slate-400">Riwayat aktivitas hanya untuk Owner/Admin HR.</p> : auditQ.data.length === 0 ? <p className="text-sm text-slate-400">Belum ada aktivitas.</p> : (
            <ul className="space-y-3">
              {auditQ.data.map((a) => (
                <li key={a.id} className="flex gap-2.5"><span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-kraft-500" /><div className="min-w-0"><p className="text-[13px] leading-snug text-slate-700">{a.summary}</p><p className="text-[11px] text-slate-400">{a.actorName} · {fmtDateTime(a.at)}</p></div></li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}

function PersonalDashboard() {
  const { user, employeeById, today, schedule, settings } = useHr();
  const emp = user.employeeId ? employeeById.get(user.employeeId) : undefined;
  const monday = mondayOf(today);
  const recsQ = useScoped<AttendanceRecord>(COL.records, [{ field: 'date', op: '>=', value: monday }]);
  const leaveQ = useScoped<LeaveRequest>(COL.leaves);
  const otQ = useScoped<OvertimeRequest>(COL.overtime);
  const slipsQ = useCollection<PayrollSlip>(COL.slips, user.employeeId ? [{ field: 'employeeId', op: '==', value: user.employeeId }] : null);
  const rec = recsQ.data.find((r) => r.date === today);
  const slip = [...slipsQ.data].sort((a, b) => b.periodStart.localeCompare(a.periodStart))[0];
  const week = weekDates(monday);
  const pending = leaveQ.data.filter((l) => l.status === 'PENDING').length + otQ.data.filter((o) => o.status === 'PENDING').length;
  return (
    <>
      <Greeting subtitle={emp ? `${emp.position} · ${fmtDateId(today, true)}` : undefined} />
      {!emp && <Alert tone="warning" className="mb-4">Akun belum ditautkan ke data karyawan. Hubungi Admin HR.</Alert>}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Card>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Absensi Hari Ini</p>
          <div className="mt-2 flex items-center gap-2">{rec ? <AttendanceBadge status={rec.status} minutes={rec.lateMinutes} /> : <Badge>Belum absen</Badge>}</div>
          <dl className="mt-3 grid grid-cols-2 gap-2 text-sm"><div><dt className="text-xs text-slate-500">Masuk</dt><dd className="font-semibold">{fmtTime(rec?.clockIn)}</dd></div><div><dt className="text-xs text-slate-500">Pulang</dt><dd className="font-semibold">{fmtTime(rec?.clockOut)}</dd></div></dl>
          <p className="mt-2 text-xs text-slate-400">Jadwal {schedule.startTime}–{schedule.endTime} · toleransi {settings.lateToleranceMinutes} mnt</p>
        </Card>
        <StatCard label="Hadir Pekan Ini" value={`${recsQ.data.filter((r) => r.clockIn && r.dayType === 'WORKDAY').length}/6`} hint={`${recsQ.data.filter((r) => r.lateMinutes > 0).length}× terlambat`} icon={<UserCheck className="h-5 w-5" />} tone="green" />
        <StatCard label="Pengajuan Menunggu" value={pending} hint="izin, cuti, lembur" icon={<Hourglass className="h-5 w-5" />} tone="amber" />
        <StatCard label="Slip Gaji Terakhir" value={slip ? idr(slip.record.net) : '—'} hint={slip ? `${fmtDateId(slip.periodStart)} – ${fmtDateId(slip.periodEnd)}` : 'belum ada slip'} icon={<Receipt className="h-5 w-5" />} tone="kraft" />
      </div>
      <Card className="mt-4">
        <SectionTitle>Absensi Pekan Ini</SectionTitle>
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
          {week.map((d, i) => { const r = recsQ.data.find((x) => x.date === d); return (
            <div key={d} className={cn('rounded-lg border p-3 text-center', d === today ? 'border-kraft-400 bg-kraft-50' : 'border-slate-200')}>
              <p className="text-xs text-slate-500">{['Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'][i]} {d.slice(8)}</p>
              <div className="mt-1.5 flex justify-center">{r ? <AttendanceBadge status={r.status} /> : <Badge>{d > today ? '—' : 'Belum ada'}</Badge>}</div>
              <p className="mt-1 text-[11px] text-slate-500">{r?.clockIn ? `${fmtTime(r.clockIn)}–${fmtTime(r.clockOut)}` : ''}</p>
            </div>
          ); })}
        </div>
      </Card>
      <div className="mt-4 grid gap-3 sm:grid-cols-3">
        {[['/leave', 'Ajukan izin / sakit / cuti', CalendarOff], ['/corrections', 'Ajukan koreksi absensi', Clock], ['/slips', 'Lihat slip gaji', Receipt]].map(([href, label, Icon]) => {
          const I = Icon as typeof Clock;
          return <a key={href as string} href={`#${href}`} className="group flex select-none items-center gap-3 rounded-xl border border-slate-200 bg-white p-4 text-sm font-medium shadow-sm transition-[transform,border-color] duration-150 ease-[var(--ease-out)] hover:border-kraft-400 active:scale-[0.98]"><I className="h-5 w-5 text-kraft-600" />{label as string}<ArrowRight className="ml-auto h-4 w-4 text-slate-300 transition-[transform,color] duration-150 ease-[var(--ease-out)] group-hover:translate-x-0.5 group-hover:text-kraft-600" /></a>;
        })}
      </div>
    </>
  );
}

function FinanceDashboard() {
  const { today } = useHr();
  const runsQ = useCollection<PayrollRun>(COL.runs, [{ field: 'status', op: 'in', value: ['APPROVED', 'PAID'] }]);
  const runs = [...runsQ.data].sort((a, b) => b.periodStart.localeCompare(a.periodStart));
  const awaiting = runs.filter((r) => r.status === 'APPROVED');
  const paid = runs.filter((r) => r.status === 'PAID');
  const paidMonth = paid.filter((r) => (r.paidAt ?? '').slice(0, 7) === today.slice(0, 7));
  return (
    <>
      <Greeting subtitle="Payroll yang telah disetujui Owner dan siap dibayar" />
      <div className="grid gap-3 sm:grid-cols-3">
        <StatCard label="Menunggu Pembayaran" value={awaiting.length} hint={idr(awaiting.reduce((s, r) => s + r.totalNet, 0))} icon={<Hourglass className="h-5 w-5" />} tone="amber" />
        <StatCard label="Dibayar Bulan Ini" value={idr(paidMonth.reduce((s, r) => s + r.totalNet, 0))} hint={`${paidMonth.length} pekan`} icon={<CheckCircle2 className="h-5 w-5" />} tone="green" />
        <StatCard label="Total Payroll Pekan Terakhir" value={runs[0] ? idr(runs[0].totalNet) : '—'} hint={runs[0] ? `${fmtDateId(runs[0].periodStart)} – ${fmtDateId(runs[0].periodEnd)}` : undefined} icon={<Wallet className="h-5 w-5" />} tone="kraft" />
      </div>
      <Card className="mt-4" pad={false}>
        <div className="p-4 pb-2"><SectionTitle>Payroll Disetujui</SectionTitle></div>
        {runs.length === 0 ? <EmptyState icon={<AlertTriangle className="h-6 w-6" />} title="Belum ada payroll disetujui" /> : (
          <Table>
            <thead><tr><Th>Periode</Th><Th>Status</Th><Th className="text-center">Karyawan</Th><Th right>Total Neto</Th><Th /></tr></thead>
            <tbody>{runs.slice(0, 8).map((r) => <tr key={r.id} className="hover:bg-slate-50"><Td className="font-medium">{fmtDateId(r.periodStart)} – {fmtDateId(r.periodEnd)}</Td><Td><PayrollBadge status={r.status} /></Td><Td className="text-center">{r.employeeCount}</Td><Td right className="font-semibold">{idr(r.totalNet)}</Td><Td right><Button size="sm" variant="secondary" onClick={() => navigate('/payroll')}>Buka</Button></Td></tr>)}</tbody>
          </Table>
        )}
      </Card>
    </>
  );
}
