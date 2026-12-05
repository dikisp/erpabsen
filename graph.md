# Dependency & Architecture Graph — HOMYPACK ERP (Modul HR & Payroll)

Dokumen ini disusun dari hasil ekstraksi Graphify terbaru di [`graphify-out/graph.json`](graphify-out/graph.json) dan [`graphify-out/GRAPH_REPORT.md`](graphify-out/GRAPH_REPORT.md) untuk memetakan struktur kode, titik pusat dependensi (*hub nodes*), dan batasan antar-layer selama pengerjaan.

---

## 1. Ringkasan Statistik Graph

| Metrik | Nilai | Sumber |
|---|---:|---|
| File kode diproses | **88** | `graphify update . --force` |
| Total Node | **894** | `graphify-out/graph.json` |
| Total Edge | **3.629** | `graphify-out/graph.json` |
| Komunitas modul | **36** | `graphify-out/GRAPH_REPORT.md` |
| Direct 2-file import cycles | **0** | Analisis edge `imports_from` |

### Distribusi Relasi AST (`3.365` edges)
| Relasi | Jumlah | Keterangan |
|---|---:|---|
| `calls` | 1.161 | Pemanggilan fungsi/komponen |
| `imports` | 990 | Simbol yang diimpor |
| `contains` | 594 | Struktur containment dalam file |
| `imports_from` | 440 | Ketergantungan antar-file/modul |
| `references` | 69 | Referensi tipe/konstanta |
| `method` | 58 | Pemanggilan method |
| `declares` | 22 | Deklarasi |
| `indirect_call` | 14 | Pemanggilan tidak langsung (callback/handler) |
| `re_exports` | 6 | Re-export modul |
| `implements` | 6 | Implementasi interface (mis. `FingerprintAdapter`, `HrDb`) |
| `dynamic_import` | 4 | Lazy import (seperti `jspdf` / halaman) |
| `inherits` | 1 | Pewarisan kelas |

---

## 2. Diagram Aliran Dependensi Antar-Layer

```mermaid
flowchart TD
  App["src/app/* (Shell Demo, Login, Router)"] --> HrModule["src/modules/hr/HrModule.tsx"]
  App --> HrHooks["hr/hooks (HrProvider)"]
  App --> UI["src/components/ui.tsx"]

  HrModule --> Pages["hr/pages/* (13 Halaman)"]
  Pages --> UI
  Pages --> HrHooks
  Pages --> HrComponents["hr/components/* (SlipView, shared)"]
  Pages --> Services["hr/services/*"]
  Pages --> Engine["hr/engine/*"]
  Pages --> Utils["hr/utils/*"]
  Pages --> Fingerprint["hr/fingerprint/*"]

  HrHooks --> Services
  HrHooks --> Db["hr/services/db/* (LocalDb, FirestoreDb)"]

  Services --> Engine
  Services --> Auth["hr/auth/permissions.ts"]
  Services --> Db
  Services --> Fingerprint
  Services --> FirebaseLib["src/lib/firebase.ts"]

  Fingerprint --> Engine
  Fingerprint --> Services
  Fingerprint --> Auth

  Engine --> Types["hr/types/index.ts"]
  Engine --> Constants["hr/constants.ts"]

  Functions["functions/src/index.ts"] -. "sync-engine.mjs" .-> Engine
  Bridge["bridge/x100c/server.mjs (VPS TCP 4370 + AutoSync Firestore)"] -. "HTTP/JSON" .-> Fingerprint
  Scripts["scripts/* (smoke, render)"] --> Engine
  Scripts --> Services
```

> **Catatan Arsitektur Penting:**
> - `hr/engine/*` adalah **logika bisnis murni** (tidak bergantung pada React UI maupun Firebase SDK) dan disinkronkan ke `functions/src/hr/` lewat `functions/scripts/sync-engine.mjs`.
> - `hr/pages/*` tetap memanggil helper murni dari `hr/engine/*` (82 edges, terutama `dateUtils.ts`), namun seluruh mutasi data dan validasi hak akses melewati `hr/services/*` (51 edges).
> - Tidak ditemukan *circular import* langsung antar-2 file (`Direct 2-file import cycles: 0`).

---

## 3. Matriks Dependensi Lintas Layer Teratas

Berdasarkan edge lintas layer (`imports_from`, `calls`, `dynamic_import`, `re_exports`):

| Layer Sumber | Layer Target | Jumlah Edge |
|---|---|---:|
| `hr/pages` | `components` (`ui.tsx`, `charts.tsx`) | 334 |
| `hr/services` | `hr/engine` | 85 |
| `hr/pages` | `hr/engine` (`dateUtils`, dll.) | 82 |
| `hr/pages` | `hr/hooks` (`useHr`) | 72 |
| `hr/pages` | `hr/utils` (`format.ts`, `csv.ts`) | 64 |
| `hr/pages` | `hr/components` (`SlipView`, `shared`) | 52 |
| `hr/pages` | `hr/services` | 51 |
| `hr/services` | `hr/auth` (`assertCan`) | 36 |
| `hr/pages` | `hr/fingerprint` | 17 |
| `hr/fingerprint` | `hr/engine` | 14 |
| `hr/root` (`HrModule`) | `hr/pages` | 13 |
| `hr/services` | `hr/services/db` (`HrDb`) | 8 |

---

