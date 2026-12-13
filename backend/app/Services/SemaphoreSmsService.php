<?php

namespace App\Services;

use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;

class SemaphoreSmsService
{
    public function isConfigured(): bool
    {
        return trim((string) config('scholardoc.semaphore.api_key', '')) !== '';
    }

    public function normalizePhilippineMobile(?string $raw): ?string
    {
        if (!$raw) {
            return null;
        }
        $str = trim($raw);
        if (str_contains($str, ',')) {
            $valid = [];
            foreach (explode(',', $str) as $part) {
                $norm = $this->normalizePhilippineMobile($part);
                if ($norm && !in_array($norm, $valid, true)) {
                    $valid[] = $norm;
                }
            }
            return count($valid) > 0 ? implode(',', $valid) : null;
        }

        $digits = preg_replace('/\D+/', '', $str) ?? '';
        if (str_starts_with($digits, '63') && strlen($digits) === 12) {
            $digits = '0' . substr($digits, 2);
        } elseif (str_starts_with($digits, '9') && strlen($digits) === 10) {
            $digits = '0' . $digits;
        }

        return preg_match('/^09\d{9}$/', $digits) ? $digits : null;
    }

    public function getAccountInfo(): array
    {
        $apiKey = trim((string) config('scholardoc.semaphore.api_key', ''));
        $senderName = (string) config('scholardoc.semaphore.sender_name', 'ScholarDoc');
        if ($apiKey === '') {
            return [
                'configured' => false,
                'status' => 'unconfigured',
                'message' => 'SEMAPHORE_API_KEY is not configured in backend/.env.',
            ];
        }

        try {
            $res = HttpHelper::client(8)->get(config('scholardoc.semaphore.base_url') . '/account', [
                'apikey' => $apiKey,
            ]);
            $data = $res->json();
            if ($res->successful() && is_array($data) && isset($data['account_id'])) {
                return [
                    'configured' => true,
                    'status' => 'active',
                    'account_id' => $data['account_id'],
                    'account_name' => $data['account_name'] ?? 'ScholarDoc',
                    'credit_balance' => $data['credit_balance'] ?? 0,
                    'sender_name' => $senderName,
                ];
            }
            return [
                'configured' => true,
                'status' => 'error',
                'message' => is_array($data) ? ($data['message'] ?? $data['error'] ?? 'Semaphore returned an error') : 'Semaphore returned status ' . $res->status(),
            ];
        } catch (\Throwable $e) {
            return [
                'configured' => true,
                'status' => 'network_error',
                'message' => $e->getMessage(),
            ];
        }
    }

    private function isSemaphoreSuccess(mixed $data): bool
    {
        if (!is_array($data) || empty($data)) {
            return false;
        }
        $first = array_is_list($data) ? ($data[0] ?? null) : $data;
        if (!is_array($first)) {
            return false;
        }
        if (isset($first['apikey']) || isset($first['number']) || isset($first['error']) || isset($first['errors'])) {
            return false;
        }
        return isset($first['message_id']) || in_array($first['status'] ?? '', ['Pending', 'Sent', 'Queued'], true);
    }

    private function extractSemaphoreError(mixed $data): string
    {
        if (!is_array($data)) {
            return 'Empty or invalid response from Semaphore API.';
        }
        if (isset($data['message']) && is_string($data['message'])) {
            return $data['message'];
        }
        if (isset($data['error']) && is_string($data['error'])) {
            return $data['error'];
        }
        return substr(json_encode($data) ?: 'Unknown Semaphore error', 0, 240);
    }

