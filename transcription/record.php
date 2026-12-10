<?php
header('Content-Type: application/json; charset=utf-8');

function response($data, $status = 200) {
    http_response_code($status);
    echo json_encode($data, JSON_UNESCAPED_UNICODE);
    exit;
}

$projectRoot = dirname(__DIR__);
$keyFile = is_file($projectRoot . '/.deepgram_key')
    ? $projectRoot . '/.deepgram_key'
    : __DIR__ . '/.deepgram_key';

if (!is_file($keyFile)) {
    response(['error' => 'API Key tidak ditemukan'], 500);
}

$key = trim(file_get_contents($keyFile));

if ($key === '') {
    response(['error' => 'API Key kosong'], 500);
}

if (!isset($_FILES['audio']) || $_FILES['audio']['error'] !== UPLOAD_ERR_OK) {
    response(['error' => 'Upload audio gagal'], 400);
}

$debugFile = $projectRoot . '/debug-last-upload.webm';
if (!copy($_FILES['audio']['tmp_name'], $debugFile)) {
    response(['error' => 'Gagal menyimpan audio diagnostik'], 500);
}

$ch = curl_init('https://api.deepgram.com/v1/listen?model=nova-3&language=id&diarize_model=latest&utterances=true&smart_format=true');

curl_setopt_array($ch, [
    CURLOPT_POST => true,
    CURLOPT_POSTFIELDS => file_get_contents($_FILES['audio']['tmp_name']),
    CURLOPT_HTTPHEADER => [
        'Authorization: Token ' . $key,
        'Content-Type: application/octet-stream'
    ],
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_TIMEOUT => 120
]);

$result = curl_exec($ch);
$error = curl_error($ch);
$status = curl_getinfo($ch, CURLINFO_HTTP_CODE);

if ($result === false) {
    response(['error' => $error], 502);
}

file_put_contents($projectRoot . '/debug-last-response.json', $result);
$data = json_decode($result, true);

if ($status < 200 || $status >= 300) {
    response(['error' => $data['err_msg'] ?? 'Deepgram gagal'], 502);
}

$alt = $data['results']['channels'][0]['alternatives'][0] ?? [];
$segments = [];
$wordRows = $alt['words'] ?? [];
$wordSpeakerSample = array_map(
    fn($w) => $w['speaker'] ?? null,
    array_slice($wordRows, 0, 12)
);

foreach ($wordRows as $word) {
    $speaker = $word['speaker'] ?? null;
    $segments[] = [
        'text' => $word['punctuated_word'] ?? $word['word'],
        'speaker' => $speaker,
        'speaker_confidence' => $word['speaker_confidence'] ?? null,
        'label' => $speaker === null ? 'Pembicara belum dikenali' : 'Pembicara ' . ($speaker + 1),
        'start' => $word['start'] ?? 0,
        'end' => $word['end'] ?? 0
    ];
}

$speakerIds = array_values(array_unique(array_filter(
    array_column($segments, 'speaker'),
    fn($v) => $v !== null
)));
sort($speakerIds);

$utterances = $data['results']['utterances'] ?? [];
$utteranceSpeakers = array_values(array_unique(array_filter(
    array_column($utterances, 'speaker'),
    fn($v) => $v !== null
)));
sort($utteranceSpeakers);

response([
    'success' => true,
    'transcript' => $alt['transcript'] ?? '',
    'speaker_ids' => $speakerIds,
    'speaker_count' => count($speakerIds),
    'word_count' => count($wordRows),
    'word_speaker_sample' => $wordSpeakerSample,
    'alternative_keys' => array_keys($alt),
    'results_keys' => array_keys($data['results'] ?? []),
    'diarize_info' => $data['metadata']['diarize_info'] ?? null,
    'utterances' => $utterances,
    'utterance_count' => count($utterances),
    'utterance_speakers' => $utteranceSpeakers,
    'segments' => $segments
]);
?>
