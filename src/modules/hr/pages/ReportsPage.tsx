import { useState, type ReactNode } from 'react';
import { Download } from 'lucide-react';
import type { AttendanceRecord, LeaveRequest, OvertimeRequest, PayrollRecord } from '../types';
import { summarizeRecords } from '../engine/AttendanceEngine';
import { leaveDef } from '../constants';
import { monthDates, mondayOf, todayWib } from '../engine/dateUtils';
import { payrollRunId } from '../engine/PayrollEngine';
import { COL, db } from '../services/db';
import { downloadText, toCsv } from '../utils/csv';
import { fmtDateId, fmtTime, monthLabel } from '../utils/format';
import { useHr } from '../hooks/HrProvider';
import { PeriodNav } from '../components/shared';
import { Button, Card, PageHeader, useAction } from '@/components/ui';

function ReportCard({ title, desc, picker, onRun }: { title: string; desc: string; picker?: ReactNode; onRun: () => Promise<string> }) {
  const { busy, run } = useAction();
  return (
    <Card className="flex flex-col gap-3">
      <div><h3 className="font-semibold text-slate-900">{title}</h3><p className="mt-0.5 text-sm text-slate-500">{desc}</p></div>
      {picker}
      <Button className="mt-auto self-start" variant="secondary" icon={<Download className="h-4 w-4" />} loading={busy} onClick={() => run(async () => { const f = await onRun(); return f; }, 'Laporan diunduh')}>Unduh CSV</Button>
    </Card>
  );
}

