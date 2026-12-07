import { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCheck, Pencil, PenLine, RefreshCw, Trash2 } from 'lucide-react';
import type { AttendanceLog, AttendanceLogDeletion, AttendanceRecord, DeviceDeleteSyncStatus, Employee, PunchType } from '../types';
import { STATUS_META, summarizeRecords } from '../engine/AttendanceEngine';
import { addDays, formatDuration, hhmmToMin, mondayOf, monthDates, saturdayOf, toWib, todayWib, weekDates, wibToIso } from '../engine/dateUtils';
import { DAY_SHORT } from '../constants';
import { fmtDateId, fmtDateTime, fmtTime } from '../utils/format';
import { addManualLog, deleteAttendanceLog, editAttendanceLogTime, processRange, verifyDay } from '../services/attendanceService';
import { COL } from '../services/db';
import { useCollection } from '../hooks/useCollection';
import { useHr, useScoped } from '../hooks/HrProvider';
import { AttendanceBadge, EmployeeSelect, PeriodNav, SearchInput } from '../components/shared';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, Modal, PageHeader, Pagination, Select, Spinner, StatCard, Table, Tabs, Td, Textarea, Th, useAction, usePagination } from '@/components/ui';
import { cn } from '@/utils/cn';

type Tab = 'daily' | 'weekly' | 'monthly' | 'logs';
const TONE_BG: Record<string, string> = { green: 'bg-emerald-100 text-emerald-800', amber: 'bg-amber-100 text-amber-800', red: 'bg-red-100 text-red-700', blue: 'bg-sky-100 text-sky-800', purple: 'bg-violet-100 text-violet-800', gray: 'bg-slate-100 text-slate-400', orange: 'bg-orange-100 text-orange-700' };

export default function AttendancePage() {
  const { user, can, today } = useHr();
  const personal = user.role === 'EMPLOYEE';
  const [tab, setTab] = useState<Tab>(personal ? 'weekly' : 'daily');
  const [date, setDate] = useState(today);
  const [month, setMonth] = useState(today.slice(0, 7));
  const tabs: { key: Tab; label: string }[] = [
    ...(personal ? [] : [{ key: 'daily' as Tab, label: 'Harian' }]),
    { key: 'weekly', label: 'Mingguan' },
    { key: 'monthly', label: 'Bulanan' },
    ...(can('attendance.manage') ? [{ key: 'logs' as Tab, label: 'Log Mentah' }] : []),
  ];
  return (
    <>
      <PageHeader title={personal ? 'Absensi Saya' : 'Absensi'} subtitle="Hari kerja Senin–Sabtu, 09.00–21.00 WIB. Raw log fingerprint tidak pernah diubah atau dihapus." actions={can('attendance.manage') && <ManualButton />} />
      <Tabs tabs={tabs} value={tab} onChange={setTab} />
      {tab === 'daily' && <DailyTab date={date} setDate={setDate} />}
      {tab === 'weekly' && <WeeklyTab date={date} setDate={setDate} />}
      {tab === 'monthly' && <MonthlyTab month={month} setMonth={setMonth} />}
      {tab === 'logs' && <LogsTab date={date} setDate={setDate} />}
    </>
  );
}

function useRecords(from: string, to: string) {
  return useScoped<AttendanceRecord>(COL.records, [{ field: 'date', op: '>=', value: from }, { field: 'date', op: '<=', value: to }]);
}

function useAutoProcessOnNewLogs(enabled: boolean, user: ReturnType<typeof useHr>['user'], fromDate: string, toDate: string) {
  const { settings } = useHr();
  const cut = `${String(settings.dayCutoffHour).padStart(2, '0')}:00`;
  const fromIso = wibToIso(fromDate, cut);
  const toIso = wibToIso(addDays(toDate, 1), cut);
  const logsQ = useCollection<AttendanceLog>(
    COL.logs,
    enabled ? [{ field: 'timestamp', op: '>=', value: fromIso }, { field: 'timestamp', op: '<=', value: toIso }] : null,
  );
  const sig = logsQ.loading ? '' : `${fromDate}|${toDate}|${logsQ.data.length}|${logsQ.data.map((l) => l.id).sort().slice(-1)[0] ?? ''}`;
  const doneSigRef = useRef('');
  const runningRef = useRef(false);

  useEffect(() => {
    if (!enabled || !sig || sig === doneSigRef.current || runningRef.current) return;
    runningRef.current = true;
    doneSigRef.current = sig;
    void processRange(user, fromDate, toDate)
      .catch(() => { doneSigRef.current = ''; })
      .finally(() => { runningRef.current = false; });
  }, [enabled, sig, user, fromDate, toDate]);
}

