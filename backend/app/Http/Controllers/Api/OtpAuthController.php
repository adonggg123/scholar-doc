<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\User;
use App\Services\OtpFlowService;
use App\Services\ScholarMailService;
use App\Services\SchemaRegistry;
use App\Services\SemaphoreSmsService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Str;

class OtpAuthController extends Controller
{
    public function __construct(
        private readonly OtpFlowService $otpFlow,
        private readonly SemaphoreSmsService $sms,
        private readonly ScholarMailService $mail,
    ) {
    }

    private function extractIdentifier(Request $request): string
    {
        return trim((string) (
            $request->input('studentId')
            ?? $request->input('student_no')
            ?? $request->input('identifier')
            ?? $request->input('email')
            ?? $request->input('uid')
            ?? $request->query('studentId')
            ?? $request->query('student_no')
            ?? $request->query('id')
            ?? ''
        ));
    }

    private function matchesInitialStudentId(string $password, array $grantee, string $enteredId): bool
    {
        $cleanPwd = strtolower(preg_replace('/[\s\-]/', '', trim($password)) ?? '');
        if ($cleanPwd === '') {
            return false;
        }
        $variants = array_filter([
            $enteredId,
            $grantee['student_no'] ?? null,
            $grantee['studentId'] ?? null,
        ]);
        foreach ($variants as $v) {
            $cv = strtolower(preg_replace('/[\s\-]/', '', trim((string) $v)) ?? '');
            if ($cv !== '' && $cleanPwd === $cv) {
                return true;
            }
        }
        return false;
    }

    private function findOrProvisionStudentUser(array $grantee, string $password): User
    {
        $studentNo = (string) ($grantee['student_no'] ?? $grantee['studentId']);
        $uid = (string) ($grantee['uid'] ?? $grantee['id'] ?? '');
        $docs = is_array($grantee['documents'] ?? null) ? $grantee['documents'] : [];

        $user = null;
        if ($uid !== '') {
            $user = User::find($uid);
        }
        if (!$user) {
            $user = User::where('student_no', $studentNo)->first();
        }
        if (!$user && !empty($docs['auth_email'])) {
            $user = User::whereRaw('LOWER(email) = ?', [strtolower((string) $docs['auth_email'])])->first();
        }

        if (!$user) {
            $safeLocal = preg_replace('/[^a-z0-9._-]/i', '', $studentNo) ?: 'student_' . Str::random(6);
            $email = "{$safeLocal}@scholardoc.com";
            if (User::whereRaw('LOWER(email) = ?', [strtolower($email)])->exists()) {
                $email = "{$safeLocal}_" . Str::random(4) . '@scholardoc.com';
            }
            $user = User::create([
                'id' => ($uid !== '' && !User::where('id', $uid)->exists()) ? $uid : (string) Str::uuid(),
                'name' => (string) ($grantee['full_name'] ?? $studentNo),
                'email' => $email,
                'student_no' => $studentNo,
                'role' => 'Student',
                'password' => Hash::make($password ?: $studentNo),
                'user_metadata' => [
                    'role' => 'Student',
                    'student_no' => $studentNo,
                    'full_name' => $grantee['full_name'] ?? $studentNo,
                    'first_login_completed' => !empty($grantee['first_login_completed']),
                ],
            ]);

            if (!empty($grantee['id']) && $grantee['uid'] !== $user->id) {
                DB::table('student_grantees')->where('id', $grantee['id'])->update([
                    'uid' => $user->id,
                    'updated_at' => now()->utc()->format('Y-m-d H:i:s'),
                ]);
            }
        }

        return $user;
    }

    // ── 1. Validate Grantee Eligibility ────────────────────────────────────

    public function validateGrantee(Request $request): JsonResponse
    {
        $id = $this->extractIdentifier($request);
        if ($id === '') {
            return response()->json(['success' => false, 'isEligible' => false, 'message' => 'Student identifier is required.'], 400);
        }
        $res = $this->otpFlow->validateGranteeEligibility($id);
        return response()->json($res, $res['isEligible'] ? 200 : 403);
    }

    // ── 2. Student Login (First-Login OTP Gate + Returning Student Auth) ───

