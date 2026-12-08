/* eslint-disable */
// Uji unit engine murni (tanpa DB) — aturan bisnis inti HOMYPACK.
import { DEFAULT_SCHEDULE, DEFAULT_SETTINGS } from '../src/modules/hr/constants';
import { deriveDay, getDayType, holidayMap, checkScheduleCompliance, summarizeRecords } from '../src/modules/hr/engine/AttendanceEngine';
import { calculateOvertime, evaluateOvertimeAttendance, hourlyWage, payableMinutes } from '../src/modules/hr/engine/OvertimeEngine';
import { priorContinuousSickDays, resolveLeavePay } from '../src/modules/hr/engine/LeaveEngine';
import { calculatePayroll, wageOn } from '../src/modules/hr/engine/PayrollEngine';
import { wibToIso, mondayOf, addDays, dowOf } from '../src/modules/hr/engine/dateUtils';
import { buildEventId } from '../src/modules/hr/engine/eventId';
import { validateEmployee, validateLeave } from '../src/modules/hr/engine/validators';

let pass = 0, failN = 0;
const ok = (c: boolean, msg: string) => { c ? pass++ : failN++; console.log(`${c ? 'PASS' : 'FAIL'}  ${msg}`); };
const S = DEFAULT_SETTINGS, SCH = DEFAULT_SCHEDULE;
const hol = holidayMap([]);

// ---------- Absensi ----------
const MON = '2026-01-05'; // Senin
ok(dowOf(MON) === 1, 'fixture: 2026-01-05 adalah Senin');
const emp = { id: 'E1', fullName: 'Tes', departmentId: 'D', startDate: '2025-01-01', endDate: null };
const log = (type: string, date: string, time: string, id = type + time) => ({ id, deviceId: 'D', fingerprintId: '1', employeeId: 'E1', type, timestamp: wibToIso(date, time), source: 'MOCK' } as any);
const NOW = wibToIso('2026-01-07', '10:00');
const mk = (inTime: string, outTime?: string) => deriveDay({ employee: emp, date: MON, logs: [log('CLOCK_IN', MON, inTime), ...(outTime ? [log('CLOCK_OUT', MON, outTime)] : [])], corrections: [], schedule: SCH, settings: S, holidays: hol, nowIso: NOW });
ok(mk('09:10', '21:00').lateMinutes === 0 && mk('09:10', '21:00').status === 'PRESENT', 'masuk 09:10 (tepat toleransi 10 mnt) = tidak terlambat');
ok(mk('09:11', '21:00').lateMinutes === 11 && mk('09:11', '21:00').status === 'LATE', 'masuk 09:11 = terlambat 11 menit');
ok(mk('08:40', '21:30').status === 'PRESENT' && mk('08:40', '21:30').otMinutes === 0, 'pulang 21:30 TIDAK otomatis lembur');
ok(mk('09:00').status === 'INCOMPLETE', 'clock-in tanpa clock-out (hari lampau) = INCOMPLETE');
const absent = deriveDay({ employee: emp, date: MON, logs: [], corrections: [], schedule: SCH, settings: S, holidays: hol, nowIso: NOW });
ok(absent.status === 'ABSENT', 'tanpa log pada hari kerja lampau = ABSENT');
const sunday = '2026-01-04';
ok(getDayType(sunday, SCH, hol) === 'WEEKLY_REST', 'Minggu = hari istirahat mingguan');
const midnight = deriveDay({ employee: emp, date: MON, logs: [log('CLOCK_IN', MON, '09:00'), log('CLOCK_OUT', MON, '21:00'), log('OT_START', MON, '21:05'), { ...log('OT_END', MON, '00:30'), timestamp: wibToIso('2026-01-06', '00:30') }], corrections: [], schedule: SCH, settings: S, holidays: hol, nowIso: NOW });
ok(midnight.otMinutes === 205, 'OT melewati tengah malam dihitung 205 menit (21:05–00:30)');
const noOtReq = deriveDay({ employee: emp, date: MON, logs: [log('CLOCK_IN', MON, '09:00'), log('CLOCK_OUT', MON, '21:00'), log('OT_START', MON, '21:05'), log('OT_END', MON, '23:00')], corrections: [], hasApprovedOvertime: false, schedule: SCH, settings: S, holidays: hol, nowIso: NOW });
ok(noOtReq.otMinutes === 0 && noOtReq.otStart === null && noOtReq.otEnd === null, 'tanpa pengajuan lembur disetujui → tap OT tidak dicatat sebagai lembur');
const generic = deriveDay({ employee: emp, date: MON, logs: [log('PUNCH', MON, '08:55', 'p1'), log('PUNCH', MON, '21:03', 'p2')], corrections: [], schedule: SCH, settings: S, holidays: hol, nowIso: NOW });
ok(!!generic.clockIn && !!generic.clockOut, 'punch generik (tanpa jenis) diinferensi: sesi masuk=masuk, sesi pulang=pulang');
// Pengujian wajib aturan baru (Kasus 1–6)
const punchAt = (nowHhmm: string, ...times: string[]) =>
  deriveDay({ employee: emp, date: MON, logs: times.map((t, idx) => log('PUNCH', MON, t, `k${idx}`)), corrections: [], schedule: SCH, settings: S, holidays: hol, nowIso: wibToIso(MON, nowHhmm) });
