# AGENT.md — VoxTex: alur auth, sesi, dan batas keamanan

> **Catatan untuk pengerjaan login/register**
> Seluruh 15 temuan audit di `fix.md` sudah diperbaiki di `development`.
> Tetap ikuti kontrak sesi/keamanan di dokumen ini saat membangun backend
> login/register, dan setelah perubahan jalankan
> `node --test tests/record.test.mjs` serta `node tests/verify-auth.mjs`.

Dokumen ini untuk siapa pun (manusia atau agen) yang melanjutkan VoxTex.
Login/register belum jadi. Yang sudah ada adalah **wadah**: sesi, hook auth,
rate limit, endpoint cek sesi, dan validasi audio. Jangan bongkar kontrak di
bawah tanpa memperbarui dokumen ini.

## Peta file

| File | Peran |
|---|---|
| `transcription/record.php` | Satu-satunya endpoint yang memegang API key dan memanggil Deepgram |
| `lib/guard.php` | Lokasi kunci, sesi, hook auth, rate limit, deteksi audio, debug |
| `session.php` | `GET` cek sesi, `POST ?action=logout` |
| `router.php` | Blokir `/.git`, `/.deepgram_key`, `debug-*`, `tests/`, `scripts/`, `lib/`, `AGENT.md`, `fix.md`, `README.md`, `serve.sh`, `router.php`, `.md/.sh/.py` |
| `serve.sh` | PHP dev server `127.0.0.1:8080` + batas upload |
| `scripts/dev-https.sh` | TLS socat `:8443` → PHP `127.0.0.1:8080` |
| `login/index.html` / `login/login.js` / `login/login.css` | Form login, register, lupa sandi; backend menyusul |
| `home/index.html` / `home/home.js` | Aplikasi VoxTex (rekam, transkrip, TTS, riwayat) |
| `index.html` | Router masuk: belum login → `login/`, sudah login → `home/` |
| `tests/record.test.mjs` | Tes endpoint: auth, batas ukuran, tipe file, rate limit |
| `tests/verify-auth.mjs` | Tes UI auth via Firefox |

## Menjalankan cepat (lokal)

```sh
mkdir -p ~/.config/voxtex
printf '%s' 'TOKEN_DEEPGRAM' > ~/.config/voxtex/deepgram_key
chmod 600 ~/.config/voxtex/deepgram_key

./serve.sh                 # http://127.0.0.1:8080
./scripts/dev-https.sh     # https://<ip-lan>:8443 untuk HP
```

Ganti `TOKEN_DEEPGRAM` dengan token asli. Jangan jalankan `serve.sh` dan
`dev-https.sh` bersamaan; keduanya memakai port 8080.

## Alur login yang harus dibuat

Backend login/register bebas dipisah (PHP, Node, dsb), tetapi harus memenuhi
kontrak ini supaya frontend dan `transcription/record.php` bekerja.

### 1. Register

`POST <endpoint register>` dengan body JSON:

```json
{ "name": "Nama", "email": "nama@domain.com", "password": "min 8 karakter" }
```

Aturan minimal di server:

- Validasi email dan panjang password (jangan hanya mengandalkan klien).
- Simpan password dengan `password_hash($password, PASSWORD_DEFAULT)`.
- Query selalu pakai prepared statement (`PDO`/`mysqli`), jangan menyambung string.
- Balas `409` bila email sudah ada, tanpa membocorkan apakah email terdaftar
  lewat pesan yang berbeda-beda.
- Sukses: `{ "success": true, "message": "...", "redirectUrl": "/" }`.

### 2. Login

`POST <endpoint login>` dengan `{ "email", "password" }`:

1. Ambil user berdasarkan email.
2. `password_verify($password, $row['password_hash'])`.
3. Jika cocok:
   ```php
   require_once __DIR__ . '/lib/guard.php';
   vxt_boot_session();
   session_regenerate_id(true);      // cegah session fixation
   $_SESSION['user_id']    = $row['id'];
   $_SESSION['user_name']  = $row['name'];
   $_SESSION['user_email'] = $row['email'];
   ```
4. Selalu balas pesan generik untuk kredensial salah: "Email atau kata sandi
   salah." Jangan bedakan "email tidak ada" vs "password salah".
5. Sukses: `{ "success": true, "message": "...", "redirectUrl": "/" }`.

Frontend (`login/login.js`) sudah mengirim `credentials: "same-origin"` dan
memvalidasi `redirectUrl` hanya ke origin sendiri. Jangan mengembalikan URL
eksternal.

### 3. Cek sesi

`GET session.php` → `{ "success": true, "authenticated": true|false, "user": {...}|null }`

Di frontend:

```js
const { authenticated, user } = await window.VextexAuth.checkSession();
```

Gunakan saat halaman dimuat untuk menampilkan nama user atau mengalihkan ke
halaman login. Jangan menyimpan status login di `localStorage`; sumber
kebenaran adalah cookie sesi di server.

### 4. Logout

`POST session.php?action=logout` → menghapus `$_SESSION` dan cookie sesi.

