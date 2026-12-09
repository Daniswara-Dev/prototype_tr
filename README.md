# VoxTex — Prototipe MVP v0.3

## Isi
- `index.html`: aplikasi utama (HTML, CSS, JavaScript tanpa library/CDN)
- `manifest.webmanifest`: konfigurasi PWA
- `sw.js`: cache shell agar antarmuka dapat dibuka kembali tanpa internet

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