const k1 = punchAt('12:30', '08:01', '08:04', '08:06');
ok(k1.clockIn === wibToIso(MON, '08:01') && k1.clockOut === null, 'Kasus 1: 08:01, 08:04, 08:06 → masuk 08:01, pulang kosong');
const k2 = punchAt('20:44', '08:01', '12:00', '18:00', '20:44');
ok(k2.clockIn === wibToIso(MON, '08:01') && k2.clockOut === null, 'Kasus 2: 08:01, 12:00, 18:00, 20:44 → masuk 08:01, pulang kosong');
const k3 = punchAt('21:00', '08:01', '08:04', '20:50');
ok(k3.clockIn === wibToIso(MON, '08:01') && k3.clockOut === wibToIso(MON, '20:50'), 'Kasus 3: 08:01, 08:04, 20:50 → masuk 08:01, pulang 20:50');
const k4 = punchAt('21:05', '08:01');
ok(k4.clockIn === wibToIso(MON, '08:01') && k4.clockOut === null && k4.status === 'INCOMPLETE' && summarizeRecords([k4]).hadir === 0, 'Kasus 4: 08:01 tanpa tap pulang → BELUM TAP PULANG & tidak dihitung hadir penuh');
const k5 = punchAt('21:05', '08:01', '20:50', '20:55');
ok(k5.clockIn === wibToIso(MON, '08:01') && k5.clockOut === wibToIso(MON, '20:50'), 'Kasus 5: 08:01, 20:50, 20:55 → masuk 08:01, pulang 20:50 (20:55 diabaikan)');
const k6 = punchAt('21:05');
ok(k6.status === 'ABSENT', 'Kasus 6: tanpa tap masuk & pulang → ABSENT');
const withBreak = deriveDay({ employee: emp, date: MON, logs: [log('CLOCK_IN', MON, '09:00'), log('CLOCK_OUT', MON, '21:00')], corrections: [], schedule: { ...SCH, breaks: [{ label: 'Makan', start: '12:00', end: '13:00' }], breaksConfigured: true }, settings: S, holidays: hol, nowIso: NOW });
ok(withBreak.workedMinutes === 660, 'jam kerja bersih = 12 jam − istirahat terkonfigurasi 1 jam = 660 menit');
ok(mk('09:00', '21:00').workedMinutes === 720, 'tanpa konfigurasi istirahat, sistem TIDAK mengasumsikan istirahat (720 menit)');
const comp = checkScheduleCompliance(SCH, S);
ok(comp.some((c) => c.message.includes('istirahat belum')) && comp.some((c) => c.message.includes('melebihi batas waktu kerja')), 'peringatan: istirahat belum dikonfirmasi & 12 jam > 7 jam normal');
ok(buildEventId('DEV 1', '104', '2026-01-05T02:00:00.000Z', 'CLOCK_IN') === buildEventId('DEV 1', '104', '2026-01-05T02:00:00.400Z', 'CLOCK_IN'), 'event ID deterministik (dedup)');

