# HOMYPACK ERP — Modul HR & Payroll

React + TypeScript + Vite + Tailwind · Firebase Authentication · Cloud Firestore · Cloud Functions

## 1. Hasil audit repositori & rencana integrasi

**Temuan audit:** repositori awal adalah *template kosong* (React 19 + Vite 7 + Tailwind 4; hanya `App.tsx`, `utils/cn.ts`, `index.css`). Tidak ada ERP, autentikasi, routing, desain, maupun modul lama — sehingga tidak ada fitur ERP yang dapat rusak.

**Keputusan integrasi:**

| Hal | Keputusan |
|---|---|
| Isolasi | Seluruh modul ada di `src/modules/hr` dan hanya bergantung pada `@/components/ui`, `@/lib/firebase`, `@/utils/cn`. |
| Shell ERP | Shell minimal (sidebar responsif, login, hash-router) di `src/app` hanya agar modul bisa dijalankan. **Saat digabung ke ERP HOMYPACK yang asli**, buang `src/app` dan cukup render `<HrProvider user={...}><HrModule/></HrProvider>` di bawah rute ERP (mis. `/hr/*`). |
| Autentikasi | Firebase Auth (email/kata sandi). Peran dari `users/{uid}`. Tanpa konfigurasi Firebase → **mode demo** dengan 5 peran. |
| Data | Antarmuka `HrDb` dengan dua implementasi: `FirestoreDb` (produksi) dan `LocalDb` (demo/pengujian). Semua service memakai antarmuka yang sama. |
| Dependensi baru | `firebase`, `jspdf` (PDF slip, dimuat dinamis), `read-excel-file` (import .xlsx), `lucide-react` (ikon), `jsdom` (dev, uji render). |

## 2. Struktur kode

```
src/
  app/                    shell ERP minimal: AuthProvider, LoginPage, Shell (sidebar), router
  components/             UI kit (Button, Modal, Table, Toast, …) + charts
  lib/firebase.ts         inisialisasi Firebase dari VITE_FIREBASE_*
  modules/hr/
    engine/               ★ LOGIKA BISNIS MURNI (tanpa UI/Firebase)
      AttendanceEngine.ts   raw log → rekap harian, keterlambatan, status, kepatuhan jadwal
      OvertimeEngine.ts     upah lembur (PP 35/2021, Kepmenakertrans 102/2004)
      LeaveEngine.ts        hak upah sakit/izin/cuti (UU 13/2003)
      PayrollEngine.ts      ★ pusat perhitungan gaji mingguan + state machine status
      validators.ts, eventId.ts, dateUtils.ts (WIB)
    services/             orkestrasi + hak akses + validasi + audit (employee, attendance, leave, overtime, payroll, settings, upload, seed, slipPdf)
      db/                   HrDb (Firestore & Local)
    fingerprint/          FingerprintAdapter, Mock, CsvImport, HttpApi, ADMS/LAN, FingerprintSyncService
    auth/permissions.ts   matriks hak akses (selaras dengan Rules)
    hooks/                useCollection (realtime), HrProvider (konteks & cakupan data per peran)
    pages/                Dashboard, Karyawan, Absensi, Koreksi, Izin/Cuti, Lembur, Payroll, Slip, Laporan, Mesin Fingerprint, Jadwal, Pengaturan, Audit
functions/                Cloud Functions (payroll otoritatif, ingest fingerprint, ADMS, scheduler, set peran)
firestore.rules · storage.rules · firestore.indexes.json · firebase.json · .env.example
scripts/                  smoke.mjs (uji service/engine) · render.mjs (uji render semua halaman × peran)
```

Prinsip: UI hanya menampilkan & menangani interaksi; semua keputusan bisnis ada di `engine/` dan dipanggil lewat `services/`.

## 3. Aturan kerja HOMYPACK (default, bisa diubah Owner)

Senin–Sabtu · Minggu libur · 09.00–21.00 WIB · toleransi telat 10 menit · upah harian · gaji dibayar tiap Sabtu setelah jam kerja · periode Senin–Sabtu · lembur wajib disetujui Owner · **istirahat tidak diasumsikan** (diatur di Master Jadwal Kerja; sebelum dikonfirmasi tampil peringatan).

Keterlambatan: masuk > jam masuk + toleransi → terlambat; menit dihitung dari jam masuk. Hari bisnis memakai cut-off 05.00 WIB (OT lewat tengah malam tetap masuk hari kerjanya).

## 4. Dasar hukum yang dipakai & asumsi (WAJIB ditinjau)

