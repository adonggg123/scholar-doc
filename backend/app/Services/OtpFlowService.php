<?php

namespace App\Services;

use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;

class OtpFlowService
{
    public const OTP_EXPIRY_SECONDS = 600;
    public const OTP_RESEND_COOLDOWN_SECONDS = 30;
    public const MAX_ATTEMPTS = 5;
    public const MAX_RESENDS_PER_HOUR = 8;

    public function __construct(
        private readonly SemaphoreSmsService $sms,
        private readonly ScholarMailService $mail,
    ) {
    }

    public function isValidOtpEmail(?string $email): bool
    {
        if (!$email) {
            return false;
        }
        $clean = trim($email);
        if ($clean === '' || strtolower($clean) === 'null' || strtoupper($clean) === 'N/A') {
            return false;
        }
        if (str_ends_with(strtolower($clean), '@scholardoc.com')) {
            return false;
        }
        return (bool) filter_var($clean, FILTER_VALIDATE_EMAIL);
    }

    public function maskEmail(?string $email): ?string
    {
        if (!$this->isValidOtpEmail($email)) {
            return null;
        }
        $clean = trim((string) $email);
        [$local, $domain] = explode('@', $clean, 2);
        $len = strlen($local);
        if ($len <= 2) {
            return ($local[0] ?? '*') . '•••@' . $domain;
        }
        if ($len <= 5) {
            return substr($local, 0, 2) . '•••@' . $domain;
        }
        return substr($local, 0, 2) . '••••' . substr($local, -2) . '@' . $domain;
    }

    public function maskPhone(?string $phone): ?string
    {
        if (!$phone) {
            return null;
        }
        $first = trim(explode(',', $phone)[0]);
        $digits = preg_replace('/\D+/', '', $first) ?? '';
        if (strlen($digits) === 11) {
            return substr($digits, 0, 4) . ' •••• ' . substr($digits, 8);
        }
        if (strlen($digits) > 4) {
            return substr($digits, 0, 2) . ' •••• ' . substr($digits, -2);
        }
        return $digits !== '' ? '••••' : null;
    }

    public function validateGranteeEligibility(string $identifier): array
    {
        $clean = trim($identifier);
        if ($clean === '') {
            return ['success' => false, 'isEligible' => false, 'message' => 'Student identifier is required.'];
        }
        $cleanNo = preg_replace('/[\s\-]/', '', $clean) ?? $clean;

        $row = DB::table('student_grantees')
            ->where(function ($q) use ($clean, $cleanNo) {
                $q->where('student_no', $clean)
                    ->orWhere('student_no', $cleanNo)
                    ->orWhere('email_address', $clean)
                    ->orWhere('id', $clean)
                    ->orWhere('uid', $clean);
            })
            ->first();

        if (!$row) {
            return [
                'success' => false,
                'isEligible' => false,
                'message' => "Access denied. Student ID \"{$clean}\" is not registered as an eligible grantee in the scholarship database.",
            ];
        }

        $grantee = SchemaRegistry::serializeRow('student_grantees', $row);

        // Enrich missing contact details from school_students
        if (empty($grantee['mobile_number']) || !$this->isValidOtpEmail($grantee['email_address'] ?? null)) {
            $schoolRow = DB::table('school_students')
                ->where('student_no', $grantee['student_no'])
                ->select('mobile_number', 'email_address')
                ->first();
            if ($schoolRow) {
                if (empty($grantee['mobile_number']) && !empty($schoolRow->mobile_number)) {
                    $grantee['mobile_number'] = $schoolRow->mobile_number;
                    $grantee['contactNumber'] = $schoolRow->mobile_number;
                }
                if (!$this->isValidOtpEmail($grantee['email_address'] ?? null) && $this->isValidOtpEmail($schoolRow->email_address ?? null)) {
                    $grantee['email_address'] = $schoolRow->email_address;
                    $grantee['email'] = $schoolRow->email_address;
                }
            }
        }

        $docs = is_array($grantee['documents'] ?? null) ? $grantee['documents'] : [];
        $firstDone = !empty($docs['first_login_completed']) || !empty($docs['has_custom_password']) || !empty($docs['otp_verified_at']);
        $grantee['first_login_completed'] = $firstDone;
        $grantee['is_first_login'] = !$firstDone;

        return [
            'success' => true,
            'isEligible' => true,
            'grantee' => $grantee,
            'message' => 'Student is registered as an eligible grantee.',
        ];
    }