// ---------- Lembur ----------
const w = 138400; // upah sejam = 138400×25/173 = 20.000
ok(Math.round(hourlyWage(w, S)) === 20000, 'upah sejam = upah harian × 25 ÷ 173');
ok(calculateOvertime({ dailyWage: w, dayType: 'WORKDAY', minutes: 120, settings: S }).total === 70000, 'lembur hari kerja 2 jam = 1,5×20rb + 2×20rb = 70.000');
ok(calculateOvertime({ dailyWage: w, dayType: 'WEEKLY_REST', minutes: 540, settings: S }).total === 420000, 'lembur hari istirahat 9 jam = 7×2 + 1×3 + 1×4 (×20rb) = 420.000');
ok(calculateOvertime({ dailyWage: w, dayType: 'HOLIDAY', minutes: 60, settings: S }).total === 40000, 'lembur libur resmi 1 jam = 2× = 40.000');
ok(payableMinutes(20, 120, S) === 0, 'lembur < 30 menit tidak dibayar (minimum)');
ok(payableMinutes(180, 120, S) === 120, 'pembayaran dibatasi durasi yang disetujui Owner');
ok(calculateOvertime({ dailyWage: w, dayType: 'WORKDAY', minutes: 90, settings: S }).total === 30000 + 20000, 'lembur 1,5 jam = 30.000 + 0,5×40.000 = 50.000');

// ---------- Izin / sakit / cuti ----------
const lv = (sub: any, s: string, e: string, extra: any = {}) => resolveLeavePay({ subType: sub, startDate: s, endDate: e, settings: S, schedule: SCH, holidays: hol, hasAttachment: true, ...extra });
const tier = lv('SAKIT_SURAT_DOKTER', MON, addDays(MON, 2), { priorSickDays: 119 });
ok(JSON.stringify(Object.values(tier.byDate)) === '[100,75,75]', `sakit berkelanjutan: hari ke-120 → 75% (${JSON.stringify(Object.values(tier.byDate))})`);
const married = lv('IZIN_MENIKAH', MON, addDays(MON, 4));
ok(married.paidDays === 3 && married.workingDates.length === 5, 'izin menikah: 3 hari dibayar dari 5 hari kerja');
const annual = lv('CUTI_TAHUNAN', MON, addDays(MON, 1), { employeeStartDate: '2025-09-01' });
ok(annual.paidDays === 0 && annual.warnings.length > 0, 'cuti tahunan sebelum 12 bulan kerja = tidak dibayar + peringatan');
const annual2 = lv('CUTI_TAHUNAN', MON, addDays(MON, 1), { employeeStartDate: '2024-01-01', annualUsedDays: 11 });
ok(annual2.paidDays === 1, 'cuti tahunan: sisa kuota 1 hari → hanya 1 hari dibayar');
ok(lv('IZIN_PRIBADI', MON, MON).paidDays === 0, 'izin pribadi tidak dibayar');
ok(lv('IZIN_PRIBADI', MON, MON, { overridePercent: 100 }).paidDays === 1, 'approver dapat menetapkan 100% secara manual');
ok(lv('SAKIT_TANPA_SURAT', MON, MON).paidDays === 0, 'sakit tanpa surat mengikuti pengaturan (default 0%)');
ok(lv('IZIN_PRIBADI', '2026-01-04', '2026-01-04').workingDates.length === 0, 'Minggu tidak dihitung sebagai hari kerja izin');
const chain = priorContinuousSickDays([{ type: 'SAKIT', status: 'APPROVED', startDate: addDays(MON, -10), endDate: addDays(MON, -2) } as any], MON, SCH, hol);
ok(chain === 9, `rantai sakit berturut-turut (melewati Minggu) = 9 hari kalender (${chain})`);

