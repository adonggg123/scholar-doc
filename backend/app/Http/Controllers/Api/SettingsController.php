<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Services\SchemaRegistry;
use App\Services\SystemSettingsService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

class SettingsController extends Controller
{
    public function __construct(
        private readonly SystemSettingsService $settings,
    ) {
    }

    public function publicStats(): JsonResponse
    {
        try {
            $count = DB::table('student_grantees')->count();
            return response()->json([
                'success' => true,
                'activeScholars' => $count,
                'timestamp' => now()->utc()->toIso8601String(),
            ], 200, ['Cache-Control' => 'no-cache']);
        } catch (\Throwable $e) {
            return response()->json(['success' => false, 'error' => $e->getMessage(), 'activeScholars' => 0], 500);
        }
    }

    public function publicScholarships(): JsonResponse
    {
        try {
            $rows = DB::table('scholarships')
                ->orderBy('name', 'asc')
                ->get()
                ->map(fn ($r) => SchemaRegistry::serializeRow('scholarships', $r))
                ->values()
                ->all();
            return response()->json(['success' => true, 'scholarships' => $rows]);
        } catch (\Throwable $e) {
            return response()->json(['success' => false, 'error' => $e->getMessage(), 'scholarships' => []], 500);
        }
    }

    public function currentAcademicTerm(): JsonResponse
    {
        return response()->json($this->settings->getAcademicTerm(), 200, [
            'Cache-Control' => 'no-store, no-cache, must-revalidate',
        ]);
    }

    public function updateAcademicTerm(Request $request): JsonResponse
    {
        $ay = trim((string) $request->input('academicYear', ''));
        $sem = trim((string) $request->input('semester', ''));
        if ($ay === '' || $sem === '') {
            return response()->json(['success' => false, 'error' => 'academicYear and semester are required.'], 400);
        }

        $res = $this->settings->updateAcademicTerm($ay, $sem, $request->input('updated_at'));
        return response()->json($res);
    }

    public function getAppearance(): JsonResponse
    {
        $app = $this->settings->getAppearance();
        return response()->json([
            'success' => true,
            'appearance' => $app,
            'banners' => $app['banners'] ?? [],
        ]);
    }

    public function updateAppearance(Request $request): JsonResponse
    {
        $updates = $request->all();
        $merged = $this->settings->saveAppearance($updates);
        return response()->json(['success' => true, 'appearance' => $merged, 'banners' => $merged['banners'] ?? []]);
    }

    public function getBanners(Request $request): JsonResponse
    {
        $app = $this->settings->getAppearance();
        $banners = $app['banners'] ?? [];
        if ($request->query('active') === 'true') {
            $banners = array_values(array_filter($banners, fn ($b) => ($b['active'] ?? true) !== false));
        }
        return response()->json(['success' => true, 'banners' => $banners]);
    }

    private function saveBannerImageToDisk(string $base64Data, string $filenameBase): ?string
    {
        $ext = 'jpg';
        $raw = trim($base64Data);
        if (preg_match('/^data:image\/([a-z0-9+.-]+);base64,/i', $raw, $m)) {
            $ext = strtolower($m[1]);
            if ($ext === 'jpeg') {
                $ext = 'jpg';
            }
            $raw = substr($raw, strlen($m[0]));
        }
        $binary = base64_decode($raw, true);
        if ($binary === false || strlen($binary) === 0) {
            return null;
        }

        $filename = "{$filenameBase}.{$ext}";
        $root = config('scholardoc.web_root');
        $dirs = [
            $root . DIRECTORY_SEPARATOR . 'assets' . DIRECTORY_SEPARATOR . 'banners',
            $root . DIRECTORY_SEPARATOR . 'student_web' . DIRECTORY_SEPARATOR . 'assets' . DIRECTORY_SEPARATOR . 'banners',
            $root . DIRECTORY_SEPARATOR . 'superadmin_web' . DIRECTORY_SEPARATOR . 'assets' . DIRECTORY_SEPARATOR . 'banners',
        ];
        foreach ($dirs as $dir) {
            if (!is_dir($dir)) {
                @mkdir($dir, 0775, true);
            }
            @file_put_contents($dir . DIRECTORY_SEPARATOR . $filename, $binary);
        }

        return "/assets/banners/{$filename}";
    }

