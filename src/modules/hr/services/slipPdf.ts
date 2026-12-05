import type { PayrollSlip } from '../types';
import { DAY_NAMES } from '../constants';
import { dowOf } from '../engine/dateUtils';
import { fmtDateId, idr } from '../utils/format';

/** Slip gaji PDF (jsPDF dimuat dinamis). Seluruh angka berasal dari snapshot payroll_slips — tidak dihitung ulang. */
export async function buildSlipPdf(slip: PayrollSlip) {
  const { jsPDF } = await import('jspdf');
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const r = slip.record;
  const W = 210;
  const L = 14;
  const R = W - 14;
  let y = 14;

  const ensure = (h: number) => {
    if (y + h > 280) {
      doc.addPage();
      y = 16;
    }
  };
  const text = (t: string, x: number, yy: number, o: { bold?: boolean; size?: number; align?: 'left' | 'right' | 'center'; color?: [number, number, number] } = {}) => {
    doc.setFont('helvetica', o.bold ? 'bold' : 'normal');
    doc.setFontSize(o.size ?? 9.5);
    doc.setTextColor(...(o.color ?? [30, 41, 59]));
    doc.text(t, x, yy, { align: o.align ?? 'left' });
  };
  const rule = (yy: number, c = 226) => {
    doc.setDrawColor(c, c + 4, c + 10);
    doc.line(L, yy, R, yy);
  };
  const section = (title: string) => {
    ensure(12);
    y += 3;
    doc.setFillColor(241, 245, 249);
    doc.rect(L, y - 4.5, R - L, 6.5, 'F');
    text(title.toUpperCase(), L + 2, y, { bold: true, size: 8.5, color: [71, 85, 105] });
    y += 6;
  };
  const row = (label: string, value: string, o: { bold?: boolean; color?: [number, number, number] } = {}) => {
    ensure(6);
    const lines = doc.splitTextToSize(label, 120) as string[];
    text(lines[0], L + 2, y, { bold: o.bold });
    text(value, R - 2, y, { align: 'right', bold: o.bold, color: o.color });
    y += 5.2;
    for (const extra of lines.slice(1)) {
      text(extra, L + 2, y, { size: 8, color: [100, 116, 139] });
      y += 4.4;
    }
  };

  // Header
  doc.setFillColor(20, 33, 61);
  doc.rect(0, 0, W, 30, 'F');
  doc.setFillColor(245, 139, 11);
  doc.rect(0, 30, W, 1.6, 'F');
  text('HOMYPACK', L, 14, { bold: true, size: 20, color: [255, 255, 255] });
  text('Slip Gaji Karyawan — HR & Payroll', L, 21, { size: 9, color: [203, 213, 225] });
  text(`No. ${slip.slipNo}`, R, 14, { align: 'right', bold: true, size: 10, color: [255, 255, 255] });
  text(`Diterbitkan ${fmtDateId(slip.issuedAt)}`, R, 21, { align: 'right', size: 8.5, color: [203, 213, 225] });
  y = 40;

  const info: [string, string][] = [
    ['Nama Karyawan', r.employeeName],
    ['ID Karyawan', r.employeeCode],
    ['Jabatan', r.position],
    ['Departemen', r.departmentName],
  ];
  const info2: [string, string][] = [
    ['Periode', `${fmtDateId(r.periodStart)} – ${fmtDateId(r.periodEnd)}`],
    ['Tanggal Pembayaran', fmtDateId(slip.paymentDate)],
    ['Status Pembayaran', slip.status === 'PAID' ? 'LUNAS (PAID)' : slip.status],
    ['Upah Harian', idr(r.dailyWageSnapshot)],
  ];
  info.forEach(([k, v], i) => {
    text(k, L, y + i * 5.6, { size: 8, color: [100, 116, 139] });
    text(v, L + 32, y + i * 5.6, { bold: true });
  });
  info2.forEach(([k, v], i) => {
    text(k, 108, y + i * 5.6, { size: 8, color: [100, 116, 139] });
    text(v, 108 + 34, y + i * 5.6, { bold: true });
  });
  y += 4 * 5.6 + 2;
  rule(y);

  section('Rincian Absensi');
  doc.setFontSize(8);
  text('Tanggal', L + 2, y, { bold: true, size: 8, color: [100, 116, 139] });
  text('Keterangan', L + 38, y, { bold: true, size: 8, color: [100, 116, 139] });
  text('Hak Bayar', 150, y, { bold: true, size: 8, color: [100, 116, 139], align: 'right' });
  text('Jumlah', R - 2, y, { bold: true, size: 8, color: [100, 116, 139], align: 'right' });
  y += 5;
  for (const d of r.days) {
    ensure(5);
    text(`${DAY_NAMES[dowOf(d.date)].slice(0, 3)}, ${fmtDateId(d.date)}`, L + 2, y, { size: 8.5 });
    text(doc.splitTextToSize(d.label, 80)[0] as string, L + 38, y, { size: 8.5 });
    text(`${Number((d.paidFraction * 100).toFixed(0))}%`, 150, y, { size: 8.5, align: 'right' });
    text(idr(d.amount), R - 2, y, { size: 8.5, align: 'right' });
    y += 4.6;
  }
  rule(y - 2.5);
  y += 1;
  row(`Hari dibayar: ${r.paidDays} hari (hadir ${r.presentDays}, terlambat ${r.lateCount}x/${r.lateMinutes} mnt, sakit ${r.sickDays}, izin ${r.izinDays}, cuti ${r.cutiDays}, tidak hadir ${r.absentDays})`, '');
  row('Total Gaji Pokok', idr(r.basePay), { bold: true });

  const group = (title: string, kinds: string[], emptyText: string) => {
    section(title);
    const ls = r.lines.filter((l) => kinds.includes(l.kind));
    if (!ls.length) return row(emptyText, idr(0), { color: [148, 163, 184] });
    ls.forEach((l) => row(l.label, idr(l.amount)));
  };
  group('Rincian Lembur (disetujui Owner)', ['OVERTIME'], 'Tidak ada lembur');
  group('Tunjangan', ['ALLOWANCE'], 'Tidak ada tunjangan');
  group('Bonus & Insentif', ['BONUS', 'INCENTIVE'], 'Tidak ada bonus/insentif');
  group('Potongan', ['DEDUCTION'], 'Tidak ada potongan');

  ensure(34);
  y += 3;
  rule(y);
  y += 6;
  row('Total Pendapatan (Gaji Pokok + Lembur + Tunjangan + Bonus + Insentif)', idr(r.gross), { bold: true });
  row('Total Potongan', `- ${idr(r.deductions)}`, { bold: true, color: [185, 28, 28] });
  y += 1;
  doc.setFillColor(255, 248, 235);
  doc.setDrawColor(245, 139, 11);
  doc.roundedRect(L, y - 4.5, R - L, 13, 2, 2, 'FD');
  text('GAJI BERSIH DITERIMA', L + 4, y + 3.5, { bold: true, size: 10.5 });
  text(idr(r.net), R - 4, y + 3.8, { bold: true, size: 14, align: 'right', color: [180, 71, 9] });
  y += 18;
  if (r.bank) text(`Dibayarkan ke: ${r.bank.bankName} ${r.bank.accountNumber} a.n. ${r.bank.accountName}`, L, y, { size: 8.5, color: [100, 116, 139] });
  y += 6;
  text('Dokumen ini diterbitkan otomatis oleh HOMYPACK ERP setelah pembayaran dicatat dan bersifat rahasia.', L, 289, { size: 7.5, color: [148, 163, 184] });
  return doc;
}

export async function downloadSlipPdf(slip: PayrollSlip) {
  const doc = await buildSlipPdf(slip);
  doc.save(`${slip.slipNo}-${slip.record.employeeName.replace(/\s+/g, '_')}.pdf`);
}