    public function studentLogin(Request $request): JsonResponse
    {
        $cleanId = $this->extractIdentifier($request);
        $password = (string) $request->input('password', '');
        $channel = strtolower(trim((string) ($request->input('channel') ?? $request->input('preferredChannel') ?? '')));

        if ($cleanId === '') {
            return response()->json(['success' => false, 'error' => 'Student ID is required.'], 400);
        }

        $elig = $this->otpFlow->validateGranteeEligibility($cleanId);
        if (!$elig['isEligible']) {
            return response()->json($elig, 403);
        }

        $grantee = $elig['grantee'];
        $studentNo = (string) $grantee['student_no'];
        $isFirst = (bool) $grantee['is_first_login'];

        // Find existing user record if any
        $existingUser = User::where('id', $grantee['uid'] ?? '')
            ->orWhere('student_no', $studentNo)
            ->first();

        if ($isFirst) {
            $matchesInitial = $this->matchesInitialStudentId($password, $grantee, $cleanId);
            if (!$matchesInitial) {
                // Check if user already has a custom password in MySQL users table
                if ($existingUser && $password !== '' && Hash::check($password, $existingUser->password)) {
                    $this->markFirstLoginDone($grantee, $existingUser, 'password');
                    $token = $existingUser->createToken('scholardoc-student')->plainTextToken;
                    return response()->json([
                        'success' => true,
                        'requiresOtp' => false,
                        'isFirstLogin' => false,
                        'studentId' => $studentNo,
                        'token' => $token,
                        'user' => $existingUser->toCompatUser(),
                        'student' => $grantee,
                        'message' => 'Authenticated successfully.',
                    ]);
                }

                return response()->json([
                    'success' => false,
                    'requiresOtp' => false,
                    'isFirstLogin' => true,
                    'error' => 'Invalid initial credentials. On your first login, please enter your Student ID as both your username and password.',
                ], 401);
            }

            // First-login OTP channel availability
            $contacts = $this->otpFlow->resolveContacts($grantee);
            $smsReady = $contacts['hasSms'] && $this->sms->isConfigured();
            $emailReady = $contacts['hasEmail'] && $this->mail->isConfigured();
            $available = ['sms' => $smsReady, 'email' => $emailReady];

            if (!$contacts['hasSms'] && !$contacts['hasEmail']) {
                return response()->json([
                    'success' => false,
                    'error' => 'No valid mobile number or email address is registered for your account. Please contact the Scholarship Office.',
                ], 400);
            }
            if (!$smsReady && !$emailReady) {
                return response()->json([
                    'success' => false,
                    'error' => 'Verification delivery gateways (SMS and Email) are currently unavailable.',
                ], 503);
            }

            if ($channel === '') {
                if ($smsReady && $emailReady) {
                    return response()->json([
                        'success' => true,
                        'requiresOtp' => true,
                        'isFirstLogin' => true,
                        'requiresChannelSelection' => true,
                        'studentId' => $studentNo,
                        'fullName' => $grantee['full_name'] ?? '',
                        'maskedPhone' => $contacts['maskedPhone'],
                        'maskedEmail' => $contacts['maskedEmail'],
                        'availableChannels' => $available,
                        'smsAvailable' => $smsReady,
                        'emailAvailable' => $emailReady,
                        'message' => 'Please choose how you want to receive your 6-digit verification code.',
                    ]);
                }
                $channel = $smsReady ? 'sms' : 'email';
            }

            if (!in_array($channel, ['sms', 'email'], true) || !$available[$channel]) {
                return response()->json([
                    'success' => false,
                    'availableChannels' => $available,
                    'error' => 'The selected OTP channel is not available for your account.',
                ], 400);
            }

            $dispatched = $this->otpFlow->createAndDispatchOtp('first_login', $grantee, $channel, $request->input('channel') === null);
            $body = $dispatched['body'];
            $body['requiresOtp'] = true;
            $body['isFirstLogin'] = true;
            return response()->json($body, $dispatched['statusCode']);
        }

        // Returning student
        $token = null;
        $userObj = null;
        if ($password !== '') {
            $user = $this->findOrProvisionStudentUser($grantee, $studentNo);
            if (Hash::check($password, $user->password)) {
                $token = $user->createToken('scholardoc-student')->plainTextToken;
                $userObj = $user->toCompatUser();
            } else {
                return response()->json([
                    'success' => false,
                    'requiresOtp' => false,
                    'isFirstLogin' => false,
                    'error' => "Incorrect password for Student ID \"{$cleanId}\". Please enter your registered password.",
                ], 401);
            }
        }

        return response()->json([
            'success' => true,
            'requiresOtp' => false,
            'isFirstLogin' => false,
            'studentId' => $studentNo,
            'token' => $token,
            'user' => $userObj,
            'student' => $grantee,
            'message' => 'Returning student verified.',
        ]);
    }

