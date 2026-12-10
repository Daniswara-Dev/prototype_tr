<?php
declare(strict_types=1);

require_once __DIR__ . '/lib/guard.php';

header('Content-Type: application/json; charset=utf-8');
header('X-Content-Type-Options: nosniff');
header('Cache-Control: no-store');
header('Referrer-Policy: no-referrer');

$action = isset($_GET['action']) && is_string($_GET['action']) ? $_GET['action'] : '';

if ($_SERVER['REQUEST_METHOD'] === 'POST' && $action === 'logout') {
    vxt_boot_session();
    $_SESSION = [];
    if (ini_get('session.use_cookies')) {
        $params = session_get_cookie_params();
        setcookie(session_name(), '', [
            'expires' => time() - 42000,
            'path' => $params['path'],
            'domain' => $params['domain'],
            'secure' => (bool) $params['secure'],
            'httponly' => (bool) $params['httponly'],
            'samesite' => 'Lax',
        ]);
    }
    session_destroy();
    vxt_respond(['success' => true, 'authenticated' => false, 'message' => 'Sesi berakhir.']);
}

if ($_SERVER['REQUEST_METHOD'] !== 'GET') {
    vxt_respond(['error' => 'Metode tidak diizinkan'], 405);
}

$user = vxt_current_user();
vxt_respond([
    'success' => true,
    'authenticated' => $user !== null,
    'user' => $user,
]);
