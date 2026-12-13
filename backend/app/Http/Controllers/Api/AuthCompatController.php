<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\User;
use App\Services\OtpFlowService;
use App\Services\SchemaRegistry;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Str;
use Laravel\Sanctum\PersonalAccessToken;

class AuthCompatController extends Controller
{
    public function __construct(
        private readonly OtpFlowService $otpFlow,
    ) {
    }

    private function buildSessionPayload(User $user, string $plainToken): array
    {
        $compatUser = $user->toCompatUser();
        return [
            'access_token' => $plainToken,
            'refresh_token' => $plainToken,
            'token_type' => 'bearer',
            'expires_in' => 86400 * 30,
            'expires_at' => now()->addDays(30)->timestamp,
            'user' => $compatUser,
        ];
    }

    private function resolveUserFromToken(Request $request): ?array
    {
        $tokenStr = $request->bearerToken();
        if (!$tokenStr) {
            return null;
        }
        $pat = PersonalAccessToken::findToken($tokenStr);
        if (!$pat || !$pat->tokenable instanceof User) {
            return null;
        }
        return ['user' => $pat->tokenable, 'token' => $pat, 'plain' => $tokenStr];
    }

    /**
     * Find a user by email, synthetic student email (<id>@scholardoc.com), username, or student_no.
     */
    private function findUserByIdentifier(string $identifier): ?User
    {
        $clean = strtolower(trim($identifier));
        if ($clean === '') {
            return null;
        }

        $user = User::whereRaw('LOWER(email) = ?', [$clean])->first();
        if ($user) {
            return $user;
        }

        // Check synthetic student emails: 2023304666@scholardoc.com, 2023304666_auth@scholardoc.com, etc.
        if (str_ends_with($clean, '@scholardoc.com')) {
            $local = substr($clean, 0, -strlen('@scholardoc.com'));
            $stripped = preg_replace('/(_auth|_r[0-9a-f]+|_\d{10,})$/i', '', $local) ?? $local;
            $cleanNo = preg_replace('/[\s\-_]/', '', $stripped) ?? $stripped;

            // Match admin aliases ('admin@scholardoc.com' -> registrar@scholardoc.com if only one non-super admin exists)
            if ($local === 'admin') {
                $adminRow = DB::table('admins')->whereRaw("LOWER(role) != 'super admin'")->first();
                if ($adminRow) {
                    $u = User::find($adminRow->uid) ?? User::whereRaw('LOWER(email) = ?', [strtolower($adminRow->email)])->first();
                    if ($u) {
                        return $u;
                    }
                }
            }

            $u = User::where('student_no', $stripped)
                ->orWhere('student_no', $cleanNo)
                ->orWhereRaw('LOWER(username) = ?', [$local])
                ->first();
            if ($u) {
                return $u;
            }
        }

        // Match by username or student_no directly
        $cleanNo = preg_replace('/[\s\-]/', '', $clean) ?? $clean;
        return User::whereRaw('LOWER(username) = ?', [$clean])
            ->orWhere('student_no', $clean)
            ->orWhere('student_no', $cleanNo)
            ->first();
    }

    /**
     * POST /api/auth/compat/signin (Supabase signInWithPassword drop-in)
     */
    public function signIn(Request $request): JsonResponse
    {
        $email = trim((string) $request->input('email', ''));
        $password = (string) $request->input('password', '');

        if ($email === '' || $password === '') {
            return response()->json([
                'data' => ['user' => null, 'session' => null],
                'error' => ['message' => 'Invalid login credentials', 'status' => 400],
            ], 400);
        }

        $user = $this->findUserByIdentifier($email);
        if (!$user || !Hash::check($password, $user->password)) {
            return response()->json([
                'data' => ['user' => null, 'session' => null],
                'error' => ['message' => 'Invalid login credentials', 'status' => 400],
            ], 400);
        }

        $plainToken = $user->createToken('scholardoc-web')->plainTextToken;
        $session = $this->buildSessionPayload($user, $plainToken);

        return response()->json([
            'data' => [
                'user' => $session['user'],
                'session' => $session,
            ],
            'error' => null,
        ]);
    }