## 4. Hub Nodes (Titik Pusat Kode)

### A. Simbol Paling Banyak Dipanggil (*Incoming Degree* Tertinggi)
Perubahan signature pada simbol-simbol ini berdampak luas ke banyak file:

| Incoming | Simbol | Lokasi |
|---:|---|---|
| 57 | `useHr()` | [`src/modules/hr/hooks/HrProvider.tsx`](src/modules/hr/hooks/HrProvider.tsx) |
| 56 | `Button()` | [`src/components/ui.tsx`](src/components/ui.tsx) |
| 44 | `Alert()` | [`src/components/ui.tsx`](src/components/ui.tsx) |
| 40 | `types/index.ts` | [`src/modules/hr/types/index.ts`](src/modules/hr/types/index.ts) |
| 39 | `fmtDateId()` | [`src/modules/hr/utils/format.ts`](src/modules/hr/utils/format.ts) |
| 39 | `Card()` | [`src/components/ui.tsx`](src/components/ui.tsx) |
| 39 | `useAction()` | [`src/components/ui.tsx`](src/components/ui.tsx) |
| 38 | `assertCan()` | [`src/modules/hr/auth/permissions.ts`](src/modules/hr/auth/permissions.ts) |
| 35 | `cn()` | [`src/utils/cn.ts`](src/utils/cn.ts) |
| 34 | `audit()` | [`src/modules/hr/services/common.ts`](src/modules/hr/services/common.ts) |
| 34 | `fail()` | [`src/modules/hr/services/common.ts`](src/modules/hr/services/common.ts) |
| 32 | `addDays()` | [`src/modules/hr/engine/dateUtils.ts`](src/modules/hr/engine/dateUtils.ts) |
| 29 | `todayWib()` | [`src/modules/hr/engine/dateUtils.ts`](src/modules/hr/engine/dateUtils.ts) |

### B. File dengan Ketergantungan Keluar Tertinggi (*Outgoing Degree*)
File-file ini mengoordinasikan banyak komponen, service, dan engine sekaligus:

| Outgoing | File | Peran |
|---:|---|---|
| 64 | [`PayrollPage.tsx`](src/modules/hr/pages/PayrollPage.tsx) | Alur hitung, review, approve, paid payroll |
| 63 | [`AttendancePage.tsx`](src/modules/hr/pages/AttendancePage.tsx) | Rekap & verifikasi absensi harian |
| 62 | [`DashboardPage.tsx`](src/modules/hr/pages/DashboardPage.tsx) | Ringkasan KPI, kepatuhan jadwal, aksi cepat |
| 62 | [`DevicesPage.tsx`](src/modules/hr/pages/DevicesPage.tsx) | Sinkronisasi & import fingerprint |
| 57 | [`LeavePage.tsx`](src/modules/hr/pages/LeavePage.tsx) | Pengajuan & persetujuan sakit/izin/cuti |
| 52 | [`OvertimePage.tsx`](src/modules/hr/pages/OvertimePage.tsx) | Pengajuan, persetujuan Owner, verifikasi OT |
| 51 | [`seed.ts`](src/modules/hr/services/seed.ts) | Seeding data demo end-to-end |
| 49 | [`HrModule.tsx`](src/modules/hr/HrModule.tsx) | Router & registrasi 13 halaman HR |
| 48 | [`attendanceService.ts`](src/modules/hr/services/attendanceService.ts) | Proses absensi, koreksi, verifikasi |
| 45 | [`payrollService.ts`](src/modules/hr/services/payrollService.ts) | Orkestrasi kalkulasi & state machine payroll |

---

## 5. Panduan Pengerjaan Berdasarkan Graph

1. **Edit Logika Bisnis / Rumus**:
   - Lakukan di `src/modules/hr/engine/*` terlebih dahulu.
   - Jalankan `node scripts/smoke.mjs` untuk memverifikasi 53 unit test engine + 53 integration test service.
   - Jika memakai Firebase Cloud Functions, jalankan `npm run sync-engine` di folder `functions/` agar `functions/src/hr/` ikut terbarui.
2. **Edit Hak Akses (RBAC)**:
   - Pastikan sinkron di 3 titik: [`src/modules/hr/auth/permissions.ts`](src/modules/hr/auth/permissions.ts) (`assertCan`), [`firestore.rules`](firestore.rules), dan menu/tab di [`HrModule.tsx`](src/modules/hr/HrModule.tsx).
3. **Edit Skema Data / Tipe**:
   - Pusat tipe ada di [`src/modules/hr/types/index.ts`](src/modules/hr/types/index.ts) (40+ referensi langsung). Cek dampak ke `LocalDb`, `FirestoreDb`, `seed.ts`, dan `PayrollEngine.ts`.
4. **Integrasi ke ERP Utama & Bridge X100-C**:
   - Batas isolasi bersih: cukup render `<HrProvider user={...}><HrModule /></HrProvider>` dan ganti/buang layer `src/app/*`.
   - Integrasi mesin fingerprint Solution X100-C terisolasi di [`X100CAdapter.ts`](src/modules/hr/fingerprint/X100CAdapter.ts), [`DeviceConnectionService.ts`](src/modules/hr/fingerprint/DeviceConnectionService.ts), dan [`bridge/x100c/server.mjs`](bridge/x100c/server.mjs) (tidak menyentuh `PayrollEngine.ts`).