Semua angka ada di **Pengaturan HR** dan tersimpan di `hr_settings/main`. Ini bukan nasihat hukum — mohon ditinjau penasihat hukum/Disnaker.

| Topik | Implementasi bawaan |
|---|---|
| Upah sejam (harian) | `upah harian × 25 ÷ 173` (Kepmenakertrans 102/2004 Ps.8; 6 hari kerja/minggu) |
| Lembur hari kerja | jam ke-1 = **1,5×**, jam berikutnya **2×** (PP 35/2021) |
| Lembur hari istirahat/libur resmi (6 hari kerja) | 7 jam pertama **2×**, jam ke-8 **3×**, jam ke-9+ **4×** |
| Batas lembur | 4 jam/hari & 18 jam/minggu → *peringatan* saat pengajuan; minimum bayar 30 menit (dapat diubah) |
| Lembur dibayar bila | disetujui Owner **dan** ada fingerprint OT Start/End **dan** diverifikasi Admin; dibayar maks. sebesar durasi disetujui |
| Sakit | dengan surat dokter: 100% (4 bln), 75%, 50%, 25% (UU 13/2003 Ps.93(3)); tanpa surat: persentase di Pengaturan (default 0) |
| Izin berbayar | menikah 3 hr, menikahkan anak 2, khitan/baptis anak 2, istri melahirkan 2, keluarga inti meninggal 2, serumah 1, nyeri haid 2 (Ps.93(4), Ps.81) |
| Izin pribadi / cuti di luar tanggungan | tidak dibayar (approver bisa menetapkan persentase manual + catatan) |
| Cuti tahunan | 12 hari setelah 12 bulan kerja, dibayar penuh; kelebihan kuota tidak dibayar |
| Hari libur resmi | tidak bekerja = tidak dibayar (opsi `paidPublicHoliday`); libur bergerak diinput Admin/Owner |
| Denda telat | **nonaktif** secara default; bila aktif wajib punya dasar tertulis |
| Potongan lain/tunjangan/bonus | lewat *adjustment* dengan keterangan; potongan wajib punya dasar |

> ⚠ **Peringatan kepatuhan jadwal:** jadwal 09.00–21.00 = 12 jam/hari, jauh di atas batas waktu kerja normal 7 jam/hari (6 hari kerja) atau 40 jam/minggu. Sistem **tidak mengubah** aturan bisnis HOMYPACK, tetapi menampilkan peringatan di Jadwal Kerja & Dashboard. Mohon konsultasikan bagaimana kelebihan jam dihitung (lembur) dan pastikan perjanjian kerja sesuai.
>
> **Belum dihitung otomatis:** PPh 21, BPJS Kesehatan/Ketenagakerjaan, THR/pesangon. Gunakan *adjustment* (potongan dengan dasar) bila diperlukan.

## 5. Model data Firestore

Koleksi sesuai spesifikasi: `employees`, `departments`, `work_schedules`, `attendance_logs`, `attendance_records`, `attendance_corrections`, `leave_requests`, `overtime_requests`, `payroll_runs`, `payroll_records`, `payroll_adjustments`, `payroll_slips`, `fingerprint_devices`, `hr_settings`, `hr_audit_logs`.

Tambahan (alasan keamanan/operasional):
- `employee_compensation/{employeeId}` — upah, riwayat upah, rekening. Dipisah agar **Kepala Bagian tidak bisa membaca upah** (Firestore tidak mendukung rules per-field).
- `users/{uid}` — peran, `employeeId`, `departmentId` (dibaca Rules).
- `hr_settings/{main|holidays|counters}` — pengaturan, hari libur, counter ID karyawan (transaksi).

Catatan penting:
- **Raw log immutable**: doc ID = event ID `deviceId_fingerprintId_epochDetik_jenis` → `create-only` (Rules: tanpa update/delete). Kiriman ulang = duplikat yang ditolak/diabaikan. Hanya field whitelist; **tidak ada biometrik**.
- `attendance_records` dapat dihitung ulang dari raw log + koreksi + izin; hari pada payroll terkunci tidak pernah dihitung ulang.
- Payroll menyimpan **snapshot** (upah per hari, rincian hari, komponen, rekening) → perubahan upah/data tidak mengubah periode lalu. ID run `PR-YYYY-MM-DD(Senin)`.
- Timestamp transaksi penting memakai `serverTimestamp()`.

## 6. Peran & hak akses

Ditegakkan di tiga lapis: **Firestore/Storage Rules** (utama) → **guard `assertCan` di service** → menu/rute UI.