    private function markFirstLoginDone(array $grantee, ?User $user, string $channel): void
    {
        $nowIso = now()->utc()->toIso8601String();
        $docs = is_array($grantee['documents'] ?? null) ? $grantee['documents'] : [];
        $docs['first_login_completed'] = true;
        $docs['otp_verified_at'] = $docs['otp_verified_at'] ?? $nowIso;
        unset($docs['first_login_otp']);
        if ($user) {
            $docs['auth_email'] = $user->email;
        }

        if (!empty($grantee['id'])) {
            $update = [
                'documents' => json_encode($docs),
                'updated_at' => now()->utc()->format('Y-m-d H:i:s'),
            ];
            if ($user) {
                $update['uid'] = $user->id;
            }
            DB::table('student_grantees')->where('id', $grantee['id'])->update($update);
        }

        if ($user) {
            $meta = is_array($user->user_metadata) ? $user->user_metadata : [];
            $meta['first_login_completed'] = true;
            $meta['otp_verified_at'] = $meta['otp_verified_at'] ?? $nowIso;
            $user->user_metadata = $meta;
            $user->save();
        }
    }

    public function verifyFirstLoginOtp(Request $request): JsonResponse
    {
        $cleanId = $this->extractIdentifier($request);
        $otp = (string) ($request->input('otp') ?? $request->input('otpCode') ?? '');
        $challengeToken = $request->input('challengeToken');
        $password = (string) $request->input('password', '');

        $elig = $this->otpFlow->validateGranteeEligibility($cleanId);
        if (!$elig['isEligible']) {
            return response()->json($elig, 403);
        }
        $grantee = $elig['grantee'];
        $studentNo = (string) $grantee['student_no'];

        $res = $this->otpFlow->verifyOtp('first_login', $studentNo, $otp, is_string($challengeToken) ? $challengeToken : null);
        if ($res['statusCode'] !== 200) {
            return response()->json($res['body'], $res['statusCode']);
        }

        $user = $this->findOrProvisionStudentUser($grantee, $password ?: $studentNo);
        $channel = $res['body']['channel'] ?? 'sms';
        $this->markFirstLoginDone($grantee, $user, $channel);

        try {
            DB::table('audit_logs')->insert([
                'id' => (string) Str::uuid(),
                'action' => 'First-login ' . strtoupper($channel) . ' OTP verified',
                'userName' => $grantee['full_name'] ?? $studentNo,
                'role' => 'Student',
                'studentId' => $studentNo,
                'timestamp' => now()->utc()->format('Y-m-d H:i:s'),
            ]);
        } catch (\Throwable) {
        }

        $token = $user->createToken('scholardoc-student')->plainTextToken;

        return response()->json([
            'success' => true,
            'verified' => true,
            'channel' => $channel,
            'studentId' => $studentNo,
            'email' => $user->email,
            'granteeUid' => $user->id,
            'token' => $token,
            'user' => $user->toCompatUser(),
            'student' => $grantee,
            'message' => 'OTP verified successfully! Signing into Student Portal...',
        ]);
    }

    public function resendFirstLoginOtp(Request $request): JsonResponse
    {
        $cleanId = $this->extractIdentifier($request);
        $elig = $this->otpFlow->validateGranteeEligibility($cleanId);
        if (!$elig['isEligible']) {
            return response()->json($elig, 403);
        }

        $grantee = $elig['grantee'];
        $studentNo = (string) $grantee['student_no'];
        $contacts = $this->otpFlow->resolveContacts($grantee);
        $prev = $this->otpFlow->getActiveSession('first_login', $studentNo);
        $channel = strtolower(trim((string) ($request->input('channel') ?? $prev->channel ?? ($contacts['hasSms'] ? 'sms' : 'email'))));

        if (!in_array($channel, ['sms', 'email'], true)) {
            return response()->json(['success' => false, 'error' => 'Invalid channel.'], 400);
        }

        $res = $this->otpFlow->createAndDispatchOtp('first_login', $grantee, $channel, false);
        return response()->json($res['body'], $res['statusCode']);
    }

