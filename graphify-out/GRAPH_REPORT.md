# Graph Report - homypack-hr-payroll-module  (2026-12-05)

## Corpus Check
- 88 files · ~59,998 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 7 file(s) not represented in the graph (top: (none) 2, .rules 2, .cache 1)

## Summary
- 894 nodes · 3629 edges · 36 communities (30 shown, 6 thin omitted)
- Extraction: 99% EXTRACTED · 1% INFERRED · 0% AMBIGUOUS · INFERRED: 44 edges (avg confidence: 0.91)
- Token cost: 0 input · 0 output

## Community Hubs (Navigation)
- AttendancePage.tsx
- DevicesPage.tsx
- HrProvider.tsx
- server.mjs
- package.json
- engine-entry.ts
- PayrollPage.tsx
- types/index.ts
- src/index.ts
- LeavePage.tsx
- smoke-entry.ts
- attendanceService.ts
- compilerOptions
- HrDb
- functions/package.json
- overtimeService.ts
- HOMYPACK ERP — Modul HR & Payroll
- uploadService.ts
- firestoreDb.ts
- LocalDb
- compilerOptions
- CsvImportAdapter.ts
- calculateRun
- HrTx
- constants.ts
- validators.ts
- ReportsPage.tsx
- Catatan serah terima antar AI
- Integrasi Solution X100C (Middleware Lokal)
- scripts
- Aturan untuk semua AI (Claude Code, Antigravity, Cursor)
- ingest
- polyfill.js
- localDb.ts

## God Nodes (most connected - your core abstractions)
1. `Button()` - 62 edges
2. `useHr()` - 61 edges
3. `assertCan()` - 52 edges
4. `Alert()` - 50 edges
5. `Card()` - 44 edges
6. `useAction()` - 43 edges
7. `audit()` - 42 edges
8. `fmtDateId()` - 42 edges
9. `PayrollPage()` - 41 edges
10. `cn()` - 37 edges

## Surprising Connections (you probably didn't know these)
- `6. Peran & hak akses` --references--> `assertCan()`  [INFERRED]
  docs/HR_MODULE.md → src/modules/hr/auth/permissions.ts
- `2026-12-05 04:03 (UTC+7), Claude` --references--> `processRange()`  [INFERRED]
  CATATAN_AI.md → src/modules/hr/services/attendanceService.ts
- `3. Matriks Dependensi Lintas Layer Teratas` --references--> `assertCan()`  [INFERRED]
  graph.md → src/modules/hr/auth/permissions.ts
- `5. Panduan Pengerjaan Berdasarkan Graph` --references--> `assertCan()`  [INFERRED]
  graph.md → src/modules/hr/auth/permissions.ts
- `A. Simbol Paling Banyak Dipanggil (*Incoming Degree* Tertinggi)` --references--> `assertCan()`  [INFERRED]
  graph.md → src/modules/hr/auth/permissions.ts

## Import Cycles
- None detected.

## Communities (36 total, 6 thin omitted)

### Community 0 - "AttendancePage.tsx"
Cohesion: 0.08
Nodes (143): A. Simbol Paling Banyak Dipanggil (*Incoming Degree* Tertinggi), lucide-react, navigate(), Donut(), Legend(), Segment, StackedBars(), ValueBars() (+135 more)

### Community 1 - "DevicesPage.tsx"
Cohesion: 0.06
Nodes (45): assertCan(), buildEventId(), CsvImportAdapter, createX100CAdapter(), fetchDeviceInfo(), fetchDeviceUsers(), linkDevicePinToEmployee(), normPin() (+37 more)

### Community 2 - "HrProvider.tsx"
Cohesion: 0.07
Nodes (45): react, react-dom, errors, roles, routes, settle(), sleep(), errors (+37 more)

### Community 3 - "server.mjs"
Cohesion: 0.05
Nodes (46): dependencies, firebase-admin@^12.7.0, zklib-js@*, description, firebase-admin, name, private, scripts (+38 more)

### Community 4 - "package.json"
Cohesion: 0.06
Nodes (42): dependencies, clsx@2.1.1, jspdf@^4.2.1, lucide-react@^1.80.0, react@19.2.6, react-dom@19.2.6, read-excel-file@^9.3.20, tailwind-merge@3.4.0 (+34 more)

