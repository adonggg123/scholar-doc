<?php

namespace App\Services;

use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;

class SystemSettingsService
{
    public const ACTIVE_TERM_NOTIF_STUDENT_ID = 'admin_active_academic_term';

    public function defaultBanners(): array
    {
        return [
            [
                'id' => 'banner_1',
                'imageUrl' => 'assets/Slide_image1.jpg',
                'order' => 1,
                'active' => true,
                'createdAt' => '2026-11-05T06:52:07.045Z',
            ],
            [
                'id' => 'banner_2',
                'imageUrl' => 'assets/Slide_image2.jpg',
                'order' => 2,
                'active' => true,
                'createdAt' => '2026-11-05T06:52:07.045Z',
            ],
            [
                'id' => 'banner_3',
                'imageUrl' => 'assets/slide_image3.jpg',
                'order' => 3,
                'active' => true,
                'createdAt' => '2026-11-05T06:52:07.045Z',
            ],
        ];
    }

    public function defaultAppearance(): array
    {
        return [
            'themeMode' => 'light',
            'systemDefaultMode' => 'light',
            'highContrast' => false,
            'allowUserOverride' => true,
            'banners' => $this->defaultBanners(),
        ];
    }

    public function getSetting(string $key, mixed $default = null): mixed
    {
        try {
            $raw = DB::table('system_settings')->where('key', $key)->value('value');
            if ($raw !== null && $raw !== '') {
                $decoded = json_decode($raw, true);
                if (json_last_error() === JSON_ERROR_NONE) {
                    return $decoded;
                }
            }
        } catch (\Throwable) {
        }
        return $default;
    }