    public function firstLoginDeliveryStatus(Request $request): JsonResponse
    {
        return $this->deliveryStatusFor('first_login', $request);
    }

    public function firstLoginStatus(Request $request): JsonResponse
    {
        $cleanId = $this->extractIdentifier($request);
        $elig = $this->otpFlow->validateGranteeEligibility($cleanId);
        if (!$elig['isEligible']) {
            return response()->json([
                'success' => true,
                'isEligible' => false,
                'firstLoginCompleted' => false,
                'requiresOtp' => false,
                'message' => $elig['message'],
            ]);
        }

        $grantee = $elig['grantee'];
        $studentNo = (string) $grantee['student_no'];
        $contacts = $this->otpFlow->resolveContacts($grantee);
        $session = $this->otpFlow->getActiveSession('first_login', $studentNo);

        return response()->json([
            'success' => true,
            'isEligible' => true,
            'firstLoginCompleted' => (bool) $grantee['first_login_completed'],
            'requiresOtp' => (bool) $grantee['is_first_login'],
            'hasActiveSession' => $session !== null,
            'studentId' => $studentNo,
            'channel' => $session->channel ?? ($contacts['hasSms'] ? 'sms' : 'email'),
            'deliveryStatus' => $session->delivery_status ?? null,
            'deliveryMessage' => $session->delivery_message ?? null,
            'deliveryError' => $session->delivery_error ?? null,
            'maskedPhone' => $contacts['maskedPhone'],
            'maskedEmail' => $contacts['maskedEmail'],
            'availableChannels' => [
                'sms' => $contacts['hasSms'] && $this->sms->isConfigured(),
                'email' => $contacts['hasEmail'] && $this->mail->isConfigured(),
            ],
        ]);
    }

    public function resetFirstLogin(Request $request): JsonResponse
    {
        $cleanId = $this->extractIdentifier($request);
        $elig = $this->otpFlow->validateGranteeEligibility($cleanId);
        if (!$elig['isEligible']) {
            return response()->json($elig, 404);
        }
        $grantee = $elig['grantee'];
        $studentNo = (string) $grantee['student_no'];

        DB::table('otp_sessions')->where('purpose', 'first_login')->where('student_id', $studentNo)->delete();

        $docs = is_array($grantee['documents'] ?? null) ? $grantee['documents'] : [];
        $docs['first_login_completed'] = false;
        unset($docs['otp_verified_at'], $docs['has_custom_password'], $docs['first_login_otp']);
        DB::table('student_grantees')->where('id', $grantee['id'])->update([
            'documents' => json_encode($docs),
            'updated_at' => now()->utc()->format('Y-m-d H:i:s'),
        ]);

        return response()->json(['success' => true, 'studentId' => $studentNo, 'message' => 'First-login OTP status reset.']);
    }

    // ── 3. Password Change OTP Flow ────────────────────────────────────────

    public function passwordChangeChannels(Request $request): JsonResponse
    {
        return $this->channelsFor('password_change', $request, 403);
    }

    public function passwordChangeSend(Request $request): JsonResponse
    {
        return $this->sendFor('password_change', $request, 403);
    }

    public function passwordChangeDeliveryStatus(Request $request): JsonResponse
    {
        return $this->deliveryStatusFor('password_change', $request);
    }