function activeOn(e: Employee, date: string) {
  return e.startDate <= date && (e.endDate ? e.endDate >= date : e.active);
}

// ---------------- Harian ----------------
function DailyTab({ date, setDate }: { date: string; setDate: (d: string) => void }) {
  const { user, can, employees, deptName, today, schedule, now, holidayMap } = useHr();
  const { data, loading } = useRecords(date, date);
  const { busy, run } = useAction();
  useAutoProcessOnNewLogs(can('attendance.manage'), user, date, date);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState('');
  const [editing, setEditing] = useState<{ e: Employee; r?: AttendanceRecord } | null>(null);
  const recMap = useMemo(() => new Map(data.map((r) => [r.employeeId, r])), [data]);
  const isWork = schedule.workDays.includes(new Date(date + 'T00:00:00Z').getUTCDay()) && !holidayMap.has(date);
  const rows = useMemo(() => employees.filter((e) => activeOn(e, date)).map((e) => ({ e, r: recMap.get(e.id) })), [employees, date, recMap]);
  const nowMin = now.getUTCHours() * 60 + now.getUTCMinutes() + 420;
  const ended = date < today || (date === today && nowMin % 1440 >= hhmmToMin(schedule.endTime));
  const sum = {
    hadir: rows.filter((x) => x.r?.clockIn && x.r.status !== 'INCOMPLETE').length,
    late: rows.filter((x) => x.r?.status === 'LATE').length,
    leave: rows.filter((x) => x.r && ['SICK', 'IZIN', 'CUTI'].includes(x.r.status)).length,
    absent: rows.filter((x) => x.r?.status === 'ABSENT').length,
    notIn: isWork ? rows.filter((x) => !x.r?.clockIn && !(x.r && ['SICK', 'IZIN', 'CUTI'].includes(x.r.status))).length : 0,
    notOut: rows.filter((x) => x.r?.clockIn && !x.r.clockOut).length,
  };
  const unverified = rows.filter((x) => x.r && !x.r.verified && isWork).length;
  const shown = rows.filter(({ e, r }) => {
    const s = q.trim().toLowerCase();
    if (s && !`${e.fullName} ${e.code}`.toLowerCase().includes(s)) return false;
    if (filter === 'notIn') return !r?.clockIn && !(r && ['SICK', 'IZIN', 'CUTI'].includes(r.status));
    if (filter === 'notOut') return r?.clockIn && !r.clockOut;
    if (filter) return r?.status === filter;
    return true;
  });
  const dailyPg = usePagination(shown, 10);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <PeriodNav mode="day" value={date} onChange={setDate} max={today} />
        {can('attendance.manage') && (
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" icon={<RefreshCw className="h-4 w-4" />} loading={busy} onClick={() => run(async () => { const r = await processRange(user, date, date); return r; }, 'Rekap diproses ulang dari raw log')}>Proses Ulang</Button>
            <Button icon={<CheckCheck className="h-4 w-4" />} disabled={!ended || !isWork} loading={busy} onClick={() => run(async () => { const r = await verifyDay(user, date); return r; }, 'Absensi hari ini diverifikasi')}>Verifikasi Hari Ini</Button>
          </div>
        )}
      </div>
      {!isWork && <Alert tone="info">{holidayMap.has(date) ? `Libur resmi: ${holidayMap.get(date)}.` : 'Hari istirahat mingguan.'} Kehadiran di hari ini hanya dibayar sebagai lembur yang disetujui Owner.</Alert>}
      {isWork && can('attendance.manage') && !ended && <Alert tone="info">Verifikasi tersedia setelah jam kerja selesai ({schedule.endTime} WIB).</Alert>}
      {isWork && can('attendance.manage') && ended && unverified > 0 && <Alert tone="warning">{unverified} record belum diverifikasi.{sum.notOut > 0 ? ` ${sum.notOut} karyawan belum clock-out — tinjau/koreksi sebelum verifikasi.` : ''}</Alert>}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
        <StatCard label="Hadir" value={sum.hadir} tone="green" />
        <StatCard label="Terlambat" value={sum.late} tone="amber" />
        <StatCard label="Izin/Sakit/Cuti" value={sum.leave} tone="purple" />
        <StatCard label="Tidak Hadir" value={sum.absent} tone="red" hint="final setelah jam pulang" />
        <StatCard label="Belum Absen Masuk" value={sum.notIn} tone="blue" />
        <StatCard label="Belum Clock Out" value={sum.notOut} tone="kraft" />
      </div>

      <Card pad={false}>
        <div className="flex flex-col gap-2 border-b border-slate-200 p-3 sm:flex-row">
          <SearchInput value={q} onChange={setQ} placeholder="Cari karyawan…" />
          <Select value={filter} onChange={(e) => setFilter(e.target.value)} className="sm:w-56">
            <option value="">Semua status</option>
            <option value="notIn">Belum absen masuk</option>
            <option value="notOut">Belum clock out</option>
            {(['PRESENT', 'LATE', 'ABSENT', 'SICK', 'IZIN', 'CUTI', 'INCOMPLETE'] as const).map((s) => <option key={s} value={s}>{STATUS_META[s].label}</option>)}
          </Select>
        </div>
        {loading ? <Spinner /> : shown.length === 0 ? <EmptyState title="Tidak ada data" hint="Tidak ada karyawan yang cocok dengan filter." /> : (
          <>
            <Table>
              <thead><tr><Th>Karyawan</Th><Th>Departemen</Th><Th>Masuk</Th><Th>Pulang</Th><Th>Lembur</Th><Th>Terlambat</Th><Th>Jam Kerja</Th><Th>Status</Th><Th>Verif.</Th>{can('attendance.manage') && <Th />}</tr></thead>
              <tbody>
                {dailyPg.sliced.map(({ e, r }) => (
                  <tr key={e.id} className="hover:bg-slate-50">
                    <Td><p className="font-medium text-slate-900">{e.fullName}</p><p className="text-xs text-slate-500">{e.code}</p></Td>
                    <Td>{deptName(e.departmentId)}</Td>
                    <Td>{fmtTime(r?.clockIn)}</Td>
                    <Td>{r?.clockIn && !r.clockOut && isWork ? <Badge tone="orange">belum</Badge> : fmtTime(r?.clockOut)}</Td>
                    <Td>{r?.otStart ? `${fmtTime(r.otStart)}–${r.otEnd ? fmtTime(r.otEnd) : '…'}` : '—'}</Td>
                    <Td>{r?.lateMinutes ? <span className="font-medium text-amber-700">{r.lateMinutes} mnt</span> : '—'}</Td>
                    <Td>{r?.workedMinutes ? formatDuration(r.workedMinutes) : '—'}</Td>
                    <Td>{r ? <AttendanceBadge status={r.status} /> : <Badge>{isWork ? (ended ? 'Belum diproses' : 'Belum masuk') : 'Libur'}</Badge>}</Td>
                    <Td>{r?.verified ? <Badge tone="green">✓</Badge> : <span className="text-slate-300">—</span>}</Td>
                    {can('attendance.manage') && (
                      <Td right>
                        <Button size="sm" variant="ghost" icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => setEditing({ e, r })} aria-label="Edit jam absensi" />
                      </Td>
                    )}
                  </tr>
                ))}
              </tbody>
            </Table>
            <Pagination page={dailyPg.page} total={dailyPg.total} pageSize={dailyPg.pageSize} onChange={dailyPg.setPage} />
          </>
        )}
      </Card>
      {editing && <EditAttendanceModal emp={editing.e} rec={editing.r} date={date} onClose={() => setEditing(null)} />}
    </div>
  );
}