    public function resolveContacts(array $grantee): array
    {
        $fam = is_array($grantee['familyDetails'] ?? null) ? $grantee['familyDetails'] : [];
        $rawPhone = $grantee['mobile_number'] ?? $grantee['contactNumber'] ?? $fam['contactNumber'] ?? $fam['mobile_number'] ?? null;
        $normPhone = $this->sms->normalizePhilippineMobile($rawPhone ? (string) $rawPhone : null);

        $validEmail = null;
        foreach ([$grantee['email_address'] ?? null, $grantee['email'] ?? null, $fam['email'] ?? null] as $cand) {
            if ($this->isValidOtpEmail($cand ? (string) $cand : null)) {
                $validEmail = trim((string) $cand);
                break;
            }
        }

        return [
            'phone' => $normPhone,
            'email' => $validEmail,
            'hasSms' => $normPhone !== null,
            'hasEmail' => $validEmail !== null,
            'maskedPhone' => $this->maskPhone($normPhone),
            'maskedEmail' => $this->maskEmail($validEmail),
        ];
    }

    public function signPayload(array $payload): string
    {
        $b64 = rtrim(strtr(base64_encode(json_encode($payload)), '+/', '-_'), '=');
        $sig = hash_hmac('sha256', $b64, (string) config('scholardoc.otp_signing_secret'));
        return "{$b64}.{$sig}";
    }

    public function verifySignedPayload(?string $token): ?array
    {
        if (!$token || !str_contains($token, '.')) {
            return null;
        }
        [$b64, $sig] = explode('.', $token, 2);
        $expected = hash_hmac('sha256', $b64, (string) config('scholardoc.otp_signing_secret'));
        if (!hash_equals($expected, $sig)) {
            return null;
        }
        $decoded = json_decode((string) base64_decode(strtr($b64, '-_', '+/')), true);
        return is_array($decoded) ? $decoded : null;
    }

    public function validateResetPasswordPolicy(string $newPassword, ?string $confirmPassword, array $studentIdVariants): ?string
    {
        if ($newPassword === '') {
            return 'New password is required.';
        }
        if ($newPassword !== trim($newPassword)) {
            return 'Password cannot start or end with spaces.';
        }
        if (strlen($newPassword) < 8 || strlen($newPassword) > 72) {
            return 'Password must be between 8 and 72 characters.';
        }
        if (!preg_match('/[A-Z]/', $newPassword) || !preg_match('/[a-z]/', $newPassword) || !preg_match('/[0-9]/', $newPassword)) {
            return 'Password must contain at least one uppercase letter, one lowercase letter, and one number.';
        }
        if ($confirmPassword !== null && $newPassword !== $confirmPassword) {
            return 'Passwords do not match.';
        }
        $cleanPwd = strtolower(preg_replace('/[\s\-_]/', '', $newPassword) ?? '');
        foreach ($studentIdVariants as $v) {
            $cv = strtolower(preg_replace('/[\s\-_]/', '', (string) $v) ?? '');
            if ($cv !== '' && $cleanPwd === $cv) {
                return 'Your new password cannot be the same as your Student ID.';
            }
        }
        return null;
    }

    public function getChannelCooldowns(?object $session): array
    {
        $now = time();
        $smsRem = 0;
        $emailRem = 0;
        if ($session) {
            if (!empty($session->sms_last_sent_at)) {
                $elapsed = $now - strtotime($session->sms_last_sent_at . ' UTC');
                $smsRem = max(0, self::OTP_RESEND_COOLDOWN_SECONDS - $elapsed);
            }
            if (!empty($session->email_last_sent_at)) {
                $elapsed = $now - strtotime($session->email_last_sent_at . ' UTC');
                $emailRem = max(0, self::OTP_RESEND_COOLDOWN_SECONDS - $elapsed);
            }
        }
        return ['sms' => $smsRem, 'email' => $emailRem];
    }

    public function getActiveSession(string $purpose, string $studentNo): ?object
    {
        return DB::table('otp_sessions')
            ->where('purpose', $purpose)
            ->where('student_id', $studentNo)
            ->whereNull('consumed_at')
            ->orderByDesc('created_at')
            ->first();
    }