    /**
     * POST /api/auth/compat/signup (Supabase signUp drop-in)
     */
    public function signUp(Request $request): JsonResponse
    {
        $email = strtolower(trim((string) $request->input('email', '')));
        $password = (string) $request->input('password', '');
        $meta = is_array($request->input('options.data'))
            ? $request->input('options.data')
            : (is_array($request->input('data')) ? $request->input('data') : []);

        if ($email === '' || strlen($password) < 6) {
            return response()->json([
                'data' => ['user' => null, 'session' => null],
                'error' => ['message' => 'Valid email and password (min 6 characters) are required.', 'status' => 422],
            ], 422);
        }

        $existing = User::whereRaw('LOWER(email) = ?', [$email])->first();
        if ($existing) {
            return response()->json([
                'data' => ['user' => null, 'session' => null],
                'error' => ['message' => 'User already registered', 'status' => 422],
            ], 422);
        }

        $role = (string) ($meta['role'] ?? 'Student');
        $studentNo = isset($meta['student_no']) ? trim((string) $meta['student_no']) : null;
        $username = isset($meta['username']) ? trim((string) $meta['username']) : null;

        // If this is a student with an existing grantee uid, link that UUID when available
        $preferredId = null;
        if ($studentNo) {
            $grantee = DB::table('student_grantees')->where('student_no', $studentNo)->first();
            if ($grantee && !empty($grantee->uid) && !User::where('id', $grantee->uid)->exists()) {
                $preferredId = $grantee->uid;
            }
        }

        $user = User::create([
            'id' => $preferredId ?: (string) Str::uuid(),
            'name' => $meta['full_name'] ?? $username ?? $studentNo ?? $email,
            'email' => $email,
            'username' => $username,
            'student_no' => $studentNo,
            'role' => $role,
            'password' => Hash::make($password),
            'user_metadata' => $meta,
        ]);

        $plainToken = $user->createToken('scholardoc-web')->plainTextToken;
        $session = $this->buildSessionPayload($user, $plainToken);

        return response()->json([
            'data' => [
                'user' => $session['user'],
                'session' => $session,
            ],
            'error' => null,
        ]);
    }

    /**
     * GET /api/auth/compat/user & GET /api/auth/me
     */
    public function user(Request $request): JsonResponse
    {
        $resolved = $this->resolveUserFromToken($request);
        if (!$resolved) {
            return response()->json([
                'data' => ['user' => null, 'session' => null],
                'error' => ['message' => 'Unauthenticated', 'status' => 401],
            ], 401);
        }

        $user = $resolved['user'];
        $session = $this->buildSessionPayload($user, $resolved['plain']);

        return response()->json([
            'data' => [
                'user' => $session['user'],
                'session' => $session,
            ],
            'user' => $session['user'],
            'error' => null,
        ]);
    }

    /**
     * PUT /api/auth/compat/user (Supabase updateUser drop-in)
     */
    public function updateUser(Request $request): JsonResponse
    {
        $resolved = $this->resolveUserFromToken($request);
        if (!$resolved) {
            return response()->json([
                'data' => ['user' => null],
                'error' => ['message' => 'Unauthenticated', 'status' => 401],
            ], 401);
        }

        /** @var User $user */
        $user = $resolved['user'];

        if ($request->filled('password')) {
            $newPwd = (string) $request->input('password');
            if (strlen($newPwd) < 6) {
                return response()->json([
                    'data' => ['user' => null],
                    'error' => ['message' => 'Password must be at least 6 characters.', 'status' => 422],
                ], 422);
            }
            $user->password = Hash::make($newPwd);
        }

        if ($request->filled('email')) {
            $newEmail = strtolower(trim((string) $request->input('email')));
            if ($newEmail !== strtolower($user->email)) {
                if (User::whereRaw('LOWER(email) = ?', [$newEmail])->where('id', '!=', $user->id)->exists()) {
                    return response()->json([
                        'data' => ['user' => null],
                        'error' => ['message' => 'Email already in use.', 'status' => 422],
                    ], 422);
                }
                $user->email = $newEmail;
            }
        }

        if (is_array($request->input('data'))) {
            $existingMeta = is_array($user->user_metadata) ? $user->user_metadata : [];
            $user->user_metadata = array_merge($existingMeta, $request->input('data'));
            if (isset($user->user_metadata['full_name'])) {
                $user->name = (string) $user->user_metadata['full_name'];
            }
        }

        $user->save();

        return response()->json([
            'data' => ['user' => $user->toCompatUser()],
            'error' => null,
        ]);
    }

    /**
     * POST /api/auth/compat/signout & POST /api/auth/logout
     */
    public function signOut(Request $request): JsonResponse
    {
        $resolved = $this->resolveUserFromToken($request);
        if ($resolved) {
            $scope = strtolower((string) $request->input('scope', 'local'));
            /** @var User $user */
            $user = $resolved['user'];
            /** @var PersonalAccessToken $currentPat */
            $currentPat = $resolved['token'];

            if ($scope === 'others') {
                $user->tokens()->where('id', '!=', $currentPat->id)->delete();
            } elseif ($scope === 'global') {
                $user->tokens()->delete();
            } else {
                $currentPat->delete();
            }
        }

        return response()->json(['success' => true, 'error' => null]);
    }