    public function sendSms(
        string|array $numbers,
        string $message,
        ?string $otpCode = null,
        bool $isPriority = false,
        ?string $senderName = null
    ): array {
        $apiKey = trim((string) config('scholardoc.semaphore.api_key', ''));
        if ($apiKey === '') {
            return ['success' => false, 'status' => 'failed', 'error' => 'SEMAPHORE_API_KEY is not configured.'];
        }

        $rawList = is_array($numbers) ? $numbers : explode(',', $numbers);
        $validNumbers = [];
        foreach ($rawList as $n) {
            $norm = $this->normalizePhilippineMobile((string) $n);
            if ($norm) {
                foreach (explode(',', $norm) as $sub) {
                    if (!in_array($sub, $validNumbers, true)) {
                        $validNumbers[] = $sub;
                    }
                }
            }
        }
        if (empty($validNumbers)) {
            return ['success' => false, 'status' => 'failed', 'error' => 'No valid Philippine mobile number provided.'];
        }

        $cleanOtp = $otpCode !== null ? trim($otpCode) : null;
        $hasOtp = $cleanOtp !== null && $cleanOtp !== '';
        $otpTemplateMsg = $hasOtp ? str_replace($cleanOtp, '{otp}', $message) : $message;
        $plainMsg = $hasOtp ? str_replace('{otp}', $cleanOtp, $message) : $message;

        $baseUrl = config('scholardoc.semaphore.base_url');
        $customSenderRejected = (bool) Cache::get('semaphore_custom_sender_rejected', false);
        $rawSender = trim((string) ($senderName ?? config('scholardoc.semaphore.sender_name', 'ScholarDoc')));
        $effectiveSender = (!$hasOtp && !$customSenderRejected && $rawSender !== '' && strtoupper($rawSender) !== 'SEMAPHORE')
            ? substr($rawSender, 0, 11)
            : null;

        $startMs = (int) round(microtime(true) * 1000);

        $dispatchOne = function (string $numStr) use ($baseUrl, $apiKey, $hasOtp, $isPriority, $otpTemplateMsg, $plainMsg, $cleanOtp, $effectiveSender) {
            $payload = [
                'apikey' => $apiKey,
                'number' => $numStr,
                'message' => $hasOtp ? $otpTemplateMsg : $plainMsg,
            ];
            if ($hasOtp) {
                $payload['code'] = $cleanOtp;
            } elseif ($effectiveSender) {
                $payload['sendername'] = $effectiveSender;
            }

            $primaryUrl = $hasOtp
                ? "{$baseUrl}/otp"
                : ($isPriority ? "{$baseUrl}/priority" : "{$baseUrl}/messages");

            $post = function (string $url, array $body) {
                try {
                    $r = HttpHelper::client(8)->asJson()->post($url, $body);
                    return ['ok' => $r->successful(), 'data' => $r->json() ?? []];
                } catch (\Throwable $e) {
                    return ['ok' => false, 'data' => ['error' => $e->getMessage()]];
                }
            };

            $res = $post($primaryUrl, $payload);

            // Retry without custom sendername if rejected
            if ((!$res['ok'] || !$this->isSemaphoreSuccess($res['data'])) && isset($payload['sendername'])) {
                Cache::put('semaphore_custom_sender_rejected', true, now()->addHours(6));
                unset($payload['sendername']);
                $res = $post($primaryUrl, $payload);
            }

            // Failover: /otp -> /priority -> /messages
            if ((!$res['ok'] || !$this->isSemaphoreSuccess($res['data'])) && $hasOtp) {
                $fallback = [
                    'apikey' => $apiKey,
                    'number' => $numStr,
                    'message' => $plainMsg,
                ];
                $res = $post("{$baseUrl}/priority", $fallback);
                if (!$res['ok'] || !$this->isSemaphoreSuccess($res['data'])) {
                    $res = $post("{$baseUrl}/messages", $fallback);
                }
            } elseif ((!$res['ok'] || !$this->isSemaphoreSuccess($res['data'])) && $isPriority) {
                unset($payload['sendername']);
                $res = $post("{$baseUrl}/messages", $payload);
            }

            return [
                'ok' => $res['ok'] && $this->isSemaphoreSuccess($res['data']),
                'data' => $res['data'],
            ];
        };

        $outcome = $dispatchOne(implode(',', $validNumbers));
        $latencyMs = max(1, ((int) round(microtime(true) * 1000)) - $startMs);

        $rawData = $outcome['data'];
        $first = (is_array($rawData) && array_is_list($rawData)) ? ($rawData[0] ?? []) : (is_array($rawData) ? $rawData : []);

        return [
            'success' => $outcome['ok'],
            'status' => $outcome['ok'] ? ($first['status'] ?? 'sent') : 'failed',
            'latencyMs' => $latencyMs,
            'message_id' => isset($first['message_id']) ? (string) $first['message_id'] : null,
            'recipient' => implode(',', $validNumbers),
            'phone' => $validNumbers[0],
            'network' => $first['network'] ?? null,
            'count' => count($validNumbers),
            'error' => $outcome['ok'] ? null : $this->extractSemaphoreError($rawData),
            'details' => $rawData,
        ];
    }