    public function createAndDispatchOtp(string $purpose, array $grantee, string $channel, bool $allowAutoFailover = false): array
    {
        $studentNo = (string) ($grantee['student_no'] ?? $grantee['studentId']);
        $contacts = $this->resolveContacts($grantee);
        $smsAvailable = $contacts['hasSms'] && $this->sms->isConfigured();
        $emailAvailable = $contacts['hasEmail'] && $this->mail->isConfigured();
        $availableChannels = ['sms' => $smsAvailable, 'email' => $emailAvailable];

        $prev = $this->getActiveSession($purpose, $studentNo);
        $cooldowns = $this->getChannelCooldowns($prev);
        $now = now()->utc();

        // Enforce per-channel cooldown (bypass if previous dispatch failed)
        $channelCooldown = $cooldowns[$channel] ?? 0;
        if ($prev && $prev->delivery_status !== 'failed' && $channelCooldown > 0) {
            return [
                'statusCode' => 429,
                'body' => [
                    'success' => false,
                    'cooldownRemaining' => $channelCooldown,
                    'channelCooldowns' => $cooldowns,
                    'error' => "Please wait {$channelCooldown} seconds before requesting another {$channel} OTP.",
                ],
            ];
        }

        // Enforce hourly resend limit (8/hr)
        $resendCount = 1;
        $windowStart = $now;
        if ($prev && !empty($prev->resend_window_start)) {
            $prevWin = strtotime($prev->resend_window_start . ' UTC');
            if ($prevWin && ($now->timestamp - $prevWin) < 3600) {
                if ((int) $prev->resend_count >= self::MAX_RESENDS_PER_HOUR) {
                    return [
                        'statusCode' => 429,
                        'body' => [
                            'success' => false,
                            'resendCooldown' => 60,
                            'error' => 'Too many OTP requests in the past hour. Please wait before trying again.',
                        ],
                    ];
                }
                $resendCount = ((int) $prev->resend_count) + 1;
                $windowStart = \Carbon\Carbon::createFromTimestampUTC($prevWin);
            }
        }

        $otp = str_pad((string) random_int(0, 999999), 6, '0', STR_PAD_LEFT);
        $otpHash = hash('sha256', $otp);
        $expiresAt = $now->copy()->addSeconds(self::OTP_EXPIRY_SECONDS);
        $challengeId = Str::random(24);

        // Preserve rolling grace pool (up to 3 previous unexpired hashes + current = max 4)
        $validHashes = [];
        if ($prev && !empty($prev->valid_hashes)) {
            $prevPool = json_decode((string) $prev->valid_hashes, true) ?: [];
            foreach ($prevPool as $entry) {
                if (!empty($entry['hash']) && !empty($entry['expiresAt']) && $entry['expiresAt'] > ($now->timestamp * 1000)) {
                    $validHashes[] = $entry;
                }
            }
            $validHashes = array_slice($validHashes, -3);
        }
        $validHashes[] = ['hash' => $otpHash, 'expiresAt' => $expiresAt->timestamp * 1000];

        $dispatchChannel = function (string $ch) use ($purpose, $contacts, $otp, $grantee, $studentNo): array {
            $fullName = (string) ($grantee['full_name'] ?? 'Scholar');
            if ($ch === 'sms') {
                $smsTemplate = match ($purpose) {
                    'password_change' => 'Your ScholarDoc password change verification code is {otp}. Valid for 10 mins. Do not share this code.',
                    'forgot_password' => 'Your ScholarDoc password reset code is {otp}. Valid for 10 mins. Do not share this code.',
                    default => 'Your ScholarDoc verification code is {otp}. Valid for 10 mins. Do not share this code.',
                };
                $res = $this->sms->sendSms((string) $contacts['phone'], $smsTemplate, $otp, true);
                $this->sms->recordSmsLog([
                    'studentId' => $studentNo,
                    'granteeUid' => $grantee['uid'] ?? $grantee['id'] ?? null,
                    'recipientPhone' => (string) $contacts['phone'],
                    'message' => str_replace('{otp}', '******', $smsTemplate),
                    'eventType' => $purpose . '_otp',
                    'status' => $res['success'] ? 'sent' : 'failed',
                    'messageId' => $res['message_id'] ?? null,
                    'network' => $res['network'] ?? null,
                    'errorMessage' => $res['error'] ?? null,
                ]);
                return $res;
            }
            return $this->mail->sendOtpEmail($purpose, (string) $contacts['email'], $otp, $fullName, $studentNo, $grantee['uid'] ?? $grantee['id'] ?? null);
        };

        $usedChannel = $channel;
        $dispatchRes = $dispatchChannel($usedChannel);

        if (!$dispatchRes['success'] && $allowAutoFailover) {
            $altChannel = $usedChannel === 'sms' ? 'email' : 'sms';
            if ($availableChannels[$altChannel]) {
                $altRes = $dispatchChannel($altChannel);
                if ($altRes['success']) {
                    $usedChannel = $altChannel;
                    $dispatchRes = $altRes;
                }
            }
        }

        $deliveredOk = !empty($dispatchRes['success']);
        $smsLastSent = $usedChannel === 'sms' && $deliveredOk
            ? $now->format('Y-m-d H:i:s')
            : ($prev->sms_last_sent_at ?? null);
        $emailLastSent = $usedChannel === 'email' && $deliveredOk
            ? $now->format('Y-m-d H:i:s')
            : ($prev->email_last_sent_at ?? null);

        // Replace previous unconsumed session for (purpose, studentNo)
        DB::table('otp_sessions')
            ->where('purpose', $purpose)
            ->where('student_id', $studentNo)
            ->whereNull('consumed_at')
            ->delete();

        $sessionRow = [
            'id' => (string) Str::uuid(),
            'purpose' => $purpose,
            'student_id' => $studentNo,
            'grantee_uid' => $grantee['uid'] ?? $grantee['id'] ?? null,
            'challenge_id' => $challengeId,
            'channel' => $usedChannel,
            'otp_hash' => $otpHash,
            'valid_hashes' => json_encode($validHashes),
            'attempts' => 0,
            'resend_count' => $resendCount,
            'resend_window_start' => $windowStart->format('Y-m-d H:i:s'),
            'sms_last_sent_at' => $smsLastSent,
            'email_last_sent_at' => $emailLastSent,
            'delivery_status' => $deliveredOk ? 'sent' : 'failed',
            'delivery_message' => $deliveredOk
                ? ($usedChannel === 'email' ? "Verification code sent to {$contacts['maskedEmail']}." : "Verification code sent via SMS to {$contacts['maskedPhone']}.")
                : ($dispatchRes['error'] ?? 'Failed to deliver OTP.'),
            'delivery_error' => $deliveredOk ? null : ($dispatchRes['error'] ?? 'Delivery failed'),
            'delivery_latency_ms' => $dispatchRes['latencyMs'] ?? null,
            'masked_phone' => $contacts['maskedPhone'],
            'masked_email' => $contacts['maskedEmail'],
            'expires_at' => $expiresAt->format('Y-m-d H:i:s'),
            'consumed_at' => null,
            'created_at' => $now->format('Y-m-d H:i:s'),
            'updated_at' => $now->format('Y-m-d H:i:s'),
        ];
        DB::table('otp_sessions')->insert($sessionRow);

        $challengePurpose = match ($purpose) {
            'password_change' => 'password_change_challenge',
            'forgot_password' => 'forgot_password_challenge',
            default => 'first_login_otp_challenge',
        };
        $challengeToken = $this->signPayload([
            'purpose' => $challengePurpose,
            'challengeId' => $challengeId,
            'studentId' => $studentNo,
            'granteeUid' => $sessionRow['grantee_uid'],
            'otpHash' => $otpHash,
            'validHashes' => $validHashes,
            'channel' => $usedChannel,
            'expiresAt' => $expiresAt->timestamp * 1000,
        ]);

        $newCooldowns = $this->getChannelCooldowns((object) $sessionRow);

        if (!$deliveredOk) {
            return [
                'statusCode' => 502,
                'body' => [
                    'success' => false,
                    'studentId' => $studentNo,
                    'channel' => $usedChannel,
                    'maskedPhone' => $contacts['maskedPhone'],
                    'maskedEmail' => $contacts['maskedEmail'],
                    'availableChannels' => $availableChannels,
                    'smsAvailable' => $smsAvailable,
                    'emailAvailable' => $emailAvailable,
                    'deliveryStatus' => 'failed',
                    'deliveryError' => $sessionRow['delivery_error'],
                    'channelCooldowns' => $newCooldowns,
                    'error' => $sessionRow['delivery_error'] ?: 'Failed to send verification code. Please try another channel.',
                ],
            ];
        }

        return [
            'statusCode' => 200,
            'body' => [
                'success' => true,
                'studentId' => $studentNo,
                'channel' => $usedChannel,
                'maskedPhone' => $contacts['maskedPhone'],
                'maskedEmail' => $contacts['maskedEmail'],
                'availableChannels' => $availableChannels,
                'smsAvailable' => $smsAvailable,
                'emailAvailable' => $emailAvailable,
                'deliveryStatus' => 'sent',
                'deliveryMessage' => $sessionRow['delivery_message'],
                'deliveryError' => null,
                'deliveryLatencyMs' => $sessionRow['delivery_latency_ms'],
                'expiresIn' => self::OTP_EXPIRY_SECONDS,
                'resendCooldown' => $newCooldowns[$usedChannel] ?? self::OTP_RESEND_COOLDOWN_SECONDS,
                'channelCooldowns' => $newCooldowns,
                'challengeToken' => $challengeToken,
                'message' => $sessionRow['delivery_message'],
            ],
        ];
    }

