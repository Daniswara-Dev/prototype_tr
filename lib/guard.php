<?php
declare(strict_types=1);

/**
 * VoxTex shared guard.
 *
 * Berisi: lokasi file rahasia, sesi/Auth hook, rate limit, deteksi audio,
 * dan penyimpanan debug privat. Login/register dikerjakan terpisah; file ini
 * hanya menyediakan wadahnya. Lihat AGENT.md untuk kontraknya.
 */

// Batas audio: ~3 menit Opus/WebM (64–128 kbps). Timer 3 menit juga ada di sisi klien.
const VXT_MAX_AUDIO_BYTES = 3 * 1024 * 1024;
const VXT_RATE_LIMIT_MAX = 20;
const VXT_RATE_LIMIT_WINDOW = 60;
const VXT_DEBUG_TTL_SECONDS = 86400;

function vxt_uid(): string
{
    if (function_exists('posix_geteuid')) {
        $uid = posix_geteuid();
        if ($uid !== false) {
            return (string) $uid;
        }
    }
    return 'user';
}

function vxt_ensure_private_dir(string $dir): bool
{
    if (is_link($dir)) {
        return false;
    }
    if (!is_dir($dir)) {
        if (!@mkdir($dir, 0700, true) && !is_dir($dir)) {
            return false;
        }
    }
    if (is_link($dir)) {
        return false;
    }
    if (function_exists('posix_geteuid')) {
        $uid = posix_geteuid();
        $owner = @fileowner($dir);
        if ($uid !== false && $owner !== false && $owner !== $uid) {
            return false;
        }
    }
    @chmod($dir, 0700);
    return true;
}

/**
 * Folder state privat (rate limit + debug). Default di ~/.cache/voxtex, mode 0700.
 */
function vxt_state_dir(): string
{
    static $dir = null;
    if ($dir !== null) {
        return $dir;
    }

    $env = getenv('VOXTEX_STATE_DIR');
    if ($env !== false && $env !== '') {
        $candidate = rtrim($env, '/');
    } else {
        $xdgCache = getenv('XDG_CACHE_HOME');
        $home = getenv('HOME');
        if ($xdgCache !== false && $xdgCache !== '') {
            $candidate = rtrim($xdgCache, '/') . '/voxtex';
        } elseif ($home !== false && $home !== '') {
            $candidate = rtrim($home, '/') . '/.cache/voxtex';
        } else {
            $candidate = sys_get_temp_dir() . '/voxtex-state-' . vxt_uid();
        }
    }

    if (vxt_ensure_private_dir($candidate)) {
        $dir = $candidate;
        return $dir;
    }

    // Fallback aman bila folder tujuan dimiliki user lain atau berupa symlink.
    error_log('VoxTex: folder state tidak aman atau tidak dapat dibuat: ' . $candidate);
    $fallback = sys_get_temp_dir() . '/voxtex-state-' . vxt_uid() . '-' . bin2hex(random_bytes(4));
    @mkdir($fallback, 0700, true);
    @chmod($fallback, 0700);
    $dir = $fallback;
    return $dir;
}

function vxt_config_dir(): string
{
    $xdg = getenv('XDG_CONFIG_HOME');
    if ($xdg !== false && $xdg !== '') {
        return rtrim($xdg, '/') . '/voxtex';
    }

    $home = getenv('HOME');
    if ($home !== false && $home !== '') {
        return rtrim($home, '/') . '/.config/voxtex';
    }

    return vxt_state_dir() . '/config';
}

/**
 * Lokasi API key. Default DI LUAR folder proyek.
 */
function vxt_key_file(): string
{
    $env = getenv('VOXTEX_KEY_FILE');
    if ($env !== false && $env !== '') {
        return $env;
    }
    return vxt_config_dir() . '/deepgram_key';
}

function vxt_key_inside_webroot(string $path): bool
{
    $real = realpath($path);
    $root = realpath(dirname(__DIR__));
    if ($real === false || $root === false) {
        return false;
    }
    return str_starts_with($real, $root . DIRECTORY_SEPARATOR);
}

function vxt_is_https(): bool
{
    if (getenv('VOXTEX_FORCE_HTTPS') === '1') {
        return true;
    }
    $https = $_SERVER['HTTPS'] ?? '';
    return $https !== '' && strtolower((string) $https) !== 'off';
}

function vxt_boot_session(): void
{
    if (session_status() === PHP_SESSION_ACTIVE) {
        return;
    }

    session_set_cookie_params([
        'lifetime' => 0,
        'path' => '/',
        'domain' => '',
        'secure' => vxt_is_https(),
        'httponly' => true,
        'samesite' => 'Lax',
    ]);
    @ini_set('session.use_strict_mode', '1');
    @ini_set('session.use_only_cookies', '1');
    @ini_set('session.cookie_httponly', '1');

    session_start();
}

/**
 * Auth hook. Login milik teman kamu cukup mengisi $_SESSION['user_id'].
 */
function vxt_current_user(): ?array
{
    vxt_boot_session();

    $id = $_SESSION['user_id'] ?? null;
    if ($id === null || $id === '' || (is_int($id) && $id <= 0)) {
        return null;
    }

    return [
        'id' => $id,
        'name' => $_SESSION['user_name'] ?? null,
        'email' => $_SESSION['user_email'] ?? null,
    ];
}

function vxt_auth_required(): bool
{
    return getenv('VOXTEX_REQUIRE_AUTH') === '1';
}

