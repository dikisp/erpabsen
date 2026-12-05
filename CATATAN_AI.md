# Catatan serah terima antar AI

## Status sekarang
- Proyek: HOMYPACK ERP, modul HR & Payroll. Peta kode ada di `graph.md` dan `graphify-out/` (`894` node, `3.629` edge, `36` komunitas).
- Firebase berjalan di paket **Spark** (gratis, tanpa Cloud Functions: `VITE_HR_USE_FUNCTIONS=false` di `.env`, `firestore.rules` mendukung write payroll dari klien dengan RBAC). Unggah gambar otomatis dikonversi ke **Base64** (`uploadService.ts`).
- Integrasi **Solution X100-C** aktif 24/7:
  - Bridge (`bridge/x100c/server.mjs`) berjalan di VPS via PM2 + Tailscale (`192.168.18.201:4370`) + Tailscale Funnel HTTPS, dengan **AutoSync tiap 30 detik langsung ke Firestore** (`attendance_logs`).
  - Frontend (`X100CAdapter.ts`, `DeviceConnectionService.ts`, `DevicesPage.tsx`): mendukung tarik log, cek status koneksi, sinkronisasi karyawan 2 arah + auto-import pengguna baru mesin menjadi karyawan ERP, riwayat sinkronisasi, dan input Token Bridge di memori sesi.
- `AttendanceEngine.ts`: tap sebelum jam masuk jadwal (`09:00`) tetap dihitung hadir (`PRESENT`), durasi kerja dihitung mulai `09:00`.
- Verifikasi terakhir: `tsc --noEmit` lulus, `node --check bridge/x100c/server.mjs` lulus, `node scripts/smoke.mjs` lulus (53 engine + 53 smoke).

## Langkah berikutnya
- User menjalankan `git add .`, `git commit`, dan `git push -u origin main` ke `https://github.com/dikisp/erpabsen.git` sesuai panduan.
- Deploy pembaruan frontend & `firestore.rules` ke Firebase Hosting (`npm run build` lalu `firebase deploy --only hosting,firestore:rules`) jika ingin dipakai online.
- Tawarkan perbaikan bug normalisasi ID fingerprint berawalan nol di `processRange` & `employeeService` (temuan log `04:03`); tunggu persetujuan user.

## Log (terbaru di atas)

### 2026-12-06 03:51 (UTC+7), Antigravity
- Permintaan: panduan push proyek ke Git (`pandu push dulu ke git`).
- Dikerjakan:
  - Membuat `.gitignore` agar file sensitif (`.env`, `.env.*`, `bridge/x100c/.env`, `bridge/x100c/serviceAccountKey.json`, `*firebase-adminsdk*.json`) serta `node_modules/`, `dist/`, `functions/lib/`, dan `.firebase/` tidak ikut ter-commit.
  - Verifikasi `git status -uall bridge/` & `git branch -a`: file sensitif dan `node_modules` terabaikan, branch aktif `main` (`origin/main` -> `https://github.com/dikisp/erpabsen.git`).
- Belum selesai: user menjalankan perintah `git add`, `git commit`, dan `git push`.

### 2026-12-06 03:33 (UTC+7), Antigravity
- Permintaan: cek kenapa tap dalam waktu berdekatan pada jam 03:31 WIB masih belum berjalan sesuai sesi.
- Dikerjakan:
  - `src/modules/hr/engine/AttendanceEngine.ts` & `SchedulesPage.tsx`: `resolveSessionWindows()` & `classifyPunches()` kini memakai `settings.dayCutoffHour` (bukan hardcode `05:00`/`04:59`), sehingga bila `dayCutoffHour` diset `0` atau `3`, tap pukul `03:31 WIB` masuk ke sesi masuk (`03:00–20:44`), bukan sesi pulang hari sebelumnya (`20:45–04:59`).
  - Sinkron ke `functions/src/hr` via `npm --prefix functions run sync-engine`.
- Verifikasi: `tsc --noEmit` lulus; `node scripts/smoke.mjs` lulus (`ENGINE: 59 lulus, 0 gagal`, `HASIL: 53 lulus, 0 gagal`).