// ---------- Payroll ----------
const E = (over: any = {}) => ({ id: 'E1', code: 'HMP-1', fullName: 'Tes', position: 'Op', departmentId: 'D', startDate: '2025-01-01', endDate: null, active: true, fingerprintId: '1', dailyWage: 100000, wageHistory: [{ effectiveDate: '2025-01-01', dailyWage: 100000, reason: 'awal', changedBy: 'x', changedByName: 'x', changedAt: '' }], hasCompensation: true, ...over });
const week = [0, 1, 2, 3, 4, 5].map((i) => addDays(MON, i));
const R = (date: string, status = 'PRESENT', verified = true) => ({ id: `E1_${date}`, employeeId: 'E1', employeeName: 'Tes', departmentId: 'D', date, dayType: 'WORKDAY', status, clockIn: wibToIso(date, '09:00'), clockOut: wibToIso(date, '21:00'), otStart: null, otEnd: null, lateMinutes: 0, earlyLeaveMinutes: 0, workedMinutes: 720, otMinutes: 0, leaveRequestId: null, correctionIds: [], logIds: [], verified, computedAt: '' });
const base = (over: any = {}) => ({ periodStart: MON, employees: [E()], departments: [{ id: 'D', name: 'Dept' }], records: week.map((d) => R(d)), leaves: [], overtimes: [], adjustments: [], settings: S, schedule: SCH, holidays: [], nowIso: wibToIso(addDays(MON, 5), '21:30'), ...over }) as any;
const full = calculatePayroll(base());
ok(full.records[0].basePay === 600000 && full.records[0].net === 600000 && full.blockers.length === 0, 'minggu penuh 6 hari × 100rb = 600.000, tanpa blocker');
const unver = calculatePayroll(base({ records: week.map((d) => R(d, 'PRESENT', d !== week[5])) }));
ok(!unver.saturdayVerified && unver.blockers.length === 0 && unver.warnings.length > 0, 'absensi Sabtu belum diverifikasi → tetap bisa diproses di hari Sabtu (hanya warning)');
const earlySat = calculatePayroll(base({ nowIso: wibToIso(week[5], '09:30') }));
ok(!earlySat.saturdayVerified && earlySat.blockers.length === 0 && earlySat.warnings.some((w: string) => w.includes('belum selesai')), 'Sabtu pagi sebelum jam pulang → bisa dihitung & difinalisasi tanpa blocker');
const beforeSat = calculatePayroll(base({ nowIso: wibToIso(week[4], '18:00') }));
ok(!beforeSat.saturdayVerified && beforeSat.blockers.length > 0, 'sebelum hari Sabtu (Jumat) → tetap diblokir');
const noSat = calculatePayroll(base({ records: week.slice(0, 5).map((d) => R(d)) }));
ok(!noSat.saturdayVerified && noSat.blockers.length === 0, 'Sabtu record belum diproses → tetap bisa diproses di hari Sabtu');
const wageChange = calculatePayroll(base({ employees: [E({ wageHistory: [{ effectiveDate: '2025-01-01', dailyWage: 100000 }, { effectiveDate: week[2], dailyWage: 120000 }], dailyWage: 120000 })] }));
ok(wageChange.records[0].basePay === 2 * 100000 + 4 * 120000, 'upah berubah di tengah pekan: Sen–Sel 100rb, Rab–Sab 120rb = 680.000');
ok(wageOn({ dailyWage: 120000, wageHistory: [{ effectiveDate: '2025-01-01', dailyWage: 100000 }, { effectiveDate: week[2], dailyWage: 120000 }] as any }, week[1]) === 100000, 'wageOn memakai upah yang berlaku pada tanggal tsb');
const holiday = [{ date: week[1], name: 'Libur Uji' }];
ok(calculatePayroll(base({ holidays: holiday })).records[0].paidDays === 5, 'libur resmi tidak bekerja = tidak dibayar (default) → 5 hari');
ok(calculatePayroll(base({ holidays: holiday, settings: { ...S, leave: { ...S.leave, paidPublicHoliday: true } } })).records[0].paidDays === 6, 'opsi libur resmi dibayar → 6 hari');
const absentWeek = calculatePayroll(base({ records: week.map((d, i) => (i === 3 ? { ...R(d, 'ABSENT'), clockIn: null, clockOut: null } : R(d))) }));
ok(absentWeek.records[0].paidDays === 5 && absentWeek.records[0].absentDays === 1, 'tidak hadir tanpa izin = tidak dibayar (no work no pay)');
const leaveRec = { id: 'L1', employeeId: 'E1', status: 'APPROVED', type: 'SAKIT', subType: 'SAKIT_SURAT_DOKTER', startDate: week[3], endDate: week[3], paidByDate: { [week[3]]: 75 }, payBasis: 'tier' };
const sick = calculatePayroll(base({ leaves: [leaveRec], records: week.map((d, i) => (i === 3 ? { ...R(d, 'SICK'), clockIn: null, clockOut: null } : R(d))) }));
ok(sick.records[0].paidDays === 5.75 && sick.records[0].basePay === 575000, 'sakit 75% → 5,75 hari = 575.000 (hak upah parsial)');
const sickMidShift = calculatePayroll(base({ records: week.map((d, i) => (i === 2 ? { ...R(d, 'PRESENT'), clockOut: wibToIso(d, '15:00'), workedMinutes: 360, earlyLeaveMinutes: 360 } : R(d))) }));
ok(sickMidShift.records[0].paidDays === 5.5 && sickMidShift.records[0].basePay === 550000, 'sakit tengah jalan (6/12 jam) → dihitung proporsional jam kerja 0,5 hari = 550.000');
const lateMonday = calculatePayroll(base({ settings: { ...S, latePenalty: { enabled: true, mode: 'PER_MINUTE', amount: 1000, basis: 'PP Pasal 5' } }, records: week.map((d, i) => (i === 0 ? { ...R(d, 'LATE'), lateMinutes: 20 } : R(d))) }));
ok(lateMonday.records[0].deductions === 20000 && lateMonday.records[0].net === 580000, 'denda telat (bila diaktifkan & berdasar aturan) = 20 mnt × 1.000 = 20.000');
const ot = (over: any) => ({ id: 'O1', requestNo: 'OT-1', employeeId: 'E1', date: week[1], plannedMinutes: 120, status: 'APPROVED', verification: 'VERIFIED', verifiedMinutes: 120, payrollRunId: null, ...over });
const otBase = (o: any) => calculatePayroll(base({ employees: [E({ dailyWage: 138400, wageHistory: [] })], overtimes: [o] })).records[0];
ok(otBase(ot({})).overtimePay === 70000, 'lembur disetujui+terverifikasi masuk payroll (70.000)');
ok(otBase(ot({ status: 'PENDING', verification: 'NONE' })).overtimePay === 0, 'lembur belum disetujui Owner TIDAK masuk');
ok(otBase(ot({ verification: 'AWAITING' })).overtimePay === 0, 'lembur disetujui tapi belum diverifikasi TIDAK masuk');
ok(otBase(ot({ payrollRunId: 'PR-LAIN' })).overtimePay === 0, 'lembur yang sudah masuk payroll lain tidak dihitung dua kali');
ok(otBase(ot({ date: addDays(MON, -1), plannedMinutes: 540, verifiedMinutes: 540 })).overtimePay === 420000, 'lembur Minggu sebelum periode dibayar di payroll pekan ini (tarif hari istirahat)');
const adj = calculatePayroll(base({ adjustments: [{ id: 'A1', employeeId: 'E1', targetPeriodStart: MON, type: 'BONUS', amount: 50000, reason: 'b', basis: '', status: 'ACTIVE' }, { id: 'A2', employeeId: 'E1', targetPeriodStart: MON, type: 'DEDUCTION', amount: 25000, reason: 'kasbon', basis: 'persetujuan tertulis', status: 'ACTIVE' }, { id: 'A3', employeeId: 'E1', targetPeriodStart: MON, type: 'BONUS', amount: 999, reason: 'void', basis: '', status: 'VOID' }] })).records[0];
ok(adj.gross === 650000 && adj.net === 625000, 'gross = pokok + bonus (650.000), neto = gross − potongan (625.000); adjustment VOID diabaikan');
ok(calculatePayroll(base({ employees: [E({ active: false, endDate: addDays(MON, -3) })] })).records.length === 0, 'karyawan nonaktif sebelum periode tidak masuk payroll');
const resigned = calculatePayroll(base({ employees: [E({ active: false, endDate: week[2] })] })).records[0];
ok(resigned.days.length === 3 && resigned.paidDays === 3, 'karyawan berhenti Rabu: hanya Sen–Rab dibayar (histori tetap)');
ok(calculatePayroll(base({ employees: [E({ startDate: week[3] })] })).records[0].paidDays === 3, 'karyawan mulai Kamis: hanya Kam–Sab dibayar');
ok(calculatePayroll(base()).records[0].warnings.length === 0 && calculatePayroll(base({ employees: [E({ dailyWage: 0, hasCompensation: false })] })).records[0].warnings.length > 0, 'upah belum diatur → peringatan');

