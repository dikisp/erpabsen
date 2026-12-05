/** Sentinel — diganti dengan serverTimestamp() (Firestore) atau waktu sekarang (mode lokal). */
export const SERVER_TS = '__SERVER_TS__';

export interface Where {
  field: string;
  op: '==' | '>=' | '<=' | 'in';
  value: unknown;
}

export type Doc = Record<string, unknown>;

export interface QueryOpts {
  orderBy?: { field: string; dir: 'asc' | 'desc' };
  limit?: number;
}

export interface HrTx {
  get<T>(col: string, id: string): Promise<T | null>;
  set(col: string, id: string, data: Doc, merge?: boolean): void;
  update(col: string, id: string, patch: Doc): void;
  delete(col: string, id: string): void;
}

export type BatchOp = { op: 'set'; col: string; id: string; data: Doc; merge?: boolean } | { op: 'delete'; col: string; id: string };

/** Antarmuka akses data. Implementasi: FirestoreDb (produksi) & LocalDb (demo). */
export interface HrDb {
  readonly mode: 'firestore' | 'local';
  get<T>(col: string, id: string): Promise<T | null>;
  list<T>(col: string, where?: Where[]): Promise<T[]>;
  subscribe<T>(col: string, where: Where[] | undefined, cb: (rows: T[]) => void, onError?: (e: Error) => void, opts?: QueryOpts): () => void;
  set(col: string, id: string, data: Doc, merge?: boolean): Promise<void>;
  update(col: string, id: string, patch: Doc): Promise<void>;
  remove(col: string, id: string): Promise<void>;
  /** Membuat dokumen hanya bila belum ada (dedup). true = dibuat, false = sudah ada. */
  createIfAbsent(col: string, id: string, data: Doc): Promise<boolean>;
  transaction<R>(fn: (tx: HrTx) => Promise<R>): Promise<R>;
  batch(ops: BatchOp[]): Promise<void>;
}

export const COL = {
  employees: 'employees',
  compensation: 'employee_compensation',
  departments: 'departments',
  schedules: 'work_schedules',
  logs: 'attendance_logs',
  logDeletions: 'attendance_log_deletions',
  records: 'attendance_records',
  corrections: 'attendance_corrections',
  leaves: 'leave_requests',
  overtime: 'overtime_requests',
  runs: 'payroll_runs',
  payrollRecords: 'payroll_records',
  adjustments: 'payroll_adjustments',
  slips: 'payroll_slips',
  devices: 'fingerprint_devices',
  settings: 'hr_settings',
  audit: 'hr_audit_logs',
  users: 'users',
  portals: 'employee_portals',
} as const;
