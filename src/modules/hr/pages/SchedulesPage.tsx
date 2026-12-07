import { useState } from 'react';
import { Clock, Pencil, Plus, Trash2 } from 'lucide-react';
import type { WorkSchedule } from '../types';
import { DAY_SHORT } from '../constants';
import { checkScheduleCompliance, netWorkMinutes, resolveSessionWindows } from '../engine/AttendanceEngine';
import { formatDuration } from '../engine/dateUtils';
import { validateSchedule } from '../engine/validators';
import { saveSchedule } from '../services/settingsService';
import { uid } from '../services/common';
import { useHr } from '../hooks/HrProvider';
import { Alert, Badge, Button, Card, Checkbox, EmptyState, Field, Input, Modal, PageHeader, useAction } from '@/components/ui';

export default function SchedulesPage() {
  const { schedules, settings, can } = useHr();
  const [edit, setEdit] = useState<WorkSchedule | null>(null);
  const canWrite = can('schedule.write');
  const blank: WorkSchedule = { id: uid('SCH-'), name: '', workDays: [1, 2, 3, 4, 5, 6], startTime: '09:00', endTime: '21:00', breaks: [], breaksConfigured: false, isDefault: schedules.length === 0, active: true };

  return (
    <>
      <PageHeader
        title="Master Jadwal Kerja"
        subtitle="Hari kerja, jam masuk/pulang, dan jam istirahat. Durasi istirahat tidak diasumsikan — wajib dikonfigurasi di sini."
        actions={canWrite && <Button icon={<Plus className="h-4 w-4" />} onClick={() => setEdit(blank)}>Jadwal Baru</Button>}
      />
      {!canWrite && <Alert className="mb-4">Hanya Owner yang dapat mengubah jadwal kerja.</Alert>}
      {schedules.length === 0 ? (
        <Card><EmptyState title="Belum ada jadwal kerja" /></Card>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {schedules.map((s) => {
            const issues = checkScheduleCompliance(s, settings);
            return (
              <Card key={s.id}>
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="font-semibold text-slate-900">{s.name}</h3>
                      {s.isDefault && <Badge tone="navy">Default</Badge>}
                      {!s.active && <Badge>Nonaktif</Badge>}
                    </div>
                    <p className="mt-1 flex items-center gap-1.5 text-sm text-slate-600"><Clock className="h-4 w-4 text-kraft-600" /> {s.startTime} – {s.endTime} WIB · bersih {formatDuration(netWorkMinutes(s))}/hari</p>
                  </div>
                  {canWrite && <Button variant="secondary" size="sm" icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => setEdit(s)}>Edit</Button>}
                </div>
                <div className="mt-4 flex gap-1.5">
                  {DAY_SHORT.map((d, i) => (
                    <span key={d} className={`flex h-9 w-11 items-center justify-center rounded-lg text-xs font-medium ${s.workDays.includes(i) ? 'bg-navy-800 text-white' : 'bg-slate-100 text-slate-400'}`}>{d}</span>
                  ))}
                </div>
                <div className="mt-4">
                  <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Jam istirahat</p>
                  {s.breaks.length === 0 ? (
                    <p className="mt-1 text-sm text-slate-500">{s.breaksConfigured ? 'Dikonfirmasi: tidak ada istirahat terjadwal.' : 'Belum dikonfigurasi.'}</p>
                  ) : (
                    <ul className="mt-1 space-y-1">{s.breaks.map((b, i) => <li key={i} className="text-sm text-slate-700">{b.label}: {b.start}–{b.end} <span className="text-slate-400">({formatDuration(Number(b.end.slice(0, 2)) * 60 + Number(b.end.slice(3)) - Number(b.start.slice(0, 2)) * 60 - Number(b.start.slice(3)))})</span></li>)}</ul>
                  )}
                </div>
                {issues.length > 0 && (
                  <div className="mt-4 space-y-2">
                    {issues.map((i, k) => <Alert key={k} tone={i.level === 'error' ? 'error' : 'warning'}>{i.message}</Alert>)}
                  </div>
                )}
              </Card>
            );
          })}
        </div>
      )}
      {edit && <ScheduleModal initial={edit} onClose={() => setEdit(null)} />}
    </>
  );
}