| Kemampuan | Owner | Admin HR | Finance | Kepala Bagian | Karyawan |
|---|:-:|:-:|:-:|:-:|:-:|
| Data karyawan | semua (CRUD) | semua (CRUD) | baca | baca dept | diri sendiri |
| Upah (lihat) / ubah | ✔ / ✔ | ✔ / ✖ | ✔ / ✖ | ✖ | diri sendiri (lihat) |
| Jadwal & pengaturan | ✔ | lihat (+hari libur) | ✖ | ✖ | ✖ |
| Absensi (input manual, proses, verifikasi) | ✔ | ✔ | ✖ | lihat tim | lihat diri |
| Koreksi absensi | ajukan+putuskan | ajukan+putuskan | ✖ | ajukan | ajukan |
| Izin/sakit/cuti | putuskan | putuskan | ✖ | ajukan | ajukan |
| Lembur | **setujui** | ajukan+**verifikasi** | ✖ | ajukan+pantau | ajukan diri |
| Payroll hitung/ajukan/adjust | ✔ | ✔ | ✖ | ✖ | ✖ |
| Payroll **setujui & kunci** | ✔ | ✖ | ✖ | ✖ | ✖ |
| Catat pembayaran (hanya setelah disetujui) | ✔ | ✔ | ✔ | ✖ | ✖ |
| Slip gaji | semua | semua | semua | milik sendiri | milik sendiri |
| Audit log | ✔ | ✔ | ✖ | ✖ | ✖ |

Pemohon tidak dapat menyetujui pengajuannya sendiri (kecuali Owner).

## 7. Alur payroll mingguan

1. Senin–Sabtu: log fingerprint masuk → rekap harian (`attendance_records`).
2. Setelah jam kerja Sabtu: Admin **Verifikasi Absensi Sabtu** → sistem otomatis membuat **DRAFT** payroll (di produksi juga ada scheduler Sabtu 21.30 WIB).
3. PayrollEngine menghitung; peringatan (absensi tidak lengkap, lembur belum diverifikasi, dll.) tampil **tanpa mengunci** payroll. **Blocker**: absensi Sabtu belum diverifikasi / jam Sabtu belum selesai → tidak bisa diajukan.
4. Admin **Ajukan** → `REVIEW`. Owner **Setujui & Kunci** → `APPROVED` (backend menghitung ulang & membandingkan neto; berbeda → ditolak). Owner juga bisa mengembalikan ke Draft.
5. Finance/Admin **Catat Pembayaran** (hanya dari `APPROVED`) → `PAID`, slip diterbitkan, data terkunci.
6. Koreksi setelah terkunci → **adjustment** pada periode berikutnya dengan referensi ke payroll asal.

Rumus: `Gaji Pokok = Σ(upah harian pada tanggal itu × hak bayar hari itu)` · `Total Pendapatan = Pokok + Lembur + Tunjangan + Bonus + Insentif` · `Gaji Bersih = Pendapatan − Potongan sah`.

## 8. Integrasi fingerprint (bertahap, tidak terkunci merek)

| Fase | Metode | Status |
|---|---|---|
| 3 | Input manual (log sumber `MANUAL` + alasan + audit) | ✔ berfungsi |
| 3 | **Mock adapter** (simulasi punch tunggal & seluruh karyawan) | ✔ berfungsi |
| 3 | **Import CSV / XLSX** dengan pemetaan kolom otomatis (kode status 0/1/4/5, IN/OUT/OT-IN/OT-OUT, atau tanpa status → jenis diinferensi) | ✔ berfungsi |
| 4 | `HttpApiFingerprintAdapter` (tarik JSON dari API/middleware vendor) | ✔ kode siap — **belum diuji dengan perangkat nyata** |
| 4 | `hrIngestPunches` (agent LAN/SDK/middleware → POST dengan `x-device-key`) | ✔ terkompilasi — belum di-deploy/diuji |
| 4 | `hrAdmsPush` (referensi protokol push ADMS) | ✔ terkompilasi — **butuh pengujian dengan perangkat Anda** |

Semua jalur melewati `FingerprintSyncService.ingestPunches`: validasi → event ID → `createIfAbsent` (dedup) → rekap harian. Untuk ADMS pada path tetap `/iclock/cdata`, tambahkan Hosting rewrite `/iclock/** → function hrAdmsPush`. Simpan kunci perangkat HANYA sebagai `keyHash = sha256(key)` pada `fingerprint_devices/{id}`.

## 9. Setup Firebase & deploy