    public function passwordChangeVerify(Request $request): JsonResponse
    {
        $cleanId = $this->extractIdentifier($request);
        $otp = (string) ($request->input('otp') ?? $request->input('otpCode') ?? '');
        $challengeToken = $request->input('challengeToken');

        $elig = $this->otpFlow->validateGranteeEligibility($cleanId);
        if (!$elig['isEligible']) {
            return response()->json($elig, 403);
        }
        $grantee = $elig['grantee'];
        $studentNo = (string) $grantee['student_no'];

        $res = $this->otpFlow->verifyOtp('password_change', $studentNo, $otp, is_string($challengeToken) ? $challengeToken : null);
        if ($res['statusCode'] !== 200) {
            return response()->json($res['body'], $res['statusCode']);
        }

        $nonce = bin2hex(random_bytes(16));
        $expiresAtMs = (time() + 300) * 1000;
        $channel = $res['body']['channel'] ?? 'email';
        $token = $this->otpFlow->signPayload([
            'purpose' => 'password_change',
            'studentId' => $studentNo,
            'nonce' => $nonce,
            'channel' => $channel,
            'expiresAt' => $expiresAtMs,
        ]);

        $docs = is_array($grantee['documents'] ?? null) ? $grantee['documents'] : [];
        $docs['password_change_verified'] = [
            'nonce' => $nonce,
            'channel' => $channel,
            'verifiedAt' => now()->utc()->toIso8601String(),
            'expiresAt' => $expiresAtMs,
            'consumed' => false,
        ];
        DB::table('student_grantees')->where('id', $grantee['id'])->update([
            'documents' => json_encode($docs),
            'updated_at' => now()->utc()->format('Y-m-d H:i:s'),
        ]);

        return response()->json([
            'success' => true,
            'verified' => true,
            'channel' => $channel,
            'studentId' => $studentNo,
            'verificationToken' => $token,
            'expiresIn' => 300,
            'message' => 'OTP verified. You may now update your password.',
        ]);
    }

    public function passwordChangeValidate(Request $request): JsonResponse
    {
        $cleanId = $this->extractIdentifier($request);
        $token = (string) $request->input('verificationToken', '');
        $consume = $request->input('consume', true) !== false;

        $signed = $this->otpFlow->verifySignedPayload($token);
        if (!$signed || ($signed['purpose'] ?? '') !== 'password_change') {
            return response()->json(['success' => false, 'valid' => false, 'error' => 'Invalid verification token.'], 400);
        }
        if (($signed['expiresAt'] ?? 0) < (time() * 1000)) {
            return response()->json(['success' => false, 'valid' => false, 'expired' => true, 'error' => 'Verification token expired.'], 400);
        }

        $elig = $this->otpFlow->validateGranteeEligibility($cleanId ?: (string) ($signed['studentId'] ?? ''));
        if (!$elig['isEligible']) {
            return response()->json(['success' => false, 'valid' => false, 'error' => 'Student not found.'], 403);
        }
        $grantee = $elig['grantee'];
        $studentNo = (string) $grantee['student_no'];
        if (($signed['studentId'] ?? '') !== $studentNo) {
            return response()->json(['success' => false, 'valid' => false, 'error' => 'Token does not belong to this student.'], 403);
        }

        $docs = is_array($grantee['documents'] ?? null) ? $grantee['documents'] : [];
        $stored = $docs['password_change_verified'] ?? null;
        if (is_array($stored) && (!empty($stored['consumed']) || (($stored['nonce'] ?? '') !== ($signed['nonce'] ?? '')))) {
            return response()->json(['success' => false, 'valid' => false, 'error' => 'Verification token has already been used or superseded.'], 400);
        }

        if ($consume && is_array($stored)) {
            $docs['password_change_verified']['consumed'] = true;
            DB::table('student_grantees')->where('id', $grantee['id'])->update([
                'documents' => json_encode($docs),
                'updated_at' => now()->utc()->format('Y-m-d H:i:s'),
            ]);
        }

        return response()->json([
            'success' => true,
            'valid' => true,
            'studentId' => $studentNo,
            'channel' => $signed['channel'] ?? 'email',
            'message' => 'Verification token valid.',
        ]);
    }

    // ── 4. Forgot Password OTP & Reset Flow ────────────────────────────────

    public function forgotPasswordChannels(Request $request): JsonResponse
    {
        if ($this->isAdminIdentifier($this->extractIdentifier($request))) {
            return response()->json(['success' => false, 'error' => 'Forgot password recovery is available for Student accounts only.'], 403);
        }
        return $this->channelsFor('forgot_password', $request, 404);
    }

    public function forgotPasswordSend(Request $request): JsonResponse
    {
        if ($this->isAdminIdentifier($this->extractIdentifier($request))) {
            return response()->json(['success' => false, 'error' => 'Forgot password recovery is available for Student accounts only.'], 403);
        }
        return $this->sendFor('forgot_password', $request, 404);
    }