function EditAttendanceModal({ emp, rec, date, onClose }: { emp: Employee; rec?: AttendanceRecord; date: string; onClose: () => void }) {
  const { user } = useHr();
  const [clockIn, setClockIn] = useState(rec?.clockIn ? toWib(rec.clockIn).time : '');
  const [clockOut, setClockOut] = useState(rec?.clockOut ? toWib(rec.clockOut).time : '');
  const [reason, setReason] = useState('');
  const { busy, run } = useAction();

  return (
    <Modal
      open
      onClose={onClose}
      size="sm"
      title={`Edit Absensi — ${emp.fullName}`}
      subtitle={`${fmtDateId(date, true)} · Raw log mesin tetap utuh`}
      footer={<><Button variant="secondary" onClick={onClose}>Batal</Button><Button loading={busy} onClick={async () => {
        const ok = await run(() => editAttendanceLogTime(user, {
          employeeId: emp.id,
          employeeName: emp.fullName,
          departmentId: emp.departmentId,
          date,
          clockIn: clockIn || null,
          clockOut: clockOut || null,
          reason,
        }).then(() => true), 'Jam absensi diperbarui & dicatat di audit log');
        if (ok) onClose();
      }}>Simpan Perubahan</Button></>}
    >
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Jam masuk (WIB)"><Input type="time" value={clockIn} onChange={(e) => setClockIn(e.target.value)} /></Field>
          <Field label="Jam pulang (WIB)"><Input type="time" value={clockOut} onChange={(e) => setClockOut(e.target.value)} /></Field>
        </div>
        <Field label="Alasan koreksi" required hint="Minimal 5 karakter (dicatat permanen di audit trail).">
          <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Mis. koreksi jam pulang karena lupa tap di mesin" />
        </Field>
      </div>
    </Modal>
  );
}