// ---------- Validator ----------
ok(validateEmployee({ fullName: 'Al', phone: '1', position: '', departmentId: '', startDate: 'x', dailyWage: -5 }).length >= 5, 'validator karyawan menolak input buruk');
ok(validateEmployee({ fullName: 'Budi Santoso', phone: '081234567890', position: 'Op', departmentId: 'D', startDate: '2026-01-01', dailyWage: 100000, fingerprintId: '12' }).length === 0, 'validator karyawan menerima input valid');
ok(validateLeave({ employeeId: 'E', subType: 'SAKIT_SURAT_DOKTER', startDate: MON, endDate: MON, reason: 'demam tinggi' }).some((m) => m.includes('Bukti')), 'sakit bersurat dokter wajib lampiran');

// ---------- Absensi Lembur Berdasarkan Pengajuan (Kasus 1–6) ----------
const OT_DATE = '2026-12-06';
const OT_NEXT = '2026-12-07';
const otReq = (status: 'APPROVED' | 'PENDING' = 'APPROVED') => ({
  id: 'OT-TEST',
  requestNo: 'OT-20261206-001',
  employeeId: 'E1',
  employeeName: 'Tes',
  departmentId: 'D',
  date: OT_DATE,
  plannedStart: '20:00',
  plannedEnd: '23:59',
  plannedMinutes: 239,
  reason: 'Lembur produksi',
  requestedBy: 'U1',
  requestedByName: 'Tes',
  requestedByRole: 'EMPLOYEE' as const,
  status,
  verification: status === 'APPROVED' ? ('AWAITING' as const) : ('NONE' as const),
  history: [],
});
const pLog = (d: string, t: string, id = `L-${d}-${t}`) => log('PUNCH', d, t, id);
const OT_AFTER = wibToIso(OT_NEXT, '01:00');

