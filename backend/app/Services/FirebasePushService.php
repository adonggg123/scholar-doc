<?php

namespace App\Services;

use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;

class FirebasePushService
{
    private function base64UrlEncode(string $data): string
    {
        return rtrim(strtr(base64_encode($data), '+/', '-_'), '=');
    }

    public function getAccessToken(): ?string
    {
        $cached = Cache::get('fcm_oauth_access_token');
        if (is_string($cached) && $cached !== '') {
            return $cached;
        }

        // 1. Primary: serviceAccountKey.json JWT RS256 OAuth2 exchange
        $saPath = (string) config('scholardoc.firebase.service_account_path');
        if ($saPath && file_exists($saPath)) {
            $sa = json_decode((string) file_get_contents($saPath), true);
            if (is_array($sa) && !empty($sa['client_email']) && !empty($sa['private_key'])) {
                $now = time();
                $header = $this->base64UrlEncode(json_encode(['alg' => 'RS256', 'typ' => 'JWT']));
                $claims = $this->base64UrlEncode(json_encode([
                    'iss' => $sa['client_email'],
                    'scope' => 'https://www.googleapis.com/auth/firebase.messaging',
                    'aud' => 'https://oauth2.googleapis.com/token',
                    'iat' => $now,
                    'exp' => $now + 3600,
                ]));
                $signingInput = "{$header}.{$claims}";
                $signature = '';
                if (openssl_sign($signingInput, $signature, $sa['private_key'], OPENSSL_ALGO_SHA256)) {
                    $jwt = $signingInput . '.' . $this->base64UrlEncode($signature);
                    try {
                        $res = HttpHelper::client(10)->asForm()->post('https://oauth2.googleapis.com/token', [
                            'grant_type' => 'urn:ietf:params:oauth:grant-type:jwt-bearer',
                            'assertion' => $jwt,
                        ]);
                        $tok = $res->json('access_token');
                        if (is_string($tok) && $tok !== '') {
                            Cache::put('fcm_oauth_access_token', $tok, now()->addMinutes(50));
                            return $tok;
                        }
                    } catch (\Throwable) {
                    }
                }
            }
        }

        // 2. Fallback: local Firebase CLI cached tokens (~/.config/configstore/firebase-tools.json)
        $home = getenv('USERPROFILE') ?: getenv('HOME') ?: '';
        $cliPath = $home . DIRECTORY_SEPARATOR . '.config' . DIRECTORY_SEPARATOR . 'configstore' . DIRECTORY_SEPARATOR . 'firebase-tools.json';
        if ($home && file_exists($cliPath)) {
            $cli = json_decode((string) file_get_contents($cliPath), true);
            $tokens = $cli['tokens'] ?? [];
            if (!empty($tokens['access_token']) && (!empty($tokens['expires_at']) && $tokens['expires_at'] > (time() * 1000 + 60000))) {
                return (string) $tokens['access_token'];
            }
        }

        return null;
    }

    private function sendFcmMessage(array $message, string $accessToken): array
    {
        $projectId = config('scholardoc.firebase.project_id', 'scholardoc-40e03');
        $url = "https://fcm.googleapis.com/v1/projects/{$projectId}/messages:send";
        try {
            $res = HttpHelper::client(10)
                ->withToken($accessToken)
                ->asJson()
                ->post($url, ['message' => $message]);
            return ['ok' => $res->successful(), 'status' => $res->status(), 'body' => $res->json() ?? []];
        } catch (\Throwable $e) {
            return ['ok' => false, 'status' => 0, 'body' => ['error' => ['message' => $e->getMessage()]]];
        }
    }