    public function createBanner(Request $request): JsonResponse
    {
        $image = (string) $request->input('image', '');
        if ($image === '') {
            return response()->json(['success' => false, 'error' => 'No image provided.'], 400);
        }

        $id = 'banner_' . ((int) round(microtime(true) * 1000));
        $url = $this->saveBannerImageToDisk($image, $id);
        if (!$url) {
            return response()->json(['success' => false, 'error' => 'Invalid base64 image data.'], 400);
        }

        $app = $this->settings->getAppearance();
        $banners = $app['banners'] ?? [];
        $banner = [
            'id' => $id,
            'imageUrl' => $url,
            'order' => count($banners) + 1,
            'active' => $request->input('active', true) !== false,
            'createdAt' => now()->utc()->toIso8601String(),
        ];
        $banners[] = $banner;
        $this->settings->saveAppearance(['banners' => $banners]);

        return response()->json(['success' => true, 'banner' => $banner, 'banners' => $banners], 201);
    }

    public function updateBanner(Request $request, ?string $id = null): JsonResponse
    {
        $targetId = trim((string) ($id ?? $request->input('id', '')));
        if ($targetId === '') {
            return response()->json(['success' => false, 'error' => 'Banner ID is required.'], 400);
        }

        $app = $this->settings->getAppearance();
        $banners = $app['banners'] ?? [];
        $foundIdx = null;
        foreach ($banners as $idx => $b) {
            if (($b['id'] ?? '') === $targetId) {
                $foundIdx = $idx;
                break;
            }
        }

        if ($foundIdx === null) {
            return response()->json(['success' => false, 'error' => 'Banner not found.'], 404);
        }

        if ($request->filled('image')) {
            $url = $this->saveBannerImageToDisk((string) $request->input('image'), $targetId . '_' . time());
            if ($url) {
                $banners[$foundIdx]['imageUrl'] = $url;
            }
        }
        if ($request->has('active')) {
            $banners[$foundIdx]['active'] = (bool) $request->input('active');
        }
        if ($request->has('order')) {
            $banners[$foundIdx]['order'] = (int) $request->input('order');
        }
        $banners[$foundIdx]['updatedAt'] = now()->utc()->toIso8601String();

        $this->settings->saveAppearance(['banners' => $banners]);
        return response()->json(['success' => true, 'banner' => $banners[$foundIdx], 'banners' => $banners]);
    }

    public function deleteBanner(Request $request, ?string $id = null): JsonResponse
    {
        $targetId = trim((string) ($id ?? $request->input('id', '')));
        if ($targetId === '') {
            return response()->json(['success' => false, 'error' => 'Banner ID is required.'], 400);
        }

        $app = $this->settings->getAppearance();
        $banners = $app['banners'] ?? [];
        $remaining = [];
        $found = false;
        foreach ($banners as $b) {
            if (($b['id'] ?? '') === $targetId) {
                $found = true;
                continue;
            }
            $remaining[] = $b;
        }
        if (!$found) {
            return response()->json(['success' => false, 'error' => 'Banner not found.'], 404);
        }

        foreach ($remaining as $i => &$b) {
            $b['order'] = $i + 1;
        }
        unset($b);

        $this->settings->saveAppearance(['banners' => $remaining]);
        return response()->json(['success' => true, 'banners' => $remaining]);
    }

    public function reorderBanners(Request $request): JsonResponse
    {
        $orderIds = $request->input('order');
        if (!is_array($orderIds)) {
            return response()->json(['success' => false, 'error' => 'Order must be an array of banner IDs.'], 400);
        }

        $app = $this->settings->getAppearance();
        $banners = $app['banners'] ?? [];
        $byId = [];
        foreach ($banners as $b) {
            $byId[$b['id']] = $b;
        }

        $ordered = [];
        foreach ($orderIds as $bid) {
            if (isset($byId[$bid])) {
                $ordered[] = $byId[$bid];
                unset($byId[$bid]);
            }
        }
        foreach ($byId as $leftover) {
            $ordered[] = $leftover;
        }
        foreach ($ordered as $i => &$b) {
            $b['order'] = $i + 1;
        }
        unset($b);

        $this->settings->saveAppearance(['banners' => $ordered]);
        return response()->json(['success' => true, 'banners' => $ordered]);
    }

    public function resetBanners(): JsonResponse
    {
        $defaults = $this->settings->defaultBanners();
        $this->settings->saveAppearance(['banners' => $defaults]);
        return response()->json(['success' => true, 'banners' => $defaults]);
    }

    public function getNotificationPreferences(): JsonResponse
    {
        return response()->json([
            'success' => true,
            'key' => 'notification_preferences',
            'value' => $this->settings->getNotificationPreferences(),
        ]);
    }

    public function updateNotificationPreferences(Request $request): JsonResponse
    {
        $value = is_array($request->input('value')) ? $request->input('value') : $request->all();
        $saved = $this->settings->saveNotificationPreferences([
            'email_notifications' => (bool) ($value['email_notifications'] ?? true),
            'sms_alerts' => (bool) ($value['sms_alerts'] ?? false),
        ]);
        return response()->json(['success' => true, 'key' => 'notification_preferences', 'value' => $saved]);
    }
}