### Community 5 - "engine-entry.ts"
Cohesion: 0.06
Nodes (39): absent, absentWeek, annual, annual2, base(), chain, comp, E() (+31 more)

### Community 6 - "PayrollPage.tsx"
Cohesion: 0.14
Nodes (39): ForbiddenError, defaultHolidays(), todayWib(), ADJ_LABEL, canTransition(), payrollRunId(), generateMockDay(), makeRng() (+31 more)

### Community 7 - "types/index.ts"
Cohesion: 0.13
Nodes (29): PAYROLL_TRANSITIONS, PayrollCalculation, PayrollInput, MockDayOptions, HrCtx, EmployeeInput, HrConfig, ApprovalStatus (+21 more)

### Community 8 - "src/index.ts"
Cohesion: 0.06
Nodes (6): Actor, db, PunchIn, Role, SYSTEM, TYPES

### Community 9 - "LeavePage.tsx"
Cohesion: 0.15
Nodes (27): leaveDef(), getDayType(), addDays(), addMonthsStr(), daysBetween(), diffDays(), dowOf(), fmtDate() (+19 more)

### Community 10 - "smoke-entry.ts"
Cohesion: 0.06
Nodes (32): after, agus, approved, audits, bonusRec, eko, expectOt, head4 (+24 more)

### Community 11 - "attendanceService.ts"
Cohesion: 0.18
Nodes (27): AttendanceSummary, breakMinutes(), businessDate(), checkScheduleCompliance(), classifyPunches(), ConcreteType, deriveDay(), DeriveInput (+19 more)

### Community 12 - "compilerOptions"
Cohesion: 0.10
Nodes (20): compilerOptions, allowImportingTsExtensions, baseUrl, isolatedModules, jsx, lib, module, moduleResolution (+12 more)

### Community 13 - "HrDb"
Cohesion: 0.12
Nodes (9): 1. Ringkasan Statistik Graph, 2. Diagram Aliran Dependensi Antar-Layer, 3. Matriks Dependensi Lintas Layer Teratas, 4. Hub Nodes (Titik Pusat Kode), 5. Panduan Pengerjaan Berdasarkan Graph, B. File dengan Ketergantungan Keluar Tertinggi (*Outgoing Degree*), Dependency & Architecture Graph — HOMYPACK ERP (Modul HR & Payroll), Distribusi Relasi AST (`3.365` edges) (+1 more)

### Community 14 - "functions/package.json"
Cohesion: 0.15
Nodes (16): dependencies, firebase-admin@^12.7.0, firebase-functions@^6.1.0, description, devDependencies, @types/node@^20.0.0, typescript@^5.6.0, engines (+8 more)

### Community 15 - "overtimeService.ts"
Cohesion: 0.29
Nodes (11): minToHhmm(), SYSTEM_USER, db, BatchOp, COL, SERVER_TS, isValidOvertimeDate, loadActualOvertime() (+3 more)

### Community 16 - "HOMYPACK ERP — Modul HR & Payroll"
Cohesion: 0.13
Nodes (13): 10. Pengujian, 11. Status fase & keterbatasan yang diketahui, 1. Hasil audit repositori & rencana integrasi, 2. Struktur kode, 3. Aturan kerja HOMYPACK (default, bisa diubah Owner), 4. Dasar hukum yang dipakai & asumsi (WAJIB ditinjau), 5. Model data Firestore, 6. Peran & hak akses (+5 more)

### Community 17 - "uploadService.ts"
Cohesion: 0.20
Nodes (11): firebase@^13.4.0, firebase, cfg, getFirebaseApp(), isFirebaseConfigured, useCloudFunctions, ALLOWED, downscale() (+3 more)

### Community 18 - "firestoreDb.ts"
Cohesion: 0.27
Nodes (6): FirestoreDb, fromFs(), withId(), matches(), QueryOpts, Where

### Community 20 - "compilerOptions"
Cohesion: 0.15
Nodes (12): compilerOptions, esModuleInterop, lib, module, moduleResolution, noUnusedLocals, outDir, skipLibCheck (+4 more)