    public function recordSmsLog(array $data): void
    {
        try {
            $now = now()->utc()->format('Y-m-d H:i:s');
            $id = (string) Str::uuid();
            DB::table('sms_logs')->insert([
                'id' => $id,
                'student_id' => $data['studentId'] ?? $data['student_id'] ?? null,
                'grantee_uid' => $data['granteeUid'] ?? $data['grantee_uid'] ?? null,
                'recipient_phone' => (string) ($data['recipientPhone'] ?? $data['recipient_phone'] ?? ''),
                'message' => (string) ($data['message'] ?? ''),
                'event_type' => (string) ($data['eventType'] ?? $data['event_type'] ?? 'general'),
                'status' => (string) ($data['status'] ?? 'sent'),
                'semaphore_message_id' => $data['messageId'] ?? $data['semaphore_message_id'] ?? null,
                'network' => $data['network'] ?? null,
                'error_message' => $data['errorMessage'] ?? $data['error_message'] ?? null,
                'sent_at' => $now,
                'created_at' => $now,
            ]);
        } catch (\Throwable) {
        }
    }

    public function checkAlreadySentRecently(string $recipientPhone, string $message): bool
    {
        try {
            $oneHourAgo = now()->utc()->subHour()->format('Y-m-d H:i:s');
            $logs = DB::table('sms_logs')
                ->where('recipient_phone', $recipientPhone)
                ->where('status', 'sent')
                ->where('sent_at', '>=', $oneHourAgo)
                ->orderByDesc('sent_at')
                ->limit(10)
                ->pluck('message');
            $target = strtolower(trim($message));
            foreach ($logs as $m) {
                if (strtolower(trim((string) $m)) === $target) {
                    return true;
                }
            }
        } catch (\Throwable) {
        }
        return false;
    }

