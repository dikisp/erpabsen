// ============================================================
// Tipe domain modul HR & Payroll HOMYPACK ERP
// Semua tanggal bisnis memakai format 'YYYY-MM-DD' (WIB / Asia/Jakarta)
// Semua timestamp kejadian memakai ISO-8601 UTC ('...Z')
// ============================================================

export type Role = 'OWNER' | 'ADMIN_HR' | 'FINANCE' | 'KEPALA_BAGIAN' | 'EMPLOYEE';

export interface HrUser {
  uid: string;
  email: string;
  displayName: string;
  role: Role;
  employeeId?: string | null;
  departmentId?: string | null;
}

export type ApprovalStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

export interface HistoryEntry {
  at: string;
  by: string;
  byName: string;
  action: string;
  note?: string;
}

// ---------- Master ----------
export interface Department {
  id: string;
  name: string;
  headEmployeeId?: string | null;
}

export interface WageChange {
  effectiveDate: string;
  dailyWage: number;
  reason: string;
  changedBy: string;
  changedByName: string;
  changedAt: string;
}

export interface BankInfo {
  bankName: string;
  accountNumber: string;
  accountName: string;
}

/** Profil karyawan (koleksi `employees`) — tidak memuat data upah. */
export interface EmployeeProfile {
  id: string;
  code: string;
  fullName: string;
  photoUrl?: string | null;
  phone: string;
  address: string;
  position: string;
  departmentId: string;
  startDate: string;
  endDate?: string | null;
  active: boolean;
  fingerprintId: string;
  attendanceMethod?: 'DEVICE' | 'TELEGRAM' | null; // DEVICE = mesin X100-C (default), TELEGRAM = absen via bot Telegram
  telegramChatId?: string | null;
  customStartTime?: string | null; // HH:mm WIB (opsional; kosong = ikut jadwal utama)
  customEndTime?: string | null; // HH:mm WIB (opsional; kosong = ikut jadwal utama)
  createdAt?: string;
  updatedAt?: string;
}

/** Data upah & rekening (koleksi `employee_compensation`) — akses dibatasi Rules. */
export interface Compensation {
  id: string; // = employeeId
  dailyWage: number;
  wageHistory: WageChange[];
  bank?: BankInfo | null;
  updatedAt?: string;
}

/** Gabungan profil + kompensasi (jika role berhak melihat). */
export interface Employee extends EmployeeProfile {
  dailyWage: number;
  wageHistory: WageChange[];
  bank?: BankInfo | null;
  hasCompensation: boolean;
}

export interface BreakSlot {
  label: string;
  start: string; // HH:mm
  end: string; // HH:mm
}

export interface PunchSessionWindows {
  checkInStart: string;  // HH:mm WIB — awal sesi tap masuk
  checkInEnd: string;    // HH:mm WIB — batas akhir sesi tap masuk
  checkOutStart: string; // HH:mm WIB — awal sesi tap pulang
  checkOutEnd: string;   // HH:mm WIB — batas akhir sesi tap pulang (bisa melewati tengah malam)
}

export interface WorkSchedule {
  id: string;
  name: string;
  workDays: number[]; // 0=Minggu ... 6=Sabtu
  startTime: string;
  endTime: string;
  sessions?: PunchSessionWindows;
  breaks: BreakSlot[];
  /** true bila Owner sudah mengonfirmasi konfigurasi istirahat (termasuk bila tidak ada istirahat). */
  breaksConfigured: boolean;
  isDefault: boolean;
  active: boolean;
  updatedAt?: string;
}

export interface Holiday {
  date: string;
  name: string;
}

export interface OvertimeTier {
  /** Batas kumulatif jam (null = tak terbatas) */
  upToHours: number | null;
  multiplier: number;
}

export interface SickTier {
  upToDays: number | null;
  percent: number;
}

