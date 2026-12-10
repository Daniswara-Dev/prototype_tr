# VoxTex — Prototipe MVP v0.3

## Struktur Folder (Per Fitur)

```text
vextex/
├── index.html                  # Entry router: belum login → login/, sudah login → home/
├── login/                      # Fitur Login & Register (Neumorphism Sliding Auth Portal)
│   ├── index.html
│   ├── login.css
│   └── login.js
├── home/                       # Fitur Beranda (Ruang Percakapan, TTS, Frasa Cepat, Riwayat, Pengaturan)
│   ├── index.html
│   ├── home.css
│   └── home.js
├── transcription/              # Fitur Transkripsi & Eksperimen Analisis Audio
│   ├── record.php              # Endpoint upload audio & Deepgram diarization
│   ├── analyze_audio.py        # Eksperimen pengelompokan suara
│   └── vad_test.py             # Eksperimen deteksi aktivitas suara (VAD)
├── lib/guard.php               # Sesi, hook auth, rate limit, validasi audio, debug privat
├── session.php                 # GET cek sesi, POST ?action=logout
├── router.php                  # Blokir file tersembunyi saat memakai `php -S`
├── serve.sh                    # Server lokal HTTP, hanya 127.0.0.1
├── scripts/dev-https.sh        # HTTPS untuk uji dari HP di jaringan lokal
├── AGENT.md                    # Kontrak auth/sesi + aturan keamanan
├── fix.md                      # Riwayat 15 temuan audit (semua selesai diperbaiki)
└── tests/                      # Pengujian otomatis
    ├── verify-auth.mjs         # Suite uji headless Firefox
    └── record.test.mjs         # Tes endpoint record.php (mock Deepgram)
```

## Akun Testing (Sementara — Belum Ada Database)

Saat pertama kali membuka `http://localhost:8080`, pengguna yang belum login otomatis diarahkan ke halaman Login (`login/index.html`). Karena backend & database belum tersedia, autentikasi sementara berjalan di sisi browser (`localStorage`) dan sudah dilengkapi akun testing bawaan agar siapa pun bisa langsung masuk tanpa perlu mendaftar dulu:

- **Email:** `tester@vextex.id`
- **Kata Sandi:** `vextex123`

Catatan penggunaan mode lokal:

- Anda juga tetap bisa membuat akun baru lewat menu **DAFTAR** (data akun & sesi tersimpan lokal di `localStorage` browser masing-masing).
- Setelah login, pengguna otomatis masuk ke beranda (`home/index.html`). Jika sudah login, membuka halaman utama (`/`), `login/`, atau `home/` akan langsung menuju beranda.
- Untuk mengganti tema atau **Keluar (Logout)**, klik tombol **Pengaturan** di pojok kanan atas beranda.
- Saat backend autentikasi sudah siap, atur endpoint produksi melalui `window.VEXTEX_AUTH_CONFIG` (atau `DEFAULT_AUTH_CONFIG` di `login/login.js`) untuk menonaktifkan fallback lokal dan terhubung ke API sebenarnya.

## API key Deepgram

Simpan **di luar folder proyek**, lalu kunci izinnya:

```sh
mkdir -p ~/.config/voxtex
chmod 700 ~/.config/voxtex
printf '%s' 'TOKEN_DEEPGRAM_KAMU' > ~/.config/voxtex/deepgram_key
chmod 600 ~/.config/voxtex/deepgram_key
```

Lokasi lain bisa lewat `VOXTEX_KEY_FILE`. `transcription/record.php` menolak
kunci yang berada di dalam folder proyek.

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

- Klien berhenti merekam otomatis setelah 3 menit (`audioBitsPerSecond: 64000`).
- Server menolak file di atas 3 MB (~3 menit Opus) dengan HTTP 413.
- Hanya WebM, Ogg, WAV, M4A/MP4, dan MP3 yang diterima, dicek dari magic bytes.

## Debug

Rekaman dan respons terakhir disimpan privat di
`~/.cache/voxtex/debug/` (atau `$XDG_CACHE_HOME/voxtex/debug/`) dengan mode
`0600`, tidak bisa diakses lewat web. Upload baru otomatis menghapus
`last-upload.*` sebelumnya, dan file lama (> 24 jam) dibersihkan otomatis.
Matikan dengan `VOXTEX_DEBUG=0`. SQLite tidak dipakai karena ini hanya artefak
diagnostik; kalau nanti butuh riwayat lintas perangkat, baru pertimbangkan
database.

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
- Lihat `fix.md` untuk riwayat 15 temuan audit yang sudah diperbaiki.
