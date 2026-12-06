import { useMemo, useState } from 'react';
import { Download, Eye, Printer } from 'lucide-react';
import type { PayrollSlip } from '../types';
import { COL } from '../services/db';
import { downloadSlipPdf } from '../services/slipPdf';
import { fmtDateId, idr } from '../utils/format';
import { useCollection } from '../hooks/useCollection';
import { useHr } from '../hooks/HrProvider';
import { PrintPortal, SlipDocument, SlipStatus } from '../components/SlipView';
import { SearchInput } from '../components/shared';
import { Alert, Button, Card, EmptyState, Modal, PageHeader, Pagination, Spinner, Table, Td, Th, useAction, usePagination } from '@/components/ui';

export default function SlipsPage() {
  const { user, can } = useHr();
  const all = can('slip.readAll');
  const where = all ? [] : user.employeeId ? [{ field: 'employeeId', op: '==' as const, value: user.employeeId }] : null;
  const { data, loading } = useCollection<PayrollSlip>(COL.slips, where);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<PayrollSlip | null>(null);
  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return [...data].sort((a, b) => b.periodStart.localeCompare(a.periodStart) || a.record.employeeName.localeCompare(b.record.employeeName)).filter((x) => !s || `${x.record.employeeName} ${x.slipNo} ${x.periodStart}`.toLowerCase().includes(s));
  }, [data, q]);
  const slipPg = usePagination(list, 10);

  return (
    <>
      <PageHeader title={all ? 'Slip Gaji' : 'Slip Gaji Saya'} subtitle={all ? 'Slip diterbitkan otomatis setelah pembayaran payroll dicatat.' : 'Riwayat slip gaji pribadi Anda. Hanya Anda yang dapat melihatnya.'} />
      {!all && !user.employeeId && <Alert tone="warning">Akun Anda belum ditautkan ke data karyawan.</Alert>}
      <Card pad={false}>
        {all && <div className="border-b border-slate-200 p-3"><SearchInput value={q} onChange={setQ} placeholder="Cari nama, no. slip, periode…" /></div>}
        {loading ? <Spinner /> : list.length === 0 ? <EmptyState title="Belum ada slip gaji" hint="Slip muncul setelah payroll periode tersebut berstatus PAID." /> : (
          <>
            <Table>
              <thead><tr><Th>No. Slip</Th>{all && <Th>Karyawan</Th>}<Th>Periode</Th><Th>Tgl Bayar</Th><Th right>Gaji Bersih</Th><Th>Status</Th><Th /></tr></thead>
              <tbody>
                {slipPg.sliced.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-50">
                    <Td className="font-mono text-xs">{s.slipNo}</Td>
                    {all && <Td><p className="font-medium text-slate-900">{s.record.employeeName}</p><p className="text-xs text-slate-500">{s.record.employeeCode}</p></Td>}
                    <Td>{fmtDateId(s.periodStart)} – {fmtDateId(s.periodEnd)}</Td>
                    <Td>{fmtDateId(s.paymentDate)}</Td>
                    <Td right className="font-semibold text-slate-900">{idr(s.record.net)}</Td>
                    <Td><SlipStatus /></Td>
                    <Td right><Button size="sm" variant="secondary" icon={<Eye className="h-3.5 w-3.5" />} onClick={() => setOpen(s)}>Lihat</Button></Td>
                  </tr>
                ))}
              </tbody>
            </Table>
            <Pagination page={slipPg.page} total={slipPg.total} pageSize={slipPg.pageSize} onChange={slipPg.setPage} />
          </>
        )}
      </Card>
      {open && <SlipModal slip={open} onClose={() => setOpen(null)} />}
    </>
  );
}

export function SlipModal({ slip, onClose }: { slip: PayrollSlip; onClose: () => void }) {
  const { busy, run } = useAction();
  return (
    <>
      <Modal open onClose={onClose} size="lg" title={`Slip Gaji — ${slip.record.employeeName}`} subtitle={slip.slipNo}
        footer={<>
          <Button variant="secondary" icon={<Printer className="h-4 w-4" />} onClick={() => window.print()}>Cetak</Button>
          <Button icon={<Download className="h-4 w-4" />} loading={busy} onClick={() => run(() => downloadSlipPdf(slip), 'PDF diunduh')}>Unduh PDF</Button>
        </>}>
        <div className="overflow-hidden rounded-lg border border-slate-200 shadow-sm"><SlipDocument slip={slip} /></div>
      </Modal>
      <PrintPortal slip={slip} />
    </>
  );
}
