import type { AdjustmentType, BreakSlot, LeaveSubType, PunchType } from '../types';
import { hhmmToMin, isDateStr, isTimeStr } from './dateUtils';
import { leaveDef } from '../constants';

/** Validator murni — mengembalikan daftar pesan error (kosong = valid). Dipakai UI & service. */

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

export function validateEmployee(i: { fullName?: string; phone?: string; position?: string; departmentId?: string; startDate?: string; dailyWage?: number | string; fingerprintId?: string; bank?: { accountNumber?: string; bankName?: string } | null }): string[] {
  const e: string[] = [];
  if (str(i.fullName).length < 3) e.push('Nama lengkap minimal 3 karakter.');
  if (!/^[0-9+\-\s]{8,16}$/.test(str(i.phone))) e.push('Nomor telepon tidak valid (8–16 digit).');
  if (!str(i.position)) e.push('Jabatan wajib diisi.');
  if (!str(i.departmentId)) e.push('Departemen wajib dipilih.');
  if (!isDateStr(i.startDate)) e.push('Tanggal mulai bekerja tidak valid.');
  const wage = Number(i.dailyWage);
  if (!Number.isFinite(wage) || wage < 0 || wage > 100_000_000) e.push('Upah harian tidak valid.');
  if (str(i.fingerprintId) && !/^[A-Za-z0-9_-]{1,20}$/.test(str(i.fingerprintId))) e.push('ID fingerprint hanya boleh huruf/angka (maks. 20 karakter).');
  if (i.bank && str(i.bank.accountNumber) && !/^[0-9\s-]{5,25}$/.test(str(i.bank.accountNumber))) e.push('Nomor rekening tidak valid.');
  return e;
}

export function validateSchedule(i: { name?: string; workDays?: number[]; startTime?: string; endTime?: string; breaks?: BreakSlot[] }): string[] {
  const e: string[] = [];
  if (str(i.name).length < 3) e.push('Nama jadwal minimal 3 karakter.');
  if (!i.workDays?.length) e.push('Pilih minimal satu hari kerja.');
  if (!isTimeStr(i.startTime) || !isTimeStr(i.endTime)) e.push('Format jam tidak valid.');
  else if (hhmmToMin(i.endTime) <= hhmmToMin(i.startTime)) e.push('Jam pulang harus setelah jam masuk.');
  for (const b of i.breaks ?? []) {
    if (!str(b.label)) e.push('Label istirahat wajib diisi.');
    if (!isTimeStr(b.start) || !isTimeStr(b.end) || hhmmToMin(b.end) <= hhmmToMin(b.start)) e.push(`Jam istirahat "${b.label}" tidak valid.`);
    else if (isTimeStr(i.startTime) && isTimeStr(i.endTime) && (hhmmToMin(b.start) < hhmmToMin(i.startTime) || hhmmToMin(b.end) > hhmmToMin(i.endTime))) e.push(`Istirahat "${b.label}" di luar jam kerja.`);
  }
  return e;
}

export function validateOvertimeRequest(i: { employeeId?: string; date?: string; plannedStart?: string; plannedEnd?: string; reason?: string }): string[] {
  const e: string[] = [];
  if (!str(i.employeeId)) e.push('Karyawan wajib dipilih.');
  if (!isDateStr(i.date)) e.push('Tanggal lembur tidak valid.');
  if (!isTimeStr(i.plannedStart) || !isTimeStr(i.plannedEnd)) e.push('Jam lembur tidak valid.');
  if (str(i.reason).length < 5) e.push('Alasan/pekerjaan lembur minimal 5 karakter.');
  return e;
}

export function validateLeave(i: { employeeId?: string; subType?: LeaveSubType; startDate?: string; endDate?: string; reason?: string; attachmentUrl?: string | null }): string[] {
  const e: string[] = [];
  if (!str(i.employeeId)) e.push('Karyawan wajib dipilih.');
  if (!i.subType) e.push('Jenis wajib dipilih.');
  if (!isDateStr(i.startDate) || !isDateStr(i.endDate)) e.push('Tanggal tidak valid.');
  else if (i.endDate! < i.startDate!) e.push('Tanggal selesai tidak boleh sebelum tanggal mulai.');
  if (str(i.reason).length < 5) e.push('Alasan minimal 5 karakter.');
  if (i.subType && leaveDef(i.subType).needsAttachment && !i.attachmentUrl) e.push('Bukti pendukung (surat dokter/keterangan) wajib dilampirkan untuk jenis ini.');
  return e;
}

export function validateAdjustment(i: { employeeId?: string; type?: AdjustmentType; amount?: number | string; reason?: string; basis?: string; targetPeriodStart?: string }): string[] {
  const e: string[] = [];
  if (!str(i.employeeId)) e.push('Karyawan wajib dipilih.');
  if (!i.type) e.push('Jenis penyesuaian wajib dipilih.');
  const amt = Number(i.amount);
  if (!Number.isFinite(amt) || amt <= 0 || amt > 100_000_000) e.push('Nominal harus lebih dari 0.');
  if (str(i.reason).length < 3) e.push('Keterangan wajib diisi.');
  if (i.type === 'DEDUCTION' && str(i.basis).length < 5) e.push('Potongan wajib memiliki dasar (perjanjian kerja/peraturan perusahaan/persetujuan tertulis karyawan).');
  if (!isDateStr(i.targetPeriodStart)) e.push('Periode tujuan tidak valid.');
  return e;
}

export function validateManualPunch(i: { employeeId?: string; type?: PunchType; date?: string; time?: string; note?: string }): string[] {
  const e: string[] = [];
  if (!str(i.employeeId)) e.push('Karyawan wajib dipilih.');
  if (!i.type) e.push('Jenis pencatatan wajib dipilih.');
  if (!isDateStr(i.date) || !isTimeStr(i.time)) e.push('Tanggal/jam tidak valid.');
  if (str(i.note).length < 3) e.push('Alasan input manual wajib diisi (untuk audit).');
  return e;
}

export function validateCorrection(i: { employeeId?: string; date?: string; clockIn?: string | null; clockOut?: string | null; otStart?: string | null; otEnd?: string | null; reason?: string }): string[] {
  const e: string[] = [];
  if (!str(i.employeeId)) e.push('Karyawan wajib dipilih.');
  if (!isDateStr(i.date)) e.push('Tanggal tidak valid.');
  const fields = [i.clockIn, i.clockOut, i.otStart, i.otEnd].filter(Boolean) as string[];
  if (!fields.length) e.push('Isi minimal satu jam yang dikoreksi.');
  if (fields.some((f) => !isTimeStr(f))) e.push('Format jam tidak valid.');
  if (str(i.reason).length < 5) e.push('Alasan koreksi minimal 5 karakter.');
  return e;
}