    public function sendStudentPush(string $targetStudentId, string $title, string $message, string $type = 'info', string $notifId = '', string $announcementId = ''): array
    {
        $cleanId = trim($targetStudentId);
        $lower = strtolower($cleanId);
        if ($cleanId === '' || in_array($lower, ['admin', 'superadmin', 'registrar'], true) || str_starts_with($lower, 'admin_') || str_starts_with($lower, 'superadmin_')) {
            return ['success' => false, 'reason' => 'invalid_target', 'deliveredCount' => 0, 'totalTokens' => 0];
        }

        // Resolve matching user_id and student_no
        $student = DB::table('student_grantees')
            ->where('uid', $cleanId)
            ->orWhere('id', $cleanId)
            ->orWhere('student_no', $cleanId)
            ->first();

        $query = DB::table('user_fcm_tokens')->where(function ($q) use ($cleanId, $student) {
            $q->where('user_id', $cleanId)->orWhere('student_id', $cleanId);
            if ($student) {
                if (!empty($student->uid)) {
                    $q->orWhere('user_id', $student->uid);
                }
                if (!empty($student->id)) {
                    $q->orWhere('user_id', $student->id);
                }
                if (!empty($student->student_no)) {
                    $q->orWhere('student_id', $student->student_no);
                }
            }
        });

        $tokens = $query->pluck('fcm_token')->unique()->values()->all();
        if (empty($tokens)) {
            return ['success' => false, 'reason' => 'no_registered_device_tokens', 'deliveredCount' => 0, 'totalTokens' => 0];
        }

        $accessToken = $this->getAccessToken();
        if (!$accessToken) {
            return ['success' => false, 'reason' => 'no_auth_token', 'deliveredCount' => 0, 'totalTokens' => count($tokens)];
        }

        $delivered = 0;
        foreach ($tokens as $tok) {
            $payload = [
                'token' => $tok,
                'notification' => [
                    'title' => $title,
                    'body' => $message,
                ],
                'data' => [
                    'type' => $type,
                    'notifId' => $notifId,
                    'announcementId' => $announcementId,
                    'studentId' => $cleanId,
                    'click_action' => 'FLUTTER_NOTIFICATION_CLICK',
                ],
                'android' => [
                    'priority' => 'high',
                    'notification' => [
                        'channel_id' => $announcementId !== '' ? 'scholardoc_announcements' : 'scholardoc_general',
                        'icon' => 'ic_notification',
                        'color' => '#0F3260',
                        'sound' => 'default',
                        'default_sound' => true,
                        'default_vibrate_timings' => true,
                        'click_action' => 'FLUTTER_NOTIFICATION_CLICK',
                    ],
                ],
            ];
            $res = $this->sendFcmMessage($payload, $accessToken);
            if ($res['ok']) {
                $delivered++;
            } else {
                $errCode = $res['body']['error']['details'][0]['errorCode'] ?? '';
                $errStatus = $res['body']['error']['status'] ?? '';
                if ($errCode === 'UNREGISTERED' || $errStatus === 'NOT_FOUND') {
                    DB::table('user_fcm_tokens')->where('token_hash', hash('sha256', $tok))->delete();
                }
            }
        }

        return ['success' => $delivered > 0, 'deliveredCount' => $delivered, 'totalTokens' => count($tokens)];
    }

    public function broadcastAnnouncementPush(string $announcementId, string $title, string $preview, string $type = 'General'): array
    {
        $tokens = DB::table('user_fcm_tokens')->pluck('fcm_token')->unique()->values()->all();
        $accessToken = $this->getAccessToken();
        if (!$accessToken) {
            return ['tokensCount' => count($tokens), 'pushSentCount' => 0];
        }

        $baseMsg = [
            'notification' => [
                'title' => $title,
                'body' => $preview,
            ],
            'data' => [
                'type' => $type,
                'announcementId' => $announcementId,
                'click_action' => 'FLUTTER_NOTIFICATION_CLICK',
            ],
            'android' => [
                'priority' => 'high',
                'notification' => [
                    'channel_id' => 'scholardoc_announcements',
                    'icon' => 'ic_notification',
                    'color' => '#0F3260',
                    'sound' => 'default',
                    'default_sound' => true,
                    'default_vibrate_timings' => true,
                    'click_action' => 'FLUTTER_NOTIFICATION_CLICK',
                ],
            ],
        ];

        $topicRes = $this->sendFcmMessage(array_merge(['topic' => 'all_students'], $baseMsg), $accessToken);
        if ($topicRes['ok']) {
            return ['tokensCount' => count($tokens), 'pushSentCount' => max(1, count($tokens))];
        }

        $delivered = 0;
        foreach ($tokens as $tok) {
            $res = $this->sendFcmMessage(array_merge(['token' => $tok], $baseMsg), $accessToken);
            if ($res['ok']) {
                $delivered++;
            } else {
                $errCode = $res['body']['error']['details'][0]['errorCode'] ?? '';
                $errStatus = $res['body']['error']['status'] ?? '';
                if ($errCode === 'UNREGISTERED' || $errStatus === 'NOT_FOUND') {
                    DB::table('user_fcm_tokens')->where('token_hash', hash('sha256', $tok))->delete();
                }
            }
        }
        return ['tokensCount' => count($tokens), 'pushSentCount' => $delivered];
    }
}