### 2026-12-06 03:27 (UTC+7), Antigravity
- Permintaan: fitur edit, hapus (soft-delete + status mesin), dan anti-duplikasi log fingerprint untuk HR & Owner.
- Dikerjakan:
  - Pemeriksaan protokol: Solution X100-C TCP 4370 (`zklib-js`) & ADMS hanya memiliki `CMD_CLEAR_ATTLOG` (hapus seluruh log), tidak mendukung penghapusan 1 transaksi absensi secara individual; sesuai ketentuan keamanan, tidak membuat perintah hapus massal dan status mesin dicatat jujur sebagai `UNSUPPORTED`.
  - `src/modules/hr/types/index.ts` & `services/db/types.ts`: tambah `DeviceDeleteSyncStatus` (`PENDING|PROCESSING|SUCCESS|FAILED|UNSUPPORTED|VERIFY_REQUIRED`) dan `AttendanceLogDeletion` (`attendance_log_deletions`).
  - `src/modules/hr/services/attendanceService.ts`: `processRange()` melewati log yang ada di `attendance_log_deletions`; tambah `editAttendanceLogTime()` (ubah processed attendance dengan alasan wajib & audit `before`/`after`) dan `deleteAttendanceLog()` (soft-delete log spesifik, audit trail lengkap, hitung ulang rekap).
  - `src/modules/hr/fingerprint/FingerprintSyncService.ts`: blokir re-ingest event yang sudah masuk `attendance_log_deletions`.
  - `src/modules/hr/pages/AttendancePage.tsx`: tombol Edit jam masuk/pulang di tab Harian, tombol Hapus + konfirmasi detail identitas log di tab Log Mentah, serta tabel Histori Penghapusan & Status Sinkronisasi Mesin.
  - `firestore.rules`: aturan `attendance_log_deletions` (read/create/update hanya `isHr()`, delete ditolak).
- Verifikasi: `tsc --noEmit` lulus; `node scripts/smoke.mjs` lulus (`ENGINE: 59 lulus, 0 gagal`, `HASIL: 53 lulus, 0 gagal`); `vite build` lulus.

### 2026-12-06 03:22 (UTC+7), Antigravity
- Permintaan: update logika absensi fingerprint (tap PERTAMA sesi masuk = jam masuk resmi, tap PERTAMA di sesi pulang mulai 15 menit sebelum selesai = jam pulang, status `BELUM TAP PULANG` jika tidak ada tap pulang, dan uji Kasus 1–6).
- Dikerjakan:
  - `src/modules/hr/constants.ts`: ubah default `sessions.checkOutStart` menjadi `'20:45'` (`checkInEnd: '20:44'`).
  - `src/modules/hr/engine/AttendanceEngine.ts`: `resolveSessionWindows()` default `checkOutStart = endTime - 15 menit`; `classifyPunches()` memakai tap PERTAMA pada sesi masuk (`inPunches[0]`) dan tap PERTAMA pada sesi pulang (`outPunches[0]`); `STATUS_META.INCOMPLETE.label = 'Belum Tap Pulang'`; `summarizeRecords()` tidak menghitung `INCOMPLETE` sebagai hadir penuh (`r.status !== 'INCOMPLETE'`).
  - `src/modules/hr/pages/SchedulesPage.tsx`: perbarui keterangan Sesi Absensi.
  - `scripts/engine-entry.ts`: tambahkan 6 pengujian wajib Kasus 1–6; sinkron ke `functions/src/hr`.
- Verifikasi: `tsc --noEmit` lulus; `node scripts/smoke.mjs` lulus (`ENGINE: 59 lulus, 0 gagal`, `HASIL: 53 lulus, 0 gagal`); `vite build` lulus.

### 2026-12-06 03:10 (UTC+7), Antigravity
- Permintaan: perbaikan logika fingerprint berbasis sesi masuk & sesi pulang di Master Jadwal Kerja, simpan histori perubahan pengolahan absensi, dan lolos pengujian wajib Kasus A–E.
- Dikerjakan:
  - `src/modules/hr/types/index.ts` & `constants.ts`: tambah `PunchSessionWindows` (`checkInStart`, `checkInEnd`, `checkOutStart`, `checkOutEnd`) pada `WorkSchedule` dan `DEFAULT_SCHEDULE` (`05:00–13:00` masuk, `18:00–04:59` pulang).
  - `src/modules/hr/engine/AttendanceEngine.ts`: tambah `resolveSessionWindows()` dan perbarui `classifyPunches()` agar tap berulang pada sesi masuk selalu memperbarui `CLOCK_IN` dengan tap terakhir sesi masuk, dan `CLOCK_OUT` hanya diproses pada sesi pulang yang dikonfigurasi.
  - `src/modules/hr/pages/SchedulesPage.tsx`: tambah pengaturan Sesi Absensi (Masuk & Pulang) di form Master Jadwal Kerja.
  - `src/modules/hr/services/attendanceService.ts`: catat `ATTENDANCE_CALC` ke `hr_audit_logs` setiap kali `attendance_records` yang sudah ada diperbarui.
  - `scripts/engine-entry.ts`: tambah 5 uji Kasus A–E; sinkron engine ke `functions/src/hr`.