    /**
     * POST /api/auth/admin-login (Clean Flutter Admin / Super Admin login)
     */
    public function adminLogin(Request $request): JsonResponse
    {
        $username = trim((string) ($request->input('username') ?? $request->input('email') ?? $request->input('identifier') ?? ''));
        $password = (string) $request->input('password', '');

        if ($username === '' || $password === '') {
            return response()->json(['success' => false, 'error' => 'Username and password are required.'], 400);
        }

        $lower = strtolower($username);
        $adminRow = DB::table('admins')
            ->whereRaw('LOWER(email) = ?', [$lower])
            ->orWhereRaw('LOWER(username) = ?', [$lower])
            ->first();

        if (!$adminRow && ($lower === 'admin' || $lower === 'registrar')) {
            $adminRow = DB::table('admins')->whereRaw("LOWER(role) != 'super admin'")->first();
        } elseif (!$adminRow && $lower === 'superadmin') {
            $adminRow = DB::table('admins')->whereRaw("LOWER(role) = 'super admin'")->first();
        }

        $user = $adminRow
            ? (User::find($adminRow->uid) ?? User::whereRaw('LOWER(email) = ?', [strtolower($adminRow->email)])->first())
            : $this->findUserByIdentifier($username);

        if (!$user || !Hash::check($password, $user->password)) {
            return response()->json(['success' => false, 'error' => 'Invalid administrator credentials.'], 401);
        }

        // Verify admin role
        $role = $adminRow->role ?? $user->role;
        if (!in_array(strtolower((string) $role), ['admin', 'super admin', 'superadmin', 'registrar'], true)) {
            return response()->json(['success' => false, 'error' => 'Account is not authorized as an administrator.'], 403);
        }

        $plainToken = $user->createToken('scholardoc-mobile-admin')->plainTextToken;
        $session = $this->buildSessionPayload($user, $plainToken);

        try {
            DB::table('audit_logs')->insert([
                'id' => (string) Str::uuid(),
                'action' => 'Logged into Admin Dashboard',
                'userName' => $adminRow->username ?? $username,
                'role' => $role,
                'studentId' => strtolower((string) $role) === 'super admin' ? 'superadmin' : 'admin',
                'timestamp' => now()->utc()->format('Y-m-d H:i:s'),
            ]);
        } catch (\Throwable) {
        }

        return response()->json([
            'success' => true,
            'token' => $plainToken,
            'user' => $session['user'],
            'admin' => $adminRow ? (array) $adminRow : [
                'uid' => $user->id,
                'email' => $user->email,
                'username' => $user->username ?? $username,
                'role' => $role,
            ],
            'session' => $session,
        ]);
    }

    /**
     * POST /api/auth/register (Flutter Student self-registration)
     */
    public function registerStudent(Request $request): JsonResponse
    {
        $studentNo = trim((string) ($request->input('studentId') ?? $request->input('student_no') ?? ''));
        $fullName = trim((string) ($request->input('fullName') ?? $request->input('full_name') ?? ''));
        $email = strtolower(trim((string) ($request->input('email') ?? $request->input('email_address') ?? '')));
        $password = (string) $request->input('password', '');

        if ($studentNo === '' || $fullName === '' || strlen($password) < 6) {
            return response()->json(['success' => false, 'error' => 'Student ID, full name, and password (min 6 chars) are required.'], 422);
        }

        $authEmail = $email !== '' ? $email : (preg_replace('/[^a-z0-9._-]/i', '', $studentNo) . '@scholardoc.com');
        if (User::where('student_no', $studentNo)->orWhereRaw('LOWER(email) = ?', [$authEmail])->exists()) {
            return response()->json(['success' => false, 'error' => 'An account with this Student ID or email already exists.'], 409);
        }

        $uid = (string) Str::uuid();
        $user = User::create([
            'id' => $uid,
            'name' => $fullName,
            'email' => $authEmail,
            'student_no' => $studentNo,
            'role' => 'Student',
            'password' => Hash::make($password),
            'user_metadata' => [
                'role' => 'Student',
                'student_no' => $studentNo,
                'full_name' => $fullName,
                'first_login_completed' => true,
                'has_custom_password' => true,
            ],
        ]);

        $granteeData = SchemaRegistry::prepareWritePayload('student_grantees', array_merge($request->all(), [
            'id' => $uid,
            'uid' => $uid,
            'student_no' => $studentNo,
            'full_name' => $fullName,
            'email_address' => $email ?: null,
            'documents' => [
                'first_login_completed' => true,
                'has_custom_password' => true,
                'auth_email' => $authEmail,
            ],
        ]), true);

        DB::table('student_grantees')->insert($granteeData);
        $plainToken = $user->createToken('scholardoc-mobile')->plainTextToken;

        return response()->json([
            'success' => true,
            'token' => $plainToken,
            'user' => $user->toCompatUser(),
            'student' => SchemaRegistry::serializeRow('student_grantees', $granteeData),
        ], 201);
    }

