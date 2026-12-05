/* eslint-disable */
import { db, COL } from '../src/modules/hr/services/db';
import { ensureSeeded, DEMO_USERS } from '../src/modules/hr/services/seed';
import { approveRun, calculateRun, markPaid, submitForReview, addAdjustment } from '../src/modules/hr/services/payrollService';
import { ingestPunches } from '../src/modules/hr/fingerprint/FingerprintSyncService';
import { calculateOvertime } from '../src/modules/hr/engine/OvertimeEngine';
import { DEFAULT_SETTINGS } from '../src/modules/hr/constants';
import { decideOvertime, createOvertime } from '../src/modules/hr/services/overtimeService';
import { addManualLog, decideCorrection } from '../src/modules/hr/services/attendanceService';
import { changeWage, createEmployee, loadEmployeesFull, setEmployeeActive } from '../src/modules/hr/services/employeeService';
import { todayWib, mondayOf, addDays } from '../src/modules/hr/engine/dateUtils';
import { parseCsv } from '../src/modules/hr/utils/csv';
import { autoMap, rowsToPunches } from '../src/modules/hr/fingerprint/CsvImportAdapter';
import { buildSlipPdf } from '../src/modules/hr/services/slipPdf';

const [owner, hr, fin, head, emp] = DEMO_USERS;
let pass = 0, failN = 0;
const ok = (c: boolean, msg: string) => { c ? pass++ : failN++; console.log(`${c ? 'PASS' : 'FAIL'}  ${msg}`); };
const rejects = async (p: Promise<unknown>, msg: string, match?: RegExp) => {
  try { await p; ok(false, `${msg} (seharusnya ditolak)`); } catch (e) { ok(!match || match.test((e as Error).message), `${msg} → "${(e as Error).message.slice(0, 90)}"`); }
};

const t0 = Date.now();
await ensureSeeded();
console.log(`seed selesai ${Date.now() - t0}ms`);

const today = todayWib();
const wk1 = addDays(mondayOf(today), -7);
const wk2 = addDays(wk1, -7);
const runs = await db.list<any>(COL.runs);
console.log(runs.map((r) => `${r.id} ${r.status} n=${r.employeeCount} base=${r.totalBase} ot=${r.totalOvertime} net=${r.totalNet} locked=${r.locked} satOK=${r.saturdayVerified} blockers=${r.blockers.length} warn=${r.warnings.length}`).join('\n'));
const r2 = runs.find((r) => r.id === `PR-${wk2}`);
const r1 = runs.find((r) => r.id === `PR-${wk1}`);
ok(r2?.status === 'PAID' && r2.locked, 'payroll pekan-2 berstatus PAID & terkunci');
ok(r1?.status === 'DRAFT' && r1.saturdayVerified, 'payroll pekan-1 DRAFT otomatis setelah Sabtu diverifikasi');
const slips = await db.list<any>(COL.slips);
ok(slips.length === r2.employeeCount, `slip diterbitkan = ${slips.length} (= jumlah karyawan)`);
const recs2 = await db.list<any>(COL.payrollRecords, [{ field: 'runId', op: '==', value: `PR-${wk2}` }]);
const agus = recs2.find((r) => r.employeeId === 'HMP-0004');
console.log('Agus pekan-2:', JSON.stringify({ paid: agus.paidDays, base: agus.basePay, ot: agus.overtimePay, net: agus.net, lines: agus.lines.map((l: any) => `${l.kind}:${l.amount}`) }));
const expectOt = calculateOvertime({ dailyWage: 140000, dayType: 'WORKDAY', minutes: 120, settings: DEFAULT_SETTINGS });
ok(expectOt.total === 70809, `lembur 2 jam hari kerja = Rp ${expectOt.total} (1,5×1 jam + 2×1 jam dari 140rb×25/173)`);
ok(agus.overtimePay === expectOt.total, 'lembur Agus masuk payroll sesuai engine');
const eko = recs2.find((r) => r.employeeId === 'HMP-0009');
ok(eko.days.some((d: any) => d.status === 'IZIN' && d.paidFraction === 0), 'izin pribadi Eko tidak dibayar (0%)');
const bonusRec = recs2.find((r) => r.employeeId === 'HMP-0003');
ok(bonusRec.bonus === 100000, 'bonus adjustment masuk payroll Dewi');