export interface HrSettings {
  id?: string;
  timezone: 'Asia/Jakarta';
  lateToleranceMinutes: number;
  /** Kejadian sebelum jam ini (WIB) dianggap milik hari bisnis sebelumnya (mis. lembur lewat tengah malam). */
  dayCutoffHour: number;
  overtime: {
    minMinutes: number;
    capToApproved: boolean;
    maxHoursPerDay: number;
    maxHoursPerWeek: number;
    monthlyDivisor: number;
    dailyToMonthlyFactor: number;
    workdayTiers: OvertimeTier[];
    restDayTiers: OvertimeTier[];
  };
  leave: {
    paidPublicHoliday: boolean;
    sickWithoutNotePaidPercent: number;
    annualLeaveDays: number;
    sickPayTiers: SickTier[];
  };
  latePenalty: {
    enabled: boolean;
    mode: 'PER_MINUTE' | 'FLAT_PER_DAY';
    amount: number;
    basis: string;
  };
  legal: {
    maxDailyHours: number;
    maxWeeklyHours: number;
  };
  telegram?: TelegramSettings;
  updatedAt?: string;
}

export interface TelegramSettings {
  enabled: boolean;
  chatId: string;
  morningEnabled: boolean;
  morningTime: string; // HH:mm WIB
  eveningEnabled: boolean;
  eveningTime: string; // HH:mm WIB
  includeHolidays: boolean;
  includeAttendance: boolean;
  includeOvertime: boolean;
  includeSaturdayReminder: boolean;
  notifyTap?: boolean;
  notifyOvertime?: boolean;
  notifyLeave?: boolean;
  broadcastLeaveToEmployees?: boolean;
  notifyPayroll?: boolean;
}

// ---------- Absensi ----------
export type PunchType = 'CLOCK_IN' | 'CLOCK_OUT' | 'OT_START' | 'OT_END' | 'PUNCH';
export type LogSource = 'MANUAL' | 'MOCK' | 'CSV' | 'DEVICE' | 'API';

export type DeviceDeleteSyncStatus = 'PENDING' | 'PROCESSING' | 'SUCCESS' | 'FAILED' | 'UNSUPPORTED' | 'VERIFY_REQUIRED';

export interface AttendanceLogDeletion {
  id: string; // = eventId
  eventId: string;
  deviceId: string;
  employeeId?: string | null;
  employeeName?: string | null;
  fingerprintId: string;
  timestamp: string;
  type: PunchType;
  reason: string;
  deletedBy: string;
  deletedByName: string;
  deletedByRole: Role;
  deletedAt: string;
  deviceSyncStatus: DeviceDeleteSyncStatus;
  deviceSyncMessage: string;
  confirmedAt?: string | null;
}

/** Raw attendance log — immutable. TIDAK menyimpan data biometrik/template sidik jari. */
export interface AttendanceLog {
  id: string; // event ID deterministik (dedup)
  deviceId: string;
  fingerprintId: string;
  employeeId: string | null;
  type: PunchType;
  timestamp: string;
  source: LogSource;
  rawStatus?: string | null;
  note?: string | null;
  createdBy?: string | null;
  receivedAt?: string;
}

export type DayType = 'WORKDAY' | 'WEEKLY_REST' | 'HOLIDAY';
export type AttendanceStatus =
  | 'PRESENT'
  | 'LATE'
  | 'ABSENT'
  | 'SICK'
  | 'IZIN'
  | 'CUTI'
  | 'INCOMPLETE'
  | 'OFF'
  | 'PENDING';

export interface AttendanceRecord {
  id: string; // `${employeeId}_${date}`
  employeeId: string;
  employeeName: string;
  departmentId: string;
  date: string;
  dayType: DayType;
  status: AttendanceStatus;
  clockIn: string | null;
  clockOut: string | null;
  otStart: string | null;
  otEnd: string | null;
  lateMinutes: number;
  earlyLeaveMinutes: number;
  workedMinutes: number;
  otMinutes: number;
  leaveRequestId: string | null;
  correctionIds: string[];
  logIds: string[];
  verified: boolean;
  verifiedBy?: string | null;
  verifiedByName?: string | null;
  verifiedAt?: string | null;
  computedAt: string;
}

export interface AttendanceCorrection {
  id: string;
  employeeId: string;
  employeeName: string;
  departmentId: string;
  date: string;
  clockIn?: string | null; // HH:mm
  clockOut?: string | null;
  otStart?: string | null;
  otEnd?: string | null;
  reason: string;
  status: ApprovalStatus;
  requestedBy: string;
  requestedByName: string;
  decidedBy?: string | null;
  decidedByName?: string | null;
  decidedAt?: string | null;
  decisionNote?: string | null;
  history: HistoryEntry[];
  createdAt?: string;
  updatedAt?: string;
}