function vxt_client_ip(): string
{
    // Sengaja tidak mempercayai X-Forwarded-For.
    return $_SERVER['REMOTE_ADDR'] ?? 'unknown';
}

/**
 * Fixed-window rate limit per IP + bucket.
 *
 * @return array{allowed: bool, remaining: int, retry_after: int}
 */
function vxt_rate_limit(string $bucket = 'default', ?int $max = null, ?int $window = null): array
{
    $max = $max ?? (int) (getenv('VOXTEX_RATE_LIMIT') ?: VXT_RATE_LIMIT_MAX);
    $window = $window ?? (int) (getenv('VOXTEX_RATE_WINDOW') ?: VXT_RATE_LIMIT_WINDOW);

    if ($max <= 0) {
        return ['allowed' => true, 'remaining' => 0, 'retry_after' => 0];
    }

    $dir = vxt_state_dir() . '/ratelimit';
    if (!is_dir($dir)) {
        @mkdir($dir, 0700, true);
    }

    $now = time();
    if (random_int(1, 200) === 1) {
        foreach (glob($dir . '/*.json') ?: [] as $old) {
            if (@filemtime($old) < $now - 3600) {
                @unlink($old);
            }
        }
    }

    $file = $dir . '/' . hash('sha256', $bucket . '|' . vxt_client_ip()) . '.json';
    $fh = @fopen($file, 'c+');
    if ($fh === false) {
        error_log('VoxTex: penyimpanan rate limit tidak bisa dibuka; request diloloskan.');
        return ['allowed' => true, 'remaining' => $max, 'retry_after' => 0];
    }

    flock($fh, LOCK_EX);
    $raw = stream_get_contents($fh);
    $state = is_string($raw) && $raw !== '' ? json_decode($raw, true) : null;
    if (!is_array($state) || !isset($state['reset']) || (int) $state['reset'] <= $now) {
        $state = ['count' => 0, 'reset' => $now + $window];
    }

    $state['count'] = (int) ($state['count'] ?? 0) + 1;
    $allowed = $state['count'] <= $max;
    $retry = max(0, (int) $state['reset'] - $now);

    rewind($fh);
    ftruncate($fh, 0);
    fwrite($fh, (string) json_encode($state));
    fflush($fh);
    flock($fh, LOCK_UN);
    fclose($fh);

    return [
        'allowed' => $allowed,
        'remaining' => max(0, $max - (int) $state['count']),
        'retry_after' => $retry,
    ];
}

/**
 * Deteksi jenis audio dari magic bytes, bukan dari nama file.
 */
function vxt_audio_mime(string $path): ?string
{
    $fh = @fopen($path, 'rb');
    if ($fh === false) {
        return null;
    }
    $head = (string) fread($fh, 16);
    fclose($fh);

    if ($head === '') {
        return null;
    }
    if (str_starts_with($head, "\x1A\x45\xDF\xA3")) {
        return 'audio/webm';
    }
    if (str_starts_with($head, 'OggS')) {
        return 'audio/ogg';
    }
    if (str_starts_with($head, 'RIFF') && substr($head, 8, 4) === 'WAVE') {
        return 'audio/wav';
    }
    if (substr($head, 4, 4) === 'ftyp') {
        return 'audio/mp4';
    }
    if (str_starts_with($head, 'ID3')) {
        return 'audio/mpeg';
    }
    if (strlen($head) >= 2) {
        $b0 = ord($head[0]);
        $b1 = ord($head[1]);
        if ($b0 === 0xFF && ($b1 & 0xE0) === 0xE0) {
            return 'audio/mpeg';
        }
    }

    return null;
}

function vxt_debug_enabled(): bool
{
    return getenv('VOXTEX_DEBUG') !== '0';
}

function vxt_debug_dir(): string
{
    $dir = vxt_state_dir() . '/debug';
    vxt_ensure_private_dir($dir);
    return $dir;
}

function vxt_debug_prune_stale(string $dir): void
{
    $cutoff = time() - VXT_DEBUG_TTL_SECONDS;
    foreach (glob($dir . '/*') ?: [] as $file) {
        if (is_file($file) && !is_link($file) && (@filemtime($file) ?: 0) < $cutoff) {
            @unlink($file);
        }
    }
}

function vxt_debug_save_upload(string $tmpPath, string $mime): void
{
    if (!vxt_debug_enabled()) {
        return;
    }
    $ext = [
        'audio/webm' => 'webm',
        'audio/ogg' => 'ogg',
        'audio/wav' => 'wav',
        'audio/mp4' => 'm4a',
        'audio/mpeg' => 'mp3',
    ][$mime] ?? 'bin';

    $dir = vxt_debug_dir();
    vxt_debug_prune_stale($dir);

    // Hapus rekaman debug lama dari format apa pun agar hanya tersisa yang terbaru.
    foreach (glob($dir . '/last-upload.*') ?: [] as $old) {
        @unlink($old);
    }

    $target = $dir . '/last-upload.' . $ext;
    if (@copy($tmpPath, $target)) {
        @chmod($target, 0600);
    }
}

function vxt_debug_save_response(string $json): void
{
    if (!vxt_debug_enabled()) {
        return;
    }
    $dir = vxt_debug_dir();
    vxt_debug_prune_stale($dir);

    $target = $dir . '/last-response.json';
    if (@file_put_contents($target, $json) !== false) {
        @chmod($target, 0600);
    }
}

function vxt_respond(array $data, int $status = 200): void
{
    http_response_code($status);
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}
