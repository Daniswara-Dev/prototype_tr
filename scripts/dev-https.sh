#!/usr/bin/env bash
# HTTPS lokal untuk uji di HP: TLS dihentikan socat, PHP tetap 127.0.0.1.
# Sertifikat ditandatangani CA lokal di ~/.config/voxtex/tls (sekali buat).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
HTTP_PORT="${HTTP_PORT:-8080}"
HTTPS_PORT="${HTTPS_PORT:-8443}"
TLS_DIR="${VOXTEX_TLS_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/voxtex/tls}"

command -v php >/dev/null || { echo "php tidak ditemukan" >&2; exit 1; }
command -v curl >/dev/null || { echo "curl tidak ditemukan" >&2; exit 1; }
command -v openssl >/dev/null || { echo "openssl tidak ditemukan" >&2; exit 1; }
command -v socat >/dev/null || { echo "socat tidak ditemukan (pasang: sudo pacman -S socat)" >&2; exit 1; }

mkdir -p "$TLS_DIR"
chmod 700 "$TLS_DIR"

LAN_IP="$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for (i = 1; i <= NF; i++) if ($i == "src") { print $(i + 1); exit }}')"
[ -n "${LAN_IP:-}" ] || LAN_IP="127.0.0.1"

if [ "$LAN_IP" = "127.0.0.1" ]; then
  SAN="DNS:localhost,IP:127.0.0.1"
else
  SAN="DNS:localhost,IP:127.0.0.1,IP:${LAN_IP}"
fi

CA_CREATED=0
if [ ! -s "$TLS_DIR/ca.key" ] || [ ! -s "$TLS_DIR/ca.crt" ]; then
  openssl req -x509 -newkey rsa:2048 -nodes -days 825 \
    -keyout "$TLS_DIR/ca.key" -out "$TLS_DIR/ca.crt" \
    -subj "/CN=VoxTex Local Dev CA" >/dev/null 2>&1
  chmod 600 "$TLS_DIR/ca.key"
  CA_CREATED=1
fi

printf 'subjectAltName=%s\nextendedKeyUsage=serverAuth\n' "$SAN" > "$TLS_DIR/server.ext"

if [ "$CA_CREATED" -eq 1 ] || [ ! -s "$TLS_DIR/server.crt" ] || [ ! -s "$TLS_DIR/server.key" ] || \
   [ ! -f "$TLS_DIR/server.ext.used" ] || ! cmp -s "$TLS_DIR/server.ext" "$TLS_DIR/server.ext.used"; then
  openssl req -newkey rsa:2048 -nodes \
    -keyout "$TLS_DIR/server.key" -out "$TLS_DIR/server.csr" \
    -subj "/CN=voxtex.local" >/dev/null 2>&1
  openssl x509 -req -in "$TLS_DIR/server.csr" \
    -CA "$TLS_DIR/ca.crt" -CAkey "$TLS_DIR/ca.key" -CAcreateserial \
    -out "$TLS_DIR/server.crt" -days 825 \
    -extfile "$TLS_DIR/server.ext" >/dev/null 2>&1
  cp "$TLS_DIR/server.ext" "$TLS_DIR/server.ext.used"
  chmod 600 "$TLS_DIR/server.key"
fi

PHP_PID=""
cleanup() {
  if [ -n "$PHP_PID" ]; then
    kill "$PHP_PID" 2>/dev/null || true
    wait "$PHP_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

# Pastikan port HTTP internal belum dipakai layanan lain agar socat tidak mem-proxy proses asing.
if php -r '
  $s = @stream_socket_client("tcp://127.0.0.1:" . $argv[1], $errno, $errstr, 0.25);
  if ($s !== false) { fclose($s); exit(0); }
  exit(1);
' "$HTTP_PORT"; then
  echo "Error: port 127.0.0.1:${HTTP_PORT} sudah dipakai layanan lain. Hentikan dulu atau set HTTP_PORT lain." >&2
  exit 1
fi

# VOXTEX_FORCE_HTTPS=1 membuat cookie sesi bertanda Secure meski PHP menerima HTTP dari socat.
# Memakai serve.sh sebagai satu sumber flag PHP (upload_max_filesize, post_max_size, dll.).
PORT="$HTTP_PORT" VOXTEX_FORCE_HTTPS=1 "$ROOT/serve.sh" &
PHP_PID=$!

READY=0
for _ in $(seq 1 50); do
  if ! kill -0 "$PHP_PID" 2>/dev/null; then
    echo "Error: server PHP VoxTex berhenti saat startup (port 127.0.0.1:${HTTP_PORT} mungkin sedang dipakai)." >&2
    exit 1
  fi
  if curl -fsS "http://127.0.0.1:${HTTP_PORT}/session.php" 2>/dev/null | grep -q '"authenticated"'; then
    READY=1
    break
  fi
  sleep 0.1
done

if [ "$READY" -ne 1 ] || ! kill -0 "$PHP_PID" 2>/dev/null; then
  echo "Error: server PHP VoxTex gagal siap di 127.0.0.1:${HTTP_PORT}." >&2
  exit 1
fi

echo "VoxTex HTTPS:"
echo "  Laptop : https://localhost:${HTTPS_PORT}"
echo "  HP/LAN : https://${LAN_IP}:${HTTPS_PORT}"
echo "  CA     : ${TLS_DIR}/ca.crt  (pasang di HP sebagai CA certificate)"
echo "Hentikan dengan Ctrl+C."

socat \
  "OPENSSL-LISTEN:${HTTPS_PORT},reuseaddr,fork,verify=0,cert=${TLS_DIR}/server.crt,key=${TLS_DIR}/server.key" \
  "TCP:127.0.0.1:${HTTP_PORT}"
