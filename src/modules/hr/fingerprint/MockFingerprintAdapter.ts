import type { Employee, PunchType, WorkSchedule } from '../types';
import { addDays, hhmmToMin, minToHhmm, toWib, wibToIso } from '../engine/dateUtils';
import type { FingerprintAdapter, RawPunch } from './FingerprintAdapter';

/** PRNG deterministik (mulberry32) agar data simulasi/seed konsisten. */
export function makeRng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface MockDayOptions {
  absent?: boolean;
  forceOnTime?: boolean;
  lateMinutes?: number;
  forgetClockOut?: boolean;
  overtime?: { start: string; end: string } | null;
  nowIso?: string;
}

/** Menghasilkan punch satu hari untuk satu karyawan sesuai jadwal. */
export function generateMockDay(emp: Pick<Employee, 'fingerprintId'>, date: string, schedule: WorkSchedule, rng: () => number, o: MockDayOptions = {}): RawPunch[] {
  const out: RawPunch[] = [];
  const start = hhmmToMin(schedule.startTime);
  const end = hhmmToMin(schedule.endTime);
  const add = (type: PunchType, min: number, dayOffset = 0) => {
    const d = addDays(date, dayOffset);
    const m = ((min % 1440) + 1440) % 1440;
    const ts = wibToIso(d, minToHhmm(m));
    if (!o.nowIso || ts <= o.nowIso) out.push({ deviceUserId: emp.fingerprintId, timestamp: ts, type, rawStatus: type });
  };
  if (!o.absent) {
    let inMin: number;
    if (o.lateMinutes != null) inMin = start + o.lateMinutes;
    else if (o.forceOnTime) inMin = start - 5 - Math.floor(rng() * 10);
    else {
      const r = rng();
      inMin = r < 0.1 ? start + 11 + Math.floor(rng() * 35) : r < 0.25 ? start + 1 + Math.floor(rng() * 9) : start - Math.floor(rng() * 16);
    }
    add('CLOCK_IN', inMin);
    if (!o.forgetClockOut) add('CLOCK_OUT', rng() < 0.05 ? end - 20 - Math.floor(rng() * 40) : end + Math.floor(rng() * 8));
    if (o.overtime) {
      const s = hhmmToMin(o.overtime.start);
      const e = hhmmToMin(o.overtime.end);
      add('OT_START', s);
      add('OT_END', e > s ? e : e + 1440);
    }
  }
  return out;
}

export class MockFingerprintAdapter implements FingerprintAdapter {
  readonly kind = 'MOCK' as const;
  readonly label = 'Simulasi (Mock)';
  readonly capabilities = { pull: true, push: false, fileImport: false, browserCompatible: true };

  constructor(
    private employees: Employee[],
    private schedule: WorkSchedule,
  ) {}

  async testConnection() {
    return { ok: true, message: 'Mock adapter siap — data simulasi dibuat lokal.' };
  }

  /** Mensimulasikan tarikan log hari ini (setiap karyawan aktif punya punch sampai sekarang). */
  async pullEvents(): Promise<RawPunch[]> {
    const now = new Date().toISOString();
    const date = toWib(now).date;
    const seed = Number(date.replace(/-/g, ''));
    const rng = makeRng(seed);
    return this.employees.filter((e) => e.active && e.fingerprintId).flatMap((e) => generateMockDay(e, date, this.schedule, rng, { nowIso: now }));
  }

  /** Satu punch manual dari "mesin" simulasi. */
  punch(emp: Pick<Employee, 'fingerprintId'>, type: PunchType, timestamp = new Date().toISOString()): RawPunch {
    return { deviceUserId: emp.fingerprintId, timestamp, type, rawStatus: 'SIM' };
  }
}
