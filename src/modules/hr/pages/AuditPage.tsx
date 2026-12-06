import { useMemo, useState } from 'react';
import type { AuditLog } from '../types';
import { ROLE_LABEL } from '../constants';
import { COL } from '../services/db';
import { fmtDateTime } from '../utils/format';
import { useCollection } from '../hooks/useCollection';
import { SearchInput } from '../components/shared';
import { Alert, Badge, Card, EmptyState, PageHeader, Pagination, Select, Spinner, Table, Td, Th, usePagination } from '@/components/ui';

export default function AuditPage() {
  const { data, loading } = useCollection<AuditLog>(COL.audit, [], { orderBy: { field: 'at', dir: 'desc' }, limit: 400 });
  const [q, setQ] = useState('');
  const [entity, setEntity] = useState('');
  const entities = useMemo(() => [...new Set(data.map((d) => d.entity))].sort(), [data]);
  const list = useMemo(() => data.filter((d) => (!entity || d.entity === entity) && (!q || `${d.summary} ${d.actorName} ${d.action}`.toLowerCase().includes(q.toLowerCase()))), [data, entity, q]);
  const pg = usePagination(list, 10);
  return (
    <>
      <PageHeader title="Audit Log" subtitle="Seluruh aktivitas penting HR tercatat permanen (append-only; tidak dapat diubah/dihapus)." />
      <Alert tone="info" className="mb-4">Menampilkan {data.length} aktivitas terbaru. Perubahan upah, persetujuan lembur, koreksi absensi, dan transisi payroll semuanya tercatat bersama pelaku & waktu server.</Alert>
      <Card pad={false}>
        <div className="flex flex-col gap-2 border-b border-slate-200 p-3 sm:flex-row">
          <SearchInput value={q} onChange={setQ} placeholder="Cari aktivitas / pelaku…" />
          <Select value={entity} onChange={(e) => setEntity(e.target.value)} className="sm:w-56"><option value="">Semua entitas</option>{entities.map((e) => <option key={e}>{e}</option>)}</Select>
        </div>
        {loading ? <Spinner /> : list.length === 0 ? <EmptyState title="Tidak ada aktivitas" /> : (
          <>
            <Table className="min-w-[760px]">
              <thead><tr><Th>Waktu</Th><Th>Pelaku</Th><Th>Aksi</Th><Th>Ringkasan</Th></tr></thead>
              <tbody>
                {pg.sliced.map((a) => (
                  <tr key={a.id} className="hover:bg-slate-50">
                    <Td className="whitespace-nowrap text-xs">{fmtDateTime(a.at)}</Td>
                    <Td><p className="text-sm font-medium">{a.actorName}</p><p className="text-xs text-slate-500">{a.actorRole === 'SYSTEM' ? 'Sistem' : ROLE_LABEL[a.actorRole]}</p></Td>
                    <Td><Badge tone={a.action.includes('REJECT') || a.action.includes('DEACTIVATE') ? 'red' : a.action.includes('APPROVE') || a.action.includes('PAID') ? 'green' : 'gray'}>{a.action}</Badge></Td>
                    <Td className="max-w-[460px]">{a.summary}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
            <Pagination page={pg.page} total={pg.total} pageSize={pg.pageSize} onChange={pg.setPage} />
          </>
        )}
      </Card>
    </>
  );
}