    public function forgotPasswordDeliveryStatus(Request $request): JsonResponse
    {
        return $this->deliveryStatusFor('forgot_password', $request);
    }

    public function forgotPasswordVerify(Request $request): JsonResponse
    {
        $cleanId = $this->extractIdentifier($request);
        $otp = (string) ($request->input('otp') ?? $request->input('otpCode') ?? '');
        $challengeToken = $request->input('challengeToken');

        $elig = $this->otpFlow->validateGranteeEligibility($cleanId);
        if (!$elig['isEligible']) {
            return response()->json($elig, 404);
        }
        $grantee = $elig['grantee'];
        $studentNo = (string) $grantee['student_no'];

        $res = $this->otpFlow->verifyOtp('forgot_password', $studentNo, $otp, is_string($challengeToken) ? $challengeToken : null);
        if ($res['statusCode'] !== 200) {
            return response()->json($res['body'], $res['statusCode']);
        }

        $nonce = bin2hex(random_bytes(16));
        $expiresAtMs = (time() + 600) * 1000;
        $channel = $res['body']['channel'] ?? 'email';
        $resetToken = $this->otpFlow->signPayload([
            'purpose' => 'forgot_password_reset',
            'studentId' => $studentNo,
            'nonce' => $nonce,
            'channel' => $channel,
            'expiresAt' => $expiresAtMs,
        ]);

        $docs = is_array($grantee['documents'] ?? null) ? $grantee['documents'] : [];
        $docs['forgot_password_verified'] = [
            'nonce' => $nonce,
            'channel' => $channel,
            'verifiedAt' => now()->utc()->toIso8601String(),
            'expiresAt' => $expiresAtMs,
            'consumed' => false,
        ];
        DB::table('student_grantees')->where('id', $grantee['id'])->update([
            'documents' => json_encode($docs),
            'updated_at' => now()->utc()->format('Y-m-d H:i:s'),
        ]);

        return response()->json([
            'success' => true,
            'verified' => true,
            'channel' => $channel,
            'studentId' => $studentNo,
            'resetToken' => $resetToken,
            'expiresIn' => 600,
            'message' => 'Recovery code verified! You can now set a new password.',
        ]);
    }