// wk1: sakit surat dokter Rina dibayar 100%; sakit tanpa surat Maya 0%; OT Joko belum diverifikasi → tidak masuk
const recs1 = await db.list<any>(COL.payrollRecords, [{ field: 'runId', op: '==', value: `PR-${wk1}` }]);
const rina = recs1.find((r) => r.employeeId === 'HMP-0005');
const maya = recs1.find((r) => r.employeeId === 'HMP-0010');
const joko = recs1.find((r) => r.employeeId === 'HMP-0006');
ok(rina.sickDays === 2 && rina.days.filter((d: any) => d.status === 'SICK').every((d: any) => d.paidFraction === 1), 'sakit + surat dokter dibayar 100%');
ok(maya.days.some((d: any) => d.label.includes('tanpa surat') && d.paidFraction === 0), 'sakit tanpa surat = 0% (sesuai pengaturan)');
ok(joko.overtimePay === 0 && joko.warnings.some((w: string) => w.includes('belum diverifikasi')), 'lembur disetujui tapi belum diverifikasi tidak masuk gaji + ada peringatan');
ok(joko.warnings.some((w: string) => w.includes('tidak lengkap')), 'absensi tidak lengkap memunculkan peringatan (tanpa mengunci)');
ok(maya.overtimePay === 0, 'lembur ditolak tidak masuk gaji');
ok(rina.overtimePay > 0, 'lembur Rina (terverifikasi) masuk gaji');

// ---------- Hak akses ----------
await rejects(approveRun(hr, `PR-${wk1}`), 'Admin HR tidak boleh menyetujui payroll', /Akses ditolak/);
await rejects(approveRun(owner, `PR-${wk1}`), 'Owner tidak bisa approve payroll yang masih DRAFT', /REVIEW/);
await rejects(markPaid(fin, `PR-${wk1}`, { method: 'Transfer', reference: 'x', paidDate: today }), 'Pembayaran sebelum persetujuan Owner ditolak', /DISETUJUI/);
await rejects(calculateRun(hr, `PR-${wk2}`.slice(3)), 'Hitung ulang payroll PAID ditolak', /terkunci/);
await rejects(addAdjustment(hr, { employeeId: 'HMP-0004', employeeName: 'Agus', targetPeriodStart: wk2, type: 'BONUS', amount: 1000, reason: 'x y z', basis: '' }), 'Adjustment ke payroll PAID ditolak', /tidak dapat diubah/);
await rejects(addAdjustment(hr, { employeeId: 'HMP-0004', employeeName: 'Agus', targetPeriodStart: addDays(wk1, 7), type: 'DEDUCTION', amount: 1000, reason: 'kasbon', basis: '' }), 'Potongan tanpa dasar ditolak', /dasar/);
await rejects(changeWage(hr, (await loadEmployeesFull())[3], { dailyWage: 150000, effectiveDate: today, reason: 'naik gaji' }), 'Admin HR tidak boleh ubah upah', /Akses ditolak/);
const e4 = (await loadEmployeesFull()).find((e) => e.id === 'HMP-0004')!;
await rejects(changeWage(owner, e4, { dailyWage: 150000, effectiveDate: wk2, reason: 'naik gaji' }), 'Ubah upah efektif di periode terkunci ditolak', /terkunci/);
await changeWage(owner, e4, { dailyWage: 150000, effectiveDate: addDays(mondayOf(today), 7), reason: 'penyesuaian tahunan' });
const e4b = (await loadEmployeesFull()).find((e) => e.id === 'HMP-0004')!;
ok(e4b.wageHistory.length === 2, 'riwayat upah bertambah (2 entri)');
const after = await db.list<any>(COL.payrollRecords, [{ field: 'runId', op: '==', value: `PR-${wk2}` }]);
ok(after.find((r) => r.employeeId === 'HMP-0004').dailyWageSnapshot === 140000, 'perubahan upah tidak mengubah snapshot payroll lama');
await rejects(createOvertime(emp, { employeeId: 'HMP-0005', date: today, plannedStart: '21:00', plannedEnd: '22:00', reason: 'lembur rekan' }), 'Karyawan tidak boleh ajukan lembur untuk orang lain', /Akses ditolak/);
const ot = await createOvertime(head, { employeeId: 'HMP-0004', date: today, plannedStart: '21:00', plannedEnd: '22:00', reason: 'tambahan produksi' });
const otDoc = await db.get<any>(COL.overtime, ot.id);
await rejects(decideOvertime(hr, otDoc, 'APPROVED', ''), 'Admin HR tidak boleh menyetujui lembur (hanya Owner)', /Akses ditolak/);
await rejects(addManualLog(emp, { employeeId: 'HMP-0004', type: 'CLOCK_IN', date: today, time: '09:00', note: 'tes manual' }), 'Karyawan tidak boleh input absensi manual', /Akses ditolak/);

