# Aturan untuk semua AI (Claude Code, Antigravity, Cursor)

## Saat mulai sesi
1. Baca `CATATAN_AI.md` dulu: bagian "Status sekarang" dan 5 entri log terakhir.
2. Baca `graph.md` untuk peta kode. Jangan memindai seluruh repo; buka hanya file yang terkait. Cek file asli sebelum mengedit karena graph bisa usang.
3. Lanjutkan dari "Langkah berikutnya" tanpa meminta user mengulang cerita.

## Setelah SETIAP balasan yang berisi permintaan, keputusan, atau perubahan
Jangan tunggu akhir sesi: token atau kuota bisa habis mendadak.
1. Tambahkan entri di paling atas "Log" pada `CATATAN_AI.md`:
   - tanggal, jam, dan nama alat
   - permintaan user (ringkas)
   - yang dikerjakan dan file yang diubah
   - keputusan, error, dan hal yang belum selesai
2. Perbarui "Status sekarang" dan "Langkah berikutnya".

Catat ringkasan, bukan transkrip penuh. Jangan pernah menulis password, API key, token, isi `.env`, atau data pribadi karyawan.