function ScheduleModal({ initial, onClose }: { initial: WorkSchedule; onClose: () => void }) {
  const { user, settings } = useHr();
  const [s, setS] = useState<WorkSchedule>(() => ({ ...initial, sessions: resolveSessionWindows(initial, settings.dayCutoffHour) }));
  const [errs, setErrs] = useState<string[]>([]);
  const { busy, run } = useAction();
  const issues = checkScheduleCompliance(s, settings).filter((i) => i.level === 'warning');
  const upd = (patch: Partial<WorkSchedule>) => setS((x) => ({ ...x, ...patch }));
  const sess = resolveSessionWindows(s, settings.dayCutoffHour);
  const updSess = (patch: Partial<NonNullable<WorkSchedule['sessions']>>) => upd({ sessions: { ...sess, ...patch } });
  return (
    <Modal open onClose={onClose} size="lg" title="Jadwal Kerja" subtitle="Zona waktu Asia/Jakarta (WIB)"
      footer={<><Button variant="secondary" onClick={onClose}>Batal</Button><Button loading={busy} onClick={async () => {
        const v = validateSchedule(s);
        setErrs(v);
        if (v.length) return;
        if (await run(() => saveSchedule(user, s).then(() => true), 'Jadwal disimpan')) onClose();
      }}>Simpan Jadwal</Button></>}>
      <div className="space-y-4">
        {errs.length > 0 && <Alert tone="error">{errs.map((e) => <div key={e}>• {e}</div>)}</Alert>}
        <Field label="Nama jadwal" required><Input value={s.name} onChange={(e) => upd({ name: e.target.value })} /></Field>
        <div>
          <p className="mb-1.5 text-xs font-medium text-slate-600">Hari kerja</p>
          <div className="flex flex-wrap gap-1.5">
            {DAY_SHORT.map((d, i) => (
              <button key={d} type="button" onClick={() => upd({ workDays: s.workDays.includes(i) ? s.workDays.filter((x) => x !== i) : [...s.workDays, i].sort() })} className={`h-9 w-12 select-none rounded-lg text-xs font-medium transition-[transform,background-color,color] duration-150 ease-[var(--ease-out)] active:scale-95 ${s.workDays.includes(i) ? 'bg-navy-800 text-white' : 'bg-slate-100 text-slate-500 hover:bg-slate-200'}`}>{d}</button>
            ))}
          </div>
          <p className="mt-1 text-xs text-slate-400">Hari yang tidak dipilih = hari istirahat mingguan (lembur dihitung tarif hari istirahat).</p>
        </div>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Jam masuk" required><Input type="time" value={s.startTime} onChange={(e) => upd({ startTime: e.target.value })} /></Field>
          <Field label="Jam pulang" required><Input type="time" value={s.endTime} onChange={(e) => upd({ endTime: e.target.value })} /></Field>
        </div>
        <div className="rounded-lg border border-slate-200 p-3">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Sesi Absensi (Masuk &amp; Pulang)</p>
          <p className="mb-3 text-xs text-slate-500">Tap pertama di sesi masuk menjadi jam masuk (tap ulang sebelum sesi pulang diabaikan). Tap pertama di sesi pulang menjadi jam pulang (default 15 menit sebelum jam selesai).</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid grid-cols-2 gap-2">
              <Field label="Sesi masuk mulai"><Input type="time" value={sess.checkInStart} onChange={(e) => updSess({ checkInStart: e.target.value })} /></Field>
              <Field label="Sesi masuk akhir"><Input type="time" value={sess.checkInEnd} onChange={(e) => updSess({ checkInEnd: e.target.value })} /></Field>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Sesi pulang mulai"><Input type="time" value={sess.checkOutStart} onChange={(e) => updSess({ checkOutStart: e.target.value })} /></Field>
              <Field label="Sesi pulang akhir"><Input type="time" value={sess.checkOutEnd} onChange={(e) => updSess({ checkOutEnd: e.target.value })} /></Field>
            </div>
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 p-3">
          <div className="mb-2 flex items-center justify-between">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Jam istirahat</p>
            <Button type="button" size="sm" variant="secondary" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => upd({ breaks: [...s.breaks, { label: 'Istirahat', start: '12:00', end: '13:00' }] })}>Tambah</Button>
          </div>
          {s.breaks.length === 0 && <p className="text-sm text-slate-500">Belum ada istirahat.</p>}
          <div className="space-y-2">
            {s.breaks.map((b, i) => (
              <div key={i} className="grid grid-cols-[1fr_auto_auto_auto] items-center gap-2">
                <Input value={b.label} onChange={(e) => upd({ breaks: s.breaks.map((x, k) => (k === i ? { ...x, label: e.target.value } : x)) })} placeholder="Label" />
                <Input type="time" value={b.start} onChange={(e) => upd({ breaks: s.breaks.map((x, k) => (k === i ? { ...x, start: e.target.value } : x)) })} className="w-28" />
                <Input type="time" value={b.end} onChange={(e) => upd({ breaks: s.breaks.map((x, k) => (k === i ? { ...x, end: e.target.value } : x)) })} className="w-28" />
                <button type="button" onClick={() => upd({ breaks: s.breaks.filter((_, k) => k !== i) })} className="rounded-lg p-2 text-slate-400 hover:bg-red-50 hover:text-red-600" aria-label="Hapus"><Trash2 className="h-4 w-4" /></button>
              </div>
            ))}
          </div>
          <div className="mt-3"><Checkbox checked={s.breaksConfigured} onChange={(v) => upd({ breaksConfigured: v })} label="Konfigurasi istirahat sudah benar (termasuk bila memang tidak ada istirahat)" /></div>
        </div>
        <div className="flex flex-wrap gap-5">
          <Checkbox checked={s.isDefault} onChange={(v) => upd({ isDefault: v })} label="Jadwal default" />
          <Checkbox checked={s.active} onChange={(v) => upd({ active: v })} label="Aktif" />
        </div>
        {issues.map((i, k) => <Alert key={k} tone="warning">{i.message}</Alert>)}
      </div>
    </Modal>
  );
}