```bash
# 1. Frontend
cp .env.example .env.local        # isi VITE_FIREBASE_*
npm install && npm run build

# 2. Firebase
firebase deploy --only firestore:rules,firestore:indexes,storage
cd functions && npm install && npm run build && cd ..
firebase deploy --only functions

# 3. Bootstrap Owner pertama (sekali): Console → Authentication buat user, lalu Firestore:
#    users/{uid} = { uid, email, displayName, role: "OWNER", active: true }
#    Login sebagai Owner → klik "Buat konfigurasi awal HOMYPACK".
#    Pengguna lain: panggil callable hrSetUserRole (Owner) atau isi users/{uid} manual.
```

Region functions default `asia-southeast2` (samakan dengan `VITE_FIREBASE_FUNCTIONS_REGION`). Di mode Firebase, aksi payroll **wajib** lewat Cloud Functions (Rules menolak tulis klien) — deploy functions sebelum memakai menu Payroll.

## 10. Pengujian

```bash
npx tsc --noEmit -p .                      # typecheck (0 error)
node scripts/smoke.mjs                     # 106 uji: 53 unit engine + 53 end-to-end service (seed, payroll, RBAC, dedup, CSV, PDF)
node scripts/render.mjs                    # render 13 halaman × 5 peran (jsdom) + penjaga rute
node scripts/render.mjs click-entry.tsx    # klik semua tombol/modal tiap halaman × peran (±290 klik) — 0 error runtime
npm run build                              # build produksi (dist/index.html)
```

Cakupan utama:
- **Absensi:** toleransi 10 menit (09:10 tidak telat, 09:11 telat 11 mnt); pulang lewat 21.00 bukan lembur; OT lewat tengah malam; punch generik diinferensi; istirahat tidak diasumsikan; peringatan kepatuhan 12 jam > 7 jam.
- **Lembur:** upah sejam ×25÷173; 1,5×/2× hari kerja; 2×/3×/4× hari istirahat; libur resmi; minimum 30 menit; dibatasi durasi disetujui; belum disetujui / belum diverifikasi / ditolak / sudah masuk payroll lain → tidak dibayar.
- **Izin/sakit/cuti:** tingkat sakit 100→75%; izin berbayar per ketentuan; cuti tahunan (12 bulan & kuota); izin pribadi 0%; override approver; rantai sakit.
- **Payroll:** gerbang verifikasi Sabtu; upah berubah di tengah pekan; libur resmi; no-work-no-pay; sakit 75% = 5,75 hari; denda telat berbasis aturan; adjustment (VOID diabaikan); karyawan masuk/berhenti di tengah periode; snapshot upah tak berubah.
- **Alur & hak akses:** DRAFT→REVIEW→APPROVED→PAID; Admin tidak bisa approve; bayar sebelum approve ditolak; hitung ulang saat REVIEW/PAID ditolak; ubah upah hanya Owner & tak boleh efektif di periode terkunci; Karyawan tak bisa input manual/ajukan lembur orang lain; keputusan ganda (tampilan basi) ditolak.
- **Fingerprint:** event ID deterministik, dedup, ID tak terpetakan, import CSV (deteksi kolom, format tanggal WIB, ID berawalan nol, baris rusak), tak ada field biometrik.
- **Slip:** PDF terbentuk valid.

## 11. Status fase & keterbatasan yang diketahui

- **Fase 1–3, 5–7: selesai & teruji** (smoke + render + build).
- **Fase 4:** adapter & endpoint tertulis dan terkompilasi, tetapi **belum diuji terhadap mesin fisik** (tidak ada perangkat di lingkungan ini).
- **Fase 8:** `firestore.rules`/`storage.rules` ditulis dengan cermat, namun **belum dijalankan di Firebase Emulator / proyek nyata** di lingkungan ini. Lakukan uji Rules (`@firebase/rules-unit-testing`) sebelum produksi. Cloud Functions lolos typecheck tetapi belum di-deploy.
- Mode demo menegakkan hak akses di lapisan service (bukan Rules) — hanya untuk uji coba.
- Perhitungan absensi harian dijalankan klien Admin (saat membuka Dashboard/Absensi atau setelah ingest/koreksi). Untuk otomatisasi penuh di produksi, tambahkan Cloud Function terjadwal yang memanggil AttendanceEngine (engine sudah dapat dipakai di functions).
- Transaksi payroll di Functions dibatasi ±240 karyawan/run (batas 500 write/transaksi); untuk lebih besar perlu mode batch.
- Pembulatan lembur: per menit prorata setelah minimum 30 menit (pengaturan dapat diubah).
- PPh 21 / BPJS belum otomatis (lihat §4).
