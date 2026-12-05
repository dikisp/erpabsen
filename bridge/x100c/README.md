# Integrasi Solution X100C (Middleware Lokal)

Middleware ini menghubungkan mesin fingerprint **Solution X100C** (TCP port `4370`) ke modul HR HOMYPACK lewat adapter **`HTTP_API`** tanpa memerlukan Cloud Functions / Blaze.

## 1. Pengaturan di Mesin Solution X100C
1. Tekan **Menu → Comm → Ethernet**:
   - Catat **IP Address** mesin (misal `192.168.1.201`).
   - Pastikan **Port** = `4370`.
   - Pastikan **Comm Key** = `0` (default).
2. Pastikan PC yang menjalankan bridge ini terhubung ke **jaringan LAN / Wi-Fi yang sama** dengan mesin.

## 2. Jalankan Bridge di PC Kantor
Buka **Command Prompt (`cmd`)** di folder ini (`bridge/x100c`):

```cmd
copy .env.example .env
```
Edit `.env` lalu sesuaikan `X100C_IP` dengan IP mesin Anda. Kemudian instal & jalankan:

```cmd
npm install
npm start
```
Jika berhasil, muncul:
`HOMYPACK Solution X100C Bridge aktif di http://localhost:8787`

## 3. Daftarkan Perangkat di Aplikasi Web HR
1. Login sebagai **Owner** atau **Admin HR** → buka menu **Mesin Fingerprint**.
2. Klik **Tambah Perangkat**:
   - **Nama**: `Mesin Solution X100C`
   - **Merek**: `Solution X100C`
   - **Adapter**: pilih **`REST API / Middleware`** (`HTTP_API`)
   - **Endpoint / URL**: `http://localhost:8787`
   - Centang **Aktif**, lalu **Simpan**.
3. Klik **Tes** → jika berhasil akan muncul `Terhubung (HTTP 200)`.
4. Klik **Sinkronkan** → **Mulai Sinkronisasi** (kosongkan token jika `BRIDGE_TOKEN` di `.env` kosong).
5. Pastikan **ID Fingerprint** di menu **Karyawan** sama dengan **PIN/User ID** di mesin Solution X100C.
