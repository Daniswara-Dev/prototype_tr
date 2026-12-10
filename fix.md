# fix.md — Temuan audit (semua diperbaiki)

Dibuat: 2026-12-10
Branch asal: `feature/database`
Branch kerja: `fix/temuan-audit`
Setelah merge: `merge/audit-ke-development` → `development`

**Status: seluruh 15 temuan (5 Must, 8 Should, 2 Nice) telah diperbaiki di `development`.**
Daftar di bawah dipertahankan sebagai catatan audit dan referensi regresi.

Setelah refactor `development`, file berpindah: `index.html` → `home/`,
`auth.js` → `login/login.js`, `record.php` → `transcription/record.php`,
dan `check.js` dihapus.

Temuan lama (kunci API di webroot, debug publik, HTTP, open redirect,
riwayat polos, tes endpoint) sudah tertutup, dan seluruh 15 temuan dari audit
ulang berikut juga sudah diperbaiki.

## Ringkasan

| # | Prioritas | Temuan | File |
|---|---|---|---|
| 1 | ~~Must~~ Selesai | Mikrofon tetap merekam saat "Bicara" | `home/home.js` (`speak()` memanggil `stopRecognition()`) |
| 2 | ~~Must~~ Selesai | Frasa kustom tidak pernah muncul | `home/home.js` (`renderPhrases()` menaruh frasa kustom paling depan tanpa terpotong) |
| 3 | ~~Must~~ Selesai | Riwayat lama masuk ke sesi baru | `home/home.js` (`addMessage()` hanya push `sessionMessages` saat `save=true`) |
| 4 | ~~Must~~ Selesai | Batas 3 menit tidak ditegakkan server | `lib/guard.php` (`VXT_MAX_AUDIO_BYTES = 3 MiB`), `home/home.js` (`audioBitsPerSecond: 64000`) |
| 5 | ~~Must~~ Selesai | TLS dev bisa mem-proxy layanan lain | `scripts/dev-https.sh` (cek port & `kill -0 $PHP_PID` + validasi `/session.php`) |
| 6 | ~~Should~~ Selesai | State dir `/tmp` bisa didahului user lain | `lib/guard.php` (default `~/.cache/voxtex` + cek symlink & `fileowner()`) |
| 7 | ~~Should~~ Selesai | Rate limit sebelum cek login | `transcription/record.php` (cek auth dulu + bucket terpisah `record-unauth`) |
| 8 | ~~Should~~ Selesai | Audio debug lama tidak dihapus | `lib/guard.php` (hapus `last-upload.*` lama + pruning > 24 jam) |
| 9 | ~~Should~~ Selesai | `/AGENT.md` disajikan publik | `router.php` (blokir `AGENT.md`, `fix.md`, `README.md`, `serve.sh`, `router.php`, `.md/.sh/.py`) |
| 10 | ~~Should~~ Selesai | Sertifikat server tidak ikut dibuat ulang | `scripts/dev-https.sh` (`CA_CREATED=1` memaksa regenerasi `server.crt`) |
| 11 | ~~Should~~ Selesai | `manifest.webmanifest` / `sw.js` hilang | — (refactor `development`) |
| 12 | ~~Should~~ Selesai | `check.js` duplikat 173 baris | — (dihapus `development`) |
| 13 | ~~Should~~ Selesai | Autokorelasi O(n²) di eksperimen | `transcription/analyze_audio.py` (autokorelasi FFT $O(n \log n)$ + fix pembagian `/ 1000`) |
| 14 | ~~Nice~~ Selesai | Flag PHP ditulis dua kali | `scripts/dev-https.sh` memanggil `serve.sh` sebagai satu sumber flag |
| 15 | ~~Nice~~ Selesai | Tes menulis file ke root repo | `tests/record.test.mjs` (cleanup via `after()` + `process.on("exit")` + `finally`) |

---

## Must fix

### 1. Mikrofon tetap merekam saat pengguna menekan "Bicara"

- **File:** `home/home.js:15, 262-290`
- **Masalah:** `speak()` memanggil `recognition?.stop()`, padahal `recognition`
  selalu `null`. `setListening(false)` hanya mengubah tampilan. MediaRecorder
  dan track mikrofon tetap hidup. Menekan "Mulai Mendengarkan" lagi membuat
  recorder kedua; recorder lama tidak pernah berhenti. Audio bisa tercampur
  dan indikator mikrofon tetap menyala.
- **Perbaikan:** panggil `stopRecognition()` di `speak()`, hapus variabel
  `recognition` dan `interimNode`, dan jangan restart otomatis di
  `utter.onend`.