    public function verifyOtp(string $purpose, string $studentNo, string $otp, ?string $challengeToken = null): array
    {
        $cleanOtp = trim($otp);
        if (!preg_match('/^\d{6}$/', $cleanOtp)) {
            return ['statusCode' => 400, 'body' => ['success' => false, 'verified' => false, 'error' => 'Please enter a valid 6-digit OTP code.']];
        }

        $session = $this->getActiveSession($purpose, $studentNo);
        if (!$session && $challengeToken) {
            $signed = $this->verifySignedPayload($challengeToken);
            if ($signed && ($signed['studentId'] ?? '') === $studentNo && ($signed['expiresAt'] ?? 0) > (time() * 1000)) {
                $alreadyConsumed = DB::table('otp_sessions')
                    ->where('challenge_id', (string) ($signed['challengeId'] ?? ''))
                    ->whereNotNull('consumed_at')
                    ->exists();
                if (!$alreadyConsumed) {
                    $session = (object) [
                        'id' => null,
                        'challenge_id' => $signed['challengeId'] ?? '',
                        'grantee_uid' => $signed['granteeUid'] ?? null,
                        'channel' => $signed['channel'] ?? 'sms',
                        'otp_hash' => $signed['otpHash'] ?? '',
                        'valid_hashes' => json_encode($signed['validHashes'] ?? []),
                        'attempts' => 0,
                        'expires_at' => gmdate('Y-m-d H:i:s', (int) floor(($signed['expiresAt'] ?? 0) / 1000)),
                    ];
                }
            }
        }

        if (!$session) {
            return ['statusCode' => 400, 'body' => ['success' => false, 'verified' => false, 'error' => 'No active OTP session found. Please request a new code.']];
        }

        $nowMs = time() * 1000;
        $expMs = strtotime($session->expires_at . ' UTC') * 1000;
        if ($nowMs > $expMs) {
            if (!empty($session->id)) {
                DB::table('otp_sessions')->where('id', $session->id)->delete();
            }
            return ['statusCode' => 400, 'body' => ['success' => false, 'verified' => false, 'expired' => true, 'error' => 'The OTP code has expired. Please request a new code.']];
        }

        if ((int) $session->attempts >= self::MAX_ATTEMPTS) {
            if (!empty($session->id)) {
                DB::table('otp_sessions')->where('id', $session->id)->delete();
            }
            return ['statusCode' => 400, 'body' => ['success' => false, 'verified' => false, 'invalidated' => true, 'error' => 'Maximum attempts reached. Please request a new OTP code.']];
        }

        $inputHash = hash('sha256', $cleanOtp);
        $matched = !empty($session->otp_hash) && hash_equals((string) $session->otp_hash, $inputHash);

        if (!$matched && !empty($session->valid_hashes)) {
            $pool = json_decode((string) $session->valid_hashes, true) ?: [];
            foreach ($pool as $entry) {
                if (!empty($entry['hash']) && ($entry['expiresAt'] ?? 0) >= $nowMs && hash_equals((string) $entry['hash'], $inputHash)) {
                    $matched = true;
                    break;
                }
            }
        }

        if (!$matched) {
            $newAttempts = ((int) $session->attempts) + 1;
            $remaining = self::MAX_ATTEMPTS - $newAttempts;
            if ($remaining <= 0) {
                if (!empty($session->id)) {
                    DB::table('otp_sessions')->where('id', $session->id)->delete();
                }
                return ['statusCode' => 400, 'body' => ['success' => false, 'verified' => false, 'invalidated' => true, 'error' => 'Invalid OTP code. Maximum attempts reached. This OTP has been invalidated.']];
            }
            if (!empty($session->id)) {
                DB::table('otp_sessions')->where('id', $session->id)->update(['attempts' => $newAttempts, 'updated_at' => now()->utc()->format('Y-m-d H:i:s')]);
            }
            return ['statusCode' => 400, 'body' => ['success' => false, 'verified' => false, 'remainingAttempts' => $remaining, 'error' => "Invalid OTP code. You have {$remaining} attempt(s) remaining."]];
        }

        // Consumed!
        if (!empty($session->id)) {
            DB::table('otp_sessions')->where('id', $session->id)->update([
                'consumed_at' => now()->utc()->format('Y-m-d H:i:s'),
                'updated_at' => now()->utc()->format('Y-m-d H:i:s'),
            ]);
        }

        return [
            'statusCode' => 200,
            'session' => $session,
            'body' => [
                'success' => true,
                'verified' => true,
                'channel' => $session->channel ?? 'sms',
                'studentId' => $studentNo,
                'granteeUid' => $session->grantee_uid ?? null,
            ],
        ];
    }
}