- Verifikasi: `tsc --noEmit` lulus; `node scripts/smoke.mjs` lulus (`ENGINE: 58 lulus, 0 gagal`, `HASIL: 53 lulus, 0 gagal`); `vite build` lulus.

### 2026-12-06 02:56 (UTC+7), Antigravity
- Permintaan: saat tap 2x berdekatan, jangan dianggap pulang dan ambil jam tap terakhir (gugurkan tap pertama).
- Dikerjakan:
  - `src/modules/hr/engine/AttendanceEngine.ts`: di `classifyPunches()`, punch generik yang berjarak `< 30` menit digabung dengan mempertahankan tap terakhir (`deduped[deduped.length - 1] = g`). Jika hanya ada 1 kelompok tap (mis. tap 2x saat masuk), hanya mengisi `CLOCK_IN` dengan jam tap terakhir dan tidak mengisi `CLOCK_OUT`.
  - Sinkron ke `functions/src/hr` via `npm --prefix functions run sync-engine`.
- Verifikasi: `tsc --noEmit` lulus; `node scripts/smoke.mjs` lulus (53 engine + 53 smoke).

### 2026-12-06 02:47 (UTC+7), Antigravity
- Permintaan: tap jam 02:45 tercatat sebagai 09:45 di web HR.
- Dikerjakan:
  - `bridge/x100c/server.mjs`: perbaiki `formatWibIso()` agar jam dinding mesin dari `zklib-js` selalu ditafsirkan eksplisit sebagai `+07:00` (WIB) sebelum dikonversi ke ISO UTC, sehingga tidak bergeser +7 jam saat bridge berjalan di VPS ber-timezone UTC.
- Verifikasi: `node --check bridge/x100c/server.mjs` lulus.

### 2026-12-06 02:35 (UTC+7), Antigravity
- Permintaan: cek graphify lalu perbaiki bug 1 kali tap membuat masuk dan pulang terisi otomatis sekaligus.
- Dikerjakan:
  - Memeriksa `graph.md` & `AttendanceEngine.ts` (`classifyPunches`).
  - `src/modules/hr/engine/AttendanceEngine.ts`: pada `classifyPunches()`, jika terdapat > 1 punch generik (`PUNCH`) namun jarak antara tap pertama dan terakhir `< 30` menit (misalnya tap ganda di mesin atau duplikat log antar-`deviceId` antara `AutoSync` VPS dan `Tarik Log` web), sistem hanya memperlakukannya sebagai 1 punch (`CLOCK_IN` atau `CLOCK_OUT` berdasarkan titik tengah jadwal) sehingga tidak langsung mengisi Masuk dan Pulang sekaligus.
  - Sinkron engine ke `functions/src/hr` via `npm --prefix functions run sync-engine`.
- Verifikasi: `tsc --noEmit` lulus; `node scripts/smoke.mjs` lulus (53 engine + 53 smoke).

### 2026-12-05 23:18 (UTC+7), Antigravity
- Permintaan: buat link khusus tanpa login (token acak per karyawan) untuk mengajukan lembur, izin, sakit, atau tidak masuk.
- Dikerjakan:
  - `src/modules/hr/services/db/types.ts`: tambah koleksi `portals: 'employee_portals'`.
  - `src/modules/hr/services/portalService.ts`: generate/regenerate/revoke/bulk-generate token 24-karakter acak per karyawan, `submitPortalLeave()`, `submitPortalOvertime()`, dan `fetchPortalRequests()`.
  - `src/modules/hr/pages/EmployeePortalPage.tsx`: halaman mobile-friendly `#/portal/<token>` (tab Izin/Sakit/Cuti dengan upload foto Base64, tab Ajukan Lembur, tab Riwayat Saya).
  - `src/App.tsx`: routing `#/portal/<token>` sebelum gate login.
  - `src/modules/hr/pages/EmployeesPage.tsx`: tombol **Link Semua Karyawan** (buat & salin semua link sekaligus) dan **Link Pengajuan** di detail karyawan (salin, buat ulang, nonaktifkan).
  - `firestore.rules`: aturan `employee_portals` (`get` by exact token, `list/write` hanya HR) dan validasi `portalToken` aktif saat `create` `leave_requests`/`overtime_requests` (tanpa membuka `list` atau koleksi sensitif).
- Verifikasi: `tsc --noEmit` lulus; `node scripts/smoke.mjs` lulus (53 engine + 53 smoke); `vite build` lulus (`dist/index.html`).