### Community 21 - "CsvImportAdapter.ts"
Cohesion: 0.21
Nodes (11): autoMap(), Cell, ColumnMapping, HEAD, mapPunchType(), ParsedImport, pickDate(), pickTime() (+3 more)

### Community 22 - "calculateRun"
Cohesion: 0.24
Nodes (12): audit(), calculateRun(), clean(), compute(), hist(), hrPayrollAction, hrSetUserRole, hrWeeklyPayrollDraft (+4 more)

### Community 24 - "constants.ts"
Cohesion: 0.22
Nodes (10): BANKS, DAY_SHORT, DEFAULT_SCHEDULE, DEFAULT_SETTINGS, LEAVE_SUBTYPES, LeavePayMode, LeaveSubTypeDef, LeaveInput (+2 more)

### Community 25 - "validators.ts"
Cohesion: 0.35
Nodes (9): isDateStr(), isTimeStr(), validateAdjustment(), validateCorrection(), validateLeave(), validateManualPunch(), validateOvertimeRequest(), validateSchedule() (+1 more)

### Community 26 - "ReportsPage.tsx"
Cohesion: 0.50
Nodes (6): summarizeRecords(), ReportCard(), ReportsPage(), downloadText(), toCsv(), monthLabel()

### Community 27 - "Catatan serah terima antar AI"
Cohesion: 0.29
Nodes (6): 2026-12-05 04:02 (UTC+7), Claude, 2026-12-05 04:03 (UTC+7), Claude, Catatan serah terima antar AI, Langkah berikutnya, Log (terbaru di atas), Status sekarang

### Community 28 - "Integrasi Solution X100C (Middleware Lokal)"
Cohesion: 0.40
Nodes (4): 1. Pengaturan di Mesin Solution X100C, 2. Jalankan Bridge di PC Kantor, 3. Daftarkan Perangkat di Aplikasi Web HR, Integrasi Solution X100C (Middleware Lokal)

### Community 29 - "scripts"
Cohesion: 0.40
Nodes (5): scripts, build, deploy, serve, sync-engine

### Community 30 - "Aturan untuk semua AI (Claude Code, Antigravity, Cursor)"
Cohesion: 0.50
Nodes (3): Aturan untuk semua AI (Claude Code, Antigravity, Cursor), Saat mulai sesi, Setelah SETIAP balasan yang berisi permintaan, keputusan, atau perubahan

### Community 31 - "ingest"
Cohesion: 0.50
Nodes (4): hrAdmsPush, hrIngestPunches, ingest(), norm()

## Knowledge Gaps
- **6 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `react` connect `HrProvider.tsx` to `AttendancePage.tsx`, `DevicesPage.tsx`, `package.json`, `PayrollPage.tsx`, `LeavePage.tsx`, `ReportsPage.tsx`?**
  _High betweenness centrality (0.183) - this node is a cross-community bridge._
- **Are the 2 inferred relationships involving `useHr()` (e.g. with `3. Matriks Dependensi Lintas Layer Teratas` and `A. Simbol Paling Banyak Dipanggil (*Incoming Degree* Tertinggi)`) actually correct?**
  _`useHr()` has 2 INFERRED edges - model-reasoned connections that need verification._
- **Should `AttendancePage.tsx` be split into smaller, more focused modules?**
  _Cohesion score 0.07668711656441718 - nodes in this community are weakly interconnected._
- **Why does `firebase-functions` connect `functions/package.json` to `src/index.ts`?**
  _High betweenness centrality (0.043) - this node is a cross-community bridge._
- **Are the 4 inferred relationships involving `assertCan()` (e.g. with `6. Peran & hak akses` and `3. Matriks Dependensi Lintas Layer Teratas`) actually correct?**
  _`assertCan()` has 4 INFERRED edges - model-reasoned connections that need verification._
- **Should `DevicesPage.tsx` be split into smaller, more focused modules?**
  _Cohesion score 0.06385964912280702 - nodes in this community are weakly interconnected._
- **Why does `lucide-react` connect `AttendancePage.tsx` to `DevicesPage.tsx`, `HrProvider.tsx`, `package.json`, `PayrollPage.tsx`, `LeavePage.tsx`, `ReportsPage.tsx`?**
  _High betweenness centrality (0.038) - this node is a cross-community bridge._