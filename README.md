# VoxTex — Prototipe MVP v0.3

## Isi
- `index.html`: beranda aplikasi utama (HTML, CSS, JavaScript tanpa library/CDN) dengan menu **Pengaturan** (Tema & Logout) dan auth guard
- `auth.html`, `auth.css`, `auth.js`: halaman Login & Register (Single-Page Sliding Auth Portal) bergaya Neumorphism
- `tests/verify-auth.mjs`: suite pengujian browser otomatis untuk alur autentikasi dan pengaturan
- `manifest.webmanifest`: konfigurasi PWA
- `sw.js`: cache shell agar antarmuka dapat dibuka kembali tanpa internet

## Akun Testing (Sementara — Belum Ada Database)
Saat pertama kali membuka `http://localhost:8080`, pengguna yang belum login otomatis diarahkan ke halaman Login (`auth.html`). Karena backend & database belum tersedia, autentikasi sementara berjalan di sisi browser (`localStorage`) dan sudah dilengkapi akun testing bawaan agar siapa pun bisa langsung masuk tanpa perlu mendaftar dulu:

- **Email:** `tester@vextex.id`
- **Kata Sandi:** `vextex123`

Catatan penggunaan mode lokal:
- Anda juga tetap bisa membuat akun baru lewat menu **DAFTAR** (data akun & sesi tersimpan lokal di `localStorage` browser masing-masing).
- Setelah login, pengguna otomatis masuk ke beranda (`index.html`). Jika sudah login, membuka halaman utama atau `auth.html` akan langsung menuju beranda.
- Untuk mengganti tema atau **Keluar (Logout)**, klik tombol **Pengaturan** di pojok kanan atas beranda.
- Saat backend autentikasi sudah siap, atur endpoint produksi melalui `window.VEXTEX_AUTH_CONFIG` (atau `DEFAULT_AUTH_CONFIG` di `auth.js`) untuk menonaktifkan fallback lokal dan terhubung ke API sebenarnya.

## Menjalankan di Termux
Masuk ke folder hasil ekstrak, lalu jalankan:
```sh
php -S 0.0.0.0:8080
```
Buka `http://localhost:8080` di Chrome pada HP yang sama.

## Catatan penting
- Web Speech API untuk caption memerlukan browser yang mendukungnya, izin mikrofon, koneksi internet, dan secure context (HTTPS atau localhost).
- Text-to-Speech memakai suara yang tersedia pada perangkat.
- Riwayat, pengaturan, dan frasa cepat disimpan lokal di browser.
- PWA menyimpan antarmuka untuk dibuka offline. Caption offline belum dibuat (sesuai PRD: tahap 2).
- Pada Chrome, pengenalan suara dapat memproses audio melalui layanan pihak ketiga. Beri tahu lawan bicara sebelum mengaktifkan mikrofon.
- Ini prototipe teknis, belum tervalidasi oleh pengujian lapangan dengan pengguna tunarungu.
