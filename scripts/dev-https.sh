#!/usr/bin/env bash
# HTTPS lokal untuk uji di HP: TLS dihentikan socat, PHP tetap 127.0.0.1.
# Sertifikat ditandatangani CA lokal di ~/.config/voxtex/tls (sekali buat).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
HTTP_PORT="${HTTP_PORT:-8080}"
HTTPS_PORT="${HTTPS_PORT:-8443}"
TLS_DIR="${VOXTEX_TLS_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/voxtex/tls}"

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

if [ ! -s "$TLS_DIR/ca.key" ] || [ ! -s "$TLS_DIR/ca.crt" ]; then
  openssl req -x509 -newkey rsa:2048 -nodes -days 825 \
    -keyout "$TLS_DIR/ca.key" -out "$TLS_DIR/ca.crt" \
    -subj "/CN=VoxTex Local Dev CA" >/dev/null 2>&1
fi

printf 'subjectAltName=%s\nextendedKeyUsage=serverAuth\n' "$SAN" > "$TLS_DIR/server.ext"

if [ ! -s "$TLS_DIR/server.crt" ] || [ ! -s "$TLS_DIR/server.key" ] || \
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

# VOXTEX_FORCE_HTTPS=1 membuat cookie sesi bertanda Secure meski PHP menerima HTTP dari socat.
VOXTEX_FORCE_HTTPS=1 php \
  -d upload_max_filesize=10M \
  -d post_max_size=12M \
  -d max_execution_time=180 \
  -S "127.0.0.1:${HTTP_PORT}" \
  -t "$ROOT" \
  "$ROOT/router.php" &
PHP_PID=$!

for _ in $(seq 1 50); do
  if curl -fsS -o /dev/null "http://127.0.0.1:${HTTP_PORT}/session.php"; then
    break
  fi
  sleep 0.1
done

echo "VoxTex HTTPS:"
echo "  Laptop : https://localhost:${HTTPS_PORT}"
echo "  HP/LAN : https://${LAN_IP}:${HTTPS_PORT}"
echo "  CA     : ${TLS_DIR}/ca.crt  (pasang di HP sebagai CA certificate)"
echo "Hentikan dengan Ctrl+C."

socat \
  "OPENSSL-LISTEN:${HTTPS_PORT},reuseaddr,fork,verify=0,cert=${TLS_DIR}/server.crt,key=${TLS_DIR}/server.key" \
  "TCP:127.0.0.1:${HTTP_PORT}"