// ---------- Koreksi absensi + karyawan baru ----------
const cor = (await db.list<any>(COL.corrections)).find((c) => c.employeeId === 'HMP-0006' && c.status === 'PENDING')!;
await rejects(decideCorrection(emp, cor, 'APPROVED', ''), 'Karyawan tidak boleh menyetujui koreksi', /Akses ditolak/);
const logsBeforeCor = (await db.list<any>(COL.logs)).length;
await decideCorrection(hr, cor, 'APPROVED', 'sesuai bukti');
const corRec = (await db.get<any>(COL.records, `HMP-0006_${cor.date}`))!;
ok(corRec.status !== 'INCOMPLETE' && corRec.correctionIds.length === 1, 'koreksi disetujui → rekap diperbarui');
ok((await db.list<any>(COL.logs)).length === logsBeforeCor, 'raw log tidak berubah/terhapus oleh koreksi');
await rejects(decideCorrection(hr, cor, 'APPROVED', ''), 'koreksi yang sudah diputuskan tidak bisa diputuskan lagi', /sudah diputuskan/);
await calculateRun(hr, wk1);
const jokoRec = (await db.list<any>(COL.payrollRecords, [{ field: 'runId', op: '==', value: `PR-${wk1}` }])).find((r) => r.employeeId === 'HMP-0006');
ok(!jokoRec.warnings.some((w: string) => w.includes('tidak lengkap')), 'peringatan "tidak lengkap" hilang setelah koreksi + hitung ulang');
const newId = await createEmployee(hr, { fullName: 'Karyawan Baru Uji', phone: '081200001111', address: 'Jl. Uji', position: 'Helper', departmentId: 'DEP-GUD', startDate: today, fingerprintId: '777', dailyWage: 120000 });
ok(newId === 'HMP-0012', `ID karyawan otomatis = ${newId}`);
await rejects(createEmployee(hr, { fullName: 'Duplikat FP', phone: '081200002222', address: '', position: 'Helper', departmentId: 'DEP-GUD', startDate: today, fingerprintId: '777', dailyWage: 120000 }), 'ID fingerprint ganda ditolak', /sudah dipakai/);
await rejects(createEmployee(head, { fullName: 'Oleh Kabag', phone: '081200003333', address: '', position: 'X', departmentId: 'DEP-GUD', startDate: today, fingerprintId: '778', dailyWage: 1 }), 'Kepala Bagian tidak boleh menambah karyawan', /Akses ditolak/);
const newEmp = (await db.get<any>(COL.employees, newId))!;
await setEmployeeActive(hr, newEmp, false);
const deact = (await db.get<any>(COL.employees, newId))!;
ok(deact.active === false && !!deact.endDate && !!(await db.get<any>(COL.compensation, newId)), 'nonaktifkan karyawan: data & riwayat upah tetap tersimpan');
const stored = localStorage.getItem('hmp_hr_db_v1');
await new Promise((r) => setTimeout(r, 400));
const size = (localStorage.getItem('hmp_hr_db_v1') ?? stored ?? '').length;
ok(size > 0 && size < 3_000_000, `ukuran data demo di localStorage ${(size / 1024).toFixed(0)} KB (< 3 MB)`);

// ---------- Alur DRAFT → REVIEW → APPROVED → PAID ----------
await submitForReview(hr, `PR-${wk1}`);
ok((await db.get<any>(COL.runs, `PR-${wk1}`)).status === 'REVIEW', 'Admin mengajukan → REVIEW');
await rejects(calculateRun(hr, wk1), 'Hitung ulang saat REVIEW ditolak', /terkunci/);
await approveRun(owner, `PR-${wk1}`, 'ok');
const approved = await db.get<any>(COL.runs, `PR-${wk1}`);
ok(approved.status === 'APPROVED' && approved.locked, 'Owner menyetujui → APPROVED & terkunci');
await markPaid(fin, `PR-${wk1}`, { method: 'Transfer Bank', reference: 'T-1', paidDate: addDays(wk1, 5) });
ok((await db.get<any>(COL.runs, `PR-${wk1}`)).status === 'PAID', 'Finance mencatat pembayaran → PAID');
ok((await db.list<any>(COL.slips)).length === r2.employeeCount + approved.employeeCount, 'slip pekan-1 terbit setelah PAID');

