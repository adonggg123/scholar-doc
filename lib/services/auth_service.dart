import 'dart:convert';
import 'package:http/http.dart' as http;
import 'package:tesdoc_project/services/laravel_backend.dart';
import 'package:flutter/foundation.dart';
import 'audit_service.dart';
import 'notification_service.dart';
import 'presence_service.dart';
import 'push_notification_service.dart';
import 'sms_service.dart';
import 'password_policy.dart';
import '../config/api_config.dart';

/// Metadata describing whether the signed-in student has updated their password
/// from the initial Student ID default.
class PasswordSecurityInfo {
  final bool hasCustomPassword;
  final DateTime? passwordUpdatedAt;

  const PasswordSecurityInfo({
    required this.hasCustomPassword,
    this.passwordUpdatedAt,
  });
}

class AuthService {
  final SupabaseClient _supabase = Supabase.instance.client;
  final AuditService _auditService = AuditService();
  final NotificationService _notificationService = NotificationService();
  final PresenceService _presenceService = PresenceService();

  // Helper to generate a unique email based on student ID (for Supabase Auth)
  String _getAuthEmail(String studentId) {
    final clean = studentId.trim();
    if (clean.contains('@')) return clean;
    return '${clean.replaceAll(' ', '_')}@scholardoc.com';
  }

  /// Default server URL dynamically resolved via ApiConfig
  static String get serverBaseUrl => ApiConfig.baseUrl;

  /// Identifies whether [identifier] refers to an Admin/SuperAdmin account.
  /// Student internal auth emails (`<studentId>@scholardoc.com`) MUST NOT match.
  static bool isAdminIdentifier(String identifier) {
    final cleanLower = identifier.trim().toLowerCase();
    return cleanLower == 'admin' ||
        cleanLower == 'superadmin' ||
        cleanLower.contains('admin@');
  }

  /// Evaluates whether a `student_grantees` record has completed first-login OTP
  /// verification. Respects explicit `first_login_completed == false` resets.
  static bool isFirstLoginRecordCompleted(Map<String, dynamic>? record) {
    if (record == null) return false;
    final docs = record['documents'] is Map ? record['documents'] as Map : null;

    final explicitlyReset = record['first_login_completed'] == false ||
        (docs != null &&
            docs['first_login_completed'] == false &&
            docs['otp_verified_at'] == null &&
            docs['has_custom_password'] != true);
    if (explicitlyReset) return false;

    if (record['first_login_completed'] == true ||
        record['has_custom_password'] == true ||
        record['otp_verified_at'] != null) {
      return true;
    }
    if (docs != null &&
        (docs['first_login_completed'] == true ||
            docs['has_custom_password'] == true ||
            docs['otp_verified_at'] != null)) {
      return true;
    }
    return false;
  }

  /// Initiates student login:
  /// - Admin / SuperAdmin users bypass OTP verification.
  /// - Student Grantees are validated against the backend scholarship database.
  /// - On the student's first login, validates that Student ID is used as the initial password
  ///   and dispatches a 6-digit OTP via the preferred channel (SMS or Email).
  /// - On subsequent logins, allows direct login without OTP prompt.
  Future<Map<String, dynamic>> initiateStudentLogin({
    required String studentId,
    required String password,
    String? preferredChannel,
  }) async {
    final cleanId = studentId.trim();
    final cleanPwd = password.trim();

    // 1. Admins and SuperAdmins bypass student OTP verification
    final bool isAdmin = isAdminIdentifier(cleanId);

    if (isAdmin) {
      return {
        'requiresOtp': false,
        'isAdmin': true,
        'studentId': cleanId,
        'message': 'Admin login',
      };
    }

    // 2. Resolve fastest reachable backend URL in parallel (~10-30ms) then call /api/auth/student-login
    final candidates = await ApiConfig.resolveFastCandidates();
    dynamic lastConnectionError;

    for (final candidate in candidates) {
      if (candidate.isEmpty && !kIsWeb) continue;
      http.Response res;
      try {
        final uri = Uri.parse('$candidate/api/auth/student-login');
        final payload = <String, dynamic>{
          'studentId': cleanId,
          'password': cleanPwd,
        };
        if (preferredChannel != null && preferredChannel.trim().isNotEmpty) {
          payload['channel'] = preferredChannel.trim().toLowerCase();
        }
        res = await http
            .post(
              uri,
              headers: {'Content-Type': 'application/json'},
              body: jsonEncode(payload),
            )
            .timeout(const Duration(seconds: 15));
      } catch (connErr) {
        ApiConfig.clearWorkingBaseUrl();
        lastConnectionError = connErr;
        continue;
      }

      Map<String, dynamic> data;
      try {
        final decoded = jsonDecode(res.body);
        data = decoded is Map<String, dynamic>
            ? decoded
            : Map<String, dynamic>.from(decoded as Map);
      } catch (parseErr) {
        ApiConfig.clearWorkingBaseUrl();
        lastConnectionError = parseErr;
        continue;
      }

      // Confirmed working backend candidate
      if (candidate.isNotEmpty) {
        ApiConfig.setWorkingBaseUrl(candidate);
      }

      if (res.statusCode == 200) {
        return data;
      } else if (res.statusCode == 403) {
        final msg = data['message'] ??
            'Access denied. Student ID "$cleanId" is not registered as an eligible grantee in the scholarship database. Only official student grantees can log in.';
        throw Exception(msg);
      } else if (res.statusCode == 401) {
        final msg = data['error'] ??
            'Invalid initial credentials. On your first login, please enter your Student ID as both your username and password.';
        throw Exception(msg);
      } else if (res.statusCode == 429) {
        final msg = data['error'] ?? 'Rate limit exceeded. Please try again shortly.';
        throw Exception(msg);
      } else {
        final msg = data['error'] ?? data['message'] ?? 'Login failed (${res.statusCode})';
        throw Exception(msg);
      }
    }

    debugPrint('AuthService.initiateStudentLogin notice (falling back to direct Supabase): $lastConnectionError');

    // 3. Fallback: Direct Supabase verification when backend server is offline or unreachable
    final cleanNo = cleanId.replaceAll('-', '').replaceAll(' ', '');
    final filterParts = <String>{
      'student_no.eq.$cleanId',
      'studentId.eq.$cleanId',
    };
    if (cleanNo.isNotEmpty && cleanNo != cleanId) {
      filterParts.add('student_no.eq.$cleanNo');
      filterParts.add('studentId.eq.$cleanNo');
    }
    if (cleanId.contains('@')) {
      filterParts.add('email_address.eq.$cleanId');
      filterParts.add('email.eq.$cleanId');
    }

    final query = await _supabase
        .from('student_grantees')
        .select()
        .or(filterParts.join(','));

    if (query.isEmpty) {
      throw Exception(
        'Access denied. Student ID "$cleanId" is not registered as an eligible grantee in the scholarship database. Only official student grantees can log in.',
      );
    }

    final grantee = query.first;
    // Strict First-Login Check: Only consider completed if explicitly verified via first_login_completed, has_custom_password, or otp_verified_at
    final isFirstCompleted = isFirstLoginRecordCompleted(grantee);

    if (isFirstCompleted) {
      debugPrint('AuthService: Returning student verified directly via Supabase for $cleanId');
      return {
        'success': true,
        'requiresOtp': false,
        'isFirstLogin': false,
        'studentId': cleanId,
        'message': 'Returning student grantee. Standard login permitted (direct database fallback).',
      };
    }

    // First Login check: Initial password must match Student ID
    final studentNo = (grantee['student_no'] ?? grantee['studentId'] ?? '').toString().trim();
    final matchesInitialId = cleanPwd == cleanId ||
        (cleanNo.isNotEmpty && cleanPwd == cleanNo) ||
        (studentNo.isNotEmpty && cleanPwd == studentNo);

    if (!matchesInitialId) {
      throw Exception(
        'Invalid initial credentials. On your first login, please enter your Student ID as both your username and password.',
      );
    }

    // Resolve masked phone for UI
    final rawPhone = (grantee['mobile_number'] ?? grantee['contactNumber'] ?? '').toString();
    String maskedPhone = 'your registered contact';
    final cleanDigits = rawPhone.replaceAll(RegExp(r'\D'), '');
    if (cleanDigits.length == 11) {
      maskedPhone = '${cleanDigits.substring(0, 4)} •••• ${cleanDigits.substring(8)}';
    } else if (cleanDigits.length > 4) {
      maskedPhone = '${cleanDigits.substring(0, 2)} •••• ${cleanDigits.substring(cleanDigits.length - 2)}';
    }

    debugPrint('AuthService: First-login requires OTP for $cleanId ($maskedPhone), but backend OTP server was unreachable: $lastConnectionError');
    throw Exception(
      'Unable to reach the verification server to send your OTP code ($maskedPhone). Please ensure the ScholarDoc server is running and your device is connected.',
    );
  }

  /// Verifies the OTP (SMS or Email) on the backend:
  /// - Enforces single-use, expiration, and max 5 attempts.
  /// - If backend validation passes, completes the Supabase Auth session immediately.
  Future<AuthResponse?> verifyLoginOtp({
    required String studentId,
    required String otp,
    required String password,
    String? challengeToken,
  }) async {
    final cleanId = studentId.trim();
    final cleanOtp = otp.trim();
    final cleanChallenge = challengeToken?.trim() ?? '';
    final candidates = await ApiConfig.resolveFastCandidates();
    dynamic lastErr;

    for (final candidate in candidates) {
      if (candidate.isEmpty && !kIsWeb) continue;
      http.Response res;
      try {
        final uri = Uri.parse('$candidate/api/auth/otp/verify');
        final payload = <String, dynamic>{
          'studentId': cleanId,
          'otp': cleanOtp,
          'password': password.trim(),
        };
        if (cleanChallenge.isNotEmpty) {
          payload['challengeToken'] = cleanChallenge;
        }
        res = await http
            .post(
              uri,
              headers: {'Content-Type': 'application/json'},
              body: jsonEncode(payload),
            )
            .timeout(const Duration(seconds: 15));
      } catch (connErr) {
        ApiConfig.clearWorkingBaseUrl();
        lastErr = connErr;
        continue;
      }

      Map<String, dynamic> data;
      try {
        final decoded = jsonDecode(res.body);
        data = decoded is Map<String, dynamic>
            ? decoded
            : Map<String, dynamic>.from(decoded as Map);
      } catch (parseErr) {
        ApiConfig.clearWorkingBaseUrl();
        lastErr = parseErr;
        continue;
      }

      if (candidate.isNotEmpty) {
        ApiConfig.setWorkingBaseUrl(candidate);
      }

      if (res.statusCode == 200 && data['verified'] == true) {
        debugPrint('AuthService: Backend OTP verification SUCCESS for $cleanId');
        // Complete the Supabase Auth login without repeating redundant HTTP prechecks
        return await loginStudent(
          studentId: cleanId,
          password: password.trim(),
          otpJustVerified: true,
        );
      }

      final errMsg = data['error'] ?? data['message'] ?? 'OTP verification failed';
      throw Exception(errMsg);
    }

    debugPrint('AuthService.verifyLoginOtp error: $lastErr');
    final errStr = lastErr?.toString() ?? '';
    if (errStr.contains('SocketException') ||
        errStr.contains('Connection refused') ||
        errStr.contains('ClientException') ||
        errStr.contains('TimeoutException')) {
      throw Exception('Unable to reach the verification server. Please check your network connection.');
    }
    throw Exception(lastErr?.toString() ?? 'OTP verification failed. Please check your connection.');
  }

  /// Requests or switches an OTP via the selected delivery channel ('sms' or 'email')
  /// with per-channel rate limit handling.
  Future<Map<String, dynamic>> resendLoginOtp({
    required String studentId,
    String? channel,
  }) async {
    final cleanId = studentId.trim();
    final candidates = await ApiConfig.resolveFastCandidates();
    dynamic lastErr;

    for (final candidate in candidates) {
      if (candidate.isEmpty && !kIsWeb) continue;
      http.Response res;
      try {
        final uri = Uri.parse('$candidate/api/auth/otp/resend');
        final payload = <String, dynamic>{
          'studentId': cleanId,
        };
        if (channel != null && channel.trim().isNotEmpty) {
          payload['channel'] = channel.trim().toLowerCase();
        }
        res = await http
            .post(
              uri,
              headers: {'Content-Type': 'application/json'},
              body: jsonEncode(payload),
            )
            .timeout(const Duration(seconds: 15));
      } catch (connErr) {
        ApiConfig.clearWorkingBaseUrl();
        lastErr = connErr;
        continue;
      }

      Map<String, dynamic> data;
      try {
        final decoded = jsonDecode(res.body);
        data = decoded is Map<String, dynamic>
            ? decoded
            : Map<String, dynamic>.from(decoded as Map);
      } catch (parseErr) {
        ApiConfig.clearWorkingBaseUrl();
        lastErr = parseErr;
        continue;
      }

      if (candidate.isNotEmpty) {
        ApiConfig.setWorkingBaseUrl(candidate);
      }

      if (res.statusCode == 200) {
        return data;
      }

      final errMsg = data['error'] ?? data['message'] ?? 'Failed to send OTP';
      throw Exception(errMsg);
    }

    debugPrint('AuthService.resendLoginOtp error: $lastErr');
    final errStr = lastErr?.toString() ?? '';
    if (errStr.contains('SocketException') ||
        errStr.contains('Connection refused') ||
        errStr.contains('ClientException') ||
        errStr.contains('TimeoutException')) {
      throw Exception('Unable to reach the verification server. Please check your network connection.');
    }
    throw Exception(lastErr?.toString() ?? 'Failed to send OTP. Please check your connection.');
  }

  /// Queries live OTP delivery telemetry & available contact channels (SMS / Email) for a student.
  Future<Map<String, dynamic>?> getOtpDeliveryStatus({
    required String studentId,
  }) async {
    final cleanId = studentId.trim();
    if (cleanId.isEmpty) return null;
    final candidates = await ApiConfig.resolveFastCandidates();

    for (final candidate in candidates) {
      if (candidate.isEmpty && !kIsWeb) continue;
      try {
        final uri = Uri.parse(
          '$candidate/api/auth/otp/delivery-status?studentId=${Uri.encodeComponent(cleanId)}',
        );
        final res = await http.get(uri).timeout(const Duration(milliseconds: 2500));
        if (res.statusCode == 200) {
          if (candidate.isNotEmpty) {
            ApiConfig.setWorkingBaseUrl(candidate);
          }
          final decoded = jsonDecode(res.body);
          if (decoded is Map<String, dynamic>) return decoded;
          if (decoded is Map) return Map<String, dynamic>.from(decoded);
        }
      } catch (_) {}
    }
    return null;
  }

  /// Resets a student's first-login status (convenience helper for testing & coordinators).
  Future<bool> resetStudentFirstLogin({required String studentId}) async {
    try {
      final uri = Uri.parse('$serverBaseUrl/api/auth/otp/reset-first-login');
      final res = await http.post(
        uri,
        headers: {'Content-Type': 'application/json'},
        body: jsonEncode({'studentId': studentId.trim()}),
      ).timeout(const Duration(seconds: 6));
      return res.statusCode == 200;
    } catch (_) {
      return false;
    }
  }

  /// Formats a password to satisfy Supabase Auth's 6-character minimum
  /// (used for legacy short Student IDs).
  static String formatAuthPassword(String pwd) {
    final clean = pwd.trim();
    if (clean.isNotEmpty && clean.length < 6) {
      return clean.padLeft(6, '0');
    }
    return clean;
  }

  /// Returns true when [enteredPassword] matches any of [studentIdVariants]
  /// (exact or ignoring spaces/hyphens).
  static bool doesPasswordMatchStudentId({
    required String enteredPassword,
    required Iterable<String> studentIdVariants,
  }) {
    final cleanEntered = enteredPassword.trim();
    if (cleanEntered.isEmpty) return false;
    final normEntered = PasswordPolicy.normalizeToken(cleanEntered);
    if (normEntered.isEmpty) return false;

    for (final rawVariant in studentIdVariants) {
      final cleanVariant = rawVariant.trim();
      if (cleanVariant.isEmpty) continue;
      if (cleanEntered == cleanVariant) return true;
      final normVariant = PasswordPolicy.normalizeToken(cleanVariant);
      if (normVariant.isNotEmpty && normEntered == normVariant) return true;
    }
    return false;
  }