export type DeviceAdapterKind = 'MOCK' | 'CSV' | 'HTTP_API' | 'X100C' | 'ADMS' | 'LAN_SDK';

export interface DeviceUser {
  uid: number;
  pin: string;
  name: string;
  role: number;
  cardno?: string;
}

export interface FingerprintDevice {
  id: string;
  name: string;
  brand: string;
  location: string;
  adapter: DeviceAdapterKind;
  endpoint?: string | null;
  serialNumber?: string | null;
  active: boolean;
  lastSyncAt?: string | null;
  lastSyncSummary?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

// ---------- Cuti / Izin / Sakit ----------
export type LeaveType = 'SAKIT' | 'IZIN' | 'CUTI';
export type LeaveSubType =
  | 'SAKIT_SURAT_DOKTER'
  | 'SAKIT_TANPA_SURAT'
  | 'IZIN_PRIBADI'
  | 'IZIN_MENIKAH'
  | 'IZIN_ANAK_MENIKAH'
  | 'IZIN_KHITAN_BAPTIS_ANAK'
  | 'IZIN_ISTRI_MELAHIRKAN'
  | 'IZIN_KELUARGA_INTI_MENINGGAL'
  | 'IZIN_KELUARGA_SERUMAH_MENINGGAL'
  | 'IZIN_HAID'
  | 'CUTI_TAHUNAN'
  | 'CUTI_MELAHIRKAN'
  | 'CUTI_TIDAK_DIBAYAR';

export interface LeaveRequest {
  id: string;
  employeeId: string;
  employeeName: string;
  departmentId: string;
  type: LeaveType;
  subType: LeaveSubType;
  startDate: string;
  endDate: string;
  workingDays: number;
  reason: string;
  attachmentUrl?: string | null;
  attachmentName?: string | null;
  status: ApprovalStatus;
  requestedBy: string;
  requestedByName: string;
  decidedBy?: string | null;
  decidedByName?: string | null;
  decidedAt?: string | null;
  decisionNote?: string | null;
  /** Snapshot hak upah per tanggal (0..100) yang ditetapkan saat persetujuan */
  paidByDate?: Record<string, number>;
  paidDays?: number;
  payBasis?: string;
  payOverridePercent?: number | null;
  history: HistoryEntry[];
  createdAt?: string;
  updatedAt?: string;
}

// ---------- Lembur ----------
export type OvertimeVerification = 'NONE' | 'AWAITING' | 'VERIFIED' | 'REJECTED';

export type OvertimeAttendanceStatus =
  | 'MENUNGGU_ABSENSI'
  | 'HADIR_LEMBUR'
  | 'TIDAK_HADIR_LEMBUR'
  | 'TERLAMBAT_LEMBUR'
  | 'BELUM_TAP_PULANG'
  | 'LEMBUR_SELESAI'
  | 'PERLU_PEMERIKSAAN';

export interface OvertimeScheduleWindow {
  date: string;
  checkInStart: string; // ISO WIB
  checkInEnd: string; // ISO WIB
  checkOutStart: string; // ISO WIB
  checkOutEnd: string; // ISO WIB
}

export interface OvertimeManualOverride {
  actualStart?: string | null;
  actualEnd?: string | null;
  status?: OvertimeAttendanceStatus | null;
  reason: string;
  by: string;
  byName: string;
  at: string;
}

export interface OvertimeRequest {
  id: string;
  requestNo: string;
  employeeId: string;
  employeeName: string;
  departmentId: string;
  date: string;
  plannedStart: string; // HH:mm
  plannedEnd: string;
  plannedMinutes: number;
  reason: string;
  requestedBy: string;
  requestedByName: string;
  requestedByRole: Role;
  status: ApprovalStatus;
  decidedBy?: string | null;
  decidedByName?: string | null;
  decidedAt?: string | null;
  decisionNote?: string | null;
  verification: OvertimeVerification;
  overtimeSchedule?: OvertimeScheduleWindow | null;
  attendanceStatus?: OvertimeAttendanceStatus | null;
  attendanceNote?: string | null;
  outOfRangeTaps?: string[] | null;
  attendanceEvaluatedAt?: string | null;
  manualOverride?: OvertimeManualOverride | null;
  actualStart?: string | null;
  actualEnd?: string | null;
  actualMinutes?: number | null;
  verifiedMinutes?: number | null;
  verifiedBy?: string | null;
  verifiedByName?: string | null;
  verifiedAt?: string | null;
  verifyNote?: string | null;
  payrollRunId?: string | null;
  history: HistoryEntry[];
  createdAt?: string;
  updatedAt?: string;
}

// ---------- Payroll ----------
export type PayrollStatus = 'DRAFT' | 'REVIEW' | 'APPROVED' | 'PAID';

export interface PayrollDay {
  date: string;
  dayType: DayType;
  status: AttendanceStatus;
  label: string;
  paidFraction: number;
  rate: number;
  amount: number;
  note?: string;
}

export type PayrollLineKind = 'BASE' | 'OVERTIME' | 'ALLOWANCE' | 'BONUS' | 'INCENTIVE' | 'DEDUCTION';

export interface PayrollLine {
  kind: PayrollLineKind;
  label: string;
  basis: string;
  amount: number;
  refId?: string;
}

export interface PayrollRecord {
  id: string;
  runId: string;
  runStatus: PayrollStatus;
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  position: string;
  departmentId: string;
  departmentName: string;
  bank?: BankInfo | null;
  periodStart: string;
  periodEnd: string;
  dailyWageSnapshot: number;
  days: PayrollDay[];
  paidDays: number;
  presentDays: number;
  lateCount: number;
  lateMinutes: number;
  absentDays: number;
  sickDays: number;
  izinDays: number;
  cutiDays: number;
  basePay: number;
  overtimeMinutes: number;
  overtimePay: number;
  allowances: number;
  bonus: number;
  incentive: number;
  deductions: number;
  gross: number;
  net: number;
  lines: PayrollLine[];
  warnings: string[];
  overtimeIds: string[];
  adjustmentIds: string[];
  calculatedAt: string;
}

export interface PayrollRun {
  id: string; // PR-YYYY-MM-DD (Senin periode)
  periodStart: string;
  periodEnd: string;
  payDate: string;
  status: PayrollStatus;
  locked: boolean;
  version: number;
  employeeCount: number;
  totalBase: number;
  totalOvertime: number;
  totalAllowance: number;
  totalBonus: number;
  totalIncentive: number;
  totalGross: number;
  totalDeductions: number;
  totalNet: number;
  saturdayVerified: boolean;
  blockers: string[];
  warnings: string[];
  calculatedAt: string;
  calculatedBy: string;
  calculatedByName: string;
  submittedAt?: string | null;
  submittedByName?: string | null;
  approvedAt?: string | null;
  approvedBy?: string | null;
  approvedByName?: string | null;
  paidAt?: string | null;
  paidBy?: string | null;
  paidByName?: string | null;
  paymentMethod?: string | null;
  paymentRef?: string | null;
  history: HistoryEntry[];
  createdAt?: string;
  updatedAt?: string;
}

export type AdjustmentType = 'ALLOWANCE' | 'BONUS' | 'INCENTIVE' | 'DEDUCTION';

export interface PayrollAdjustment {
  id: string;
  employeeId: string;
  employeeName: string;
  targetPeriodStart: string;
  type: AdjustmentType;
  amount: number; // selalu positif; arah ditentukan type
  reason: string;
  basis: string; // dasar hukum / perjanjian (wajib untuk potongan)
  refRunId?: string | null; // run yang dikoreksi (bila koreksi)
  status: 'ACTIVE' | 'VOID';
  createdBy: string;
  createdByName: string;
  voidedByName?: string | null;
  voidReason?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface PayrollSlip {
  id: string; // `${runId}_${employeeId}`
  slipNo: string;
  runId: string;
  employeeId: string;
  periodStart: string;
  periodEnd: string;
  paymentDate: string;
  status: 'PAID';
  issuedAt: string;
  record: PayrollRecord;
}

// ---------- Audit ----------
export interface AuditLog {
  id: string;
  at: string;
  actorId: string;
  actorName: string;
  actorRole: Role | 'SYSTEM';
  action: string;
  entity: string;
  entityId: string;
  summary: string;
  meta?: Record<string, unknown> | null;
}
