import type { HrSettings, Holiday, LeaveSubType, LeaveType, Role, WorkSchedule } from './types';

export const ROLE_LABEL: Record<Role, string> = {
  OWNER: 'Owner',
  ADMIN_HR: 'Admin HR',
  FINANCE: 'Finance',
  KEPALA_BAGIAN: 'Kepala Bagian',
  EMPLOYEE: 'Karyawan',
};

export const DAY_NAMES = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
export const DAY_SHORT = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];
export const MONTH_NAMES = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];

/** Konfigurasi awal HOMYPACK — semuanya dapat diubah Owner lewat Pengaturan HR. */
export const DEFAULT_SETTINGS: HrSettings = {
  id: 'main',
  timezone: 'Asia/Jakarta',
  lateToleranceMinutes: 10,
  dayCutoffHour: 5,
  overtime: {
    minMinutes: 30,
    capToApproved: true,
    maxHoursPerDay: 4,
    maxHoursPerWeek: 18,
    // Kepmenakertrans 102/2004 Ps.8: upah sejam = 1/173 × upah sebulan;
    // pekerja harian (6 hari kerja/minggu): upah sebulan = upah sehari × 25.
    monthlyDivisor: 173,
    dailyToMonthlyFactor: 25,
    // PP 35/2021 Ps.31 — hari kerja: jam ke-1 = 1,5×; jam berikutnya = 2×
    workdayTiers: [
      { upToHours: 1, multiplier: 1.5 },
      { upToHours: null, multiplier: 2 },
    ],
    // PP 35/2021 Ps.32 — hari istirahat mingguan/libur resmi (6 hari kerja/minggu):
    // 7 jam pertama = 2×, jam ke-8 = 3×, jam ke-9 dst = 4×
    restDayTiers: [
      { upToHours: 7, multiplier: 2 },
      { upToHours: 8, multiplier: 3 },
      { upToHours: null, multiplier: 4 },
    ],
  },
  leave: {
    paidPublicHoliday: false,
    sickWithoutNotePaidPercent: 0,
    annualLeaveDays: 12,
    // UU 13/2003 Ps.93(3): 4 bulan pertama 100%, 4 bulan kedua 75%, 4 bulan ketiga 50%, selanjutnya 25%
    sickPayTiers: [
      { upToDays: 120, percent: 100 },
      { upToDays: 240, percent: 75 },
      { upToDays: 360, percent: 50 },
      { upToDays: null, percent: 25 },
    ],
  },
  latePenalty: { enabled: false, mode: 'PER_MINUTE', amount: 0, basis: '' },
  legal: { maxDailyHours: 7, maxWeeklyHours: 40 },
  telegram: {
    enabled: false,
    chatId: '',
    morningEnabled: false,
    morningTime: '09:30',
    eveningEnabled: true,
    eveningTime: '21:15',
    includeHolidays: false,
    includeAttendance: true,
    includeOvertime: true,
    includeSaturdayReminder: true,
    notifyTap: true,
    notifyOvertime: true,
    notifyLeave: true,
    notifyPayroll: true,
  },
};

export const DEFAULT_SCHEDULE: WorkSchedule = {
  id: 'SCH-DEFAULT',
  name: 'Jadwal Reguler HOMYPACK',
  workDays: [1, 2, 3, 4, 5, 6],
  startTime: '09:00',
  endTime: '21:00',
  sessions: {
    checkInStart: '05:00',
    checkInEnd: '20:44',
    checkOutStart: '20:45',
    checkOutEnd: '04:59',
  },
  breaks: [],
  breaksConfigured: false,
  isDefault: true,
  active: true,
};

/** Hari libur nasional bertanggal tetap. Libur bergerak (Idul Fitri, Nyepi, dll.) wajib diinput admin sesuai SKB. */
export function defaultHolidays(year: number): Holiday[] {
  return [
    { date: `${year}-01-01`, name: 'Tahun Baru Masehi' },
    { date: `${year}-05-01`, name: 'Hari Buruh Internasional' },
    { date: `${year}-06-01`, name: 'Hari Lahir Pancasila' },
    { date: `${year}-08-17`, name: 'Hari Kemerdekaan RI' },
    { date: `${year}-12-25`, name: 'Hari Raya Natal' },
  ];
}

export type LeavePayMode = 'SICK_TIER' | 'SICK_NO_NOTE' | 'PAID_FIXED' | 'UNPAID' | 'ANNUAL' | 'MATERNITY';