  /// Builds the ordered list of password candidates to attempt against Supabase Auth.
  ///
  /// Security invariant:
  /// - Always includes ONLY the password actually entered by the user (plus its
  ///   6-char zero-padded form when shorter than 6 characters).
  /// - Only adds alternate Student ID formatting variants (e.g. with/without
  ///   hyphens) when [allowStudentIdVariants] is true AND the user genuinely
  ///   entered their Student ID as the password.
  /// - An incorrect/unrelated password NEVER falls back to the Student ID.
  static List<String> buildStudentPasswordCandidates({
    required String enteredPassword,
    required Iterable<String> studentIdVariants,
    bool allowStudentIdVariants = true,
  }) {
    final candidates = <String>{};

    void addCandidate(String? p) {
      if (p == null || p.trim().isEmpty) return;
      final clean = p.trim();
      if (clean.length >= 6) {
        candidates.add(clean);
      } else {
        candidates.add(formatAuthPassword(clean));
      }
    }

    addCandidate(enteredPassword);

    if (allowStudentIdVariants &&
        doesPasswordMatchStudentId(
          enteredPassword: enteredPassword,
          studentIdVariants: studentIdVariants,
        )) {
      for (final variant in studentIdVariants) {
        addCandidate(variant);
      }
    }

    return candidates.toList();
  }

  /// Determines whether a student sign-in attempt may auto-provision a brand new
  /// Supabase Auth account when sign-in fails.
  ///
  /// Prevents duplicate account creation or UID hijacking when a returning
  /// student with an existing linked auth UID enters an incorrect password.
  static bool canAutoProvisionStudentAccount({
    required bool hasExistingLinkedAuthUid,
    required bool otpJustVerified,
    required bool passwordMatchesStudentId,
  }) {
    if (otpJustVerified) return true;
    if (hasExistingLinkedAuthUid) return false;
    return passwordMatchesStudentId;
  }

  /// Reads non-sensitive password security metadata for the currently signed-in user.
  PasswordSecurityInfo getPasswordSecurityInfo() {
    final meta = _supabase.auth.currentUser?.userMetadata;
    if (meta == null) {
      return const PasswordSecurityInfo(hasCustomPassword: false);
    }
    final hasCustom = meta['has_custom_password'] == true;
    final rawUpdatedAt = meta['password_updated_at']?.toString();
    final updatedAt = rawUpdatedAt != null ? DateTime.tryParse(rawUpdatedAt) : null;
    return PasswordSecurityInfo(
      hasCustomPassword: hasCustom || updatedAt != null,
      passwordUpdatedAt: updatedAt,
    );
  }

  /// Verifies whether the signed-in student has completed their first-login OTP
  /// verification (checked against `student_grantees` with backend status fallback).
  Future<bool> hasCompletedFirstLogin({
    Map<String, dynamic>? profile,
    String? studentId,
  }) async {
    final user = _supabase.auth.currentUser;
    if (user == null) return false;

    final resolvedProfile = profile ?? await getStudentProfile(user.id);
    if (resolvedProfile != null) {
      final docs = resolvedProfile['documents'] is Map
          ? resolvedProfile['documents'] as Map
          : null;

      // Respect explicit admin/coordinator first-login reset in student_grantees
      final explicitlyReset =
          resolvedProfile['first_login_completed'] == false ||
          (docs != null &&
              docs['first_login_completed'] == false &&
              docs['otp_verified_at'] == null &&
              docs['has_custom_password'] != true);
      if (explicitlyReset) {
        return false;
      }

      if (resolvedProfile['first_login_completed'] == true ||
          resolvedProfile['has_custom_password'] == true ||
          resolvedProfile['otp_verified_at'] != null) {
        return true;
      }
      if (docs != null &&
          (docs['first_login_completed'] == true ||
              docs['has_custom_password'] == true ||
              docs['otp_verified_at'] != null)) {
        return true;
      }
    }

    final meta = user.userMetadata;
    // Only trust auth userMetadata fallback when no authoritative DB row contradicted it
    // (or when the user has explicitly set a custom password).
    if (getPasswordSecurityInfo().hasCustomPassword ||
        (resolvedProfile == null &&
            (meta?['first_login_completed'] == true ||
                meta?['otp_verified_at'] != null))) {
      return true;
    }

    final resolvedId = _pickNonEmpty([
      studentId,
      resolvedProfile?['student_no'],
      resolvedProfile?['studentId'],
      user.userMetadata?['student_no'],
      user.userMetadata?['studentId'],
      if ((user.email ?? '').toLowerCase().endsWith('@scholardoc.com'))
        user.email!.split('@').first.replaceAll('_', ' '),
    ]);

    if (resolvedId.isEmpty) return false;

    final candidates = await ApiConfig.resolveFastCandidates();
    for (final candidate in candidates) {
      if (candidate.isEmpty && !kIsWeb) continue;
      try {
        final uri = Uri.parse(
          '$candidate/api/auth/otp/status?studentId=${Uri.encodeComponent(resolvedId)}',
        );
        final statusRes =
            await http.get(uri).timeout(const Duration(milliseconds: 2200));
        if (statusRes.statusCode == 200) {
          final decoded = jsonDecode(statusRes.body);
          if (decoded is Map && decoded['firstLoginCompleted'] == true) {
            if (candidate.isNotEmpty) ApiConfig.setWorkingBaseUrl(candidate);
            return true;
          }
        }
      } catch (_) {}
    }

    return false;
  }

  /// Fetches available OTP delivery methods (Email / SMS) and masked contact targets
  /// for the authenticated student's password change verification.
  Future<Map<String, dynamic>> getPasswordChangeOtpChannels({
    required String studentId,
  }) async {
    final cleanId = studentId.trim();
    if (cleanId.isEmpty) {
      throw Exception('Unable to resolve your Student ID. Please sign in again.');
    }
    final candidates = await ApiConfig.resolveFastCandidates();
    dynamic lastErr;

    for (final candidate in candidates) {
      if (candidate.isEmpty && !kIsWeb) continue;
      http.Response res;
      try {
        final uri = Uri.parse('$candidate/api/auth/password-change/otp/channels');
        res = await http
            .post(
              uri,
              headers: {'Content-Type': 'application/json'},
              body: jsonEncode({'studentId': cleanId}),
            )
            .timeout(const Duration(seconds: 8));
      } catch (connErr) {
        ApiConfig.clearWorkingBaseUrl();
        lastErr = connErr;
        continue;
      }

      Map<String, dynamic> data;
      try {
        final decoded = jsonDecode(res.body);
        data = decoded is Map<String, dynamic>
            ? decoded
            : Map<String, dynamic>.from(decoded as Map);
      } catch (parseErr) {
        ApiConfig.clearWorkingBaseUrl();
        lastErr = parseErr;
        continue;
      }

      if (candidate.isNotEmpty) {
        ApiConfig.setWorkingBaseUrl(candidate);
      }

      if (res.statusCode == 200 && data['success'] == true) {
        return data;
      }

      final errMsg = data['error'] ?? data['message'] ?? 'Unable to load verification methods.';
      throw Exception(errMsg);
    }

    debugPrint('AuthService.getPasswordChangeOtpChannels error: $lastErr');
    throw Exception(
      'Unable to reach the verification server. Please check your internet connection and try again.',
    );
  }

  /// Sends (or resends / switches) a 6-digit OTP via the student's chosen method
  /// (`'email'` or `'sms'`) for password change verification.
  Future<Map<String, dynamic>> sendPasswordChangeOtp({
    required String studentId,
    required String channel,
  }) async {
    final cleanId = studentId.trim();
    final cleanChannel = channel.trim().toLowerCase();
    if (cleanId.isEmpty) {
      throw Exception('Student ID is required to send a verification code.');
    }
    if (cleanChannel != 'email' && cleanChannel != 'sms') {
      throw Exception('Please select Email or SMS as your verification method.');
    }

    final candidates = await ApiConfig.resolveFastCandidates();
    dynamic lastErr;

    for (final candidate in candidates) {
      if (candidate.isEmpty && !kIsWeb) continue;
      http.Response res;
      try {
        final uri = Uri.parse('$candidate/api/auth/password-change/otp/send');
        res = await http
            .post(
              uri,
              headers: {'Content-Type': 'application/json'},
              body: jsonEncode({
                'studentId': cleanId,
                'channel': cleanChannel,
              }),
            )
            .timeout(const Duration(seconds: 10));
      } catch (connErr) {
        ApiConfig.clearWorkingBaseUrl();
        lastErr = connErr;
        continue;
      }

      Map<String, dynamic> data;
      try {
        final decoded = jsonDecode(res.body);
        data = decoded is Map<String, dynamic>
            ? decoded
            : Map<String, dynamic>.from(decoded as Map);
      } catch (parseErr) {
        ApiConfig.clearWorkingBaseUrl();
        lastErr = parseErr;
        continue;
      }

      if (candidate.isNotEmpty) {
        ApiConfig.setWorkingBaseUrl(candidate);
      }

      if (res.statusCode == 200 && data['success'] == true) {
        return data;
      }

      final errMsg = data['error'] ?? data['message'] ?? 'Failed to send verification code.';
      throw Exception(errMsg);
    }

    debugPrint('AuthService.sendPasswordChangeOtp error: $lastErr');
    throw Exception(
      'Unable to reach the verification server to send your OTP. Please check your connection and try again.',
    );
  }

  /// Queries live OTP delivery telemetry for the password-change OTP session.
  Future<Map<String, dynamic>?> getPasswordChangeOtpDeliveryStatus({
    required String studentId,
  }) async {
    final cleanId = studentId.trim();
    if (cleanId.isEmpty) return null;
    final candidates = await ApiConfig.resolveFastCandidates();

    for (final candidate in candidates) {
      if (candidate.isEmpty && !kIsWeb) continue;
      try {
        final uri = Uri.parse(
          '$candidate/api/auth/password-change/otp/delivery-status?studentId=${Uri.encodeComponent(cleanId)}',
        );
        final res = await http.get(uri).timeout(const Duration(milliseconds: 2500));
        if (res.statusCode == 200) {
          if (candidate.isNotEmpty) {
            ApiConfig.setWorkingBaseUrl(candidate);
          }
          final decoded = jsonDecode(res.body);
          if (decoded is Map<String, dynamic>) return decoded;
          if (decoded is Map) return Map<String, dynamic>.from(decoded);
        }
      } catch (_) {}
    }
    return null;
  }

  /// Verifies the 6-digit password-change OTP on the backend and returns a
  /// short-lived single-use `verificationToken` required to complete password update.
  Future<Map<String, dynamic>> verifyPasswordChangeOtp({
    required String studentId,
    required String otp,
    String? challengeToken,
  }) async {
    final cleanId = studentId.trim();
    final cleanOtp = otp.trim();
    final candidates = await ApiConfig.resolveFastCandidates();
    dynamic lastErr;

    for (final candidate in candidates) {
      if (candidate.isEmpty && !kIsWeb) continue;
      http.Response res;
      try {
        final uri = Uri.parse('$candidate/api/auth/password-change/otp/verify');
        final payload = <String, dynamic>{
          'studentId': cleanId,
          'otp': cleanOtp,
        };
        if (challengeToken != null && challengeToken.trim().isNotEmpty) {
          payload['challengeToken'] = challengeToken.trim();
        }
        res = await http
            .post(
              uri,
              headers: {'Content-Type': 'application/json'},
              body: jsonEncode(payload),
            )
            .timeout(const Duration(seconds: 15));
      } catch (connErr) {
        ApiConfig.clearWorkingBaseUrl();
        lastErr = connErr;
        continue;
      }

      Map<String, dynamic> data;
      try {
        final decoded = jsonDecode(res.body);
        data = decoded is Map<String, dynamic>
            ? decoded
            : Map<String, dynamic>.from(decoded as Map);
      } catch (parseErr) {
        ApiConfig.clearWorkingBaseUrl();
        lastErr = parseErr;
        continue;
      }

      if (candidate.isNotEmpty) {
        ApiConfig.setWorkingBaseUrl(candidate);
      }

      if (res.statusCode == 200 &&
          data['verified'] == true &&
          (data['verificationToken']?.toString().trim().isNotEmpty ?? false)) {
        return data;
      }

      final errMsg = data['error'] ?? data['message'] ?? 'OTP verification failed.';
      throw Exception(errMsg);
    }

    debugPrint('AuthService.verifyPasswordChangeOtp error: $lastErr');
    throw Exception(
      'Unable to reach the verification server. Please check your network connection and try again.',
    );
  }