const otk1 = evaluateOvertimeAttendance({
  request: otReq('APPROVED'),
  logs: [pLog(OT_DATE, '20:01', '1'), pLog(OT_DATE, '20:05', '2'), pLog(OT_DATE, '20:10', '3'), pLog(OT_NEXT, '00:05', '4')],
  nowIso: OT_AFTER,
});
ok(otk1.attendanceStatus === 'LEMBUR_SELESAI' && otk1.actualStart === wibToIso(OT_DATE, '20:01') && otk1.actualEnd === wibToIso(OT_NEXT, '00:05') && otk1.actualMinutes === 244, 'Lembur Kasus 1: 20:01, 20:05, 20:10, 00:05 → masuk 20:01, pulang 00:05');

const otk2 = evaluateOvertimeAttendance({
  request: otReq('APPROVED'),
  logs: [pLog(OT_DATE, '20:15', '1'), pLog(OT_DATE, '20:25', '2')],
  nowIso: OT_AFTER,
});
ok(otk2.attendanceStatus === 'BELUM_TAP_PULANG' && otk2.actualStart === wibToIso(OT_DATE, '20:15') && otk2.actualEnd === null, 'Lembur Kasus 2: 20:15, 20:25 tanpa pulang → masuk 20:15, status BELUM_TAP_PULANG');

const otk3 = evaluateOvertimeAttendance({
  request: otReq('APPROVED'),
  logs: [pLog(OT_NEXT, '00:05', '1')],
  nowIso: OT_AFTER,
});
ok(otk3.attendanceStatus === 'TIDAK_HADIR_LEMBUR' && otk3.actualStart === null && otk3.actualEnd === null && otk3.claimedLogIds.includes('1'), 'Lembur Kasus 3: tanpa masuk + tap 00:05 → TIDAK_HADIR_LEMBUR (00:05 tidak jadi pulang & tidak masuk hari baru)');

const otk4 = evaluateOvertimeAttendance({
  request: otReq('APPROVED'),
  logs: [pLog(OT_DATE, '20:45', '1')],
  nowIso: OT_AFTER,
});
ok(otk4.attendanceStatus === 'PERLU_PEMERIKSAAN' && otk4.actualStart === null && otk4.actualEnd === null && otk4.outOfRangeTaps.includes('20:45'), 'Lembur Kasus 4: tap 20:45 → PERLU_PEMERIKSAAN');

const otk5 = evaluateOvertimeAttendance({
  request: otReq('APPROVED'),
  logs: [pLog(OT_DATE, '20:10', '1'), pLog(OT_DATE, '23:59', '2'), pLog(OT_NEXT, '00:05', '3'), pLog(OT_NEXT, '00:10', '4')],
  nowIso: OT_AFTER,
});
ok(otk5.attendanceStatus === 'LEMBUR_SELESAI' && otk5.actualStart === wibToIso(OT_DATE, '20:10') && otk5.actualEnd === wibToIso(OT_NEXT, '00:05'), 'Lembur Kasus 5: 20:10, 23:59, 00:05, 00:10 → masuk 20:10, pulang 00:05 (23:59 & 00:10 diabaikan)');

const otk6 = evaluateOvertimeAttendance({
  request: otReq('PENDING'),
  logs: [pLog(OT_DATE, '20:05', '1'), pLog(OT_NEXT, '00:05', '2')],
  nowIso: OT_AFTER,
});
ok(!otk6.scheduleActive && otk6.attendanceStatus === null && otk6.actualStart === null && otk6.actualEnd === null, 'Lembur Kasus 6: pengajuan belum disetujui → tidak membuat jadwal absensi lembur aktif');

console.log(`\nENGINE: ${pass} lulus, ${failN} gagal`);
process.exit(failN ? 1 : 0);
