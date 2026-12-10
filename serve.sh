#!/usr/bin/env bash
# VoxTex dev server: hanya localhost, dengan batas upload yang cukup untuk 3 menit audio.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PORT="${PORT:-8080}"

exec php \
  -d upload_max_filesize=10M \
  -d post_max_size=12M \
  -d max_execution_time=180 \
  -S "127.0.0.1:${PORT}" \
  -t "$ROOT" \
  "$ROOT/router.php"
