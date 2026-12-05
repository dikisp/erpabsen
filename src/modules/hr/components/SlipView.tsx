import { createPortal } from 'react-dom';
import { Boxes } from 'lucide-react';
import type { PayrollSlip } from '../types';
import { DAY_NAMES } from '../constants';
import { dowOf } from '../engine/dateUtils';
import { fmtDateId, idr } from '../utils/format';
import { Badge } from '@/components/ui';

/** Tampilan slip gaji — dipakai di layar dan (via portal #print-root) untuk cetak A4. */
export function SlipDocument({ slip }: { slip: PayrollSlip }) {
  const r = slip.record;
  const group = (kinds: string[]) => r.lines.filter((l) => kinds.includes(l.kind));
  const Section = ({ title, kinds, empty }: { title: string; kinds: string[]; empty: string }) => {
    const ls = group(kinds);
    return (
      <section className="mt-4 break-inside-avoid">
        <h4 className="mb-1 bg-slate-100 px-2 py-1 text-[11px] font-bold uppercase tracking-wide text-slate-600">{title}</h4>
        {ls.length === 0 ? <p className="px-2 py-1 text-xs text-slate-400">{empty}</p> : ls.map((l, i) => (
          <div key={i} className="flex justify-between gap-4 px-2 py-1 text-xs"><span className="text-slate-700">{l.label}<span className="block text-[10px] text-slate-400">{l.basis}</span></span><span className="shrink-0 tabular-nums font-medium">{idr(l.amount)}</span></div>
        ))}
      </section>
    );
  };
  return (
    <div className="bg-white text-slate-900">
      <div className="flex items-center justify-between bg-navy-800 px-5 py-4 text-white">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-kraft-500 text-navy-900"><Boxes className="h-5 w-5" /></div>
          <div><p className="text-lg font-bold leading-none">HOMYPACK</p><p className="mt-1 text-[11px] text-slate-300">Slip Gaji Karyawan</p></div>
        </div>
        <div className="text-right"><p className="text-sm font-semibold">{slip.slipNo}</p><p className="text-[11px] text-slate-300">Terbit {fmtDateId(slip.issuedAt)}</p></div>
      </div>
      <div className="h-1 bg-kraft-500" />
      <div className="grid grid-cols-2 gap-x-6 gap-y-1 px-5 py-4 text-xs">
        {[['Nama', r.employeeName], ['Periode', `${fmtDateId(r.periodStart)} – ${fmtDateId(r.periodEnd)}`], ['ID Karyawan', r.employeeCode], ['Tanggal Pembayaran', fmtDateId(slip.paymentDate)], ['Jabatan', r.position], ['Status Pembayaran', 'LUNAS (PAID)'], ['Departemen', r.departmentName], ['Upah Harian', idr(r.dailyWageSnapshot)]].map(([k, v]) => (
          <div key={k} className="flex gap-2"><span className="w-32 shrink-0 text-slate-500">{k}</span><span className="font-semibold">{v}</span></div>
        ))}
      </div>
      <div className="px-5 pb-5">
        <h4 className="mb-1 bg-slate-100 px-2 py-1 text-[11px] font-bold uppercase tracking-wide text-slate-600">Rincian Absensi</h4>
        <table className="w-full text-xs">
          <thead><tr className="text-left text-[10px] uppercase text-slate-400"><th className="px-2 py-1 font-medium">Tanggal</th><th className="px-2 py-1 font-medium">Keterangan</th><th className="px-2 py-1 text-right font-medium">Hak Bayar</th><th className="px-2 py-1 text-right font-medium">Jumlah</th></tr></thead>
          <tbody>
            {r.days.map((d) => (
              <tr key={d.date} className="border-t border-slate-100"><td className="whitespace-nowrap px-2 py-1">{DAY_NAMES[dowOf(d.date)].slice(0, 3)}, {fmtDateId(d.date)}</td><td className="px-2 py-1 text-slate-600">{d.label}</td><td className="px-2 py-1 text-right tabular-nums">{Math.round(d.paidFraction * 100)}%</td><td className="px-2 py-1 text-right tabular-nums">{idr(d.amount)}</td></tr>
            ))}
          </tbody>
        </table>
        <p className="mt-2 px-2 text-[11px] text-slate-500">Hadir {r.presentDays} · terlambat {r.lateCount}× ({r.lateMinutes} mnt) · sakit {r.sickDays} · izin {r.izinDays} · cuti {r.cutiDays} · tidak hadir {r.absentDays} → <b className="text-slate-800">{r.paidDays} hari dibayar</b></p>
        <div className="mt-1 flex justify-between border-t border-slate-200 px-2 py-1.5 text-xs font-semibold"><span>Total Gaji Pokok ({r.paidDays} hari)</span><span className="tabular-nums">{idr(r.basePay)}</span></div>

        <Section title="Rincian Lembur (disetujui Owner)" kinds={['OVERTIME']} empty="Tidak ada lembur" />
        <Section title="Tunjangan" kinds={['ALLOWANCE']} empty="Tidak ada tunjangan" />
        <Section title="Bonus & Insentif" kinds={['BONUS', 'INCENTIVE']} empty="Tidak ada bonus/insentif" />
        <Section title="Potongan" kinds={['DEDUCTION']} empty="Tidak ada potongan" />

        <div className="mt-5 space-y-1 border-t border-slate-200 pt-3 text-xs">
          <div className="flex justify-between px-2"><span>Total Pendapatan</span><span className="tabular-nums font-semibold">{idr(r.gross)}</span></div>
          <div className="flex justify-between px-2"><span>Total Potongan</span><span className="tabular-nums font-semibold text-red-600">− {idr(r.deductions)}</span></div>
        </div>
        <div className="mt-3 flex items-center justify-between rounded-lg border border-kraft-500 bg-kraft-50 px-4 py-3">
          <span className="text-sm font-bold">GAJI BERSIH DITERIMA</span>
          <span className="text-xl font-bold tabular-nums text-kraft-700">{idr(r.net)}</span>
        </div>
        {r.bank && <p className="mt-3 px-1 text-[11px] text-slate-500">Dibayarkan ke {r.bank.bankName} {r.bank.accountNumber} a.n. {r.bank.accountName}</p>}
        <p className="mt-4 px-1 text-[10px] text-slate-400">Dokumen rahasia — diterbitkan otomatis oleh HOMYPACK ERP setelah pembayaran dicatat.</p>
      </div>
    </div>
  );
}

/** Render slip ke #print-root sehingga window.print() hanya mencetak slip (multi-halaman aman). */
export function PrintPortal({ slip }: { slip: PayrollSlip }) {
  const root = document.getElementById('print-root');
  return root ? createPortal(<SlipDocument slip={slip} />, root) : null;
}

export const SlipStatus = () => <Badge tone="green">Dibayar</Badge>;