    public function forgotPasswordReset(Request $request): JsonResponse
    {
        $cleanId = $this->extractIdentifier($request);
        $resetToken = (string) $request->input('resetToken', '');
        $newPassword = (string) $request->input('newPassword', '');
        $confirmPassword = (string) ($request->input('confirmPassword') ?? $newPassword);

        $signed = $this->otpFlow->verifySignedPayload($resetToken);
        if (!$signed || ($signed['purpose'] ?? '') !== 'forgot_password_reset') {
            return response()->json(['success' => false, 'error' => 'Invalid or expired reset token.'], 400);
        }
        if (($signed['expiresAt'] ?? 0) < (time() * 1000)) {
            return response()->json(['success' => false, 'expired' => true, 'error' => 'Password reset session expired. Please request a new code.'], 400);
        }

        $elig = $this->otpFlow->validateGranteeEligibility($cleanId ?: (string) ($signed['studentId'] ?? ''));
        if (!$elig['isEligible']) {
            return response()->json(['success' => false, 'error' => 'Student grantee account not found.'], 404);
        }
        $grantee = $elig['grantee'];
        $studentNo = (string) $grantee['student_no'];

        if (($signed['studentId'] ?? '') !== $studentNo) {
            return response()->json(['success' => false, 'error' => 'Reset token does not match this student.'], 403);
        }

        $policyErr = $this->otpFlow->validateResetPasswordPolicy($newPassword, $confirmPassword, [$cleanId, $studentNo]);
        if ($policyErr) {
            return response()->json(['success' => false, 'error' => $policyErr], 400);
        }

        $docs = is_array($grantee['documents'] ?? null) ? $grantee['documents'] : [];
        $stored = $docs['forgot_password_verified'] ?? null;
        if (!is_array($stored) || !empty($stored['consumed']) || (($stored['nonce'] ?? '') !== ($signed['nonce'] ?? ''))) {
            return response()->json(['success' => false, 'error' => 'Reset token was already used or superseded.'], 400);
        }

        // Clean MySQL password update (no @scholardoc.com duplicate account hack!)
        $user = $this->findOrProvisionStudentUser($grantee, $newPassword);
        $nowIso = now()->utc()->toIso8601String();
        $meta = is_array($user->user_metadata) ? $user->user_metadata : [];
        $meta['has_custom_password'] = true;
        $meta['first_login_completed'] = true;
        $meta['otp_verified_at'] = $meta['otp_verified_at'] ?? $nowIso;
        $meta['password_updated_at'] = $nowIso;
        $meta['password_reset_at'] = $nowIso;

        $user->password = Hash::make($newPassword);
        $user->user_metadata = $meta;
        $user->save();
        $user->tokens()->delete();

        $channel = $signed['channel'] ?? 'email';
        $docs['auth_email'] = $user->email;
        $docs['enforce_canonical_auth_email'] = true;
        $docs['first_login_completed'] = true;
        $docs['has_custom_password'] = true;
        $docs['otp_verified_at'] = $docs['otp_verified_at'] ?? $nowIso;
        $docs['password_updated_at'] = $nowIso;
        $docs['password_reset_at'] = $nowIso;
        $docs['password_reset_otp_channel'] = $channel;
        $docs['forgot_password_verified']['consumed'] = true;
        unset($docs['forgot_password_otp']);

        DB::table('student_grantees')->where('id', $grantee['id'])->update([
            'uid' => $user->id,
            'documents' => json_encode($docs),
            'updated_at' => now()->utc()->format('Y-m-d H:i:s'),
        ]);

        try {
            DB::table('audit_logs')->insert([
                'id' => (string) Str::uuid(),
                'action' => 'Reset account password via ' . strtoupper($channel) . ' OTP',
                'userName' => $grantee['full_name'] ?? $studentNo,
                'role' => 'Student',
                'studentId' => $studentNo,
                'timestamp' => now()->utc()->format('Y-m-d H:i:s'),
            ]);
            DB::table('notifications')->insert([
                'id' => (string) Str::uuid(),
                'studentId' => $user->id,
                'title' => 'Password Reset Successful',
                'message' => 'Your ScholarDoc password has been reset successfully. You can now sign in with your new password.',
                'type' => 'success',
                'isRead' => 0,
                'timestamp' => now()->utc()->format('Y-m-d H:i:s'),
            ]);
        } catch (\Throwable) {
        }

        return response()->json([
            'success' => true,
            'studentId' => $studentNo,
            'channel' => $channel,
            'message' => 'Your password has been reset successfully! You can now sign in with your new password.',
        ]);
    }

    // ── Shared Helpers ─────────────────────────────────────────────────────

    private function isAdminIdentifier(string $id): bool
    {
        $l = strtolower(trim($id));
        return in_array($l, ['admin', 'superadmin', 'registrar'], true) || str_contains($l, 'admin@');
    }

    private function channelsFor(string $purpose, Request $request, int $ineligibleStatus): JsonResponse
    {
        $cleanId = $this->extractIdentifier($request);
        $elig = $this->otpFlow->validateGranteeEligibility($cleanId);
        if (!$elig['isEligible']) {
            return response()->json($elig, $ineligibleStatus);
        }

        $grantee = $elig['grantee'];
        $studentNo = (string) $grantee['student_no'];
        $contacts = $this->otpFlow->resolveContacts($grantee);
        if (!$contacts['hasSms'] && !$contacts['hasEmail']) {
            return response()->json(['success' => false, 'error' => 'No valid mobile number or email address is registered for your account.'], 400);
        }

        $smsReady = $contacts['hasSms'] && $this->sms->isConfigured();
        $emailReady = $contacts['hasEmail'] && $this->mail->isConfigured();
        if (!$smsReady && !$emailReady) {
            return response()->json(['success' => false, 'error' => 'SMS and Email verification gateways are currently unconfigured.'], 503);
        }

        $session = $this->otpFlow->getActiveSession($purpose, $studentNo);
        return response()->json([
            'success' => true,
            'studentId' => $studentNo,
            'fullName' => $grantee['full_name'] ?? '',
            'maskedPhone' => $contacts['maskedPhone'],
            'maskedEmail' => $contacts['maskedEmail'],
            'availableChannels' => ['sms' => $smsReady, 'email' => $emailReady],
            'smsAvailable' => $smsReady,
            'emailAvailable' => $emailReady,
            'channelCooldowns' => $this->otpFlow->getChannelCooldowns($session),
            'message' => 'Verification channels retrieved.',
        ]);
    }

