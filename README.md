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
└── tests/                      # Pengujian otomatis
    └── verify-auth.mjs         # Suite uji headless Firefox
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

## Menjalankan di Termux / Lokal
Masuk ke folder proyek, lalu jalankan:
```sh
php -S 0.0.0.0:8080
```
Buka `http://localhost:8080` di Chrome pada perangkat yang sama.

Untuk menjalankan uji otomatis browser:
```sh
node tests/verify-auth.mjs
```

## Catatan penting
- Web Speech API / perekaman mikrofon memerlukan browser yang mendukungnya, izin mikrofon, koneksi internet, dan secure context (HTTPS atau localhost).
- File `.deepgram_key` untuk `transcription/record.php` dapat tetap diletakkan di folder root proyek.
- Text-to-Speech memakai suara yang tersedia pada perangkat.
- Riwayat, pengaturan, dan frasa cepat disimpan lokal di browser.
- Pada Chrome, pengenalan suara dapat memproses audio melalui layanan pihak ketiga. Beri tahu lawan bicara sebelum mengaktifkan mikrofon.
- Ini prototipe teknis, belum tervalidasi oleh pengujian lapangan dengan pengguna tunarungu.