- **Dampak:** pengguna mengira mikrofon mati padahal masih merekam.

### 2. Frasa kustom tidak pernah muncul

- **File:** `home/home.js:304`
- **Masalah:** `renderPhrases()` menggabungkan 7 frasa bawaan + frasa kustom,
  lalu mengambil `slice(0,7)`. Frasa bawaan berjumlah tepat 7, jadi frasa
  yang ditambahkan lewat "＋ Tambah frasa" tersimpan tetapi tidak pernah
  ditampilkan.
- **Perbaikan:** tampilkan kustom lebih dulu, mis.
  `[...custom, ...defaults].slice(0,7)`, atau tampilkan semua.
- **Dampak:** fitur tambah frasa terlihat rusak.

### 3. Riwayat lama masuk ke sesi baru

- **File:** `home/home.js:66-79`
- **Masalah:** `addMessage()` selalu menambah ke `sessionMessages`, termasuk
  saat dipanggil untuk melihat riwayat dengan `save=false`. Setelah melihat
  sesi lama lalu merekam sesi baru, pesan lama ikut tersimpan di sesi baru.
- **Perbaikan:** `if (save) { sessionMessages.push(item); ... }`. Saat
  `save=false`, hanya tampilan yang berubah.
- **Dampak:** riwayat bercampur dan pengguna melihat transkrip yang bukan
  miliknya.

### 4. Batas 3 menit tidak ditegakkan server

- **File:** `lib/guard.php:13`, `transcription/record.php:76`
- **Masalah:** Batas server 8 MiB, komentarnya "~3 menit Opus". Audio Opus
  128 kbps menghabiskan 16 kB/detik, jadi 8 MiB ≈ 8,7 menit. Klien yang
  dimodifikasi bisa mengirim 8 MiB dan tetap dapat HTTP 200. Aturan 3 menit
  hanya dipegang timer klien.
- **Perbaikan:** turunkan batas ke sekitar 3 MiB, atau set
  `audioBitsPerSecond: 64000` di `MediaRecorder`, atau cek durasi dengan
  `ffprobe` sebelum dikirim ke Deepgram.
- **Dampak:** pengguna bisa mengirim audio jauh lebih panjang dari 3 menit.

### 5. `dev-https.sh` bisa mem-proxy layanan lain

- **File:** `scripts/dev-https.sh:57-80`
- **Masalah:** Skrip menjalankan PHP di port 8080 lalu socat di 8443. Kalau
  PHP gagal karena port dipakai, socat tetap dijalankan. Diuji dengan server
  dummy di 8080: PHP gagal (`Address already in use`), tetapi
  `https://…:18445/session.php` mengembalikan `{"dummy":true}`. Layanan lain
  terekspos ke LAN lewat TLS, dan cookie tidak `Secure` karena
  `VOXTEX_FORCE_HTTPS=1` tidak berlaku pada proses lama.
- **Perbaikan:** sebelum menjalankan socat, cek port 8080 bebas dan
  `kill -0 $PHP_PID`. Kalau gagal, hentikan dengan pesan jelas.
- **Dampak:** service lain di port yang sama bisa diakses dari jaringan.

## Should fix

### 6. Folder state di `/tmp` bisa didahului pengguna lain

- **File:** `lib/guard.php:31-46`
- **Masalah:** Nama `/tmp/voxtex-state-<uid>` mudah ditebak dan kepemilikannya
  tidak dicek. Pengguna lokal lain bisa membuat folder itu lebih dulu; file
  debug dan state rate limit ditulis ke folder miliknya.
- **Perbaikan:** pindahkan state ke `~/.cache/voxtex` (milik pengguna), atau
  tolak folder yang `fileowner()`-nya bukan uid proses.
- **Dampak:** data debug bisa dihapus/dirusak dan rate limit direset
  (lokal saja).

### 7. Rate limit dijalankan sebelum cek login

- **File:** `transcription/record.php:25, 32`
- **Masalah:** `vxt_rate_limit()` dipanggil sebelum `vxt_auth_required()`.
  Setelah `VOXTEX_REQUIRE_AUTH=1`, 20 request tanpa login (401) menghabiskan
  kuota dan mengunci pengguna asli selama 60 detik.
- **Perbaikan:** cek auth dulu (murah), atau pakai bucket terpisah untuk
  request yang belum login.
- **Dampak:** siapa pun bisa melakukan lockout murah.

### 8. Audio debug lama tidak dihapus

- **File:** `lib/guard.php:264-280`
- **Masalah:** Setiap upload ditulis ke `last-upload.<ext>` sesuai format.
  Rekaman WebM lalu Ogg meninggalkan dua file. Tidak ada kedaluwarsa.