### 2026-12-05 23:05 (UTC+7), Antigravity
- Permintaan: Owner bisa menambahkan pengguna login langsung dari aplikasi (form: nama, role, password, email).
- Dikerjakan:
  - `src/lib/firebase.ts`: tambah `createSecondaryAuthUser()` memakai secondary Firebase App agar sesi Owner tidak keluar saat membuat akun Auth baru (bekerja di paket Spark tanpa Cloud Functions).
  - `src/modules/hr/services/userService.ts`: buat service `createLoginUser()` dan `updateLoginUser()` dengan validasi Owner-only & audit log (tanpa mencatat password).
  - `src/modules/hr/pages/SettingsPage.tsx`: tambah tab **Akun & Peran** (khusus `OWNER`) berisi daftar akun `users` dan modal **Tambah Pengguna Login** (`Nama`, `Email`, `Password`, `Role`, dan tautan opsional ke profil karyawan).
- Verifikasi: `tsc --noEmit` lulus; `node scripts/smoke.mjs` lulus (53 engine + 53 smoke).

### 2026-12-05 22:40 (UTC+7), Antigravity
- Permintaan: setup Firebase non-Blaze, upload gambar Base64, integrasi 2 arah Solution X100-C via VPS + AutoSync 24/7 ke Firestore, auto-import pengguna mesin ke karyawan ERP, perbaiki error `Cannot read properties of undefined (reading 'label')`, dan perbarui `graphify` + `graph.md` serta catat log di `CATATAN_AI.md`.
- Dikerjakan:
  - `src/App.tsx`: tambah `ErrorBoundary`.
  - `src/app/AuthProvider.tsx` & `src/modules/hr/auth/permissions.ts`: trim & validasi `role` serta guard `PERMISSIONS[role]?.includes(...)`.
  - `src/modules/hr/services/seed.ts`: deduplikasi `ensureSeeded()` untuk React `StrictMode`.
  - `src/modules/hr/services/uploadService.ts`: semua gambar (`JPG/PNG/WEBP`) dikonversi ke Base64 data-URL (kompresi ulang jika > `650 KB`).
  - `src/modules/hr/engine/AttendanceEngine.ts`: clamp awal perhitungan jam kerja ke `schedule.startTime` (`09:00`) pada `WORKDAY`.
  - `src/modules/hr/fingerprint/FingerprintSyncService.ts`: longgarkan batas waktu masa depan ke `48` jam selama pengembangan.
  - `src/modules/hr/types/index.ts`, `FingerprintAdapter.ts`, `X100CAdapter.ts`, `DeviceConnectionService.ts`, `DevicesPage.tsx`: integrasi 2 arah X100-C, auto-import pengguna baru dari mesin, token bridge di memori sesi, fallback aman `ADAPTER_INFO[d.adapter]`.
  - `bridge/x100c/server.mjs`, `package.json`, `.env.example`: patch bug `zklib-js` (`subarray`), endpoint `/device/info` & `/users` (`GET/POST/DELETE`), `BRIDGE_HOST`, dan `AutoSync` 24/7 ke Firestore memakai `firebase-admin` (sudah aktif di VPS via PM2 + Tailscale Funnel).
  - `firestore.rules` & `firebase.json`: dukung mode klien Spark tanpa Cloud Functions dan tambah konfigurasi `hosting`.
  - `graphify-out/` & `graph.md`: rebuild graph terbaru (`88` file kode, `894` node, `3.629` edge, `36` komunitas).
- Keputusan & catatan: tidak memakai Cloud Functions (user di paket Spark); registrasi sidik jari tetap manual di keypad mesin X100-C (`remoteEnroll: false`). Frontend terbaru di laptop belum di-deploy ulang ke Firebase Hosting.

### 2026-12-05 04:03 (UTC+7), Claude
- Permintaan: cek alur aplikasi.
- Dikerjakan: membaca kode alur inti (App, auth, router, ingest fingerprint, absensi, payroll). Kode tidak diubah, aplikasi tidak dijalankan.
- Temuan: (1) ID fingerprint berawalan nol: ingest membuang nol, `processRange` dan `employeeService` tidak, sehingga log yang masuk sebelum karyawan dipetakan bisa tidak terhitung; (2) toleransi waktu 48 jam ke depan di `FingerprintSyncService.ts` (untuk masa pengembangan); (3) perlu dicek: `lastSyncAt` diisi jam sekarang setiap ingest, bisa melewatkan log.

### 2026-12-05 04:02 (UTC+7), Claude
- Permintaan: pakai graphify dulu; lalu catat percakapan di Claude, Antigravity, dan Cursor supaya bisa lanjut saat ganti akun.
- Dikerjakan: membaca `graph.md`; membuat `AGENTS.md`, `CLAUDE.md`, `CATATAN_AI.md`.
- Catatan: `firestore.rules` berubah setelah `graph.md` ditulis. Percakapan lama sebelum catatan ini tidak tercatat.
