<?php

namespace App\Http\Controllers;

use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

class WebPortalController extends Controller
{
    private const MIME_TYPES = [
        'html' => 'text/html; charset=utf-8',
        'css' => 'text/css; charset=utf-8',
        'js' => 'application/javascript; charset=utf-8',
        'mjs' => 'application/javascript; charset=utf-8',
        'json' => 'application/json; charset=utf-8',
        'png' => 'image/png',
        'jpg' => 'image/jpeg',
        'jpeg' => 'image/jpeg',
        'gif' => 'image/gif',
        'svg' => 'image/svg+xml',
        'ico' => 'image/x-icon',
        'woff' => 'font/woff',
        'woff2' => 'font/woff2',
        'ttf' => 'font/ttf',
        'eot' => 'application/vnd.ms-fontobject',
        'webp' => 'image/webp',
        'pdf' => 'application/pdf',
        'xlsx' => 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'xls' => 'application/vnd.ms-excel',
    ];

    private const ALLOWED_ROOT_FILES = [
        'index.html',
        'login.html',
        'otp.html',
        'sw.js',
        'app_logo3.png',
        'app_logo5.png',
        'favicon.png',
        'campus_bg.jpg',
        'ustp_imag.jpg',
        '0_Annex 5 - TES New Billing Form (1).xlsx',
        'Annex 5-TES New Form 2.xlsx',
    ];

    private const ALLOWED_DIRS = [
        'student_web',
        'admin_web',
        'superadmin_web',
        'assets',
    ];

    public function downloadApk(): Response
    {
        $apkUrl = (string) config('scholardoc.app_download_url');
        return redirect()->away($apkUrl, 302, [
            'Content-Disposition' => 'attachment; filename="ScholarDoc.apk"',
            'Content-Type' => 'application/vnd.android.package-archive',
        ]);
    }

    public function serve(Request $request, string $any = ''): Response
    {
        $urlPath = '/' . ltrim(rawurldecode($any), '/');
        $root = config('scholardoc.web_root');

        // 1. Clean portal route aliases (matching vercel.json & server.js)
        if ($urlPath === '/' || $urlPath === '/index.html' || $urlPath === '/landing' || $urlPath === '/landing.html') {
            return $this->sendFile($root . DIRECTORY_SEPARATOR . 'student_web' . DIRECTORY_SEPARATOR . 'landing.html');
        }
        if ($urlPath === '/login') {
            return redirect('/login.html');
        }
        if ($urlPath === '/login.html') {
            return $this->sendFile($root . DIRECTORY_SEPARATOR . 'login.html');
        }
        if ($urlPath === '/otp' || $urlPath === '/otp.html') {
            return $this->sendFile($root . DIRECTORY_SEPARATOR . 'otp.html');
        }
        if ($urlPath === '/download' || $urlPath === '/download.html') {
            return $this->sendFile($root . DIRECTORY_SEPARATOR . 'student_web' . DIRECTORY_SEPARATOR . 'download.html');
        }
        if ($urlPath === '/student' || $urlPath === '/dashboard') {
            return redirect('/student_web/dashboard.html');
        }
        if ($urlPath === '/admin') {
            return redirect('/admin_web/admin.html');
        }
        if ($urlPath === '/superadmin') {
            return redirect('/superadmin_web/superadmin.html');
        }
        if ($urlPath === '/admin_web/login.html' || $urlPath === '/superadmin_web/login.html') {
            return redirect('/login.html');
        }

        // Prevent path traversal and block server/env/test files
        $rel = ltrim(str_replace('\\', '/', $urlPath), '/');
        $baseName = strtolower(basename($rel));
        if (
            $rel === ''
            || str_contains($rel, '..')
            || str_starts_with($rel, '.')
            || in_array($baseName, ['server.js', '.env', 'scratch_test.js', 'test_schema.js', 'composer.json', 'package.json'], true)
        ) {
            abort(404);
        }

        // 2. Serve /js/laravel-client.js from backend/public/js/laravel-client.js
        if ($rel === 'js/laravel-client.js') {
            $adapter = public_path('js/laravel-client.js');
            if (file_exists($adapter)) {
                return $this->sendFile($adapter);
            }
        }

        // 3. Direct allowed root files
        if (in_array($rel, self::ALLOWED_ROOT_FILES, true)) {
            $candidate = $root . DIRECTORY_SEPARATOR . $rel;
            if (is_file($candidate)) {
                return $this->sendFile($candidate);
            }
        }

        // 4. Direct allowed portal/asset directories
        $firstSegment = explode('/', $rel)[0];
        if (in_array($firstSegment, self::ALLOWED_DIRS, true)) {
            $candidate = $this->safeJoin($root, $rel);
            if ($candidate && is_file($candidate)) {
                return $this->sendFile($candidate);
            }
        }

        // 5. Universal /assets/ fallback (mirrors server.js line 83)
        if (str_contains($urlPath, '/assets/')) {
            $assetRel = ltrim(substr($urlPath, strpos($urlPath, '/assets/')), '/');
            $candidate = $this->safeJoin($root, $assetRel);
            if ($candidate && is_file($candidate)) {
                return $this->sendFile($candidate);
            }
        }

        // 6. Fallback search inside superadmin_web -> admin_web -> student_web (mirrors server.js lines 92-107, e.g. /style.css)
        foreach (['superadmin_web', 'admin_web', 'student_web'] as $portalDir) {
            $candidate = $this->safeJoin($root . DIRECTORY_SEPARATOR . $portalDir, $rel);
            if ($candidate && is_file($candidate)) {
                return $this->sendFile($candidate);
            }
        }

        abort(404);
    }

    private function safeJoin(string $baseDir, string $rel): ?string
    {
        $realBase = realpath($baseDir);
        if (!$realBase) {
            return null;
        }
        $target = $realBase . DIRECTORY_SEPARATOR . str_replace('/', DIRECTORY_SEPARATOR, $rel);
        $realTarget = realpath($target);
        if (!$realTarget) {
            return null;
        }
        $normBase = rtrim(strtolower($realBase), DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR;
        if (!str_starts_with(strtolower($realTarget), $normBase)) {
            return null;
        }
        return $realTarget;
    }

    private function sendFile(string $filePath): Response
    {
        if (!is_file($filePath)) {
            abort(404);
        }
        $ext = strtolower(pathinfo($filePath, PATHINFO_EXTENSION));
        $mime = self::MIME_TYPES[$ext] ?? 'application/octet-stream';

        return response()->file($filePath, [
            'Content-Type' => $mime,
            'Cache-Control' => 'no-cache',
            'Access-Control-Allow-Origin' => '*',
        ]);
    }
}
