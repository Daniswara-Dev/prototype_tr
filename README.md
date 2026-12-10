# VoxTex — Prototipe MVP v0.3

## Isi

- `index.html` — aplikasi utama (HTML, CSS, JavaScript tanpa library/CDN)
- `auth.html`, `auth.js`, `auth.css` — portal masuk/daftar (template, backend menyusul)
- `record.php` — proxy rekaman ke Deepgram (kunci tidak pernah dikirim ke browser)
- `lib/guard.php` — sesi, hook auth, rate limit, validasi audio, debug privat
- `session.php` — cek sesi (`GET`) dan logout (`POST ?action=logout`)
- `router.php` — menolak file tersembunyi saat memakai `php -S`
- `serve.sh` — server lokal HTTP, hanya `127.0.0.1`
- `scripts/dev-https.sh` — HTTPS untuk uji dari HP di jaringan lokal
- `tests/` — suite UI auth dan tes `record.php`
- `analyze_audio.py`, `vad_test.py` — eksperimen deteksi suara

## API key Deepgram

Simpan **di luar folder proyek**, lalu kunci izinnya:

```sh
mkdir -p ~/.config/voxtex
chmod 700 ~/.config/voxtex
printf '%s' 'TOKEN_DEEPGRAM_KAMU' > ~/.config/voxtex/deepgram_key
chmod 600 ~/.config/voxtex/deepgram_key
```

Lokasi lain bisa lewat `VOXTEX_KEY_FILE`. `record.php` menolak kunci yang
berada di dalam folder proyek.

## Menjalankan (laptop)

```sh
./serve.sh
```

Buka `http://127.0.0.1:8080`. Server sengaja hanya mendengarkan localhost.

## Uji di HP lewat HTTPS

```sh
./scripts/dev-https.sh
```

Lalu buka `https://<ip-lan>:8443`. Sertifikat ditandatangani CA lokal; pasang
`~/.config/voxtex/tls/ca.crt` di HP sebagai *CA certificate* sekali saja.
Jangan jalankan `serve.sh` bersamaan karena port 8080 dipakai.

Catatan: mikrofon browser hanya aktif di secure context (HTTPS atau localhost).
Jalur `dev-https.sh` menangani ini untuk pengujian dari HP.

## Batas audio

- Klien berhenti merekam otomatis setelah 3 menit.
- Server menolak file di atas 8 MB (perkiraan 3 menit Opus) dengan HTTP 413.
- Hanya WebM, Ogg, WAV, M4A/MP4, dan MP3 yang diterima, dicek dari magic bytes.

## Debug

Rekaman dan respons terakhir disimpan privat di
`/tmp/voxtex-state-<uid>/debug/` dengan mode `0600`, tidak bisa diakses lewat
web. Matikan dengan `VOXTEX_DEBUG=0`. SQLite tidak dipakai karena ini hanya
artefak diagnostik; kalau nanti butuh riwayat lintas perangkat, baru
pertimbangkan database.

## Auth dan rate limit

Wadahnya ada di `lib/guard.php` dan `session.php`. Alur lengkap, kontrak
endpoint, dan checklist keamanan ada di `AGENT.md`.

- `VOXTEX_REQUIRE_AUTH=1` mewajibkan sesi untuk `record.php`.
- Rate limit bawaan 20 permintaan/menit per IP (`VOXTEX_RATE_LIMIT`,
  `VOXTEX_RATE_WINDOW`).

## Tes

```sh
node --test tests/record.test.mjs
node tests/verify-auth.mjs
```

`verify-auth.mjs` butuh Firefox. `record.test.mjs` butuh PHP dan tidak
memanggil Deepgram sungguhan (server mock lokal).

## Catatan penting

- Web Speech API untuk caption memerlukan browser yang mendukung, izin
  mikrofon, koneksi internet, dan secure context.
- Text-to-Speech memakai suara yang tersedia pada perangkat.
- Riwayat, pengaturan, dan frasa cepat disimpan lokal di browser dalam bentuk
  polos; ada tombol hapus per sesi dan hapus semua.
- Pada Chrome, pengenalan suara dapat memproses audio melalui layanan pihak
  ketiga. Beri tahu lawan bicara sebelum mengaktifkan mikrofon.
- Ini prototipe teknis, belum tervalidasi oleh pengujian lapangan.