// ---------------- Mingguan ----------------
function WeeklyTab({ date, setDate }: { date: string; setDate: (d: string) => void }) {
  const { user, can, employees, deptName, today, schedule, now } = useHr();
  const monday = mondayOf(date);
  const dates = weekDates(monday);
  const sat = saturdayOf(monday);
  const { data, loading } = useRecords(monday, sat);
  const { busy, run } = useAction();
  useAutoProcessOnNewLogs(can('attendance.manage'), user, monday, sat);
  const map = useMemo(() => new Map(data.map((r) => [`${r.employeeId}|${r.date}`, r])), [data]);
  const list = employees.filter((e) => dates.some((d) => activeOn(e, d)));
  const weeklyPg = usePagination(list, 10);
  const satRecs = data.filter((r) => r.date === sat);
  const satNeed = list.filter((e) => activeOn(e, sat));
  const satVerified = satNeed.length > 0 && satNeed.every((e) => map.get(`${e.id}|${sat}`)?.verified);
  const satEnded = sat < today || (sat === today && ((now.getUTCHours() * 60 + now.getUTCMinutes() + 420) % 1440) >= hhmmToMin(schedule.endTime));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <PeriodNav mode="week" value={date} onChange={setDate} />
        {can('attendance.manage') && (
          <Button icon={<CheckCheck className="h-4 w-4" />} disabled={!satEnded || satVerified} loading={busy} onClick={() => run(async () => { const r = await verifyDay(user, sat); return r; }, 'Absensi Sabtu diverifikasi — payroll mingguan disiapkan otomatis')}>
            {satVerified ? 'Sabtu Terverifikasi' : 'Verifikasi Absensi Sabtu'}
          </Button>
        )}
      </div>
      <Alert tone={satVerified ? 'success' : 'info'}>
        {satVerified ? `Absensi Sabtu ${fmtDateId(sat)} sudah diverifikasi (${satRecs.length} record). Payroll pekan ini dapat dihitung & difinalisasi.` : `Absensi Sabtu ${fmtDateId(sat)} ${satEnded ? 'siap diverifikasi Admin.' : 'belum dapat diverifikasi (jam kerja belum selesai).'} Payroll tidak dapat difinalisasi sebelum ini selesai.`}
      </Alert>
      <Card pad={false}>
        {loading ? <Spinner /> : list.length === 0 ? <EmptyState title="Tidak ada karyawan aktif pada pekan ini" /> : (
          <Table className="min-w-[760px]">
            <thead>
              <tr>
                <Th>Karyawan</Th>
                {dates.map((d, i) => <Th key={d} className="text-center"><div>{DAY_SHORT[(i + 1) % 7]}</div><div className="font-normal normal-case text-slate-400">{d.slice(8)}</div></Th>)}
                <Th className="text-center">Hadir</Th><Th className="text-center">Telat</Th><Th className="text-center">Alpa</Th><Th className="text-center">Lembur</Th>
              </tr>
            </thead>
            <tbody>
              {weeklyPg.sliced.map((e) => {
                const recs = dates.map((d) => map.get(`${e.id}|${d}`)).filter(Boolean) as AttendanceRecord[];
                const s = summarizeRecords(recs);
                return (
                  <tr key={e.id} className="hover:bg-slate-50">
                    <Td><p className="font-medium text-slate-900">{e.fullName}</p><p className="text-xs text-slate-500">{deptName(e.departmentId)}</p></Td>
                    {dates.map((d) => {
                      const r = map.get(`${e.id}|${d}`);
                      const m = r ? STATUS_META[r.status] : null;
                      return (
                        <Td key={d} className="text-center">
                          {activeOn(e, d) ? (
                            <span title={r ? `${m!.label}${r.clockIn ? ` · ${fmtTime(r.clockIn)}–${fmtTime(r.clockOut)}` : ''}${r.verified ? ' · terverifikasi' : ''}` : 'Belum ada data'} className={cn('inline-flex h-7 w-7 items-center justify-center rounded-md text-xs font-bold', r ? TONE_BG[m!.tone] : 'bg-slate-50 text-slate-300', r?.verified && 'ring-1 ring-inset ring-emerald-400')}>
                              {r ? m!.short : '·'}
                            </span>
                          ) : <span className="text-slate-200">–</span>}
                        </Td>
                      );
                    })}
                    <Td className="text-center font-medium">{s.hadir}</Td>
                    <Td className="text-center">{s.late || '—'}</Td>
                    <Td className="text-center">{s.absent || '—'}</Td>
                    <Td className="text-center">{s.otMinutes ? formatDuration(s.otMinutes) : '—'}</Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        )}
        <Pagination page={weeklyPg.page} total={weeklyPg.total} pageSize={weeklyPg.pageSize} onChange={weeklyPg.setPage} />
        <div className="flex flex-wrap gap-x-4 gap-y-1 border-t border-slate-100 p-3 text-xs text-slate-500">
          {(['PRESENT', 'LATE', 'SICK', 'IZIN', 'CUTI', 'ABSENT', 'INCOMPLETE'] as const).map((s) => <span key={s} className="flex items-center gap-1.5"><span className={cn('inline-flex h-5 w-5 items-center justify-center rounded text-[10px] font-bold', TONE_BG[STATUS_META[s].tone])}>{STATUS_META[s].short}</span>{STATUS_META[s].label}</span>)}
          <span className="flex items-center gap-1.5"><span className="inline-flex h-5 w-5 items-center justify-center rounded bg-emerald-100 text-[10px] font-bold ring-1 ring-inset ring-emerald-400">H</span>Cincin hijau = terverifikasi</span>
        </div>
      </Card>
    </div>
  );
}

// ---------------- Bulanan ----------------
function MonthlyTab({ month, setMonth }: { month: string; setMonth: (m: string) => void }) {
  const { employees, deptName } = useHr();
  const dates = monthDates(month);
  const { data, loading } = useRecords(dates[0], dates[dates.length - 1]);
  const single = employees.length === 1;
  const byEmp = useMemo(() => {
    const m = new Map<string, AttendanceRecord[]>();
    data.forEach((r) => (m.get(r.employeeId) ?? m.set(r.employeeId, []).get(r.employeeId)!).push(r));
    return m;
  }, [data]);
  const singleSorted = useMemo(() => [...data].sort((a, b) => b.date.localeCompare(a.date)), [data]);
  const multiEmps = useMemo(() => employees.filter((e) => byEmp.has(e.id) || e.active), [employees, byEmp]);
  const singlePg = usePagination(singleSorted, 10);
  const multiPg = usePagination(multiEmps, 10);
  return (
    <div className="space-y-4">
      <PeriodNav mode="month" value={month} onChange={setMonth} max={todayWib()} />
      <Card pad={false}>
        {loading ? <Spinner /> : single ? (
          <>
            <Table>
              <thead><tr><Th>Tanggal</Th><Th>Masuk</Th><Th>Pulang</Th><Th>Terlambat</Th><Th>Jam kerja</Th><Th>Lembur</Th><Th>Status</Th></tr></thead>
              <tbody>
                {singlePg.sliced.map((r) => (
                  <tr key={r.id} className="hover:bg-slate-50">
                    <Td>{fmtDateId(r.date, true)}</Td><Td>{fmtTime(r.clockIn)}</Td><Td>{fmtTime(r.clockOut)}</Td>
                    <Td>{r.lateMinutes ? `${r.lateMinutes} mnt` : '—'}</Td><Td>{r.workedMinutes ? formatDuration(r.workedMinutes) : '—'}</Td><Td>{r.otMinutes ? formatDuration(r.otMinutes) : '—'}</Td>
                    <Td><AttendanceBadge status={r.status} /></Td>
                  </tr>
                ))}
                {data.length === 0 && <tr><Td colSpan={7}><EmptyState title="Belum ada data bulan ini" /></Td></tr>}
              </tbody>
            </Table>
            <Pagination page={singlePg.page} total={singlePg.total} pageSize={singlePg.pageSize} onChange={singlePg.setPage} />
          </>
        ) : employees.length === 0 ? <EmptyState title="Tidak ada karyawan" /> : (
          <>
            <Table className="min-w-[860px]">
              <thead><tr><Th>Karyawan</Th><Th>Departemen</Th><Th className="text-center">Hari Kerja</Th><Th className="text-center">Hadir</Th><Th className="text-center">Terlambat</Th><Th className="text-center">Menit Telat</Th><Th className="text-center">Sakit</Th><Th className="text-center">Izin</Th><Th className="text-center">Cuti</Th><Th className="text-center">Alpa</Th><Th className="text-center">Jam Kerja</Th></tr></thead>
              <tbody>
                {multiPg.sliced.map((e) => {
                  const s = summarizeRecords(byEmp.get(e.id) ?? []);
                  return (
                    <tr key={e.id} className="hover:bg-slate-50">
                      <Td><p className="font-medium text-slate-900">{e.fullName}</p><p className="text-xs text-slate-500">{e.code}</p></Td>
                      <Td>{deptName(e.departmentId)}</Td>
                      <Td className="text-center">{s.workdays}</Td><Td className="text-center font-medium">{s.hadir}</Td>
                      <Td className="text-center">{s.late || '—'}</Td><Td className="text-center">{s.lateMinutes || '—'}</Td>
                      <Td className="text-center">{s.sick || '—'}</Td><Td className="text-center">{s.izin || '—'}</Td><Td className="text-center">{s.cuti || '—'}</Td>
                      <Td className="text-center">{s.absent ? <span className="font-semibold text-red-600">{s.absent}</span> : '—'}</Td>
                      <Td className="text-center">{s.workedMinutes ? formatDuration(s.workedMinutes) : '—'}</Td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
            <Pagination page={multiPg.page} total={multiPg.total} pageSize={multiPg.pageSize} onChange={multiPg.setPage} />
          </>
        )}
      </Card>
    </div>
  );
}

// ---------------- Log mentah ----------------
const DEL_STATUS_TONE: Record<DeviceDeleteSyncStatus, 'gray' | 'amber' | 'green' | 'red' | 'blue'> = {
  PENDING: 'amber',
  PROCESSING: 'blue',
  SUCCESS: 'green',
  FAILED: 'red',
  UNSUPPORTED: 'gray',
  VERIFY_REQUIRED: 'amber',
};

function LogsTab({ date, setDate }: { date: string; setDate: (d: string) => void }) {
  const { user, can, employees, settings, today } = useHr();
  const from = wibToIso(date, `${String(settings.dayCutoffHour).padStart(2, '0')}:00`);
  const to = wibToIso(addDays(date, 1), `${String(settings.dayCutoffHour).padStart(2, '0')}:00`);
  const { data, loading } = useCollection<AttendanceLog>(COL.logs, [{ field: 'timestamp', op: '>=', value: from }, { field: 'timestamp', op: '<=', value: to }]);
  const { data: deletions } = useCollection<AttendanceLogDeletion>(COL.logDeletions, can('attendance.manage') ? [] : null);
  const [delTarget, setDelTarget] = useState<{ log: AttendanceLog; empName: string | null } | null>(null);
  const [delReason, setDelReason] = useState('');
  const { busy, run } = useAction();

  const fp = new Map(employees.map((e) => [e.fingerprintId, e]));
  const delById = useMemo(() => new Map(deletions.map((d) => [d.eventId, d])), [deletions]);
  const sorted = useMemo(() => [...data].sort((a, b) => b.timestamp.localeCompare(a.timestamp)), [data]);
  const sortedDel = useMemo(() => [...deletions].sort((a, b) => b.deletedAt.localeCompare(a.deletedAt)), [deletions]);
  const logsPg = usePagination(sorted, 10);
  const delPg = usePagination(sortedDel, 10);

  return (
    <div className="space-y-4">
      <PeriodNav mode="day" value={date} onChange={setDate} max={today} />
      <Alert tone="info">Raw log bersifat <b>immutable</b> dan dideduplikasi dengan Event ID. Penghapusan log dilakukan secara <b>soft-delete</b> agar raw event &amp; audit trail tetap utuh serta diblokir dari sinkronisasi ulang.</Alert>
      <Card pad={false}>
        {loading ? <Spinner /> : sorted.length === 0 ? <EmptyState title="Tidak ada log pada tanggal ini" /> : (
          <>
            <Table className="min-w-[880px]">
              <thead><tr><Th>Waktu (WIB)</Th><Th>Karyawan</Th><Th>ID FP</Th><Th>Jenis</Th><Th>Sumber</Th><Th>Perangkat</Th><Th>Event ID</Th><Th>Status</Th>{can('attendance.manage') && <Th />}</tr></thead>
              <tbody>
                {logsPg.sliced.map((l) => {
                  const e = employees.find((x) => x.id === l.employeeId) ?? fp.get(l.fingerprintId);
                  const del = delById.get(l.id);
                  return (
                    <tr key={l.id} className={cn('hover:bg-slate-50', del && 'bg-red-50/40 opacity-75')}>
                      <Td>{fmtDateTime(l.timestamp)}</Td>
                      <Td>{e ? e.fullName : <Badge tone="amber">Tak terpetakan</Badge>}</Td>
                      <Td>{l.fingerprintId}</Td>
                      <Td><Badge tone={l.type.startsWith('OT') ? 'purple' : l.type === 'CLOCK_OUT' ? 'orange' : l.type === 'PUNCH' ? 'gray' : 'green'}>{LOG_LABEL[l.type]}</Badge></Td>
                      <Td><Badge tone={l.source === 'MANUAL' ? 'amber' : 'blue'}>{l.source}</Badge>{l.note && <span className="ml-1.5 text-xs text-slate-500" title={l.note}>ⓘ</span>}</Td>
                      <Td>{l.deviceId}</Td>
                      <Td className="max-w-[160px] truncate font-mono text-[11px] text-slate-400">{l.id}</Td>
                      <Td>{del ? <Badge tone="red">Dibatalkan</Badge> : <Badge tone="green">Aktif</Badge>}</Td>
                      {can('attendance.manage') && (
                        <Td right>
                          {!del && (
                            <Button size="sm" variant="ghost" icon={<Trash2 className="h-3.5 w-3.5 text-red-600" />} onClick={() => { setDelReason(''); setDelTarget({ log: l, empName: e?.fullName ?? null }); }} aria-label="Hapus log" />
                          )}
                        </Td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </Table>
            <Pagination page={logsPg.page} total={logsPg.total} pageSize={logsPg.pageSize} onChange={logsPg.setPage} />
          </>
        )}
      </Card>

      {can('attendance.manage') && sortedDel.length > 0 && (
        <Card pad={false}>
          <div className="border-b border-slate-200 px-4 py-3 text-sm font-semibold text-slate-800">Histori Penghapusan Log &amp; Status Sinkronisasi Mesin ({sortedDel.length})</div>
          <Table className="min-w-[880px]">
            <thead><tr><Th>Waktu Log</Th><Th>Karyawan / PIN</Th><Th>Alasan</Th><Th>Dihapus Oleh</Th><Th>Status Mesin</Th><Th>Respons / Keterangan</Th><Th>Konfirmasi</Th></tr></thead>
            <tbody>
              {delPg.sliced.map((d) => (
                <tr key={d.id} className="hover:bg-slate-50">
                  <Td className="whitespace-nowrap text-xs">{fmtDateTime(d.timestamp)}</Td>
                  <Td><p className="font-medium text-slate-900">{d.employeeName || `PIN ${d.fingerprintId}`}</p><p className="font-mono text-[11px] text-slate-400">{d.deviceId} · {d.eventId}</p></Td>
                  <Td className="max-w-[200px] text-xs text-slate-700">{d.reason}</Td>
                  <Td className="text-xs">{d.deletedByName}<br /><span className="text-slate-400">{d.deletedByRole}</span></Td>
                  <Td><Badge tone={DEL_STATUS_TONE[d.deviceSyncStatus]}>{d.deviceSyncStatus}</Badge></Td>
                  <Td className="max-w-[260px] text-xs text-slate-600">{d.deviceSyncMessage}</Td>
                  <Td className="whitespace-nowrap text-xs text-slate-500">{d.confirmedAt ? fmtDateTime(d.confirmedAt) : '—'}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
          <Pagination page={delPg.page} total={delPg.total} pageSize={delPg.pageSize} onChange={delPg.setPage} />
        </Card>
      )}

      {delTarget && (
        <Modal
          open
          onClose={() => setDelTarget(null)}
          title="Konfirmasi Hapus Log Absensi"
          subtitle="Soft-delete di ERP (raw log & audit trail tetap tersimpan)"
          footer={<><Button variant="secondary" onClick={() => setDelTarget(null)}>Batal</Button><Button variant="danger" loading={busy} onClick={async () => {
            const ok = await run(() => deleteAttendanceLog(user, delTarget.log, delReason, delTarget.empName).then(() => true), 'Log dibatalkan & rekap dihitung ulang');
            if (ok) setDelTarget(null);
          }}>Hapus Log Ini</Button></>}
        >
          <div className="space-y-3 text-sm">
            <div className="rounded-lg bg-slate-50 p-3 text-xs space-y-1">
              <p><b>Karyawan / PIN:</b> {delTarget.empName || `PIN ${delTarget.log.fingerprintId}`} (ID FP: {delTarget.log.fingerprintId})</p>
              <p><b>Waktu:</b> {fmtDateTime(delTarget.log.timestamp)}</p>
              <p><b>Perangkat:</b> {delTarget.log.deviceId} · <b>Jenis:</b> {LOG_LABEL[delTarget.log.type]}</p>
              <p className="font-mono text-[11px] text-slate-500"><b>Event ID:</b> {delTarget.log.id}</p>
            </div>
            <Alert tone="warning">
              Mesin Solution X100-C tidak mendukung penghapusan 1 transaksi secara individual (hanya hapus seluruh log yang dilarang). Log akan ditandai <b>UNSUPPORTED</b> untuk mesin fisik, namun dibatalkan di ERP dan otomatis diblokir jika mesin mengirim ulang.
            </Alert>
            <Field label="Alasan penghapusan" required hint="Minimal 5 karakter.">
              <Textarea rows={2} value={delReason} onChange={(e) => setDelReason(e.target.value)} placeholder="Mis. tap salah orang / log uji coba" />
            </Field>
          </div>
        </Modal>
      )}
    </div>
  );
}
const LOG_LABEL: Record<PunchType, string> = { CLOCK_IN: 'Clock In', CLOCK_OUT: 'Clock Out', OT_START: 'Overtime Start', OT_END: 'Overtime End', PUNCH: 'Punch (generik)' };

// ---------------- Input manual ----------------
function ManualButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" icon={<PenLine className="h-4 w-4" />} onClick={() => setOpen(true)}>Input Manual</Button>
      {open && <ManualModal onClose={() => setOpen(false)} />}
    </>
  );
}

function ManualModal({ onClose }: { onClose: () => void }) {
  const { user, employees, today } = useHr();
  const [f, setF] = useState({ employeeId: '', type: 'CLOCK_IN' as PunchType, date: today, time: '09:00', note: '' });
  const { busy, run } = useAction();
  return (
    <Modal open onClose={onClose} size="sm" title="Input Absensi Manual" subtitle="Untuk mesin rusak/lupa scan. Tercatat sebagai log sumber MANUAL + audit."
      footer={<><Button variant="secondary" onClick={onClose}>Batal</Button><Button loading={busy} onClick={async () => (await run(() => addManualLog(user, f).then(() => true), 'Log manual dicatat')) && onClose()}>Simpan</Button></>}>
      <div className="space-y-4">
        <Field label="Karyawan" required><EmployeeSelect employees={employees} value={f.employeeId} onChange={(v) => setF({ ...f, employeeId: v })} /></Field>
        <Field label="Jenis" required>
          <Select value={f.type} onChange={(e) => setF({ ...f, type: e.target.value as PunchType })}>
            <option value="CLOCK_IN">Clock In</option><option value="CLOCK_OUT">Clock Out</option><option value="OT_START">Overtime Start</option><option value="OT_END">Overtime End</option>
          </Select>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Tanggal" required><Input type="date" max={today} value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
          <Field label="Jam (WIB)" required><Input type="time" value={f.time} onChange={(e) => setF({ ...f, time: e.target.value })} /></Field>
        </div>
        <Field label="Alasan" required><Textarea rows={2} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="Mis. mesin fingerprint error" /></Field>
      </div>
    </Modal>
  );
}