- **Perbaikan:** hapus `last-upload.*` sebelum menulis, dan tambahkan
  pembersihan berkala.
- **Dampak:** audio percakapan lama tersimpan lebih lama dari yang dibutuhkan.

### 9. `/AGENT.md` ikut disajikan publik

- **File:** `router.php:15`
- **Masalah:** Router memblokir `lib/`, `tests/`, `scripts/`, dan file titik,
  tetapi tidak `AGENT.md`. Diuji `GET /AGENT.md` → 200. Isinya kontrak auth
  dan catatan keamanan internal.
- **Perbaikan:** tambahkan `AGENT.md` (dan `README.md` bila perlu) ke daftar
  blokir, atau pindahkan dokumen ke luar docroot.
- **Dampak:** siapa pun di LAN bisa membaca rencana auth dan catatan internal.

### 10. Sertifikat server tidak dibuat ulang saat CA dibuat ulang

- **File:** `scripts/dev-https.sh:26-44`
- **Masalah:** CA dibuat hanya jika `ca.crt`/`ca.key` tidak ada. Sertifikat
  server dibuat ulang hanya jika file server atau SAN berubah. Hapus
  `ca.crt`/`ca.key` saja, jalankan skrip: CA baru dibuat tetapi `server.crt`
  lama tetap dipakai. Diuji `openssl verify` → gagal.
- **Perbaikan:** tandai CA baru dan paksa pembuatan ulang `server.crt` saat
  itu terjadi.
- **Dampak:** HP yang memasang CA baru tetap mendapat error sertifikat.

### 11. `manifest.webmanifest` dan `sw.js` masih hilang

**Status: selesai.** Refactor `development` menghapus rujukan manifest dan
service worker dari `home/index.html`, jadi tidak ada lagi 404 di console.

- **File:** `index.html:8, 268` (kode lama)
- **Masalah:** Halaman memuat manifest dan mendaftarkan service worker.
  Keduanya tidak ada di repo. Manifest 404, registrasi SW gagal dan ditelan
  `catch(()=>{})`.
- **Perbaikan:** tambahkan kedua file, atau hapus rujukannya.
- **Dampak:** PWA tidak bisa dipasang dan error 404 muncul di console.

### 12. `check.js` duplikat 173 baris

**Status: selesai.** `check.js` sudah dihapus di `development`.

- **File:** `check.js:1-173` (kode lama)
- **Masalah:** Salinan skrip `index.html` yang tidak dirujuk, sudah ditandai
  deprecated. Isinya sudah berbeda: belum punya timer 3 menit, hapus per
  sesi, dan perbaikan lain.
- **Perbaikan:** hapus `check.js`, atau jadikan satu-satunya sumber dan muat
  dari HTML.
- **Dampak:** orang bisa memperbaiki file yang salah.

### 13. Autokorelasi `analyze_audio.py` O(n²)

- **File:** `transcription/analyze_audio.py:61`
- **Masalah:** `np.correlate(x, x, mode="full")` dijalankan pada seluruh
  panjang segmen. Audio 60 detik pada 16 kHz = 960.000 sampel; operasi ini
  praktis hang.
- **Perbaikan:** hitung pitch pada jendela maksimal ~1 detik, atau pakai
  autokorelasi berbasis FFT.
- **Dampak:** skrip eksperimen tidak berguna untuk rekaman normal.

## Nice to have

### 14. Daftar flag PHP ditulis dua kali

- **File:** `serve.sh:9-13`, `scripts/dev-https.sh:57-62`
- **Masalah:** `upload_max_filesize`, `post_max_size`, dan
  `max_execution_time` diulang di dua skrip. Kalau salah satu diubah, yang
  lain tertinggal.
- **Perbaikan:** satu array/sumber bersama, atau satu skrip dengan mode
  `--https`.

### 15. Tes menulis file ke root repo

- **File:** `tests/record.test.mjs:170-171`
- **Masalah:** Tes "API key di dalam webroot" membuat
  `.deepgram_key.test-<pid>` di folder proyek lalu menghapusnya. Kalau tes
  mati di tengah, file tertinggal.
- **Perbaikan:** bersihkan lewat hook `after()` atau `process.on("exit")`,
  bukan hanya `finally` di satu tes.

---

## Cara memverifikasi setelah diperbaiki

```sh
node --test tests/record.test.mjs
node tests/verify-auth.mjs
```

Untuk temuan 5 dan 9, uji manual:

```sh
# 5: jalankan server lain di 8080, lalu dev-https.sh; harus gagal, bukan proxy.
# 9: curl http://127.0.0.1:8080/AGENT.md; harus 404.
```