    public function sendStudentSmsNotification(array $opts): array
    {
        $studentId = trim((string) ($opts['studentId'] ?? $opts['student_id'] ?? $opts['uid'] ?? $opts['studentNo'] ?? $opts['student_no'] ?? ''));
        $rawPhone = $opts['phone'] ?? $opts['mobile_number'] ?? $opts['contactNumber'] ?? null;
        $eventType = (string) ($opts['eventType'] ?? $opts['event_type'] ?? 'custom');
        $title = trim((string) ($opts['title'] ?? ''));
        $customMessage = trim((string) ($opts['customMessage'] ?? $opts['message'] ?? ''));
        $feedback = trim((string) ($opts['feedback'] ?? ''));
        $force = (bool) ($opts['force'] ?? false);

        // Look up student record in MySQL if needed
        $grantee = null;
        if ($studentId !== '') {
            $row = DB::table('student_grantees')
                ->where('student_no', $studentId)
                ->orWhere('uid', $studentId)
                ->orWhere('id', $studentId)
                ->first();
            if ($row) {
                $grantee = SchemaRegistry::serializeRow('student_grantees', $row);
            }
        }

        if (!$rawPhone && $grantee) {
            $rawPhone = $grantee['mobile_number'] ?? $grantee['contactNumber'] ?? ($grantee['familyDetails']['contactNumber'] ?? null);
        }
        if (!$rawPhone && $studentId !== '') {
            $rawPhone = DB::table('school_students')->where('student_no', $studentId)->value('mobile_number');
        }

        if (!$force && $eventType === 'grantee_confirmed' && !empty($grantee['sms_sent_at'])) {
            return [
                'success' => true,
                'skipped' => true,
                'message' => 'SMS notification already sent previously.',
            ];
        }

        $normalizedPhone = $this->normalizePhilippineMobile($rawPhone ? (string) $rawPhone : null);
        if (!$normalizedPhone) {
            return [
                'success' => false,
                'status' => 'failed',
                'error' => 'No valid Philippine mobile number found for this student.',
            ];
        }

        $studentName = $grantee['full_name'] ?? $opts['fullName'] ?? 'Scholar';
        if ($customMessage !== '') {
            $finalMsg = $customMessage;
            if ($title !== '' && !str_contains(strtolower($finalMsg), strtolower($title))) {
                $finalMsg = "{$title}: {$finalMsg}";
            }
            if (!str_starts_with($finalMsg, '[ScholarDoc]')) {
                $finalMsg = "[ScholarDoc] {$finalMsg}";
            }
        } else {
            $fb = $feedback !== '' ? " Feedback: {$feedback}" : '';
            $finalMsg = match ($eventType) {
                'grantee_confirmed', 'application_approved' => "[ScholarDoc] Application Approved: Congratulations {$studentName}! Your scholarship application has been officially approved.",
                'application_rejected' => "[ScholarDoc] Application Rejected: We regret to inform you that your scholarship application has been rejected.{$fb}",
                'sa_verified' => '[ScholarDoc] SA Number Verified: Great news! Your SA Number has been verified and approved.',
                'sa_revision' => "[ScholarDoc] SA Number Rejected: Your SA Number submission requires correction.{$fb} Please update it in the ScholarDoc app.",
                'id_verified' => '[ScholarDoc] ID Validation Approved: Great news! Your School ID document has been verified and approved.',
                'id_revision' => "[ScholarDoc] ID Validation Rejected: Your School ID document requires correction.{$fb} Please review feedback in the ScholarDoc app.",
                'deadline_alert' => "[ScholarDoc] Deadline Alert: Important scholarship deadline reminder for {$studentName}." . ($feedback !== '' ? " {$feedback}" : '') . ' Please check the ScholarDoc app immediately.',
                default => "[ScholarDoc] Scholarship Notice: Important scholarship update for {$studentName}." . ($feedback !== '' ? " {$feedback}" : '') . ' Open the ScholarDoc app to review.',
            };
        }

        if (!$force && $this->checkAlreadySentRecently($normalizedPhone, $finalMsg)) {
            return [
                'success' => true,
                'skipped' => true,
                'recipient' => $normalizedPhone,
                'message' => 'Duplicate SMS prevented (identical message recently sent).',
            ];
        }

        $res = $this->sendSms($normalizedPhone, $finalMsg);

        $this->recordSmsLog([
            'studentId' => $grantee['student_no'] ?? ($studentId ?: null),
            'granteeUid' => $grantee['uid'] ?? ($opts['uid'] ?? null),
            'recipientPhone' => $normalizedPhone,
            'message' => $finalMsg,
            'eventType' => $eventType,
            'status' => $res['success'] ? 'sent' : 'failed',
            'messageId' => $res['message_id'] ?? null,
            'network' => $res['network'] ?? null,
            'errorMessage' => $res['error'] ?? null,
        ]);

        if ($grantee && !empty($grantee['id'])) {
            $now = now()->utc()->format('Y-m-d H:i:s');
            DB::table('student_grantees')->where('id', $grantee['id'])->update([
                'sms_sent_at' => $res['success'] ? $now : ($grantee['sms_sent_at'] ? SchemaRegistry::normalizeTimestamp($grantee['sms_sent_at']) : null),
                'sms_status' => $res['success'] ? 'sent' : 'failed',
                'sms_sent_to' => $normalizedPhone,
                'sms_message_id' => $res['message_id'] ?? null,
                'sms_error' => $res['error'] ?? null,
                'updated_at' => $now,
            ]);
        }

        return $res;
    }
}