// ---------- Dedup & raw log ----------
const logsBefore = (await db.list<any>(COL.logs)).length;
const sample = (await db.list<any>(COL.logs)).slice(0, 25).map((l) => ({ deviceUserId: l.fingerprintId, timestamp: l.timestamp, type: l.type }));
const st = await ingestPunches(owner, sample, { deviceId: 'DEV-MOCK-01', source: 'MOCK' });
ok(st.inserted === 0 && st.duplicates === 25, `dedup: ${st.duplicates} duplikat diabaikan, ${st.inserted} baru`);
ok((await db.list<any>(COL.logs)).length === logsBefore, 'jumlah raw log tidak bertambah');
const bad = await ingestPunches(owner, [{ deviceUserId: '9999', timestamp: new Date(Date.now() - 3600_000).toISOString(), type: 'PUNCH' }], { deviceId: 'DEV-MOCK-01', source: 'CSV' });
ok(bad.inserted === 1 && bad.unmapped === 1, 'ID fingerprint tak terpetakan tetap disimpan & dilaporkan');
const sensitive = (await db.list<any>(COL.logs)).some((l) => Object.keys(l).some((k) => /template|biometric|finger.*data/i.test(k)));
ok(!sensitive, 'tidak ada field biometrik pada raw log');
const audits = await db.list<any>(COL.audit);
ok(audits.length > 40, `audit log tercatat (${audits.length} entri)`);
// ---------- Import CSV ----------
const csv = 'PIN;Nama;Tanggal Waktu;Status\n104;Agus;05/01/2026 08:55:10;0\n104;Agus;05/01/2026 21:02:00;1\n0105;Rina;2026-01-05 09:20:00;IN\n0105;Rina;2026-01-05 21:30:00;OUT\n104;Agus;tanggal-rusak;0\n;Kosong;2026-01-05 09:00:00;0';
const rows = parseCsv(csv);
const map = autoMap(rows[0]);
ok(map.userId === 0 && map.timestamp === 2 && map.type === 3, `deteksi kolom otomatis: ${JSON.stringify(map)}`);
const parsed = rowsToPunches(rows, map);
ok(parsed.punches.length === 4 && parsed.invalidRows.length === 2, `CSV: 4 baris valid, ${parsed.invalidRows.length} dilewati (tanggal rusak / ID kosong)`);
ok(parsed.punches.map((p) => p.type).join() === 'CLOCK_IN,CLOCK_OUT,CLOCK_IN,CLOCK_OUT' && parsed.punches[2].deviceUserId === '105', 'jenis dari kode 0/1 & IN/OUT; ID berawalan nol dinormalisasi');
ok(parsed.punches[0].timestamp === '2026-01-05T01:55:10.000Z', 'waktu CSV dibaca sebagai WIB (08:55 WIB = 01:55 UTC)');
const imp1 = await ingestPunches(hr, parsed.punches, { deviceId: 'DEV-FILE-01', source: 'CSV' });
const imp2 = await ingestPunches(hr, parsed.punches, { deviceId: 'DEV-FILE-01', source: 'CSV' });
ok(imp1.inserted === 4 && imp2.inserted === 0 && imp2.duplicates === 4, `import ulang file yang sama → 0 baru, ${imp2.duplicates} duplikat`);
const impRec = await db.get<any>(COL.records, 'HMP-0004_2026-01-05');
ok(impRec?.status === 'PRESENT' && impRec.clockIn === '2026-01-05T01:55:10.000Z', 'import langsung membentuk rekap harian');

// ---------- PDF slip ----------
const anySlip = (await db.list<any>(COL.slips))[0];
const pdf = await buildSlipPdf(anySlip);
const head4 = Buffer.from(pdf.output('arraybuffer') as ArrayBuffer).subarray(0, 4).toString();
ok(head4 === '%PDF' && pdf.getNumberOfPages() >= 1, `PDF slip terbentuk (${pdf.getNumberOfPages()} halaman)`);

console.log(`\nHASIL: ${pass} lulus, ${failN} gagal`);
process.exit(failN ? 1 : 0);