export interface LeaveSubTypeDef {
  key: LeaveSubType;
  type: LeaveType;
  label: string;
  mode: LeavePayMode;
  maxPaidDays?: number;
  needsAttachment?: boolean;
  legalBasis: string;
}

export const LEAVE_SUBTYPES: LeaveSubTypeDef[] = [
  { key: 'SAKIT_SURAT_DOKTER', type: 'SAKIT', label: 'Sakit (dengan surat dokter)', mode: 'SICK_TIER', needsAttachment: true, legalBasis: 'UU 13/2003 Ps.93(2)(a) & (3) — upah dibayar bertahap 100/75/50/25%' },
  { key: 'SAKIT_TANPA_SURAT', type: 'SAKIT', label: 'Sakit (tanpa surat dokter)', mode: 'SICK_NO_NOTE', legalBasis: 'Tanpa surat dokter — mengikuti kebijakan perusahaan (Pengaturan HR)' },
  { key: 'IZIN_HAID', type: 'IZIN', label: 'Izin nyeri haid (hari 1–2)', mode: 'PAID_FIXED', maxPaidDays: 2, legalBasis: 'UU 13/2003 Ps.81 & Ps.93(2)(b)' },
  { key: 'IZIN_MENIKAH', type: 'IZIN', label: 'Izin menikah', mode: 'PAID_FIXED', maxPaidDays: 3, legalBasis: 'UU 13/2003 Ps.93(4)(a) — 3 hari' },
  { key: 'IZIN_ANAK_MENIKAH', type: 'IZIN', label: 'Izin menikahkan anak', mode: 'PAID_FIXED', maxPaidDays: 2, legalBasis: 'UU 13/2003 Ps.93(4)(b) — 2 hari' },
  { key: 'IZIN_KHITAN_BAPTIS_ANAK', type: 'IZIN', label: 'Izin khitanan / pembaptisan anak', mode: 'PAID_FIXED', maxPaidDays: 2, legalBasis: 'UU 13/2003 Ps.93(4)(c) — 2 hari' },
  { key: 'IZIN_ISTRI_MELAHIRKAN', type: 'IZIN', label: 'Izin istri melahirkan / keguguran', mode: 'PAID_FIXED', maxPaidDays: 2, legalBasis: 'UU 13/2003 Ps.93(4)(d) — 2 hari' },
  { key: 'IZIN_KELUARGA_INTI_MENINGGAL', type: 'IZIN', label: 'Izin keluarga inti meninggal', mode: 'PAID_FIXED', maxPaidDays: 2, legalBasis: 'UU 13/2003 Ps.93(4)(e) — suami/istri, orang tua/mertua, anak/menantu: 2 hari' },
  { key: 'IZIN_KELUARGA_SERUMAH_MENINGGAL', type: 'IZIN', label: 'Izin anggota keluarga serumah meninggal', mode: 'PAID_FIXED', maxPaidDays: 1, legalBasis: 'UU 13/2003 Ps.93(4)(f) — 1 hari' },
  { key: 'IZIN_PRIBADI', type: 'IZIN', label: 'Izin keperluan pribadi', mode: 'UNPAID', legalBasis: 'Tidak masuk kerja atas keperluan pribadi — upah tidak dibayar (kecuali ditetapkan lain oleh approver)' },
  { key: 'CUTI_TAHUNAN', type: 'CUTI', label: 'Cuti tahunan', mode: 'ANNUAL', legalBasis: 'UU 13/2003 Ps.79(2)(c) — 12 hari setelah 12 bulan bekerja, upah dibayar penuh' },
  { key: 'CUTI_MELAHIRKAN', type: 'CUTI', label: 'Cuti melahirkan', mode: 'MATERNITY', maxPaidDays: 90, needsAttachment: true, legalBasis: 'UU 13/2003 Ps.82 & Ps.84 — 1,5 bulan sebelum & sesudah melahirkan, upah dibayar penuh' },
  { key: 'CUTI_TIDAK_DIBAYAR', type: 'CUTI', label: 'Cuti di luar tanggungan (tidak dibayar)', mode: 'UNPAID', legalBasis: 'Cuti di luar tanggungan perusahaan — upah tidak dibayar' },
];

export const leaveDef = (key: LeaveSubType) => LEAVE_SUBTYPES.find((l) => l.key === key)!;

export const BANKS = ['BCA', 'BRI', 'BNI', 'Mandiri', 'BSI', 'CIMB Niaga', 'Permata', 'Danamon', 'Lainnya'];