  /// Validates and consumes the single-use server-signed OTP proof token
  /// immediately prior to executing the Supabase Auth password update.
  Future<Map<String, dynamic>> validatePasswordChangeOtpToken({
    required String studentId,
    required String verificationToken,
    bool consume = true,
  }) async {
    final cleanId = studentId.trim();
    final cleanToken = verificationToken.trim();
    if (cleanToken.isEmpty) {
      throw Exception('OTP verification is required before updating your password.');
    }

    final candidates = await ApiConfig.resolveFastCandidates();
    dynamic lastErr;

    for (final candidate in candidates) {
      if (candidate.isEmpty && !kIsWeb) continue;
      http.Response res;
      try {
        final uri = Uri.parse('$candidate/api/auth/password-change/otp/validate');
        res = await http
            .post(
              uri,
              headers: {'Content-Type': 'application/json'},
              body: jsonEncode({
                'studentId': cleanId,
                'verificationToken': cleanToken,
                'consume': consume,
              }),
            )
            .timeout(const Duration(seconds: 8));
      } catch (connErr) {
        ApiConfig.clearWorkingBaseUrl();
        lastErr = connErr;
        continue;
      }

      Map<String, dynamic> data;
      try {
        final decoded = jsonDecode(res.body);
        data = decoded is Map<String, dynamic>
            ? decoded
            : Map<String, dynamic>.from(decoded as Map);
      } catch (parseErr) {
        ApiConfig.clearWorkingBaseUrl();
        lastErr = parseErr;
        continue;
      }

      if (candidate.isNotEmpty) {
        ApiConfig.setWorkingBaseUrl(candidate);
      }

      if (res.statusCode == 200 && data['valid'] == true) {
        return data;
      }

      final errMsg = data['error'] ??
          data['message'] ??
          'OTP verification is invalid or expired. Please verify a new OTP code.';
      throw Exception(errMsg);
    }

    debugPrint('AuthService.validatePasswordChangeOtpToken error: $lastErr');
    throw Exception(
      'Unable to verify your OTP session with the server. Please check your connection and try again.',
    );
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // FORGOT PASSWORD OTP RECOVERY METHODS (Isolated from Login & Change Password)
  // ═══════════════════════════════════════════════════════════════════════════

  /// Returns the canonical auth email when a student's password was reset via
  /// Forgot Password and strict canonical auth enforcement is enabled.
  static String? resolveEnforcedCanonicalAuthEmail(Map<String, dynamic>? record) {
    if (record == null) return null;
    final docs = record['documents'];
    if (docs is! Map) return null;
    if (docs['enforce_canonical_auth_email'] != true) return null;
    final canonical = (docs['auth_email'] ?? docs['authEmail'])?.toString().trim();
    if (canonical == null || canonical.isEmpty || !canonical.contains('@')) {
      return null;
    }
    return canonical;
  }

  /// Looks up the student grantee account and returns available OTP verification
  /// methods (Email / SMS) and masked contact targets for Forgot Password.
  Future<Map<String, dynamic>> getForgotPasswordOtpChannels({
    required String studentId,
  }) async {
    final cleanId = studentId.trim();
    if (cleanId.isEmpty) {
      throw Exception('Please enter your Student ID.');
    }
    if (isAdminIdentifier(cleanId)) {
      throw Exception(
        'Forgot Password via OTP is available for student scholar accounts only.',
      );
    }

    final candidates = await ApiConfig.resolveFastCandidates();
    dynamic lastErr;

    for (final candidate in candidates) {
      if (candidate.isEmpty && !kIsWeb) continue;
      http.Response res;
      try {
        final uri = Uri.parse('$candidate/api/auth/forgot-password/otp/channels');
        res = await http
            .post(
              uri,
              headers: {'Content-Type': 'application/json'},
              body: jsonEncode({'studentId': cleanId}),
            )
            .timeout(const Duration(seconds: 15));
      } catch (connErr) {
        ApiConfig.clearWorkingBaseUrl();
        lastErr = connErr;
        continue;
      }

      Map<String, dynamic> data;
      try {
        final decoded = jsonDecode(res.body);
        data = decoded is Map<String, dynamic>
            ? decoded
            : Map<String, dynamic>.from(decoded as Map);
      } catch (parseErr) {
        ApiConfig.clearWorkingBaseUrl();
        lastErr = parseErr;
        continue;
      }

      if (candidate.isNotEmpty) {
        ApiConfig.setWorkingBaseUrl(candidate);
      }

      if (res.statusCode == 200 && data['success'] == true) {
        return data;
      }

      final errMsg =
          data['error'] ?? data['message'] ?? 'Unable to find student account.';
      throw Exception(errMsg);
    }

    debugPrint('AuthService.getForgotPasswordOtpChannels error: $lastErr');
    throw Exception(
      'Unable to reach the verification server. Please check your internet connection and try again.',
    );
  }

  /// Dispatches (or resends / switches) a 6-digit password reset OTP via Email or SMS.
  Future<Map<String, dynamic>> sendForgotPasswordOtp({
    required String studentId,
    required String channel,
  }) async {
    final cleanId = studentId.trim();
    final cleanChannel = channel.trim().toLowerCase();
    if (cleanId.isEmpty) {
      throw Exception('Student ID is required to send a verification code.');
    }
    if (cleanChannel != 'email' && cleanChannel != 'sms') {
      throw Exception('Please select Email or SMS as your verification method.');
    }

    final candidates = await ApiConfig.resolveFastCandidates();
    dynamic lastErr;

    for (final candidate in candidates) {
      if (candidate.isEmpty && !kIsWeb) continue;
      http.Response res;
      try {
        final uri = Uri.parse('$candidate/api/auth/forgot-password/otp/send');
        res = await http
            .post(
              uri,
              headers: {'Content-Type': 'application/json'},
              body: jsonEncode({
                'studentId': cleanId,
                'channel': cleanChannel,
              }),
            )
            .timeout(const Duration(seconds: 15));
      } catch (connErr) {
        ApiConfig.clearWorkingBaseUrl();
        lastErr = connErr;
        continue;
      }

      Map<String, dynamic> data;
      try {
        final decoded = jsonDecode(res.body);
        data = decoded is Map<String, dynamic>
            ? decoded
            : Map<String, dynamic>.from(decoded as Map);
      } catch (parseErr) {
        ApiConfig.clearWorkingBaseUrl();
        lastErr = parseErr;
        continue;
      }

      if (candidate.isNotEmpty) {
        ApiConfig.setWorkingBaseUrl(candidate);
      }

      if (res.statusCode == 200 && data['success'] == true) {
        return data;
      }

      final errMsg =
          data['error'] ?? data['message'] ?? 'Failed to send verification code.';
      throw Exception(errMsg);
    }

    debugPrint('AuthService.sendForgotPasswordOtp error: $lastErr');
    throw Exception(
      'Unable to reach the verification server to send your OTP. Please check your connection and try again.',
    );
  }

  /// Queries live delivery status telemetry for an active forgot-password OTP session.
  Future<Map<String, dynamic>?> getForgotPasswordOtpDeliveryStatus({
    required String studentId,
  }) async {
    final cleanId = studentId.trim();
    if (cleanId.isEmpty) return null;
    final candidates = await ApiConfig.resolveFastCandidates();

    for (final candidate in candidates) {
      if (candidate.isEmpty && !kIsWeb) continue;
      try {
        final uri = Uri.parse(
          '$candidate/api/auth/forgot-password/otp/delivery-status?studentId=${Uri.encodeComponent(cleanId)}',
        );
        final res = await http.get(uri).timeout(const Duration(milliseconds: 2500));
        if (res.statusCode == 200) {
          if (candidate.isNotEmpty) {
            ApiConfig.setWorkingBaseUrl(candidate);
          }
          final decoded = jsonDecode(res.body);
          if (decoded is Map<String, dynamic>) return decoded;
          if (decoded is Map) return Map<String, dynamic>.from(decoded);
        }
      } catch (_) {}
    }
    return null;
  }

  /// Verifies the 6-digit forgot-password OTP and returns a single-use `resetToken`.
  Future<Map<String, dynamic>> verifyForgotPasswordOtp({
    required String studentId,
    required String otp,
    String? challengeToken,
  }) async {
    final cleanId = studentId.trim();
    final cleanOtp = otp.trim();
    final candidates = await ApiConfig.resolveFastCandidates();
    dynamic lastErr;

    for (final candidate in candidates) {
      if (candidate.isEmpty && !kIsWeb) continue;
      http.Response res;
      try {
        final uri = Uri.parse('$candidate/api/auth/forgot-password/otp/verify');
        final payload = <String, dynamic>{
          'studentId': cleanId,
          'otp': cleanOtp,
        };
        if (challengeToken != null && challengeToken.trim().isNotEmpty) {
          payload['challengeToken'] = challengeToken.trim();
        }
        res = await http
            .post(
              uri,
              headers: {'Content-Type': 'application/json'},
              body: jsonEncode(payload),
            )
            .timeout(const Duration(seconds: 15));
      } catch (connErr) {
        ApiConfig.clearWorkingBaseUrl();
        lastErr = connErr;
        continue;
      }

      Map<String, dynamic> data;
      try {
        final decoded = jsonDecode(res.body);
        data = decoded is Map<String, dynamic>
            ? decoded
            : Map<String, dynamic>.from(decoded as Map);
      } catch (parseErr) {
        ApiConfig.clearWorkingBaseUrl();
        lastErr = parseErr;
        continue;
      }

      if (candidate.isNotEmpty) {
        ApiConfig.setWorkingBaseUrl(candidate);
      }

      if (res.statusCode == 200 &&
          data['verified'] == true &&
          (data['resetToken']?.toString().trim().isNotEmpty ?? false)) {
        return data;
      }

      final errMsg = data['error'] ?? data['message'] ?? 'OTP verification failed.';
      throw Exception(errMsg);
    }

    debugPrint('AuthService.verifyForgotPasswordOtp error: $lastErr');
    throw Exception(
      'Unable to reach the verification server. Please check your network connection and try again.',
    );
  }

  /// Completes the forgot-password reset using a verified single-use `resetToken`.
  Future<Map<String, dynamic>> resetForgottenStudentPassword({
    required String studentId,
    required String resetToken,
    required String newPassword,
    required String confirmPassword,
  }) async {
    final cleanId = studentId.trim();
    final cleanToken = resetToken.trim();
    if (cleanId.isEmpty) {
      throw Exception('Student ID is required to reset your password.');
    }
    if (cleanToken.isEmpty) {
      throw Exception(
        'OTP verification is required before resetting your password.',
      );
    }

    final cleanNo = cleanId.replaceAll('-', '').replaceAll(' ', '');
    final newErr = PasswordPolicy.validateNewPassword(
      newPassword,
      studentIds: {cleanId, if (cleanNo.isNotEmpty) cleanNo},
    );
    if (newErr != null) {
      throw Exception(newErr);
    }

    final confirmErr = PasswordPolicy.validateConfirmPassword(
      confirmPassword,
      newPassword,
    );
    if (confirmErr != null) {
      throw Exception(confirmErr);
    }

    final candidates = await ApiConfig.resolveFastCandidates();
    dynamic lastErr;

    for (final candidate in candidates) {
      if (candidate.isEmpty && !kIsWeb) continue;
      http.Response res;
      try {
        final uri = Uri.parse('$candidate/api/auth/forgot-password/reset');
        res = await http
            .post(
              uri,
              headers: {'Content-Type': 'application/json'},
              body: jsonEncode({
                'studentId': cleanId,
                'resetToken': cleanToken,
                'newPassword': newPassword,
                'confirmPassword': confirmPassword,
              }),
            )
            .timeout(const Duration(seconds: 20));
      } catch (connErr) {
        ApiConfig.clearWorkingBaseUrl();
        lastErr = connErr;
        continue;
      }

      Map<String, dynamic> data;
      try {
        final decoded = jsonDecode(res.body);
        data = decoded is Map<String, dynamic>
            ? decoded
            : Map<String, dynamic>.from(decoded as Map);
      } catch (parseErr) {
        ApiConfig.clearWorkingBaseUrl();
        lastErr = parseErr;
        continue;
      }

      if (candidate.isNotEmpty) {
        ApiConfig.setWorkingBaseUrl(candidate);
      }

      if (res.statusCode == 200 && data['success'] == true) {
        return data;
      }

      final errMsg =
          data['error'] ?? data['message'] ?? 'Unable to reset password.';
      throw Exception(errMsg);
    }

    debugPrint('AuthService.resetForgottenStudentPassword error: $lastErr');
    throw Exception(
      'Unable to reach the server to reset your password. Please check your connection and try again.',
    );
  }

  /// Shared prerequisite validator for student password changes:
  /// checks active session, first-login completion, [PasswordPolicy] rules,
  /// and cryptographically verifies the student's current password.
  Future<Map<String, dynamic>> _validatePasswordChangePrerequisites({
    required String currentPassword,
    required String newPassword,
    required String confirmPassword,
  }) async {
    final user = _supabase.auth.currentUser;
    final session = _supabase.auth.currentSession;
    if (user == null || session == null) {
      throw Exception('Your session has expired. Please sign in again.');
    }

    final authEmail = (user.email ?? '').trim();
    if (authEmail.isEmpty) {
      throw Exception(
        'Unable to verify your account credentials. Please sign in again.',
      );
    }

    // 1. Load student profile & collect Student ID variants for validation/logging
    final profile = await getStudentProfile(user.id);
    final derivedFromAuthEmail = authEmail.toLowerCase().endsWith('@scholardoc.com')
        ? authEmail
            .split('@')
            .first
            .replaceAll(RegExp(r'_auth$', caseSensitive: false), '')
            .replaceAll('_', ' ')
            .trim()
        : '';

    final primaryStudentNo = _pickNonEmpty([
      profile?['student_no'],
      profile?['studentId'],
      user.userMetadata?['student_no'],
      user.userMetadata?['studentId'],
      derivedFromAuthEmail,
    ]);

    final studentIdVariants = <String>{};
    void addVariant(dynamic raw) {
      final s = raw?.toString().trim() ?? '';
      if (s.isEmpty || s.toLowerCase() == 'null') return;
      studentIdVariants.add(s);
      final stripped = s.replaceAll('-', '').replaceAll(' ', '');
      if (stripped.isNotEmpty) studentIdVariants.add(stripped);
    }

    addVariant(primaryStudentNo);
    addVariant(profile?['student_no']);
    addVariant(profile?['studentId']);
    if (derivedFromAuthEmail.isNotEmpty) {
      addVariant(derivedFromAuthEmail);
    }

    // 2. Enforce first-login completion requirement
    final firstLoginCompleted = await hasCompletedFirstLogin(
      profile: profile,
      studentId: primaryStudentNo,
    );
    if (!firstLoginCompleted) {
      throw Exception(
        'Password updates are available only after completing your first-login OTP verification.',
      );
    }

    // 3. Enforce PasswordPolicy checks before any network call
    final currentErr = PasswordPolicy.validateCurrentPassword(currentPassword);
    if (currentErr != null) {
      throw Exception(currentErr);
    }

    final newErr = PasswordPolicy.validateNewPassword(
      newPassword,
      currentPassword: currentPassword.trim(),
      studentIds: studentIdVariants,
    );
    if (newErr != null) {
      throw Exception(newErr);
    }

    final confirmErr = PasswordPolicy.validateConfirmPassword(
      confirmPassword,
      newPassword,
    );
    if (confirmErr != null) {
      throw Exception(confirmErr);
    }

    // 4. Cryptographically verify current password against Supabase Auth
    final securityInfo = getPasswordSecurityInfo();
    final currentCandidates = buildStudentPasswordCandidates(
      enteredPassword: currentPassword.trim(),
      studentIdVariants: studentIdVariants,
      allowStudentIdVariants: !securityInfo.hasCustomPassword,
    );

    bool currentPasswordVerified = false;
    for (final candidate in currentCandidates) {
      if (candidate.length < 6) continue;
      try {
        final reauthRes = await _supabase.auth.signInWithPassword(
          email: authEmail,
          password: candidate,
        );
        if (reauthRes.user != null && reauthRes.user!.id == user.id) {
          currentPasswordVerified = true;
          break;
        }
      } on AuthException catch (e) {
        final msg = e.message.toLowerCase();
        if (msg.contains('too many') ||
            msg.contains('rate limit') ||
            e.statusCode == '429') {
          throw Exception(
            'Too many verification attempts. Please wait a moment and try again.',
          );
        }
      } catch (e) {
        final errStr = e.toString().toLowerCase();
        if (errStr.contains('socketexception') ||
            errStr.contains('clientexception') ||
            errStr.contains('timeoutexception') ||
            errStr.contains('failed host lookup')) {
          throw Exception(
            'Network error while verifying your current password. Please check your internet connection and try again.',
          );
        }
        rethrow;
      }
    }

    if (!currentPasswordVerified) {
      throw Exception(
        'Current password is incorrect. Please check and try again.',
      );
    }

    return {
      'user': user,
      'authEmail': authEmail,
      'profile': profile,
      'primaryStudentNo': primaryStudentNo,
    };
  }

  /// Validates the student's current & new password BEFORE dispatching an OTP,
  /// then fetches the available verification methods (Email & SMS) for selection.
  Future<Map<String, dynamic>> preparePasswordChange({
    required String currentPassword,
    required String newPassword,
    required String confirmPassword,
  }) async {
    final prereq = await _validatePasswordChangePrerequisites(
      currentPassword: currentPassword,
      newPassword: newPassword,
      confirmPassword: confirmPassword,
    );
    final primaryStudentNo = (prereq['primaryStudentNo'] as String?) ?? '';
    return await getPasswordChangeOtpChannels(studentId: primaryStudentNo);
  }

  /// Securely updates the authenticated student's password after verifying a
  /// single-use Email or SMS OTP.
  ///
  /// Security checks enforced:
  /// 1. Requires a valid server-issued [otpVerificationToken] from [verifyPasswordChangeOtp].
  /// 2. Requires an active authenticated Supabase session and first-login completion.
  /// 3. Enforces [PasswordPolicy] rules and cryptographically re-verifies current password.
  /// 4. Validates and consumes the single-use OTP token on the backend before mutation.
  /// 5. Updates the password atomically in Supabase Auth and syncs `student_grantees`.
  /// 6. Revokes other device sessions (`SignOutScope.others`).
  /// 7. Writes an audit trail entry and dispatches a security alert notification.
  Future<void> updateStudentPassword({
    required String currentPassword,
    required String newPassword,
    required String confirmPassword,
    required String otpVerificationToken,
    String? otpChannel,
  }) async {
    final cleanOtpToken = otpVerificationToken.trim();
    if (cleanOtpToken.isEmpty) {
      throw Exception(
        'OTP verification is required before updating your password.',
      );
    }

    final prereq = await _validatePasswordChangePrerequisites(
      currentPassword: currentPassword,
      newPassword: newPassword,
      confirmPassword: confirmPassword,
    );
    final user = prereq['user'] as User;
    final authEmail = prereq['authEmail'] as String;
    final profile = prereq['profile'] as Map<String, dynamic>?;
    final primaryStudentNo = prereq['primaryStudentNo'] as String;

    // 4b. Server-side validation & single-use consumption of the verified OTP proof
    final tokenCheck = await validatePasswordChangeOtpToken(
      studentId: primaryStudentNo.isNotEmpty ? primaryStudentNo : user.id,
      verificationToken: cleanOtpToken,
      consume: true,
    );
    final verifiedChannel =
        (otpChannel ?? tokenCheck['channel']?.toString() ?? 'email')
            .trim()
            .toLowerCase();

    // 5. Update password & security metadata atomically in Supabase Auth
    final nowIso = DateTime.now().toUtc().toIso8601String();
    final refreshedMeta = Map<String, dynamic>.from(
      _supabase.auth.currentUser?.userMetadata ?? user.userMetadata ?? {},
    );
    refreshedMeta['has_custom_password'] = true;
    refreshedMeta['password_updated_at'] = nowIso;
    refreshedMeta['password_change_otp_channel'] = verifiedChannel;

    try {
      final updateRes = await _supabase.auth.updateUser(
        UserAttributes(
          password: newPassword,
          data: refreshedMeta,
        ),
      );
      if (updateRes.user == null) {
        throw Exception('Unable to update password right now. Please try again.');
      }
    } on AuthException catch (e) {
      final msg = e.message.toLowerCase();
      if (msg.contains('same_password') ||
          msg.contains('different from the old password')) {
        throw Exception(
          'New password must be different from your current password.',
        );
      }
      if (msg.contains('weak') || msg.contains('strength')) {
        throw Exception(
          'Password does not meet security strength requirements. Please choose a stronger password.',
        );
      }
      if (msg.contains('reauthentication')) {
        throw Exception(
          'For security, please sign out and sign in again before updating your password.',
        );
      }
      if (msg.contains('rate limit') ||
          msg.contains('too many') ||
          e.statusCode == '429') {
        throw Exception(
          'Too many password update attempts. Please wait a few minutes and try again.',
        );
      }
      throw Exception('Failed to update password: ${e.message}');
    }

    // 6. Revoke sessions on other devices while preserving this active session
    try {
      await _supabase.auth.signOut(scope: SignOutScope.others);
    } catch (e) {
      debugPrint('AuthService: Sign out other sessions notice: $e');
    }

    // 6b. Synchronize password update & returning-student flags to student_grantees
    try {
      final freshProfile = await getStudentProfile(user.id) ?? profile;
      final existingDocs = Map<String, dynamic>.from(
        (freshProfile != null && freshProfile['documents'] is Map)
            ? freshProfile['documents'] as Map
            : {},
      );
      existingDocs.remove('password_change_otp');
      existingDocs.remove('password_change_verified');
      existingDocs['first_login_completed'] = true;
      existingDocs['has_custom_password'] = true;
      existingDocs['password_updated_at'] = nowIso;
      existingDocs['password_change_otp_channel'] = verifiedChannel;
      if (authEmail.isNotEmpty) {
        existingDocs['auth_email'] = authEmail;
      }

      final studentTargetId = primaryStudentNo.isNotEmpty ? primaryStudentNo : user.id;
      final updateData = <String, dynamic>{
        'uid': user.id,
        'documents': existingDocs,
      };

      await _supabase
          .from('student_grantees')
          .update(updateData)
          .or('student_no.eq.$studentTargetId,studentId.eq.$studentTargetId,uid.eq.${user.id}');
      debugPrint('AuthService: Synchronized student_grantees password flags for $studentTargetId');
    } catch (dbSyncErr) {
      debugPrint('AuthService: Notice: student_grantees sync: $dbSyncErr');
    }

    // 7. Record security audit log & in-app notification (best-effort)
    final displayName = _pickNonEmpty([
      profile?['fullName'],
      profile?['full_name'],
      primaryStudentNo,
    ], 'Student');
    final studentPhone = _pickNonEmpty([
      profile?['mobile_number'],
      profile?['contactNumber'],
    ]);
    final channelLabel = verifiedChannel == 'sms' ? 'SMS' : 'Email';

    try {
      await _auditService.logActivity(
        action: 'Updated account password (verified via $channelLabel OTP)',
        userName: displayName,
        role: 'Student',
        studentId: primaryStudentNo.isNotEmpty ? primaryStudentNo : user.id,
      );
    } catch (e) {
      debugPrint('AuthService: Password audit log notice: $e');
    }

    try {
      await _notificationService.sendNotification(
        studentId: user.id,
        title: 'Password Updated',
        message:
            'Your ScholarDoc account password was changed successfully after $channelLabel OTP verification. If you did not authorize this change, please contact the Scholarship Office immediately.',
        type: 'success',
        phone: studentPhone.isNotEmpty ? studentPhone : null,
        studentNo: primaryStudentNo.isNotEmpty ? primaryStudentNo : null,
      );
    } catch (e) {
      debugPrint('AuthService: Password security notification notice: $e');
    }
  }

  /// Signs out of Supabase Auth
  Future<void> signOut() async {
    try {
      await _supabase.auth.signOut();
    } catch (e) {
      debugPrint('AuthService.signOut notice: $e');
    }
  }

  // Sign up student
  Future<AuthResponse?> registerStudent({
    required String gmail, // Used for notifications, not login
    required String studentId,
    required Map<String, dynamic> studentData,
  }) async {
    try {
      final String fullName = studentData['fullName']?.toString().trim() ?? '';

      // 0. Validate against Masterlist Import (OCR)
      if (fullName.isNotEmpty) {
        // Split the user's input into individual words to allow flexible ordering
        // (e.g. "Jude Esidore Jariol" matches "Jariol, Jude Esidore Zacarias")
        final parts = fullName
            .toLowerCase()
            .replaceAll(',', '')
            .split(' ')
            .where((s) => s.isNotEmpty)
            .toList();

        // Fetch the names from the database to perform a robust local match
        final masterlist = await _supabase
            .from('scholar_masterlist')
            .select('name');

        bool foundMatch = false;
        for (var record in masterlist) {
          final dbName = (record['name'] as String? ?? '').toLowerCase();

          // Check if EVERY part of the student's inputted name exists somewhere in the DB record
          bool matchesAll = true;
          for (var part in parts) {
            if (!dbName.contains(part)) {
              matchesAll = false;
              break;
            }
          }

          if (matchesAll) {
            foundMatch = true;
            break;
          }
        }

        if (!foundMatch) {
          throw Exception(
            'MASTERLIST_DENIED: You are not included in the official scholar masterlist.',
          );
        }
      } else {
        throw Exception('Full name is required for registration validation.');
      }

      final String authEmail = _getAuthEmail(studentId);
      final String authPassword = studentId.trim();

      // 1. Create user in Supabase Auth
      final response = await _supabase.auth.signUp(
        email: authEmail,
        password: authPassword,
      );

      // 2. Save student details to Supabase database under 'student_grantees' table
      if (response.user != null) {
        final docsMap = Map<String, dynamic>.from(
          (studentData['documents'] is Map) ? studentData['documents'] as Map : {},
        );
        docsMap['auth_email'] = authEmail;
        docsMap['first_login_completed'] = false;

        studentData.remove('authEmail');
        studentData['uid'] = response.user!.id;
        studentData['documents'] = docsMap;
        // createdAt is handled by the DB default NOW()

        try {
          await _supabase.from('student_grantees').insert(studentData);
        } catch (insertErr) {
          // Never leave an unverified Supabase Auth session active if DB insert fails
          try {
            await _supabase.auth.signOut();
          } catch (_) {}
          rethrow;
        }

        // Log Activity
        await _auditService.logActivity(
          action: 'Registered new account (ID: $studentId)',
          userName: studentData['fullName'] ?? gmail,
          role: 'Student',
          studentId: studentId,
        );

        // Send Welcome Notification
        await _notificationService.sendNotification(
          studentId: response.user!.id,
          title: 'Welcome to ScholarDoc!',
          message:
              'Your account has been created successfully. Use your Student ID ($studentId) to login next time.',
          type: 'success',
          phone: studentData['contactNumber'] ?? studentData['mobile_number'],
          studentNo: studentId,
        );

        // Send Registration Notification to Super Admin
        final String fullName = studentData['fullName'] ?? 'A student';
        await _notificationService.sendNotification(
          studentId: 'superadmin',
          title: 'New Student Registered',
          message: 'New student $fullName has registered in the system.',
          type: 'info',
        );
        // Send Registration Notification to Admin (Registrar)
        await _notificationService.sendNotification(
          studentId: 'admin',
          title: 'Record Update: New Student Registered',
          message: 'New student $fullName ($studentId) registered in the system.',
          type: 'info',
        );

        // Sync FCM Push Notification token for the newly registered student
        try {
          await PushNotificationService().syncToken(
            response.user!.id,
            studentId: studentId,
          );
        } catch (_) {}
      }

      return response;
    } catch (e) {
      throw Exception('Registration failed: ${e.toString()}');
    }
  }

  // Login student
  Future<AuthResponse?> loginStudent({
    required String studentId,
    required String password,
    bool otpJustVerified = false,
  }) async {
    final String trimmedId = studentId.trim();
    final String trimmedPassword = password.trim();
    String authEmail = _getAuthEmail(trimmedId);
    final cleanLower = trimmedId.toLowerCase();
    bool isAdmin = cleanLower == 'admin' ||
        cleanLower == 'superadmin' ||
        cleanLower.contains('admin@');

    // Resolve admin emails if input is admin / superadmin or matches custom admin username
    if (!trimmedId.contains('@')) {
      if (cleanLower == 'superadmin') {
        authEmail = 'superadmin@scholardoc.com';
        isAdmin = true;
      } else if (cleanLower == 'admin') {
        authEmail = 'admin@scholardoc.com';
        isAdmin = true;
      } else {
        try {
          final adminRes = await _supabase
              .from('admins')
              .select('email')
              .ilike('username', trimmedId)
              .limit(1);
          if (adminRes.isNotEmpty && adminRes.first['email'] != null) {
            authEmail = adminRes.first['email'] as String;
            isAdmin = true;
          }
        } catch (_) {}
      }
    } else {
      if (!isAdmin) {
        try {
          final adminRes = await _supabase
              .from('admins')
              .select('email')
              .ilike('email', trimmedId)
              .limit(1);
          if (adminRes.isNotEmpty && adminRes.first['email'] != null) {
            authEmail = adminRes.first['email'] as String;
            isAdmin = true;
          }
        } catch (_) {}
      }
    }

    AuthResponse? authResponse;
    List<Map<String, dynamic>> matchingRecords = [];
    bool isFromGranteesTable = false;

    // --- Mandatory Pre-check for Students: Must exist in student_grantees table ---
    if (!isAdmin) {
      // 1a. Secure Backend Validation against student_grantees table (skipped when OTP was just verified on backend)
      if (!otpJustVerified) {
        try {
          final validateUrl = Uri.parse('$serverBaseUrl/api/auth/validate-grantee');
          final res = await http.post(
            validateUrl,
            headers: {'Content-Type': 'application/json'},
            body: jsonEncode({'identifier': trimmedId}),
          ).timeout(const Duration(seconds: 4));

          if (res.statusCode == 200 || res.statusCode == 403) {
            final data = jsonDecode(res.body);
            if (data is Map && data['isEligible'] == false) {
              final errorMsg = data['message'] ??
                  'Access denied. Student ID "$trimmedId" is not registered as an eligible grantee in the scholarship database.';
              debugPrint('AuthService: Backend eligibility check REJECTED: $errorMsg');
              throw Exception(errorMsg);
            }
          }
        } catch (backendErr) {
          if (backendErr.toString().contains('Access denied')) {
            rethrow;
          }
          debugPrint('AuthService: Backend verification notice (fallback to direct query): $backendErr');
        }
      }

      // 1b. Direct Supabase query strictly on student_grantees table (NO school_students fallback)
      final cleanNo = trimmedId.replaceAll('-', '').replaceAll(' ', '');
      final filterParts = <String>{
        'student_no.eq.$trimmedId',
        'studentId.eq.$trimmedId',
      };
      if (cleanNo.isNotEmpty && cleanNo != trimmedId) {
        filterParts.add('student_no.eq.$cleanNo');
        filterParts.add('studentId.eq.$cleanNo');
      }
      if (trimmedId.contains('@')) {
        filterParts.add('email_address.eq.$trimmedId');
        filterParts.add('email.eq.$trimmedId');
      }

      final query = await _supabase
          .from('student_grantees')
          .select()
          .or(filterParts.join(','));

      // If NOT in student_grantees table, CANNOT login!
      if (query.isEmpty) {
        debugPrint(
          'AuthService: Login REJECTED - Student ID "$trimmedId" not found in student_grantees.',
        );
        throw Exception(
          'Access denied. Student ID "$trimmedId" is not registered as an eligible grantee in the scholarship database. Only official student grantees can log in.',
        );
      }

      matchingRecords = List<Map<String, dynamic>>.from(query);
      isFromGranteesTable = true;
    }

    if (isAdmin) {
      // --- Admin login flow ---
      final step1Passwords = <String>{};
      if (trimmedPassword.length >= 6) step1Passwords.add(trimmedPassword);
      step1Passwords.add(formatAuthPassword(trimmedPassword));

      for (final pwd in step1Passwords) {
        try {
          authResponse = await _supabase.auth.signInWithPassword(
            email: authEmail,
            password: pwd,
          );
          if (authResponse.user != null) break;
        } catch (_) {}
      }
    } else {
      // --- Student login flow ---
      final firstRecord = matchingRecords.first;
      final primaryStudentNo = (firstRecord['student_no'] ??
              firstRecord['studentId'] ??
              trimmedId)
          .toString()
          .trim();

      // STRICT SECURITY GATE: Enforce OTP verification on student first login
      final bool firstLoginDone =
          otpJustVerified || isFirstLoginRecordCompleted(firstRecord);
      if (!firstLoginDone) {
        bool isBackendVerified = false;
        final candidates = await ApiConfig.resolveFastCandidates();
        for (final candidate in candidates) {
          if (candidate.isEmpty && !kIsWeb) continue;
          try {
            final uri = Uri.parse('$candidate/api/auth/otp/status?studentId=${Uri.encodeComponent(trimmedId)}');
            final statusRes = await http.get(uri).timeout(const Duration(milliseconds: 1800));
            if (statusRes.statusCode == 200) {
              final data = jsonDecode(statusRes.body);
              if (data['firstLoginCompleted'] == true) {
                isBackendVerified = true;
                if (candidate.isNotEmpty) ApiConfig.setWorkingBaseUrl(candidate);
                break;
              }
            }
          } catch (_) {}
        }

        if (!isBackendVerified) {
          throw Exception(
            'First-login OTP verification required. Please verify the 6-digit code sent via your selected channel.',
          );
        }
      }

      final primaryEmail = _getAuthEmail(primaryStudentNo);

      final candidateEmails = <String>{};
      final studentIdVariants = <String>{};

      void addStudentIdVariant(String? idVal) {
        if (idVal == null || idVal.trim().isEmpty) return;
        final clean = idVal.trim();
        studentIdVariants.add(clean);
        final stripped = clean.replaceAll('-', '').replaceAll(' ', '');
        if (stripped.isNotEmpty) studentIdVariants.add(stripped);
      }

      final cleanNo = trimmedId.replaceAll('-', '').replaceAll(' ', '');
      final String? enforcedCanonicalEmail =
          resolveEnforcedCanonicalAuthEmail(firstRecord);
      addStudentIdVariant(trimmedId);
      addStudentIdVariant(primaryStudentNo);

      if (enforcedCanonicalEmail != null) {
        // After a verified password reset, authenticate strictly against the canonical
        // linked auth identity so superseded forgotten passwords are never accepted.
        candidateEmails.add(enforcedCanonicalEmail);
        for (final data in matchingRecords) {
          addStudentIdVariant(data['student_no']?.toString());
          addStudentIdVariant(data['studentId']?.toString());
        }
      } else {
        candidateEmails.add(primaryEmail);
        candidateEmails.add(_getAuthEmail(trimmedId));
        candidateEmails.add('${trimmedId}_auth@scholardoc.com');
        if (cleanNo.isNotEmpty) {
          candidateEmails.add('${cleanNo}_auth@scholardoc.com');
        }
        candidateEmails.add('${primaryStudentNo}_auth@scholardoc.com');

        for (final data in matchingRecords) {
          final sNo = data['student_no']?.toString().trim();
          final sId = data['studentId']?.toString().trim();
          final authEmailField = data['authEmail']?.toString().trim();
          final emailField = (data['email_address'] ?? data['email'])
              ?.toString()
              .trim();

          if (data['documents'] is Map) {
            final docMap = data['documents'] as Map;
            final docAuthEmail = (docMap['auth_email'] ?? docMap['authEmail'])?.toString().trim();
            if (docAuthEmail != null && docAuthEmail.isNotEmpty) {
              candidateEmails.add(docAuthEmail);
            }
          }
          if (sNo != null && sNo.isNotEmpty) {
            candidateEmails.add(_getAuthEmail(sNo));
            candidateEmails.add('${sNo}_auth@scholardoc.com');
            addStudentIdVariant(sNo);
          }
          if (sId != null && sId.isNotEmpty) {
            candidateEmails.add(_getAuthEmail(sId));
            candidateEmails.add('${sId}_auth@scholardoc.com');
            addStudentIdVariant(sId);
          }
          if (authEmailField != null && authEmailField.isNotEmpty) {
            candidateEmails.add(authEmailField);
          }
          if (emailField != null && emailField.isNotEmpty) {
            candidateEmails.add(emailField);
          }
        }
      }

      final bool passwordMatchesStudentId = doesPasswordMatchStudentId(
        enteredPassword: trimmedPassword,
        studentIdVariants: studentIdVariants,
      );

      final candidatePasswords = buildStudentPasswordCandidates(
        enteredPassword: trimmedPassword,
        studentIdVariants: studentIdVariants,
        allowStudentIdVariants: true,
      );

      debugPrint(
        'AuthService: Student candidate emails: $candidateEmails, candidate passwords: ${candidatePasswords.length} options',
      );

      for (final candidateEmail in candidateEmails) {
        for (final candidatePassword in candidatePasswords) {
          if (candidatePassword.length < 6) continue;
          try {
            authResponse = await _supabase.auth.signInWithPassword(
              email: candidateEmail,
              password: candidatePassword,
            );
            if (authResponse.user != null) {
              debugPrint(
                'AuthService: Student login SUCCESS with email: $candidateEmail (UID: ${authResponse.user?.id})',
              );
              break;
            }
          } on AuthException catch (e) {
            debugPrint(
              'AuthService: Student login attempt ($candidateEmail) -> ${e.message}',
            );
          }
        }
        if (authResponse != null && authResponse.user != null) {
          break;
        }
      }

      // Auto-provision student account ONLY when no auth UID is linked yet and
      // the student either just passed first-login OTP or entered their Student ID
      if (authResponse == null || authResponse.user == null) {
        final bool hasExistingLinkedAuthUid = matchingRecords.any((record) {
          final existingUid = record['uid']?.toString().trim() ?? '';
          return existingUid.isNotEmpty && existingUid.toLowerCase() != 'null';
        });

        final bool allowAutoProvision = canAutoProvisionStudentAccount(
          hasExistingLinkedAuthUid: hasExistingLinkedAuthUid,
          otpJustVerified: otpJustVerified,
          passwordMatchesStudentId: passwordMatchesStudentId,
        );

        if (!allowAutoProvision) {
          throw Exception(
            'Incorrect password for Student ID "$trimmedId". Please enter your registered password.',
          );
        }

        final autoProvisionPassword = formatAuthPassword(
          trimmedPassword.isNotEmpty ? trimmedPassword : primaryStudentNo,
        );

        final provisionCandidateEmails = <String>[
          primaryEmail,
          if (cleanNo.isNotEmpty && cleanNo != trimmedId) '$cleanNo@scholardoc.com',
          if (otpJustVerified) '${trimmedId}_auth@scholardoc.com',
          if (otpJustVerified && cleanNo.isNotEmpty) '${cleanNo}_auth@scholardoc.com',
          if (otpJustVerified) '${primaryStudentNo}_auth@scholardoc.com',
          if (otpJustVerified) '${trimmedId}_${DateTime.now().millisecondsSinceEpoch}@scholardoc.com',
        ];

        for (final provEmail in provisionCandidateEmails) {
          debugPrint(
            'AuthService: Auto-provisioning student Auth account ($provEmail)...',
          );
          try {
            final signUpRes = await _supabase.auth.signUp(
              email: provEmail,
              password: autoProvisionPassword,
            );
            if (signUpRes.user != null) {
              authResponse = signUpRes;
              // Ensure an active session is established when signUp creates the account
              if (signUpRes.session == null) {
                try {
                  final signInAfterSignUp = await _supabase.auth.signInWithPassword(
                    email: provEmail,
                    password: autoProvisionPassword,
                  );
                  if (signInAfterSignUp.user != null) {
                    authResponse = signInAfterSignUp;
                  }
                } catch (_) {}
              }
              debugPrint(
                'AuthService: Auto-provisioning SUCCESS with $provEmail (UID: ${signUpRes.user!.id})',
              );
              if (isFromGranteesTable) {
                try {
                  final existingDocs = Map<String, dynamic>.from(
                    (firstRecord['documents'] is Map)
                        ? firstRecord['documents'] as Map
                        : {},
                  );
                  existingDocs['auth_email'] = provEmail;
                  existingDocs.remove('first_login_otp');
                  if (otpJustVerified) {
                    existingDocs['first_login_completed'] = true;
                    existingDocs['otp_verified_at'] =
                        DateTime.now().toUtc().toIso8601String();
                  }
                  await _supabase
                      .from('student_grantees')
                      .update({
                        'uid': signUpRes.user!.id,
                        'documents': existingDocs,
                      })
                      .or('student_no.eq.$primaryStudentNo,studentId.eq.$primaryStudentNo');
                } catch (upErr) {
                  debugPrint(
                    'AuthService: Auto-provision student UID link notice: $upErr',
                  );
                }
              }
              break;
            }
          } catch (signUpErr) {
            debugPrint('AuthService: Auto-provisioning error for $provEmail: $signUpErr');
            final errStr = signUpErr.toString().toLowerCase();
            if (errStr.contains('already registered') ||
                errStr.contains('user already exists')) {
              if (otpJustVerified) continue;
              throw Exception(
                'Incorrect password for Student ID "$trimmedId". Please enter your registered password.',
              );
            }
            if (!otpJustVerified) rethrow;
          }
        }
      }
    }

    if (authResponse == null || authResponse.user == null) {
      throw Exception('Login failed. Please verify your ID and password.');
    }

    // --- Step 3: Verify the user record exists in Supabase students or admins collection ---
    if (authResponse.user != null) {
      final uid = authResponse.user!.id;
      final userEmail = (authResponse.user!.email ?? '').toLowerCase();
      debugPrint('AuthService: Step 3 - Verifying record for UID: $uid ($userEmail)');

      try {
        // 3a. Check if this account is an Administrator
        final isEmailAdmin = userEmail.contains('superadmin') ||
            userEmail.contains('admin@') ||
            trimmedId.toLowerCase() == 'admin' ||
            trimmedId.toLowerCase() == 'superadmin';

        if (isEmailAdmin) {
          try {
            final adminRows = await _supabase
                .from('admins')
                .select()
                .or('uid.eq.$uid,email.eq.$userEmail')
                .limit(1);
            if (adminRows.isNotEmpty || isEmailAdmin) {
              final adminRole = adminRows.isNotEmpty ? (adminRows.first['role'] ?? 'Admin') : 'Admin';
              final adminName = adminRows.isNotEmpty ? (adminRows.first['username'] ?? 'Admin') : 'Admin';
              debugPrint('AuthService: Step 3 - Admin account confirmed ($adminRole)');
              try {
                await _auditService.logActivity(
                  action: 'Logged into Mobile App as Administrator',
                  userName: adminName,
                  role: adminRole,
                );
              } catch (_) {}
              return authResponse;
            }
          } catch (_) {
            if (isEmailAdmin) return authResponse;
          }
        }

        // Also check admins table by username or UID for custom admin usernames
        try {
          final adminCheck = await _supabase
              .from('admins')
              .select()
              .or('uid.eq.$uid,email.eq.$userEmail,username.ilike.$trimmedId')
              .limit(1);
          if (adminCheck.isNotEmpty) {
            final adminRole = adminCheck.first['role'] ?? 'Admin';
            final adminName = adminCheck.first['username'] ?? 'Admin';
            debugPrint('AuthService: Step 3 - Custom Admin account confirmed ($adminRole)');
            try {
              await _auditService.logActivity(
                action: 'Logged into Mobile App as Administrator',
                userName: adminName,
                role: adminRole,
              );
            } catch (_) {}
            return authResponse;
          }
        } catch (_) {}

        // 3b. Verify student in student_grantees
        List<Map<String, dynamic>> doc = await _supabase
            .from('student_grantees')
            .select()
            .eq('uid', uid);

        bool isGranteeRecord = doc.isNotEmpty;

        // Fallback: If UID doesn't match yet, find by Student ID / email in student_grantees and automatically link UID
        if (doc.isEmpty) {
          debugPrint(
            'AuthService: Step 3 - No document for UID: $uid. Trying fallback lookup in student_grantees...',
          );

          final cleanNo = trimmedId.replaceAll(' ', '');
          final emailPrefix = userEmail.contains('@') ? userEmail.split('@').first.replaceAll('_', '') : '';
          final filterParts = <String>{
            'student_no.eq.$trimmedId',
            'studentId.eq.$trimmedId',
            'email_address.eq.$trimmedId',
            'email.eq.$trimmedId',
          };
          if (cleanNo.isNotEmpty) filterParts.add('student_no.eq.$cleanNo');
          if (emailPrefix.isNotEmpty) filterParts.add('student_no.eq.$emailPrefix');
          if (userEmail.isNotEmpty) {
            filterParts.add('email_address.eq.$userEmail');
            filterParts.add('email.eq.$userEmail');
          }

          final fallback = await _supabase
              .from('student_grantees')
              .select()
              .or(filterParts.join(','));

          if (fallback.isNotEmpty) {
            debugPrint(
              'AuthService: Step 3 - Found student record in student_grantees! Linking UID $uid',
            );
            try {
              await _supabase
                  .from('student_grantees')
                  .update({'uid': uid})
                  .eq('id', fallback.first['id']);
            } catch (upErr) {
              debugPrint('AuthService: Notice linking UID: $upErr');
            }
            doc = fallback;
            isGranteeRecord = true;
          }
        }

        if (doc.isEmpty) {
          debugPrint('AuthService: Step 3 REJECTED - No student grantee record in student_grantees for UID: $uid ($userEmail)');
          try {
            await _supabase.auth.signOut();
          } catch (_) {}
          throw Exception(
            'Access denied. Student ID "$trimmedId" is not registered as an eligible grantee in the scholarship database. Only official student grantees can log in.',
          );
        }

        // If multiple student records exist (e.g. legacy/duplicate), prioritize the active/complete one
        if (doc.length > 1) {
          doc.sort((a, b) {
            final aHasData =
                a['submissionPdfUrl'] != null ||
                a['documents'] != null ||
                a['saNumber'] != null;
            final bHasData =
                b['submissionPdfUrl'] != null ||
                b['documents'] != null ||
                b['saNumber'] != null;
            if (aHasData && !bHasData) return -1;
            if (!aHasData && bHasData) return 1;
            return 0;
          });
        }

        final studentData = doc.first;
        // Cache uid on record in student_grantees ONLY if this record actually belongs to student_grantees
        if (isGranteeRecord && studentData['id'] != null) {
          final needsUidLink = studentData['uid'] == null || studentData['uid'] != uid;
          final existingDocs = Map<String, dynamic>.from(
            (studentData['documents'] is Map) ? studentData['documents'] as Map : {},
          );
          final needsOtpFlags = otpJustVerified &&
              (existingDocs['first_login_completed'] != true ||
                  existingDocs['otp_verified_at'] == null);

          if (needsUidLink || needsOtpFlags) {
            try {
              final patchBody = <String, dynamic>{};
              if (needsUidLink) patchBody['uid'] = uid;
              if (needsOtpFlags) {
                existingDocs['first_login_completed'] = true;
                existingDocs['otp_verified_at'] ??=
                    DateTime.now().toUtc().toIso8601String();
                existingDocs.remove('first_login_otp');
                patchBody['documents'] = existingDocs;
              }
              await _supabase
                  .from('student_grantees')
                  .update(patchBody)
                  .eq('id', studentData['id']);
            } catch (_) {}
          }
        }

        // Persist first-login OTP completion into Supabase Auth metadata for SplashScreen verification
        if (otpJustVerified) {
          try {
            final currentMeta = Map<String, dynamic>.from(
              authResponse.user?.userMetadata ?? {},
            );
            if (currentMeta['first_login_completed'] != true ||
                currentMeta['otp_verified_at'] == null) {
              currentMeta['first_login_completed'] = true;
              currentMeta['otp_verified_at'] ??=
                  DateTime.now().toUtc().toIso8601String();
              await _supabase.auth.updateUser(
                UserAttributes(data: currentMeta),
              );
            }
          } catch (metaErr) {
            debugPrint('AuthService: First-login metadata sync notice: $metaErr');
          }
        }

        final String displayName =
            studentData['full_name'] ?? studentData['fullName'] ?? 'Student';
        final String resolvedStudentNo = (studentData['student_no'] ??
                studentData['studentId'] ??
                trimmedId)
            .toString()
            .trim();
        debugPrint('AuthService: Step 3 SUCCESS - Found student: $displayName ($resolvedStudentNo)');

        // Log Activity safely
        try {
          await _auditService.logActivity(
            action: 'Logged in using Student ID',
            userName: displayName,
            role: 'Student',
            studentId: resolvedStudentNo,
          );
        } catch (_) {}

        // Initialize Presence tracking safely
        try {
          await _presenceService.setUserPresence(uid);
        } catch (_) {}

        // Send Welcome notification on first login
        try {
          final String? studentPhone = studentData['mobile_number'] ??
              studentData['contactNumber'] ??
              studentData['phone_number'];

          final existingWelcome = await _supabase
              .from('notifications')
              .select('id')
              .eq('studentId', uid)
              .ilike('title', '%Welcome%')
              .limit(1);

          final existingWelcomeSms = await _supabase
              .from('sms_logs')
              .select('id')
              .or('grantee_uid.eq.$uid,student_id.eq.$trimmedId')
              .ilike('message', '%Welcome%')
              .limit(1);

          if (existingWelcome.isEmpty) {
            debugPrint(
              'AuthService: First login detected for $displayName - generating Welcome notification & SMS',
            );
            await _notificationService.sendNotification(
              studentId: uid,
              title: 'Welcome to ScholarDoc!',
              message:
                  'Welcome, $displayName! Your scholarship portal is ready. Check your profile, submitted documents, and stay updated on announcements.',
              type: 'success',
              phone: studentPhone,
              studentNo: trimmedId,
            );
          } else if (existingWelcomeSms.isEmpty) {
            // In-app notification already exists, but Welcome SMS was never delivered to student phone
            debugPrint(
              'AuthService: Welcome SMS pending delivery for $displayName ($studentPhone) - dispatching SMS',
            );
            final String smsContent =
                '[ScholarDoc] Welcome to ScholarDoc!: Welcome, $displayName! Your scholarship portal is ready. Check your profile, submitted documents, and stay updated on announcements.';
            await SmsService().sendStudentSms(
              studentId: trimmedId,
              phone: studentPhone,
              title: 'Welcome to ScholarDoc!',
              message: smsContent,
              eventType: 'success',
            );
          }
        } catch (notifErr) {
          debugPrint(
            'AuthService: Welcome notification check notice: $notifErr',
          );
        }

        // Sync FCM Push Notification token on successful student login
        try {
          await PushNotificationService().syncToken(
            uid,
            studentId: trimmedId,
          );
        } catch (pushErr) {
          debugPrint('AuthService: Push token sync notice: $pushErr');
        }
      } catch (e) {
        debugPrint('AuthService: Step 3 - Supabase fetch FAILED ($e)');
        await _supabase.auth.signOut();
        rethrow;
      }
    }

    return authResponse;
  }

  // Admin login (Using real Supabase Auth)
  Future<bool> loginAdmin({
    required String username,
    required String password,
  }) async {
    final String clean = username.trim().toLowerCase();
    String adminEmail = clean.contains('@')
        ? clean
        : (clean == 'superadmin'
              ? 'superadmin@scholardoc.com'
              : (clean == 'admin'
                    ? 'admin@scholardoc.com'
                    : '$clean@scholardoc.com'));

    // Check if username exists in admins table to resolve custom admin usernames
    if (!clean.contains('@') && clean != 'superadmin' && clean != 'admin') {
      try {
        final res = await _supabase
            .from('admins')
            .select('email')
            .ilike('username', clean)
            .limit(1);
        if (res.isNotEmpty && res.first['email'] != null) {
          adminEmail = res.first['email'] as String;
        }
      } catch (_) {}
    }

    final bool isSuper = adminEmail.contains('superadmin');
    final String defaultRole = isSuper ? 'Super Admin' : 'Admin';

    debugPrint('AuthService: Attempting Admin Login for $adminEmail');

    try {
      // 1. Attempt to sign in
      await _supabase.auth.signInWithPassword(
        email: adminEmail,
        password: password,
      );
      debugPrint('AuthService: Admin Login SUCCESS');

      // 3. Attempt to ensure Admin document exists
      try {
        await _supabase.from('admins').upsert({
          'uid': _supabase.auth.currentUser!.id,
          'email': adminEmail,
          'username': username,
          'role': defaultRole,
        });
      } catch (e) {
        debugPrint(
          'AuthService: Note - Admin role doc could not be updated: $e',
        );
      }

      // Log Admin Activity
      await _auditService.logActivity(
        action: 'Logged into Admin Dashboard',
        userName: username,
        role: defaultRole,
      );

      return true;
    } on AuthException catch (e) {
      debugPrint('AuthService: Admin Login failed (${e.message})');

      // 2. If user doesn't exist, create the admin account (Auto-Provisioning)
      if (e.message.toLowerCase().contains('invalid login') ||
          e.message.toLowerCase().contains('not found')) {
        if ((clean == 'admin' || clean == 'superadmin') &&
            password.length >= 6) {
          // Supabase min is usually 6
          debugPrint(
            'AuthService: Auto-provisioning admin account ($adminEmail)...',
          );
          try {
            await _supabase.auth.signUp(email: adminEmail, password: password);

            // 3. Attempt to ensure Admin document exists
            try {
              await _supabase.from('admins').upsert({
                'uid': _supabase.auth.currentUser!.id,
                'email': adminEmail,
                'username': username,
                'role': defaultRole,
              });
            } catch (e) {
              debugPrint(
                'AuthService: Note - Admin role doc could not be created: $e',
              );
            }

            debugPrint(
              'AuthService: Admin successfully provisioned with Supabase document.',
            );

            // Log Admin Activity
            await _auditService.logActivity(
              action: 'Provisioned and Logged into Admin Dashboard',
              userName: username,
              role: defaultRole,
            );
            return true;
          } on AuthException catch (createErr) {
            debugPrint(
              'AuthService: Admin Provisioning failed: ${createErr.message}',
            );
            if (createErr.message.toLowerCase().contains('already in use')) {
              throw Exception(
                'That password is incorrect for this Admin account.',
              );
            }
            throw Exception('Account setup failed: ${createErr.message}');
          } catch (e) {
            debugPrint('AuthService: Unexpected provisioning error: $e');
          }
        } else if ((clean == 'admin' || clean == 'superadmin') &&
            password.length < 6) {
          throw Exception('The Admin password must be at least 6 characters.');
        }
      }

      if (e.message.toLowerCase().contains('invalid login')) {
        throw Exception(
          'Invalid Admin credentials. Please check your username and password.',
        );
      } else {
        throw Exception('Admin Authentication Error: ${e.message}');
      }
    } catch (e) {
      debugPrint('AuthService: Unexpected Admin Login error: $e');
      if (e.toString().contains('Exception:')) rethrow;
      throw Exception('Login failed. Please try again later.');
    }
  }

  // Check if current authenticated user is an Administrator
  Future<bool> isCurrentUserAdmin() async {
    final user = _supabase.auth.currentUser;
    if (user == null) return false;
    final email = (user.email ?? '').toLowerCase();
    if (email.contains('superadmin') || email.contains('admin@')) return true;
    try {
      final doc = await _supabase
          .from('admins')
          .select('id, role')
          .or('uid.eq.${user.id},email.eq.$email')
          .limit(1);
      return doc.isNotEmpty;
    } catch (_) {
      return false;
    }
  }

  // Logout current user
  Future<void> logout() async {
    final uid = _supabase.auth.currentUser?.id;
    if (uid != null) {
      await _presenceService.setOffline(uid);
      try {
        await PushNotificationService().clearToken(uid);
      } catch (_) {}
    }
    NotificationService.reset();
    await _supabase.auth.signOut();
  }

  String _pickNonEmpty(List<dynamic> candidates, [String fallback = '']) {
    for (final c in candidates) {
      if (c != null) {
        final s = c.toString().trim();
        if (s.isNotEmpty && s.toLowerCase() != 'null') {
          return s;
        }
      }
    }
    return fallback;
  }

  String _pickValidEmail(List<dynamic> candidates) {
    for (final c in candidates) {
      if (c != null) {
        final s = c.toString().trim();
        if (s.isNotEmpty &&
            s.toLowerCase() != 'null' &&
            s.contains('@') &&
            !s.toLowerCase().endsWith('@scholardoc.com')) {
          return s;
        }
      }
    }
    return _pickNonEmpty(candidates);
  }

  String _pickValidSa(List<dynamic> candidates) {
    for (final c in candidates) {
      if (c != null) {
        final s = c.toString().trim();
        if (s.isNotEmpty &&
            s.toLowerCase() != 'null' &&
            s.toUpperCase() != 'N/A') {
          return s;
        }
      }
    }
    return '';
  }

  /// Converts MM/DD/YYYY, M/D/YYYY, or ISO timestamps to YYYY-MM-DD for Postgres DATE columns.
  /// Returns null when empty or unparseable so Postgres never throws 22007 date syntax errors.
  String? _normalizeIsoDate(dynamic rawDate) {
    if (rawDate == null) return null;
    final str = rawDate.toString().trim();
    if (str.isEmpty || str.toLowerCase() == 'null' || str.toUpperCase() == 'N/A') {
      return null;
    }
    final isoMatch = RegExp(r'^(\d{4})-(\d{1,2})-(\d{1,2})').firstMatch(str);
    if (isoMatch != null) {
      final y = int.tryParse(isoMatch.group(1)!);
      final m = int.tryParse(isoMatch.group(2)!);
      final d = int.tryParse(isoMatch.group(3)!);
      if (y != null && m != null && d != null && m >= 1 && m <= 12 && d >= 1 && d <= 31) {
        return '${y.toString().padLeft(4, '0')}-${m.toString().padLeft(2, '0')}-${d.toString().padLeft(2, '0')}';
      }
    }
    if (str.contains('/')) {
      final parts = str.split('/');
      if (parts.length == 3) {
        final p0 = int.tryParse(parts[0].trim());
        final p1 = int.tryParse(parts[1].trim());
        final p2 = int.tryParse(parts[2].trim());
        if (p0 != null && p1 != null && p2 != null) {
          // Support MM/DD/YYYY and YYYY/MM/DD
          if (parts[0].trim().length == 4 && p1 >= 1 && p1 <= 12 && p2 >= 1 && p2 <= 31) {
            return '${p0.toString().padLeft(4, '0')}-${p1.toString().padLeft(2, '0')}-${p2.toString().padLeft(2, '0')}';
          }
          if (p2 >= 1900 && p0 >= 1 && p0 <= 12 && p1 >= 1 && p1 <= 31) {
            return '${p2.toString().padLeft(4, '0')}-${p0.toString().padLeft(2, '0')}-${p1.toString().padLeft(2, '0')}';
          }
        }
      }
    }
    final parsed = DateTime.tryParse(str);
    if (parsed != null) {
      return '${parsed.year.toString().padLeft(4, '0')}-${parsed.month.toString().padLeft(2, '0')}-${parsed.day.toString().padLeft(2, '0')}';
    }
    return null;
  }

  // Exact top-level columns verified on live Supabase student_grantees table
  static const Set<String> _validGranteeColumns = {
    'id',
    'uid',
    'student_no',
    'full_name',
    'program_name',
    'year_level',
    'date_of_birth',
    'age',
    'gender',
    'civil_status',
    'religion',
    'mobile_number',
    'email_address',
    'father_full_name',
    'father_occupation',
    'mother_full_name',
    'mother_occupation',
    'status',
    'scholarship_name',
    'role',
    'created_at',
    'updated_at',
    'studentId',
    'fullName',
    'course',
    'year',
    'birthdate',
    'email',
    'contactNumber',
    'createdAt',
    'updatedAt',
    'saNumber',
    'sa_number',
    'submissionPdfUrl',
    'submission_pdf_url',
    'submissionPdfName',
    'submission_pdf_name',
    'documents',
    'idFrontUrl',
    'id_front_url',
    'idBackUrl',
    'id_back_url',
    'atmCardUrl',
    'atm_card_url',
    'atmCardFileName',
    'pdfVerified',
    'academicYear',
    'academic_year',
    'semester',
    'stickerValidated',
    'sticker_validated',
    'submittedAt',
    'submitted_at',
    'requiresResubmission',
    'adminRemarks',
    'admin_remarks',
    'familyDetails',
    'idValidationStatus',
    'id_validation_status',
    'saVerificationStatus',
    'sa_verification_status',
    'profilePictureUrl',
    'profile_picture_url',
    'email_sent_at',
    'emailSentAt',
    'email_status',
    'emailStatus',
    'email_sent_to',
    'emailSentTo',
    'email_error',
    'sms_sent_at',
    'smsSentAt',
    'sms_status',
    'smsStatus',
    'sms_sent_to',
    'smsSentTo',
    'sms_error',
    'sms_message_id',
    'smsMessageId',
  };

  // Normalize student dictionary to support both snake_case and camelCase
  Map<String, dynamic> _normalizeStudentData(Map<String, dynamic> raw) {
    final data = Map<String, dynamic>.from(raw);
    final fam = (data['familyDetails'] is Map) ? (data['familyDetails'] as Map) : {};
    final docs = (data['documents'] is Map) ? (data['documents'] as Map) : {};

    // Normalize scholarship
    final rawScholarship = _pickNonEmpty([
      data['scholarship_name'],
      data['scholarshipName'],
      fam['scholarshipName'],
      fam['scholarship_name'],
    ]);
    final scholarship = rawScholarship.isNotEmpty ? rawScholarship : 'TES';
    data['scholarshipName'] = scholarship;
    data['scholarship_name'] = scholarship;

    // Normalize academic program & course
    final course = _pickNonEmpty([data['course'], data['program_name'], fam['course']]);
    data['course'] = course;
    data['program_name'] = course;

    // Normalize year level
    final year = _pickNonEmpty([data['year'], data['year_level'], fam['year']]);
    data['year'] = year;
    data['year_level'] = year;

    // Normalize student ID
    final studentId = _pickNonEmpty([data['studentId'], data['student_no']]);
    data['studentId'] = studentId;
    data['student_no'] = studentId;

    // Normalize full name
    final fullName = _pickNonEmpty([data['fullName'], data['full_name']]);
    data['fullName'] = fullName;
    data['full_name'] = fullName;

    // Normalize contact and email (handles empty strings "" without wiping valid sibling column)
    final email = _pickValidEmail([data['email'], data['email_address'], fam['email']]);
    data['email'] = email;
    data['email_address'] = email;

    final contact = _pickNonEmpty([
      data['contactNumber'],
      data['mobile_number'],
      fam['contactNumber'],
      fam['mobile_number'],
    ]);
    data['contactNumber'] = contact;
    data['mobile_number'] = contact;

    // Normalize birthdate & gender
    final birthdate = _pickNonEmpty([
      data['birthdate'],
      data['date_of_birth'],
      fam['birthdate'],
    ]);
    if (birthdate.isNotEmpty) {
      data['birthdate'] = birthdate;
      data['date_of_birth'] = _normalizeIsoDate(birthdate) ?? birthdate;
    }

    final gender = _pickNonEmpty([data['gender'], fam['gender']]);
    if (gender.isNotEmpty) {
      data['gender'] = gender;
    }

    // Normalize profile picture URL across both columns
    final profilePic = _pickNonEmpty([
      data['profilePictureUrl'],
      data['profile_picture_url'],
    ]);
    if (profilePic.isNotEmpty) {
      data['profilePictureUrl'] = profilePic;
      data['profile_picture_url'] = profilePic;
    }

    // Normalize SA Number (prioritize direct student_grantees columns, then familyDetails/documents)
    final resolvedSa = _pickValidSa([
      data['saNumber'],
      data['sa_number'],
      fam['saNumber'],
      docs['saNumber'],
      docs['sa_number'],
      docs['atmExtractedSaNumber'],
    ]);
    if (resolvedSa.isNotEmpty) {
      data['saNumber'] = resolvedSa;
      data['sa_number'] = resolvedSa;
    }

    // Normalize section
    final sectionVal = _pickNonEmpty([
      data['section'],
      fam['section'],
      fam['section_name'],
    ]);
    data['section'] = sectionVal;

    // Normalize Year became a scholar
    final scholarYear = _pickNonEmpty([
      data['scholarYearLevel'],
      data['year_became_scholar'],
      data['yearBecameScholar'],
      fam['scholarYearLevel'],
      fam['year_became_scholar'],
      fam['yearBecameScholar'],
    ]);
    data['scholarYearLevel'] = scholarYear;
    data['year_became_scholar'] = scholarYear;
    data['yearBecameScholar'] = scholarYear;

    // Normalize Payouts received without forcing dummy 0
    dynamic rawPayouts;
    for (final candidate in [
      data['payoutsReceived'],
      data['payouts_received'],
      fam['payoutsReceived'],
      fam['payouts_received'],
    ]) {
      if (candidate != null &&
          candidate.toString().trim().isNotEmpty &&
          candidate.toString().trim().toLowerCase() != 'null') {
        rawPayouts = candidate;
        break;
      }
    }
    data['payoutsReceived'] = rawPayouts;
    data['payouts_received'] = rawPayouts?.toString();

    // Merge user metadata ONLY as a fallback for fields still blank in the database
    final userMeta = _supabase.auth.currentUser?.userMetadata;
    if (userMeta != null) {
      if (data['section'].toString().isEmpty && userMeta['section'] != null) {
        data['section'] = userMeta['section'].toString().trim();
      }
      if (data['scholarYearLevel'].toString().isEmpty) {
        final metaScholarYr = _pickNonEmpty([
          userMeta['scholarYearLevel'],
          userMeta['yearBecameScholar'],
          userMeta['year_became_scholar'],
        ]);
        if (metaScholarYr.isNotEmpty) {
          data['scholarYearLevel'] = metaScholarYr;
          data['year_became_scholar'] = metaScholarYr;
          data['yearBecameScholar'] = metaScholarYr;
        }
      }
      if (data['payoutsReceived'] == null && userMeta['payoutsReceived'] != null) {
        final pStr = userMeta['payoutsReceived'].toString().trim();
        if (pStr.isNotEmpty) {
          data['payoutsReceived'] = userMeta['payoutsReceived'];
          data['payouts_received'] = pStr;
        }
      }
      if (rawScholarship.isEmpty) {
        final metaSch = _pickNonEmpty([
          userMeta['scholarship_name'],
          userMeta['scholarshipName'],
        ]);
        if (metaSch.isNotEmpty) {
          data['scholarshipName'] = metaSch;
          data['scholarship_name'] = metaSch;
        }
      }
    }

    return data;
  }

  // Enrich student profile from school_students ONLY for fields that are blank or placeholders
  Future<Map<String, dynamic>> _enrichStudentDataFromSchool(Map<String, dynamic> data) async {
    final currentName = _pickNonEmpty([data['fullName'], data['full_name']]);
    final currentCourse = _pickNonEmpty([data['course'], data['program_name']]);
    final sId = _pickNonEmpty([data['studentId'], data['student_no']]);
    final isNamePlaceholder = currentName.isEmpty ||
        currentName == sId ||
        RegExp(r'^\d+$').hasMatch(currentName);
    final isCoursePlaceholder = currentCourse.isEmpty ||
        currentCourse == 'CHED TES Scholar' ||
        currentCourse == 'TES';

    if (isNamePlaceholder || isCoursePlaceholder) {
      try {
        final cleanId = sId.replaceAll(' ', '').replaceAll('-', '');
        final orConditions = <String>{};
        if (sId.isNotEmpty) orConditions.add('student_no.eq.$sId');
        if (cleanId.isNotEmpty) orConditions.add('student_no.eq.$cleanId');
        if (cleanId.length >= 6) {
          final suffix = cleanId.substring(cleanId.length - 6);
          orConditions.add('student_no.like.%$suffix');
        }
        final email = _pickValidEmail([data['email'], data['email_address']]);
        if (email.isNotEmpty) {
          orConditions.add('email_address.eq.$email');
        }

        if (orConditions.isNotEmpty) {
          final schoolRes = await _supabase
              .from('school_students')
              .select()
              .or(orConditions.join(','))
              .limit(1);
          if (schoolRes.isNotEmpty) {
            final schoolStudent = schoolRes.first;
            final dbPatch = <String, dynamic>{};

            if (isNamePlaceholder) {
              final schoolName = _pickNonEmpty([schoolStudent['full_name']]);
              if (schoolName.isNotEmpty) {
                data['fullName'] = schoolName;
                data['full_name'] = schoolName;
                dbPatch['full_name'] = schoolName;
                dbPatch['fullName'] = schoolName;
              }
            }

            if (isCoursePlaceholder) {
              final schoolCourse = _pickNonEmpty([schoolStudent['program_name']]);
              if (schoolCourse.isNotEmpty) {
                data['course'] = schoolCourse;
                data['program_name'] = schoolCourse;
                dbPatch['program_name'] = schoolCourse;
                dbPatch['course'] = schoolCourse;
              }
            }

            // Fill secondary fields ONLY when missing on student_grantees so user edits are never overwritten
            final existingYear = _pickNonEmpty([data['year'], data['year_level']]);
            final schoolYear = _pickNonEmpty([schoolStudent['year_level']]);
            if (existingYear.isEmpty && schoolYear.isNotEmpty) {
              data['year'] = schoolYear;
              data['year_level'] = schoolYear;
              dbPatch['year_level'] = schoolYear;
              dbPatch['year'] = schoolYear;
            }

            final existingBirthdate = _pickNonEmpty([data['birthdate'], data['date_of_birth']]);
            final schoolDob = _pickNonEmpty([schoolStudent['date_of_birth']]);
            if (existingBirthdate.isEmpty && schoolDob.isNotEmpty) {
              final isoDob = _normalizeIsoDate(schoolDob);
              data['birthdate'] = schoolDob;
              if (isoDob != null) {
                data['date_of_birth'] = isoDob;
                dbPatch['date_of_birth'] = isoDob;
              }
              dbPatch['birthdate'] = schoolDob;
            }

            final existingGender = _pickNonEmpty([data['gender']]);
            final schoolGender = _pickNonEmpty([schoolStudent['gender']]);
            if (existingGender.isEmpty && schoolGender.isNotEmpty) {
              data['gender'] = schoolGender;
              dbPatch['gender'] = schoolGender;
            }

            final existingMobile = _pickNonEmpty([data['contactNumber'], data['mobile_number']]);
            final schoolMobile = _pickNonEmpty([schoolStudent['mobile_number']]);
            if (existingMobile.isEmpty && schoolMobile.isNotEmpty) {
              data['contactNumber'] = schoolMobile;
              data['mobile_number'] = schoolMobile;
              dbPatch['mobile_number'] = schoolMobile;
              dbPatch['contactNumber'] = schoolMobile;
            }

            final existingEmail = _pickValidEmail([data['email'], data['email_address']]);
            final schoolEmail = _pickValidEmail([schoolStudent['email_address']]);
            if (existingEmail.isEmpty && schoolEmail.isNotEmpty) {
              data['email'] = schoolEmail;
              data['email_address'] = schoolEmail;
              dbPatch['email_address'] = schoolEmail;
              dbPatch['email'] = schoolEmail;
            }

            // Sync newly enriched fields back to student_grantees asynchronously
            final recordId = data['id'];
            if (recordId != null && dbPatch.isNotEmpty) {
              _supabase
                  .from('student_grantees')
                  .update(dbPatch)
                  .eq('id', recordId)
                  .catchError((_) {});
            }
          }
        }
      } catch (err) {
        debugPrint('AuthService enrich error: $err');
      }
    }
    return data;
  }

  // Get student profile data from Supabase
  Future<Map<String, dynamic>?> getStudentProfile(String uid) async {
    try {
      final response = await _supabase
          .from('student_grantees')
          .select()
          .eq('uid', uid);
      if (response.isNotEmpty) {
        final list = List<Map<String, dynamic>>.from(response);
        if (list.length > 1) {
          list.sort((a, b) {
            final aHas =
                a['submissionPdfUrl'] != null ||
                (a['documents'] is Map && (a['documents'] as Map).isNotEmpty) ||
                (a['saNumber'] != null && a['saNumber'] != 'N/A');
            final bHas =
                b['submissionPdfUrl'] != null ||
                (b['documents'] is Map && (b['documents'] as Map).isNotEmpty) ||
                (b['saNumber'] != null && b['saNumber'] != 'N/A');
            if (aHas && !bHas) return -1;
            if (!aHas && bHas) return 1;
            return 0;
          });
        }
        final normalized = _normalizeStudentData(list.first);
        try {
          return await _enrichStudentDataFromSchool(normalized);
        } catch (enrichErr) {
          debugPrint('AuthService: Enrich error: $enrichErr');
          return normalized;
        }
      }

      // Fallback: If no document by uid, attempt lookup by student ID, email, or user metadata
      final user = _supabase.auth.currentUser;
      if (user != null) {
        final email = (user.email ?? '').trim();
        final sId = email.contains('@')
            ? email.split('@').first.replaceAll('_', ' ').trim()
            : '';
        final cleanSid = sId.replaceAll(' ', '').replaceAll('-', '');

        final filterParts = <String>{};
        if (sId.isNotEmpty) {
          filterParts.add('student_no.eq.$sId');
          filterParts.add('studentId.eq.$sId');
        }
        if (cleanSid.isNotEmpty && cleanSid != sId) {
          filterParts.add('student_no.eq.$cleanSid');
          filterParts.add('studentId.eq.$cleanSid');
        }
        if (email.isNotEmpty) {
          filterParts.add('email_address.eq.$email');
          filterParts.add('email.eq.$email');
        }

        final metaStudentId = (user.userMetadata?['studentId'] ?? user.userMetadata?['student_no'])?.toString().trim();
        if (metaStudentId != null && metaStudentId.isNotEmpty) {
          filterParts.add('student_no.eq.$metaStudentId');
          filterParts.add('studentId.eq.$metaStudentId');
        }

        final metaEmail = (user.userMetadata?['email'] ?? user.userMetadata?['gmail'])?.toString().trim();
        if (metaEmail != null && metaEmail.isNotEmpty) {
          filterParts.add('email_address.eq.$metaEmail');
          filterParts.add('email.eq.$metaEmail');
        }

        final metaName = (user.userMetadata?['fullName'] ?? user.userMetadata?['full_name'])?.toString().trim();

        if (filterParts.isNotEmpty) {
          final byId = await _supabase
              .from('student_grantees')
              .select()
              .or(filterParts.join(','));
          if (byId.isNotEmpty) {
            final list = List<Map<String, dynamic>>.from(byId);
            list.sort((a, b) {
              final aHas =
                  a['submissionPdfUrl'] != null ||
                  (a['documents'] is Map && (a['documents'] as Map).isNotEmpty);
              final bHas =
                  b['submissionPdfUrl'] != null ||
                  (b['documents'] is Map && (b['documents'] as Map).isNotEmpty);
              if (aHas && !bHas) return -1;
              if (!aHas && bHas) return 1;
              return 0;
            });
            // Link UID immediately so future lookups and getStudentStream succeed instantly
            try {
              await _supabase
                  .from('student_grantees')
                  .update({'uid': uid})
                  .eq('id', list.first['id']);
              list.first['uid'] = uid;
            } catch (upErr) {
              debugPrint('AuthService: Notice linking UID: $upErr');
            }
            final normalized = _normalizeStudentData(list.first);
            try {
              return await _enrichStudentDataFromSchool(normalized);
            } catch (enrichErr) {
              debugPrint('AuthService: Enrich error: $enrichErr');
              return normalized;
            }
          }
        }

        // Secondary fallback by full name without using .or() (avoids PostgREST comma parsing errors)
        if (metaName != null && metaName.isNotEmpty) {
          try {
            final byName = await _supabase
                .from('student_grantees')
                .select()
                .ilike('full_name', metaName)
                .limit(1);
            if (byName.isNotEmpty) {
              final record = Map<String, dynamic>.from(byName.first);
              try {
                await _supabase
                    .from('student_grantees')
                    .update({'uid': uid})
                    .eq('id', record['id']);
                record['uid'] = uid;
              } catch (_) {}
              final normalized = _normalizeStudentData(record);
              try {
                return await _enrichStudentDataFromSchool(normalized);
              } catch (enrichErr) {
                return normalized;
              }
            }
          } catch (_) {}
        }

        // If not found in student_grantees, check school_students (read-only)
        try {
          final schoolFilter = <String>{};
          if (sId.isNotEmpty) schoolFilter.add('student_no.eq.$sId');
          if (cleanSid.isNotEmpty) schoolFilter.add('student_no.eq.$cleanSid');
          if (email.isNotEmpty) schoolFilter.add('email_address.eq.$email');
          if (metaStudentId != null && metaStudentId.isNotEmpty) schoolFilter.add('student_no.eq.$metaStudentId');
          if (metaEmail != null && metaEmail.isNotEmpty) schoolFilter.add('email_address.eq.$metaEmail');

          if (schoolFilter.isNotEmpty) {
            final schoolRes = await _supabase
                .from('school_students')
                .select()
                .or(schoolFilter.join(','))
                .limit(1);
            if (schoolRes.isNotEmpty) {
              final normalized = _normalizeStudentData(schoolRes.first);
              return normalized;
            }
          }

          if (metaName != null && metaName.isNotEmpty) {
            final schoolByName = await _supabase
                .from('school_students')
                .select()
                .ilike('full_name', metaName)
                .limit(1);
            if (schoolByName.isNotEmpty) {
              final normalized = _normalizeStudentData(schoolByName.first);
              return normalized;
            }
          }
        } catch (_) {}

        // Final in-memory fallback from user metadata so profile never returns null for logged-in user
        final fallbackName = metaName ?? (sId.isNotEmpty ? sId : 'Scholar');
        return {
          'uid': uid,
          'fullName': fallbackName,
          'full_name': fallbackName,
          'email': email.isNotEmpty ? email : (metaEmail ?? ''),
          'email_address': email.isNotEmpty ? email : (metaEmail ?? ''),
          'student_no': sId,
          'studentId': sId,
          'status': 'No Submission Yet',
          'scholarship_name': 'CHED TES',
          'role': 'student',
        };
      }
    } catch (e) {
      debugPrint('AuthService getStudentProfile error: $e');
    }
    return null;
  }

  // Get stream of student profile data for real-time tracking
  Stream<List<Map<String, dynamic>>> getStudentStream(String uid) {
    try {
      // Primary key of students table is 'id'
      return _supabase
          .from('student_grantees')
          .stream(primaryKey: ['id'])
          .eq('uid', uid)
          .map((list) {
            final sorted = List<Map<String, dynamic>>.from(list);
            if (sorted.length > 1) {
              sorted.sort((a, b) {
                final aHas =
                    a['submissionPdfUrl'] != null ||
                    (a['documents'] is Map &&
                        (a['documents'] as Map).isNotEmpty);
                final bHas =
                    b['submissionPdfUrl'] != null ||
                    (b['documents'] is Map &&
                        (b['documents'] as Map).isNotEmpty);
                if (aHas && !bHas) return -1;
                if (!aHas && bHas) return 1;
                return 0;
              });
            }
            return sorted.map((item) => _normalizeStudentData(item)).toList();
          });
    } catch (e) {
      debugPrint('AuthService getStudentStream error: $e');
      return Stream.empty();
    }
  }

  // Update student profile data safely against the exact student_grantees & school_students schema
  Future<void> updateStudentProfile(
    String uid,
    Map<String, dynamic> updates, {
    bool notifyProfileUpdate = true,
  }) async {
    final dbPayload = Map<String, dynamic>.from(updates);

    // Locate the student's existing row first (by uid, or fallback by Auth studentId/email)
    Map<String, dynamic>? existingRow;
    try {
      final byUid = await _supabase
          .from('student_grantees')
          .select('id, uid, student_no, studentId, full_name, fullName, email_address, email, saNumber, sa_number, submissionPdfUrl, familyDetails, documents')
          .eq('uid', uid);
      if (byUid.isNotEmpty) {
        final list = List<Map<String, dynamic>>.from(byUid);
        list.sort((a, b) {
          final aHas = (a['documents'] is Map && (a['documents'] as Map).isNotEmpty) ||
              (a['saNumber'] != null && a['saNumber'] != 'N/A');
          final bHas = (b['documents'] is Map && (b['documents'] as Map).isNotEmpty) ||
              (b['saNumber'] != null && b['saNumber'] != 'N/A');
          if (aHas && !bHas) return -1;
          if (!aHas && bHas) return 1;
          return 0;
        });
        existingRow = list.first;
      } else {
        final user = _supabase.auth.currentUser;
        if (user != null) {
          final authEmail = (user.email ?? '').trim();
          final sId = authEmail.contains('@')
              ? authEmail.split('@').first.replaceAll('_', ' ').trim()
              : '';
          final metaSid = _pickNonEmpty([
            user.userMetadata?['studentId'],
            user.userMetadata?['student_no'],
          ]);
          final lookupParts = <String>{};
          if (sId.isNotEmpty) {
            lookupParts.add('student_no.eq.$sId');
            lookupParts.add('studentId.eq.$sId');
          }
          if (metaSid.isNotEmpty) {
            lookupParts.add('student_no.eq.$metaSid');
            lookupParts.add('studentId.eq.$metaSid');
          }
          if (authEmail.isNotEmpty && !authEmail.endsWith('@scholardoc.com')) {
            lookupParts.add('email_address.eq.$authEmail');
            lookupParts.add('email.eq.$authEmail');
          }
          if (lookupParts.isNotEmpty) {
            final fallbackRows = await _supabase
                .from('student_grantees')
                .select('id, uid, student_no, studentId, full_name, fullName, email_address, email, saNumber, sa_number, submissionPdfUrl, familyDetails, documents')
                .or(lookupParts.join(','))
                .limit(1);
            if (fallbackRows.isNotEmpty) {
              existingRow = Map<String, dynamic>.from(fallbackRows.first);
            }
          }
        }
      }
    } catch (e) {
      debugPrint('AuthService: Existing profile lookup notice: $e');
    }

    // Synchronize dual snake_case & camelCase column aliases
    if (dbPayload.containsKey('fullName') || dbPayload.containsKey('full_name')) {
      final v = (dbPayload['fullName'] ?? dbPayload['full_name'] ?? '').toString().trim();
      dbPayload['fullName'] = v;
      dbPayload['full_name'] = v;
    }

    if (dbPayload.containsKey('contactNumber') || dbPayload.containsKey('mobile_number')) {
      final v = (dbPayload['contactNumber'] ?? dbPayload['mobile_number'] ?? '').toString().trim();
      dbPayload['contactNumber'] = v;
      dbPayload['mobile_number'] = v;
    }

    if (dbPayload.containsKey('email') || dbPayload.containsKey('email_address')) {
      final v = (dbPayload['email'] ?? dbPayload['email_address'] ?? '').toString().trim();
      dbPayload['email'] = v;
      dbPayload['email_address'] = v;
    }

    if (dbPayload.containsKey('birthdate') || dbPayload.containsKey('date_of_birth')) {
      final rawDob = (dbPayload['birthdate'] ?? dbPayload['date_of_birth'] ?? '').toString().trim();
      if (rawDob.isEmpty) {
        dbPayload['birthdate'] = '';
        dbPayload['date_of_birth'] = null;
      } else {
        final isoDob = _normalizeIsoDate(rawDob);
        dbPayload['birthdate'] = rawDob;
        if (isoDob != null) {
          dbPayload['date_of_birth'] = isoDob;
          final parsedDob = DateTime.tryParse(isoDob);
          if (parsedDob != null) {
            final now = DateTime.now();
            int age = now.year - parsedDob.year;
            if (now.month < parsedDob.month ||
                (now.month == parsedDob.month && now.day < parsedDob.day)) {
              age--;
            }
            if (age >= 10 && age <= 100) {
              dbPayload['age'] = age;
            }
          }
        } else {
          // Do not send unparseable date string to Postgres DATE column
          dbPayload.remove('date_of_birth');
        }
      }
    }

    if (dbPayload.containsKey('saNumber') || dbPayload.containsKey('sa_number')) {
      final v = (dbPayload['saNumber'] ?? dbPayload['sa_number'] ?? '').toString().trim();
      dbPayload['saNumber'] = v;
      dbPayload['sa_number'] = v;
    }

    if (dbPayload.containsKey('course') || dbPayload.containsKey('program_name')) {
      final v = (dbPayload['course'] ?? dbPayload['program_name'] ?? '').toString().trim();
      dbPayload['course'] = v;
      dbPayload['program_name'] = v;
    }

    if (dbPayload.containsKey('year') || dbPayload.containsKey('year_level')) {
      final v = (dbPayload['year'] ?? dbPayload['year_level'] ?? '').toString().trim();
      dbPayload['year'] = v;
      dbPayload['year_level'] = v;
    }

    if (dbPayload.containsKey('scholarshipName') || dbPayload.containsKey('scholarship_name')) {
      final v = (dbPayload['scholarshipName'] ?? dbPayload['scholarship_name'] ?? '').toString().trim();
      if (v.isNotEmpty) {
        dbPayload['scholarship_name'] = v;
      }
      // Note: 'scholarshipName' is NOT a column on student_grantees; _validGranteeColumns filters it out safely
    }

    if (dbPayload.containsKey('profilePictureUrl') || dbPayload.containsKey('profile_picture_url')) {
      final v = (dbPayload['profilePictureUrl'] ?? dbPayload['profile_picture_url'])?.toString().trim();
      dbPayload['profilePictureUrl'] = v;
      dbPayload['profile_picture_url'] = v;
    }

    if (dbPayload.containsKey('civilStatus') && !dbPayload.containsKey('civil_status')) {
      dbPayload['civil_status'] = dbPayload['civilStatus'];
    }

    // Merge extra academic, section, and disbursement fields into familyDetails JSONB
    Map<String, dynamic> famDetails = {};
    if (dbPayload['familyDetails'] is Map) {
      famDetails = Map<String, dynamic>.from(dbPayload['familyDetails'] as Map);
    } else if (existingRow != null && existingRow['familyDetails'] is Map) {
      famDetails = Map<String, dynamic>.from(existingRow['familyDetails'] as Map);
    }

    if (updates.containsKey('scholarYearLevel') ||
        updates.containsKey('yearBecameScholar') ||
        updates.containsKey('year_became_scholar')) {
      final sYear = (updates['scholarYearLevel'] ??
              updates['yearBecameScholar'] ??
              updates['year_became_scholar'])
          ?.toString()
          .trim();
      if (sYear != null && sYear.isNotEmpty) {
        famDetails['scholarYearLevel'] = sYear;
        famDetails['yearBecameScholar'] = sYear;
        famDetails['year_became_scholar'] = sYear;
      } else {
        famDetails.remove('scholarYearLevel');
        famDetails.remove('yearBecameScholar');
        famDetails.remove('year_became_scholar');
      }
    }

    if (updates.containsKey('payoutsReceived') || updates.containsKey('payouts_received')) {
      final pVal = updates['payoutsReceived'] ?? updates['payouts_received'];
      final pStr = pVal?.toString().trim() ?? '';
      if (pStr.isNotEmpty) {
        final pInt = int.tryParse(pStr);
        famDetails['payoutsReceived'] = pInt ?? pVal;
        famDetails['payouts_received'] = pStr;
      } else {
        famDetails.remove('payoutsReceived');
        famDetails.remove('payouts_received');
      }
    }

    if (updates.containsKey('section')) {
      final secVal = updates['section']?.toString().trim();
      if (secVal != null && secVal.isNotEmpty) {
        famDetails['section'] = secVal;
      } else {
        famDetails.remove('section');
      }
    }

    if (dbPayload.containsKey('saNumber')) {
      final saVal = dbPayload['saNumber']?.toString().trim() ?? '';
      if (saVal.isNotEmpty && saVal.toUpperCase() != 'N/A') {
        famDetails['saNumber'] = saVal;
      } else if (saVal.isEmpty) {
        famDetails.remove('saNumber');
      }
    }

    dbPayload['familyDetails'] = famDetails;

    // Merge documents JSONB so SA number and verification attachments remain synchronized
    Map<String, dynamic> docsPayload = {};
    if (dbPayload['documents'] is Map) {
      docsPayload = Map<String, dynamic>.from(dbPayload['documents'] as Map);
    } else if (existingRow != null && existingRow['documents'] is Map) {
      docsPayload = Map<String, dynamic>.from(existingRow['documents'] as Map);
    }

    if (dbPayload.containsKey('saNumber')) {
      final saVal = dbPayload['saNumber']?.toString().trim() ?? '';
      if (saVal.isNotEmpty) {
        docsPayload['saNumber'] = saVal;
        docsPayload['sa_number'] = saVal;
      } else {
        docsPayload.remove('saNumber');
        docsPayload.remove('sa_number');
      }
    }

    if (dbPayload.containsKey('atmCardUrl') || dbPayload.containsKey('atm_card_url')) {
      final aUrl = dbPayload['atmCardUrl'] ?? dbPayload['atm_card_url'];
      if (aUrl != null) {
        docsPayload['atmCardUrl'] = aUrl;
        docsPayload['atm_card_url'] = aUrl;
      }
    }
    if (dbPayload.containsKey('atmCardFileName') || dbPayload.containsKey('atm_card_file_name')) {
      final aName = dbPayload['atmCardFileName'] ?? dbPayload['atm_card_file_name'];
      if (aName != null) {
        docsPayload['atmCardFileName'] = aName;
        docsPayload['atm_card_file_name'] = aName;
      }
    }
    if (dbPayload.containsKey('depositSlipUrl') || dbPayload.containsKey('deposit_slip_url')) {
      final dUrl = dbPayload['depositSlipUrl'] ?? dbPayload['deposit_slip_url'];
      if (dUrl != null) {
        docsPayload['depositSlipUrl'] = dUrl;
        docsPayload['deposit_slip_url'] = dUrl;
      }
    }
    if (dbPayload.containsKey('depositSlipFileName') || dbPayload.containsKey('deposit_slip_file_name')) {
      final dName = dbPayload['depositSlipFileName'] ?? dbPayload['deposit_slip_file_name'];
      if (dName != null) {
        docsPayload['depositSlipFileName'] = dName;
        docsPayload['deposit_slip_file_name'] = dName;
      }
    }
    if (dbPayload.containsKey('atmProofType') || dbPayload.containsKey('atm_proof_type')) {
      final pType = dbPayload['atmProofType'] ?? dbPayload['atm_proof_type'];
      if (pType != null) {
        docsPayload['atmProofType'] = pType;
        docsPayload['atm_proof_type'] = pType;
      }
    }

    dbPayload['documents'] = docsPayload;

    final nowIso = DateTime.now().toUtc().toIso8601String();
    dbPayload['updated_at'] = nowIso;
    dbPayload['updatedAt'] = nowIso;

    // Strictly whitelist valid columns on student_grantees so PostgREST NEVER fails with PGRST204
    final cleanDbPayload = <String, dynamic>{};
    for (final entry in dbPayload.entries) {
      if (_validGranteeColumns.contains(entry.key) && entry.key != 'id') {
        cleanDbPayload[entry.key] = entry.value;
      }
    }

    // Persist to Supabase Auth user metadata as an instant session fail-safe
    try {
      await _supabase.auth.updateUser(UserAttributes(data: updates));
    } catch (e) {
      debugPrint('AuthService: Failed to update user metadata: $e');
    }

    final existingId = existingRow?['id'];
    final studentNo = _pickNonEmpty([
      existingRow?['student_no'],
      existingRow?['studentId'],
      updates['student_no'],
      updates['studentId'],
    ]);
    final studentEmail = _pickValidEmail([
      existingRow?['email_address'],
      existingRow?['email'],
    ]);

    // 1. Update primary student_grantees record by id (if resolved) and by uid
    bool primaryUpdated = false;
    if (existingId != null) {
      final payloadWithUid = Map<String, dynamic>.from(cleanDbPayload);
      payloadWithUid['uid'] = uid;
      await _supabase
          .from('student_grantees')
          .update(payloadWithUid)
          .eq('id', existingId);
      primaryUpdated = true;
    }

    try {
      await _supabase
          .from('student_grantees')
          .update(cleanDbPayload)
          .eq('uid', uid);
      primaryUpdated = true;
    } catch (e) {
      if (!primaryUpdated) rethrow;
      debugPrint('AuthService: Secondary uid sync notice: $e');
    }

    // 2. Synchronize by student_no across student_grantees and school_students
    if (studentNo.isNotEmpty && studentNo.toUpperCase() != 'N/A') {
      try {
        await _supabase
            .from('student_grantees')
            .update(cleanDbPayload)
            .or('student_no.eq.$studentNo,studentId.eq.$studentNo');
      } catch (e) {
        debugPrint('AuthService: student_no sync notice: $e');
      }

      try {
        final schoolPayload = <String, dynamic>{};
        if (cleanDbPayload.containsKey('full_name')) {
          schoolPayload['full_name'] = cleanDbPayload['full_name'];
        }
        if (cleanDbPayload.containsKey('mobile_number')) {
          schoolPayload['mobile_number'] = cleanDbPayload['mobile_number'];
        }
        if (cleanDbPayload.containsKey('email_address')) {
          schoolPayload['email_address'] = cleanDbPayload['email_address'];
        }
        if (cleanDbPayload.containsKey('date_of_birth')) {
          schoolPayload['date_of_birth'] = cleanDbPayload['date_of_birth'];
        }
        if (cleanDbPayload.containsKey('age')) {
          schoolPayload['age'] = cleanDbPayload['age'];
        }
        if (cleanDbPayload.containsKey('gender')) {
          schoolPayload['gender'] = cleanDbPayload['gender'];
        }
        if (cleanDbPayload.containsKey('civil_status')) {
          schoolPayload['civil_status'] = cleanDbPayload['civil_status'];
        }
        if (cleanDbPayload.containsKey('religion')) {
          schoolPayload['religion'] = cleanDbPayload['religion'];
        }
        if (cleanDbPayload.containsKey('program_name')) {
          schoolPayload['program_name'] = cleanDbPayload['program_name'];
        }
        if (cleanDbPayload.containsKey('year_level')) {
          schoolPayload['year_level'] = cleanDbPayload['year_level'];
        }
        if (schoolPayload.isNotEmpty) {
          schoolPayload['updated_at'] = nowIso;
          await _supabase
              .from('school_students')
              .update(schoolPayload)
              .eq('student_no', studentNo);
        }
      } catch (e) {
        debugPrint('AuthService: school_students sync notice: $e');
      }

      // 2b. Synchronize updated fields into annex_form_2 table
      try {
        final annexPayload = <String, dynamic>{};
        final newEmail = _pickValidEmail([
          cleanDbPayload['email_address'],
          cleanDbPayload['email'],
        ]);
        if (newEmail.isNotEmpty) {
          annexPayload['email_address'] = newEmail;
        }

        final newPhone = _pickNonEmpty([
          cleanDbPayload['mobile_number'],
          cleanDbPayload['contactNumber'],
        ]);
        if (newPhone.isNotEmpty) {
          annexPayload['phone_number'] = newPhone;
        }

        final newBirthdate = _pickNonEmpty([
          cleanDbPayload['date_of_birth'],
          cleanDbPayload['birthdate'],
        ]);
        if (newBirthdate.isNotEmpty) {
          annexPayload['birthdate'] = newBirthdate;
        }

        final newCourse = _pickNonEmpty([
          cleanDbPayload['program_name'],
          cleanDbPayload['course'],
        ]);
        if (newCourse.isNotEmpty) {
          annexPayload['degree_program'] = newCourse;
        }

        final newYear = _pickNonEmpty([
          cleanDbPayload['year_level'],
          cleanDbPayload['year'],
        ]);
        if (newYear.isNotEmpty) {
          final match = RegExp(r'\d+').firstMatch(newYear);
          annexPayload['year_level'] = match != null ? match.group(0) : newYear;
        }

        final newGender = _pickNonEmpty([
          cleanDbPayload['gender'],
        ]);
        if (newGender.isNotEmpty) {
          annexPayload['sex_at_birth'] = (newGender.toLowerCase().startsWith('m')) ? 'M' : 'F';
        }

        final newSa = _pickNonEmpty([
          cleanDbPayload['sa_number'],
          cleanDbPayload['saNumber'],
        ]);
        if (newSa.isNotEmpty && newSa.toUpperCase() != 'N/A') {
          annexPayload['tes_application_number'] = newSa;
        }

        if (annexPayload.isNotEmpty) {
          annexPayload['updated_at'] = nowIso;
          await _supabase
              .from('annex_form_2')
              .update(annexPayload)
              .eq('student_number', studentNo);
        }
      } catch (e) {
        debugPrint('AuthService: annex_form_2 sync notice: $e');
      }
    }

    // 3. Synchronize by email across student_grantees if applicable
    if (studentEmail.isNotEmpty) {
      try {
        await _supabase
            .from('student_grantees')
            .update(cleanDbPayload)
            .or('email_address.eq.$studentEmail,email.eq.$studentEmail');
      } catch (_) {}
    }

    final studentDisplayName = _pickNonEmpty([
      cleanDbPayload['fullName'],
      cleanDbPayload['full_name'],
      existingRow?['fullName'],
      existingRow?['full_name'],
    ], 'Student');

    // 4. Notify Super Admin system and student directly via real-time notification
    if (notifyProfileUpdate) {
      try {
        await _supabase.from('notifications').insert([
          {
            'studentId': 'superadmin',
            'title': 'Student Profile Updated',
            'message': '$studentDisplayName updated their profile information.',
            'type': 'info',
            'isRead': false,
            'timestamp': DateTime.now().toUtc().toIso8601String(),
          }
        ]);
      } catch (_) {}

      try {
        await _notificationService.sendNotification(
          studentId: uid,
          title: 'Profile Updated',
          message: 'Your profile changes have been saved successfully.',
          type: 'success',
        );
      } catch (_) {}
    }

    // 5. Automatically clear any existing missing requirements notice for this student
    try {
      await _notificationService.clearMissingRequirementsNotifications(uid);
    } catch (_) {}

    // 6. Log Activity in System Audit Log
    if (notifyProfileUpdate) {
      await _auditService.logActivity(
        action: 'Updated profile information',
        userName: studentDisplayName,
        role: 'Student',
        studentId: studentNo.isNotEmpty ? studentNo : null,
      );
    }
  }

  // Get stream of all students for Admin
  Stream<List<Map<String, dynamic>>> getStudentsStream() {
    return _supabase
        .from('student_grantees')
        .stream(primaryKey: ['uid'])
        .order('createdAt', ascending: false)
        .map(
          (list) => list.map((item) => _normalizeStudentData(item)).toList(),
        );
  }

  // Get stream of all activity logs for Admin
  Stream<List<Map<String, dynamic>>> getAuditLogsStream() {
    return _supabase
        .from('audit_logs')
        .stream(primaryKey: ['id'])
        .order('timestamp', ascending: false);
  }

  User? get currentUser => _supabase.auth.currentUser;

  // Batch update/create students from CSV
  Future<void> batchUpdateStudents(
    List<Map<String, dynamic>> studentsData,
  ) async {
    if (studentsData.isEmpty) return;

    List<Map<String, dynamic>> toUpsert = [];

    for (final data in studentsData) {
      data.remove('isUpdated'); // Remove internal flags
      data['status'] = data['status'] ?? 'No Submission Yet';
      toUpsert.add(data);
    }

    // Upsert matches by primary key or unique constraints
    // If 'uid' is not provided, Supabase might reject it if it's primary key unless we let it gen.
    // Wait, uid is the auth.users(id), which we might not have for CSV imports?
    // We should probably rely on the backend function or match by studentId.
    // Since uid is required in our schema, we should probably upsert using 'studentId'.
    // For simplicity, we just use upsert.
    await _supabase.from('student_grantees').upsert(toUpsert);

    await _auditService.logActivity(
      action: 'Auto-filled / Updated student records via CSV Import',
      userName: 'Admin',
      role: 'Admin',
    );
  }

  // Repair Tool: Fix the STUFAH -> STUFAP typo in the students collection
  Future<int> fixStudentScholarshipTypo() async {
    int updatedCount = 0;
    try {
      final data = await _supabase
          .from('student_grantees')
          .select()
          .eq('scholarshipName', 'STUFAH');

      for (var doc in data) {
        await _supabase
            .from('student_grantees')
            .update({'scholarshipName': 'STUFAP'})
            .eq('uid', doc['uid']);
        updatedCount++;
      }
    } catch (e) {
      debugPrint('AuthService: Error fixing typo: $e');
    }
    return updatedCount;
  }

  // Migrate Data: Populates missing fields
  Future<int> migrateRegistrationFields() async {
    int updatedCount = 0;
    try {
      final data = await _supabase.from('student_grantees').select();
      for (var doc in data) {
        bool needsUpdate = false;
        Map<String, dynamic> updates = {};

        if (doc['gender'] == null || doc['gender'].toString().isEmpty) {
          needsUpdate = true;
          updates['gender'] = 'Not Specified';
        }
        if (doc['scholarYearLevel'] == null ||
            doc['scholarYearLevel'].toString().isEmpty) {
          needsUpdate = true;
          updates['scholarYearLevel'] = 'Unknown';
        }

        if (needsUpdate) {
          await _supabase
              .from('student_grantees')
              .update(updates)
              .eq('uid', doc['uid']);
          updatedCount++;
        }
      }
    } catch (e) {
      debugPrint('AuthService: Error migrating fields: $e');
    }
    return updatedCount;
  }
}
