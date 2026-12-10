<?php
declare(strict_types=1);

require_once dirname(__DIR__) . '/lib/guard.php';

header('Content-Type: application/json; charset=utf-8');
header('X-Content-Type-Options: nosniff');
header('Cache-Control: no-store');
header('Referrer-Policy: no-referrer');

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    vxt_respond(['error' => 'Metode tidak diizinkan'], 405);
}

// Tolak POST lintas situs dari browser (kuota abuse via form orang lain).
$origin = (string) ($_SERVER['HTTP_ORIGIN'] ?? '');
if ($origin !== '') {
    $originHost = parse_url($origin, PHP_URL_HOST);
    $requestHost = parse_url('http://' . (string) ($_SERVER['HTTP_HOST'] ?? ''), PHP_URL_HOST);
    if (!is_string($originHost) || !is_string($requestHost) || strcasecmp($originHost, $requestHost) !== 0) {
        vxt_respond(['error' => 'Origin tidak diizinkan'], 403);
    }
}

// Auth hook: cek sebelum rate limit 'record' agar request tanpa login
// tidak menghabiskan kuota pengguna yang sudah login.
if (vxt_auth_required() && vxt_current_user() === null) {
    $unauthLimit = vxt_rate_limit('record-unauth');
    if (!$unauthLimit['allowed']) {
        header('Retry-After: ' . $unauthLimit['retry_after']);
        vxt_respond(['error' => 'Terlalu banyak permintaan. Coba lagi dalam ' . $unauthLimit['retry_after'] . ' detik.'], 429);
    }
    vxt_respond(['error' => 'Silakan masuk terlebih dahulu.'], 401);
}

$limit = vxt_rate_limit('record');
if (!$limit['allowed']) {
    header('Retry-After: ' . $limit['retry_after']);
    vxt_respond(['error' => 'Terlalu banyak permintaan. Coba lagi dalam ' . $limit['retry_after'] . ' detik.'], 429);
}

$keyFile = vxt_key_file();
if (!is_file($keyFile)) {
    vxt_respond([
        'error' => 'API key tidak ditemukan. Set VOXTEX_KEY_FILE atau simpan di ~/.config/voxtex/deepgram_key.',
    ], 500);
}
if (vxt_key_inside_webroot($keyFile)) {
    vxt_respond(['error' => 'API key berada di folder publik. Pindahkan ke luar folder proyek.'], 500);
}

$key = trim((string) @file_get_contents($keyFile));
if ($key === '') {
    vxt_respond(['error' => 'API key kosong'], 500);
}

$upload = $_FILES['audio'] ?? null;
if (!is_array($upload)) {
    vxt_respond(['error' => 'Upload audio gagal'], 400);
}

$uploadError = $upload['error'] ?? UPLOAD_ERR_NO_FILE;
if ($uploadError === UPLOAD_ERR_INI_SIZE || $uploadError === UPLOAD_ERR_FORM_SIZE) {
    vxt_respond(['error' => 'Audio melebihi batas server. Naikkan upload_max_filesize/post_max_size.'], 413);
}
if ($uploadError === UPLOAD_ERR_NO_FILE) {
    vxt_respond(['error' => 'File audio tidak dikirim'], 400);
}
if ($uploadError !== UPLOAD_ERR_OK) {
    vxt_respond(['error' => 'Upload audio gagal'], 400);
}

$tmpPath = $upload['tmp_name'] ?? '';
if ($tmpPath === '' || !is_uploaded_file($tmpPath)) {
    vxt_respond(['error' => 'Upload tidak valid'], 400);
}

$size = (int) @filesize($tmpPath);
if ($size <= 0) {
    vxt_respond(['error' => 'File audio kosong'], 400);
}
if ($size > VXT_MAX_AUDIO_BYTES) {
    vxt_respond(['error' => 'Audio terlalu besar. Maksimal 3 menit.'], 413);
}

$mime = vxt_audio_mime($tmpPath);
if ($mime === null) {
    vxt_respond(['error' => 'Format bukan audio yang didukung (webm, ogg, wav, m4a, mp3).'], 415);
}

// Debug privat, tidak di folder publik.
vxt_debug_save_upload($tmpPath, $mime);

$endpoint = getenv('VOXTEX_DEEPGRAM_URL');
if ($endpoint === false || $endpoint === '') {
    $endpoint = 'https://api.deepgram.com/v1/listen?model=nova-3&language=id&diarize_model=latest&utterances=true&smart_format=true';
}

$payload = (string) file_get_contents($tmpPath);
$ch = curl_init($endpoint);
curl_setopt_array($ch, [
    CURLOPT_POST => true,
    CURLOPT_POSTFIELDS => $payload,
    CURLOPT_HTTPHEADER => [
        'Authorization: Token ' . $key,
        'Content-Type: ' . $mime,
    ],
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_TIMEOUT => 120,
    CURLOPT_CONNECTTIMEOUT => 15,
]);

$result = curl_exec($ch);
$curlError = curl_error($ch);
$status = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);

if ($result === false) {
    error_log('VoxTex: Deepgram tidak bisa dihubungi: ' . $curlError);
    vxt_respond(['error' => 'Gagal menghubungi layanan transkripsi.'], 502);
}

vxt_debug_save_response((string) $result);

$data = json_decode((string) $result, true);
if (!is_array($data)) {
    error_log('VoxTex: respons Deepgram bukan JSON (HTTP ' . $status . ').');
    vxt_respond(['error' => 'Respons layanan transkripsi tidak valid.'], 502);
}

if ($status < 200 || $status >= 300) {
    $detail = is_string($data['err_msg'] ?? null) ? $data['err_msg'] : 'tanpa detail';
    error_log('VoxTex: Deepgram menolak (HTTP ' . $status . '): ' . $detail);
    vxt_respond(['error' => 'Layanan transkripsi menolak permintaan.'], 502);
}

$alt = $data['results']['channels'][0]['alternatives'][0] ?? [];
$wordRows = is_array($alt['words'] ?? null) ? $alt['words'] : [];

$segments = [];
foreach ($wordRows as $word) {
    if (!is_array($word)) {
        continue;
    }
    $speaker = $word['speaker'] ?? null;
    $segments[] = [
        'text' => $word['punctuated_word'] ?? $word['word'] ?? '',
        'speaker' => $speaker,
        'speaker_confidence' => $word['speaker_confidence'] ?? null,
        'label' => $speaker === null ? 'Pembicara belum dikenali' : 'Pembicara ' . ((int) $speaker + 1),
        'start' => $word['start'] ?? 0,
        'end' => $word['end'] ?? 0,
    ];
}

$speakerIds = array_values(array_unique(array_filter(
    array_column($segments, 'speaker'),
    static fn ($value) => $value !== null
)));
sort($speakerIds);

$utterances = is_array($data['results']['utterances'] ?? null) ? $data['results']['utterances'] : [];
$utteranceSpeakers = array_values(array_unique(array_filter(
    array_column($utterances, 'speaker'),
    static fn ($value) => $value !== null
)));
sort($utteranceSpeakers);

vxt_respond([
    'success' => true,
    'transcript' => $alt['transcript'] ?? '',
    'speaker_ids' => $speakerIds,
    'speaker_count' => count($speakerIds),
    'word_count' => count($wordRows),
    'diarize_info' => $data['metadata']['diarize_info'] ?? null,
    'utterances' => $utterances,
    'utterance_count' => count($utterances),
    'utterance_speakers' => $utteranceSpeakers,
    'segments' => $segments,
]);