    public function setSetting(string $key, mixed $value): void
    {
        $now = now()->utc()->format('Y-m-d H:i:s');
        $encoded = json_encode($value, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        DB::table('system_settings')->updateOrInsert(
            ['key' => $key],
            ['value' => $encoded, 'updated_at' => $now, 'created_at' => $now]
        );
        SchemaRegistry::recordRealtimeEvent('system_settings', 'UPDATE', $key, ['key' => $key, 'value' => $value]);
    }

    public function readLocalJsonFile(): array
    {
        $path = config('scholardoc.web_root') . DIRECTORY_SEPARATOR . 'system_settings.json';
        if (file_exists($path)) {
            $decoded = json_decode((string) file_get_contents($path), true);
            if (is_array($decoded)) {
                return $decoded;
            }
        }
        return [];
    }

    public function writeLocalJsonFile(array $merged): void
    {
        $path = config('scholardoc.web_root') . DIRECTORY_SEPARATOR . 'system_settings.json';
        try {
            @file_put_contents($path, json_encode($merged, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES));
        } catch (\Throwable) {
        }
    }

    public function getAcademicTerm(): array
    {
        $local = $this->readLocalJsonFile();
        $dbTerm = $this->getSetting('academic_term');

        // Also check notifications sentinel row (admin_active_academic_term) for backward compatibility
        $notifTerm = null;
        try {
            $notif = DB::table('notifications')
                ->where('studentId', self::ACTIVE_TERM_NOTIF_STUDENT_ID)
                ->orderByDesc('timestamp')
                ->first();
            if ($notif && !empty($notif->message)) {
                $parsed = json_decode($notif->message, true);
                if (is_array($parsed) && !empty($parsed['academicYear'])) {
                    $notifTerm = $parsed;
                }
            }
        } catch (\Throwable) {
        }

        // Pick newest between dbTerm, notifTerm, local json
        $candidates = [];
        if (is_array($dbTerm) && !empty($dbTerm['academicYear'] ?? $dbTerm['academic_year'] ?? null)) {
            $candidates[] = [
                'academicYear' => $dbTerm['academicYear'] ?? $dbTerm['academic_year'],
                'semester' => $dbTerm['semester'] ?? config('scholardoc.default_semester'),
                'updated_at' => $dbTerm['updated_at'] ?? null,
            ];
        }
        if ($notifTerm) {
            $candidates[] = [
                'academicYear' => $notifTerm['academicYear'],
                'semester' => $notifTerm['semester'] ?? config('scholardoc.default_semester'),
                'updated_at' => $notifTerm['updated_at'] ?? null,
            ];
        }
        if (!empty($local['academicYear'])) {
            $candidates[] = [
                'academicYear' => $local['academicYear'],
                'semester' => $local['semester'] ?? config('scholardoc.default_semester'),
                'updated_at' => $local['term_updated_at'] ?? $local['updated_at'] ?? null,
            ];
        }

        $best = [
            'academicYear' => config('scholardoc.default_academic_year', '2026-2027'),
            'semester' => config('scholardoc.default_semester', '1st Semester'),
            'updated_at' => null,
        ];
        $bestTs = -1;
        foreach ($candidates as $c) {
            $ts = !empty($c['updated_at']) ? (strtotime((string) $c['updated_at']) ?: 0) : 0;
            if ($ts >= $bestTs) {
                $bestTs = $ts;
                $best = $c;
            }
        }

        $best['displayString'] = "AY {$best['academicYear']} • {$best['semester']}";
        return $best;
    }

    public function updateAcademicTerm(string $academicYear, string $semester, ?string $updatedAt = null): array
    {
        $tsIso = $updatedAt ?: now()->utc()->toIso8601String();
        $payload = [
            'academicYear' => trim($academicYear),
            'academic_year' => trim($academicYear),
            'semester' => trim($semester),
            'updated_at' => $tsIso,
        ];

        $this->setSetting('academic_term', $payload);

        // Mirror to notifications sentinel row so existing web listeners stay 100% synced
        $msgJson = json_encode([
            'academicYear' => $payload['academicYear'],
            'semester' => $payload['semester'],
            'updated_at' => $tsIso,
        ]);
        $nowDb = now()->utc()->format('Y-m-d H:i:s');
        try {
            $existing = DB::table('notifications')
                ->where('studentId', self::ACTIVE_TERM_NOTIF_STUDENT_ID)
                ->first();
            if ($existing) {
                DB::table('notifications')->where('id', $existing->id)->update([
                    'message' => $msgJson,
                    'timestamp' => $nowDb,
                ]);
                SchemaRegistry::recordRealtimeEvent('notifications', 'UPDATE', $existing->id, [
                    'id' => $existing->id,
                    'studentId' => self::ACTIVE_TERM_NOTIF_STUDENT_ID,
                    'title' => 'ACTIVE_ACADEMIC_TERM',
                    'message' => $msgJson,
                    'type' => 'system_activity',
                    'isRead' => true,
                    'timestamp' => $tsIso,
                ]);
            } else {
                $nid = (string) Str::uuid();
                DB::table('notifications')->insert([
                    'id' => $nid,
                    'studentId' => self::ACTIVE_TERM_NOTIF_STUDENT_ID,
                    'title' => 'ACTIVE_ACADEMIC_TERM',
                    'message' => $msgJson,
                    'type' => 'system_activity',
                    'isRead' => 1,
                    'timestamp' => $nowDb,
                ]);
                SchemaRegistry::recordRealtimeEvent('notifications', 'INSERT', $nid, [
                    'id' => $nid,
                    'studentId' => self::ACTIVE_TERM_NOTIF_STUDENT_ID,
                    'title' => 'ACTIVE_ACADEMIC_TERM',
                    'message' => $msgJson,
                    'type' => 'system_activity',
                    'isRead' => true,
                    'timestamp' => $tsIso,
                ]);
            }
        } catch (\Throwable) {
        }

        // Mirror to local system_settings.json
        $local = $this->readLocalJsonFile();
        $local['academicYear'] = $payload['academicYear'];
        $local['semester'] = $payload['semester'];
        $local['term_updated_at'] = $tsIso;
        $local['updated_at'] = $tsIso;
        if (!isset($local['appearance'])) {
            $local['appearance'] = $this->getAppearance();
        }
        $this->writeLocalJsonFile($local);

        return [
            'success' => true,
            'academicYear' => $payload['academicYear'],
            'semester' => $payload['semester'],
            'updated_at' => $tsIso,
            'displayString' => "AY {$payload['academicYear']} • {$payload['semester']}",
        ];
    }

    public function getAppearance(): array
    {
        $dbApp = $this->getSetting('appearance');
        $local = $this->readLocalJsonFile();
        $defaults = $this->defaultAppearance();

        $app = is_array($dbApp) ? $dbApp : (is_array($local['appearance'] ?? null) ? $local['appearance'] : $defaults);
        $merged = array_merge($defaults, $app);
        if (!is_array($merged['banners'] ?? null)) {
            $merged['banners'] = $this->defaultBanners();
        }
        return $merged;
    }

    public function saveAppearance(array $updates): array
    {
        $current = $this->getAppearance();
        $merged = array_merge($current, $updates);
        if (!is_array($merged['banners'] ?? null)) {
            $merged['banners'] = $current['banners'] ?? $this->defaultBanners();
        }
        $this->setSetting('appearance', $merged);

        $local = $this->readLocalJsonFile();
        $local['appearance'] = $merged;
        $local['updated_at'] = now()->utc()->toIso8601String();
        $this->writeLocalJsonFile($local);

        return $merged;
    }

    public function getNotificationPreferences(): array
    {
        $prefs = $this->getSetting('notification_preferences');
        if (!is_array($prefs)) {
            return [
                'email_notifications' => true,
                'sms_alerts' => false,
            ];
        }
        return $prefs;
    }

    public function saveNotificationPreferences(array $prefs): array
    {
        $prefs['updated_at'] = now()->utc()->toIso8601String();
        $this->setSetting('notification_preferences', $prefs);
        return $prefs;
    }
}