```js
await window.VextexAuth.logout();
```

### 5. Melindungi endpoint audio

Set `VOXTEX_REQUIRE_AUTH=1` saat login siap. `transcription/record.php` akan membalas `401`
tanpa `$_SESSION['user_id']`. Untuk pengujian lokal, biarkan `0` agar
prototipe tetap jalan tanpa login.

### 6. Lupa kata sandi

`POST <endpoint forgotPassword>` dengan `{ email }`. Selalu balas sukses
walau email tidak terdaftar (anti-enumerasi). Kirim token acak sekali pakai
(`random_bytes(32)`), simpan hash token + waktu kedaluwarsa, jangan token
mentah.

## Rate limit

`vxt_rate_limit($bucket)` di `lib/guard.php` memakai fixed window per IP.
Default 20 permintaan / 60 detik, dapat diubah lewat env. Saat
`VOXTEX_REQUIRE_AUTH=1`, `transcription/record.php` memeriksa sesi lebih dulu
dan memakai bucket terpisah (`record-unauth`) untuk request tanpa login agar
tidak mengunci kuota pengguna yang sudah masuk (`record`), lalu membalas `429`
+ `Retry-After` bila batas terlampaui.

Keterbatasan yang perlu diketahui:

- Di balik `scripts/dev-https.sh`, semua request terlihat dari `127.0.0.1`
  karena socat meneruskan koneksi. Artinya batas berlaku global untuk semua
  perangkat, bukan per HP. Untuk produksi, pasang reverse proxy yang mengirim
  IP asli atau rate limit di level proxy.
- Login/register sebaiknya punya rate limit sendiri yang lebih ketat
  (mis. 5 percobaan/menit per IP + per akun).

## Environment variable

| Variabel | Default | Fungsi |
|---|---|---|
| `VOXTEX_KEY_FILE` | `~/.config/voxtex/deepgram_key` | Lokasi API key Deepgram |
| `VOXTEX_STATE_DIR` | `~/.cache/voxtex` | Rate limit + debug, mode 0700 (dengan cek kepemilikan) |
| `VOXTEX_DEBUG` | aktif | `0` mematikan simpan audio/respons debug |
| `VOXTEX_REQUIRE_AUTH` | `0` | `1` mewajibkan sesi di `transcription/record.php` |
| `VOXTEX_RATE_LIMIT` | `20` | Maksimum request per window |
| `VOXTEX_RATE_WINDOW` | `60` | Panjang window (detik) |
| `VOXTEX_FORCE_HTTPS` | mati | `1` memaksa cookie sesi `Secure` |
| `VOXTEX_DEEPGRAM_URL` | URL Deepgram | Dipakai tes untuk mock server |
| `VOXTEX_TLS_DIR` | `~/.config/voxtex/tls` | Lokasi sertifikat dev HTTPS |

## Aturan keamanan yang tidak boleh dilanggar

1. API key tidak pernah masuk repo, browser, atau folder yang disajikan web.
   `transcription/record.php` menolak kunci di dalam webroot.
2. Jangan jalankan `php -S 0.0.0.0` tanpa `router.php`; server bawaan PHP
   menyajikan `.git/` dan file titik.
3. Jangan mengembalikan pesan error mentah dari Deepgram atau detail internal
   ke klien. Detail masuk `error_log`, klien dapat pesan generik.
4. Semua output transkrip di frontend memakai `textContent`, bukan
   `innerHTML`. Jangan ubah ke `innerHTML`.
5. Jangan menaruh password, token, atau hash di `localStorage`.
6. Cookie sesi: `HttpOnly`, `SameSite=Lax`, `Secure` saat HTTPS.
7. Upload audio: maksimal 3 MB (~3 menit Opus), hanya tipe audio, dicek dari magic bytes.
8. Kalau menambah endpoint baru, panggil `vxt_rate_limit()` dan (bila perlu)
   `vxt_current_user()`.

## Riwayat di browser

Riwayat percakapan disimpan polos di `localStorage` (`voxtex_history_v1`).
UI menyediakan hapus per sesi dan hapus semua. Kalau nanti butuh enkripsi,
lakukan di level aplikasi sebelum menulis, dan tetap sediakan tombol hapus.

## Debug dan SQLite

Debug audio/JSON sekarang di `~/.cache/voxtex/debug/` (0600); upload baru
menghapus `last-upload.*` sebelumnya dan file debug kedaluwarsa (> 24 jam)
dibersihkan otomatis. SQLite belum dipakai: artefak ini hanya untuk diagnostik
terakhir dan tidak perlu skema. Kalau nanti riwayat perlu lintas perangkat atau
analisis, tambahkan SQLite dengan `PDO` dan prepared statement; jangan menyimpan
audio mentah tanpa persetujuan pengguna.

## Menjalankan tes

```sh
node --test tests/record.test.mjs
node tests/verify-auth.mjs
```

`record.test.mjs` menjalankan `php -S` dengan mock Deepgram, jadi tidak
mengirim audio ke layanan asli.