    /**
     * POST /api/auth/password-change/update (Atomic Flutter + Web password update)
     */
    public function updateStudentPassword(Request $request): JsonResponse
    {
        $resolved = $this->resolveUserFromToken($request);
        if (!$resolved) {
            return response()->json(['success' => false, 'error' => 'Unauthenticated. Please sign in again.'], 401);
        }

        /** @var User $user */
        $user = $resolved['user'];
        $currentPassword = (string) $request->input('currentPassword', '');
        $newPassword = (string) $request->input('newPassword', '');
        $confirmPassword = (string) ($request->input('confirmPassword') ?? $newPassword);
        $verificationToken = (string) $request->input('verificationToken', '');

        if (!Hash::check($currentPassword, $user->password)) {
            return response()->json(['success' => false, 'error' => 'Current password is incorrect.'], 400);
        }

        $studentNo = (string) ($request->input('studentId') ?? $user->student_no ?? '');
        $policyErr = $this->otpFlow->validateResetPasswordPolicy($newPassword, $confirmPassword, [$studentNo]);
        if ($policyErr) {
            return response()->json(['success' => false, 'error' => $policyErr], 400);
        }

        // Validate OTP proof token if provided
        if ($verificationToken !== '') {
            $signed = $this->otpFlow->verifySignedPayload($verificationToken);
            if (!$signed || ($signed['purpose'] ?? '') !== 'password_change') {
                return response()->json(['success' => false, 'error' => 'Invalid password change verification token.'], 400);
            }
            if (($signed['expiresAt'] ?? 0) < (time() * 1000)) {
                return response()->json(['success' => false, 'expired' => true, 'error' => 'Verification token expired.'], 400);
            }
        }

        $nowIso = now()->utc()->toIso8601String();
        $meta = is_array($user->user_metadata) ? $user->user_metadata : [];
        $meta['has_custom_password'] = true;
        $meta['first_login_completed'] = true;
        $meta['password_updated_at'] = $nowIso;

        $user->password = Hash::make($newPassword);
        $user->user_metadata = $meta;
        $user->save();

        // Revoke all other active tokens (mirrors SignOutScope.others)
        $user->tokens()->where('id', '!=', $resolved['token']->id)->delete();

        // Update student_grantees documents flags
        $grantee = DB::table('student_grantees')
            ->where('uid', $user->id)
            ->orWhere('student_no', $studentNo)
            ->first();
        if ($grantee) {
            $docs = json_decode((string) ($grantee->documents ?? '{}'), true) ?: [];
            $docs['has_custom_password'] = true;
            $docs['first_login_completed'] = true;
            $docs['password_updated_at'] = $nowIso;
            $docs['auth_email'] = $user->email;
            DB::table('student_grantees')->where('id', $grantee->id)->update([
                'documents' => json_encode($docs),
                'updated_at' => now()->utc()->format('Y-m-d H:i:s'),
            ]);
        }

        try {
            DB::table('audit_logs')->insert([
                'id' => (string) Str::uuid(),
                'action' => 'Updated account password',
                'userName' => $grantee->full_name ?? $user->name ?? $studentNo,
                'role' => 'Student',
                'studentId' => $studentNo ?: $user->id,
                'timestamp' => now()->utc()->format('Y-m-d H:i:s'),
            ]);
            DB::table('notifications')->insert([
                'id' => (string) Str::uuid(),
                'studentId' => $user->id,
                'title' => 'Password Updated',
                'message' => 'Your ScholarDoc account password was updated successfully.',
                'type' => 'success',
                'isRead' => 0,
                'timestamp' => now()->utc()->format('Y-m-d H:i:s'),
            ]);
        } catch (\Throwable) {
        }

        return response()->json([
            'success' => true,
            'message' => 'Password updated successfully.',
            'user' => $user->toCompatUser(),
        ]);
    }
}