export default function ReportsPage() {
  const { user, employees, deptName } = useHr();
  const finance = user.role === 'FINANCE';
  const [month, setMonth] = useState(todayWib().slice(0, 7));
  const [week, setWeek] = useState(mondayOf(todayWib()));
  const dates = monthDates(month);
  const empMap = new Map(employees.map((e) => [e.id, e]));

  return (
    <>
      <PageHeader title="Laporan" subtitle={finance ? 'Laporan payroll yang telah disetujui' : 'Ekspor data HR ke CSV (dapat dibuka di Excel)'} />
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {!finance && (
          <ReportCard title="Rekap Absensi Bulanan" desc="Hadir, terlambat, izin/sakit/cuti, alpa, jam kerja per karyawan." picker={<PeriodNav mode="month" value={month} onChange={setMonth} />}
            onRun={async () => {
              const recs = await db.list<AttendanceRecord>(COL.records, [{ field: 'date', op: '>=', value: dates[0] }, { field: 'date', op: '<=', value: dates[dates.length - 1] }]);
              const rows: (string | number)[][] = [['Kode', 'Nama', 'Departemen', 'Hari Kerja', 'Hadir', 'Terlambat', 'Menit Terlambat', 'Sakit', 'Izin', 'Cuti', 'Alpa', 'Tidak Lengkap', 'Jam Kerja', 'Menit Lembur (FP)']];
              employees.forEach((e) => {
                const s = summarizeRecords(recs.filter((r) => r.employeeId === e.id));
                rows.push([e.code, e.fullName, deptName(e.departmentId), s.workdays, s.hadir, s.late, s.lateMinutes, s.sick, s.izin, s.cuti, s.absent, s.incomplete, (s.workedMinutes / 60).toFixed(1), s.otMinutes]);
              });
              downloadText(`absensi-${month}.csv`, toCsv(rows));
              return 'ok';
            }} />
        )}
        {!finance && (
          <ReportCard title="Detail Absensi Harian" desc="Satu baris per karyawan per hari (masuk, pulang, lembur, status)." picker={<PeriodNav mode="month" value={month} onChange={setMonth} />}
            onRun={async () => {
              const recs = await db.list<AttendanceRecord>(COL.records, [{ field: 'date', op: '>=', value: dates[0] }, { field: 'date', op: '<=', value: dates[dates.length - 1] }]);
              const rows: (string | number)[][] = [['Tanggal', 'Kode', 'Nama', 'Status', 'Masuk', 'Pulang', 'OT Start', 'OT End', 'Terlambat (mnt)', 'Jam Kerja (mnt)', 'Terverifikasi']];
              [...recs].sort((a, b) => a.date.localeCompare(b.date) || a.employeeName.localeCompare(b.employeeName)).forEach((r) => rows.push([r.date, r.employeeId, r.employeeName, r.status, fmtTime(r.clockIn), fmtTime(r.clockOut), fmtTime(r.otStart), fmtTime(r.otEnd), r.lateMinutes, r.workedMinutes, r.verified ? 'Ya' : 'Tidak']));
              downloadText(`absensi-harian-${month}.csv`, toCsv(rows));
              return 'ok';
            }} />
        )}
        <ReportCard title="Rekap Payroll Mingguan" desc={finance ? 'Payroll berstatus Disetujui/Dibayar.' : 'Gaji pokok, lembur, tunjangan, potongan, gaji bersih, rekening.'} picker={<PeriodNav mode="week" value={week} onChange={setWeek} />}
          onRun={async () => {
            const where = [{ field: 'runId', op: '==' as const, value: payrollRunId(mondayOf(week)) }, ...(finance ? [{ field: 'runStatus', op: 'in' as const, value: ['APPROVED', 'PAID'] }] : [])];
            const recs = await db.list<PayrollRecord>(COL.payrollRecords, where);
            if (!recs.length) throw new Error('Belum ada data payroll yang dapat diunduh untuk pekan ini.');
            const rows: (string | number)[][] = [['Kode', 'Nama', 'Jabatan', 'Departemen', 'Status Payroll', 'Hari Dibayar', 'Upah Harian', 'Gaji Pokok', 'Lembur', 'Tunjangan', 'Bonus', 'Insentif', 'Potongan', 'Gaji Bersih', 'Bank', 'No. Rekening', 'Atas Nama']];
            recs.sort((a, b) => a.employeeCode.localeCompare(b.employeeCode)).forEach((r) => rows.push([r.employeeCode, r.employeeName, r.position, r.departmentName, r.runStatus, r.paidDays, r.dailyWageSnapshot, r.basePay, r.overtimePay, r.allowances, r.bonus, r.incentive, r.deductions, r.net, r.bank?.bankName ?? '', r.bank?.accountNumber ?? '', r.bank?.accountName ?? '']));
            rows.push(['', 'TOTAL', '', '', '', '', '', recs.reduce((s, r) => s + r.basePay, 0), recs.reduce((s, r) => s + r.overtimePay, 0), recs.reduce((s, r) => s + r.allowances, 0), recs.reduce((s, r) => s + r.bonus, 0), recs.reduce((s, r) => s + r.incentive, 0), recs.reduce((s, r) => s + r.deductions, 0), recs.reduce((s, r) => s + r.net, 0)]);
            downloadText(`payroll-${mondayOf(week)}.csv`, toCsv(rows));
            return 'ok';
          }} />
        {!finance && (
          <ReportCard title="Rekap Lembur" desc="Pengajuan, persetujuan Owner, verifikasi, dan durasi dibayar." picker={<PeriodNav mode="month" value={month} onChange={setMonth} />}
            onRun={async () => {
              const list = await db.list<OvertimeRequest>(COL.overtime, [{ field: 'date', op: '>=', value: dates[0] }, { field: 'date', op: '<=', value: dates[dates.length - 1] }]);
              const rows: (string | number)[][] = [['No.', 'Tanggal', 'Karyawan', 'Rencana', 'Menit Rencana', 'Status Persetujuan', 'Disetujui Oleh', 'Verifikasi', 'Menit Dibayar', 'Diajukan Oleh', 'Alasan']];
              list.sort((a, b) => a.date.localeCompare(b.date)).forEach((o) => rows.push([o.requestNo, o.date, o.employeeName, `${o.plannedStart}-${o.plannedEnd}`, o.plannedMinutes, o.status, o.decidedByName ?? '', o.verification, o.verifiedMinutes ?? 0, o.requestedByName, o.reason]));
              downloadText(`lembur-${month}.csv`, toCsv(rows));
              return 'ok';
            }} />
        )}
        {!finance && (
          <ReportCard title="Rekap Izin, Sakit & Cuti" desc="Pengajuan beserta hak upah yang ditetapkan." picker={<PeriodNav mode="month" value={month} onChange={setMonth} />}
            onRun={async () => {
              const list = (await db.list<LeaveRequest>(COL.leaves, [{ field: 'endDate', op: '>=', value: dates[0] }])).filter((l) => l.startDate <= dates[dates.length - 1]);
              const rows: (string | number)[][] = [['Karyawan', 'Jenis', 'Mulai', 'Selesai', 'Hari Kerja', 'Hari Dibayar', 'Status', 'Dasar Hak Upah']];
              list.forEach((l) => rows.push([l.employeeName, leaveDef(l.subType).label, l.startDate, l.endDate, l.workingDays, l.paidDays ?? '', l.status, l.payBasis ?? '']));
              downloadText(`izin-cuti-${month}.csv`, toCsv(rows));
              return 'ok';
            }} />
        )}
        <ReportCard title="Daftar Karyawan" desc="Data master karyawan aktif & nonaktif." onRun={async () => {
          const wage = user.role !== 'KEPALA_BAGIAN';
          const rows: (string | number)[][] = [['Kode', 'Nama', 'Jabatan', 'Departemen', 'Mulai Kerja', 'Status', 'ID Fingerprint', 'Telepon', ...(wage ? ['Upah Harian'] : [])]];
          employees.forEach((e) => rows.push([e.code, e.fullName, e.position, deptName(e.departmentId), fmtDateId(e.startDate), e.active ? 'Aktif' : 'Nonaktif', e.fingerprintId, e.phone, ...(wage ? [e.dailyWage] : [])]));
          downloadText('karyawan.csv', toCsv(rows));
          return empMap.size ? 'ok' : 'kosong';
        }} />
      </div>
      <p className="mt-4 text-xs text-slate-400">Periode: {monthLabel(month)} · berkas CSV memakai pemisah koma dan kode UTF-8 (dapat dibuka langsung di Excel).</p>
    </>
  );
}
