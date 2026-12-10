<?php
declare(strict_types=1);

/**
 * Router untuk `php -S`. Tanpa ini, server bawaan PHP menyajikan file titik
 * seperti .git/ dan .deepgram_key ke siapa pun yang bisa menjangkau port.
 */

$uri = (string) ($_SERVER['REQUEST_URI'] ?? '/');
$path = explode('?', $uri, 2)[0];
$path = rawurldecode($path);
$path = preg_replace('#/+#', '/', $path) ?? '/';

// Blokir file/folder tersembunyi dan folder internal, termasuk variasi //.git.
$blocked = $path !== '/' && preg_match('#(^|/)(?:\.[^/]*|debug-[^/]*|tests|scripts|lib)(/|$)#', $path) === 1;

if ($blocked) {
    http_response_code(404);
    header('Content-Type: text/plain; charset=utf-8');
    echo 'Not Found';
    return true;
}

// Biarkan server bawaan yang menangani file/eksekusi PHP.
return false;