    private function sendFor(string $purpose, Request $request, int $ineligibleStatus): JsonResponse
    {
        $cleanId = $this->extractIdentifier($request);
        $channel = strtolower(trim((string) ($request->input('channel') ?? $request->input('preferredChannel') ?? '')));
        if (!in_array($channel, ['sms', 'email'], true)) {
            return response()->json(['success' => false, 'error' => 'Please select a valid verification channel (sms or email).'], 400);
        }

        $elig = $this->otpFlow->validateGranteeEligibility($cleanId);
        if (!$elig['isEligible']) {
            return response()->json($elig, $ineligibleStatus);
        }
        $grantee = $elig['grantee'];
        $contacts = $this->otpFlow->resolveContacts($grantee);

        if ($channel === 'sms' && !$contacts['hasSms']) {
            return response()->json(['success' => false, 'error' => 'No valid Philippine mobile number is registered for your account.'], 400);
        }
        if ($channel === 'email' && !$contacts['hasEmail']) {
            return response()->json(['success' => false, 'error' => 'No valid email address is registered for your account.'], 400);
        }
        if ($channel === 'sms' && !$this->sms->isConfigured()) {
            return response()->json(['success' => false, 'error' => 'SMS gateway is currently unconfigured.'], 503);
        }
        if ($channel === 'email' && !$this->mail->isConfigured()) {
            return response()->json(['success' => false, 'error' => 'Email gateway is currently unconfigured.'], 503);
        }

        $res = $this->otpFlow->createAndDispatchOtp($purpose, $grantee, $channel, false);
        return response()->json($res['body'], $res['statusCode']);
    }

    private function deliveryStatusFor(string $purpose, Request $request): JsonResponse
    {
        $cleanId = $this->extractIdentifier($request);
        $elig = $this->otpFlow->validateGranteeEligibility($cleanId);
        $grantee = $elig['grantee'] ?? null;
        $studentNo = $grantee ? (string) $grantee['student_no'] : $cleanId;
        $contacts = $grantee ? $this->otpFlow->resolveContacts($grantee) : [
            'hasSms' => false, 'hasEmail' => false, 'maskedPhone' => null, 'maskedEmail' => null,
        ];
        $available = [
            'sms' => $contacts['hasSms'] && $this->sms->isConfigured(),
            'email' => $contacts['hasEmail'] && $this->mail->isConfigured(),
        ];

        $session = $this->otpFlow->getActiveSession($purpose, $studentNo);
        if (!$session) {
            return response()->json([
                'success' => true,
                'hasActiveSession' => false,
                'studentId' => $studentNo,
                'maskedPhone' => $contacts['maskedPhone'],
                'maskedEmail' => $contacts['maskedEmail'],
                'availableChannels' => $available,
                'smsAvailable' => $available['sms'],
                'emailAvailable' => $available['email'],
            ]);
        }

        $cooldowns = $this->otpFlow->getChannelCooldowns($session);
        $expiresIn = max(0, strtotime($session->expires_at . ' UTC') - time());

        return response()->json([
            'success' => true,
            'hasActiveSession' => $expiresIn > 0,
            'studentId' => $studentNo,
            'channel' => $session->channel,
            'deliveryStatus' => $session->delivery_status,
            'deliveryMessage' => $session->delivery_message,
            'deliveryError' => $session->delivery_error,
            'deliveryLatencyMs' => $session->delivery_latency_ms,
            'maskedPhone' => $session->masked_phone ?? $contacts['maskedPhone'],
            'maskedEmail' => $session->masked_email ?? $contacts['maskedEmail'],
            'availableChannels' => $available,
            'smsAvailable' => $available['sms'],
            'emailAvailable' => $available['email'],
            'expiresIn' => $expiresIn,
            'resendCooldown' => $cooldowns[$session->channel] ?? 0,
            'channelCooldowns' => $cooldowns,
        ]);
    }
}
