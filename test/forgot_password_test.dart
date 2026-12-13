import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:tesdoc_project/services/laravel_backend.dart';
import 'package:tesdoc_project/screens/auth/forgot_password_screen.dart';
import 'package:tesdoc_project/screens/auth/login_screen.dart';
import 'package:tesdoc_project/services/auth_service.dart';
import 'package:tesdoc_project/theme/app_theme.dart';

void main() {
  setUpAll(() async {
    TestWidgetsFlutterBinding.ensureInitialized();
    GoogleFonts.config.allowRuntimeFetching = false;
    SharedPreferences.setMockInitialValues({});
    try {
      await Supabase.initialize(
        url: 'https://ywavesulvkqwpsejprxp.supabase.co',
        anonKey:
            'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Inl3YXZlc3Vsdmtxd3BzZWpwcnhwIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODEyNTQ5NjcsImV4cCI6MjA5NjgzMDk2N30.2PdPn3Z88Hn0q_1AUlSFjv94wxKSvZaPa_fi2umKHbk',
      );
    } catch (_) {}
  });

  group('AuthService canonical auth email & Forgot Password validation', () {
    test('resolveEnforcedCanonicalAuthEmail returns email ONLY when enforced', () {
      expect(AuthService.resolveEnforcedCanonicalAuthEmail(null), isNull);
      expect(
        AuthService.resolveEnforcedCanonicalAuthEmail({
          'student_no': '2023305322',
          'documents': {
            'auth_email': '2023305322@scholardoc.com',
          },
        }),
        isNull,
      );
      expect(
        AuthService.resolveEnforcedCanonicalAuthEmail({
          'student_no': '2023305322',
          'documents': {
            'auth_email': '2023305322_r12ab34cd@scholardoc.com',
            'enforce_canonical_auth_email': false,
          },
        }),
        isNull,
      );
      expect(
        AuthService.resolveEnforcedCanonicalAuthEmail({
          'student_no': '2023305322',
          'documents': {
            'auth_email': 'not-an-email',
            'enforce_canonical_auth_email': true,
          },
        }),
        isNull,
      );
      expect(
        AuthService.resolveEnforcedCanonicalAuthEmail({
          'student_no': '2023305322',
          'documents': {
            'auth_email': '2023305322_r12ab34cd@scholardoc.com',
            'enforce_canonical_auth_email': true,
          },
        }),
        equals('2023305322_r12ab34cd@scholardoc.com'),
      );
    });

    test('resetForgottenStudentPassword rejects missing token and policy violations before network calls', () async {
      final auth = AuthService();

      await expectLater(
        auth.resetForgottenStudentPassword(
          studentId: '',
          resetToken: 'tok.sig',
          newPassword: 'ValidPassword1!',
          confirmPassword: 'ValidPassword1!',
        ),
        throwsA(
          predicate((e) => e.toString().contains('Student ID is required')),
        ),
      );

      await expectLater(
        auth.resetForgottenStudentPassword(
          studentId: '2023305322',
          resetToken: '',
          newPassword: 'ValidPassword1!',
          confirmPassword: 'ValidPassword1!',
        ),
        throwsA(
          predicate((e) => e.toString().contains('OTP verification is required')),
        ),
      );

      await expectLater(
        auth.resetForgottenStudentPassword(
          studentId: '2023305322',
          resetToken: 'tok.sig',
          newPassword: 'short',
          confirmPassword: 'short',
        ),
        throwsA(
          predicate((e) => e.toString().contains('8')),
        ),
      );

      await expectLater(
        auth.resetForgottenStudentPassword(
          studentId: '2023305322',
          resetToken: 'tok.sig',
          newPassword: 'ValidPassword1!',
          confirmPassword: 'DifferentPassword1!',
        ),
        throwsA(
          predicate((e) => e.toString().contains('do not match')),
        ),
      );
    });
  });

  group('ForgotPasswordScreen widget flows', () {
    Map<String, dynamic> mockChannelsResponse(String studentId) => {
          'success': true,
          'studentId': studentId,
          'fullName': 'Jude Test Scholar',
          'maskedEmail': 'ju****ol@gmail.com',
          'maskedPhone': '0917 ••• 8899',
          'availableChannels': {'email': true, 'sms': true},
          'channelCooldowns': {'email': 0, 'sms': 0},
        };

    testWidgets('Full Email OTP forgot-password reset succeeds and pops true', (
      WidgetTester tester,
    ) async {
      tester.view.physicalSize = const Size(1080, 2200);
      tester.view.devicePixelRatio = 2.0;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      String? sentChannel;
      String? verifiedOtp;
      String? verifiedChallenge;
      Map<String, String>? resetPayload;
      bool? poppedResult;

      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.lightTheme,
          home: Builder(
            builder: (ctx) => Scaffold(
              body: Center(
                child: ElevatedButton(
                  key: const Key('launch_forgot'),
                  onPressed: () async {
                    poppedResult = await Navigator.of(ctx).push<bool>(
                      MaterialPageRoute(
                        builder: (_) => ForgotPasswordScreen(
                          onFetchChannels: ({required studentId}) async =>
                              mockChannelsResponse(studentId),
                          onSendOtp: ({
                            required studentId,
                            required channel,
                          }) async {
                            sentChannel = channel;
                            return {
                              'success': true,
                              'channel': channel,
                              'challengeToken': 'signed.challenge.email',
                              'deliveryStatus': 'sent',
                              'deliveryMessage': 'Email OTP sent',
                              'resendCooldown': 30,
                              'expiresIn': 600,
                              'availableChannels': {'email': true, 'sms': true},
                              'channelCooldowns': {'email': 30, 'sms': 0},
                            };
                          },
                          onVerifyOtp: ({
                            required studentId,
                            required otp,
                            challengeToken,
                          }) async {
                            verifiedOtp = otp;
                            verifiedChallenge = challengeToken;
                            return {
                              'success': true,
                              'verified': true,
                              'channel': 'email',
                              'resetToken': 'signed.reset.token.123',
                            };
                          },
                          onResetPassword: ({
                            required studentId,
                            required resetToken,
                            required newPassword,
                            required confirmPassword,
                          }) async {
                            resetPayload = {
                              'studentId': studentId,
                              'resetToken': resetToken,
                              'newPassword': newPassword,
                              'confirmPassword': confirmPassword,
                            };
                            return {'success': true};
                          },
                        ),
                      ),
                    );
                  },
                  child: const Text('Launch'),
                ),
              ),
            ),
          ),
        ),
      );

      await tester.tap(find.byKey(const Key('launch_forgot')));
      await tester.pumpAndSettle();

      // Step 0: Enter Student ID and lookup account
      await tester.enterText(
        find.byKey(const Key('forgot_student_id_field')),
        '2023305322',
      );
      await tester.tap(find.byKey(const Key('forgot_lookup_button')));
      await tester.pumpAndSettle();

      expect(find.text('Jude Test Scholar'), findsOneWidget);
      expect(find.byKey(const Key('forgot_method_email')), findsOneWidget);
      expect(find.byKey(const Key('forgot_method_sms')), findsOneWidget);

      // Select Email method and dispatch OTP
      await tester.tap(find.byKey(const Key('forgot_method_email')));
      await tester.pumpAndSettle();
      await tester.ensureVisible(find.byKey(const Key('forgot_send_otp_button')));
      await tester.tap(find.byKey(const Key('forgot_send_otp_button')));
      await tester.pumpAndSettle();

      expect(sentChannel, equals('email'));
      expect(find.byKey(const Key('forgot_otp_digit_0')), findsOneWidget);

      // Step 1: Enter 6-digit OTP (auto-verifies on 6th digit)
      const otp = '482910';
      for (int i = 0; i < 6; i++) {
        await tester.enterText(
          find.byKey(Key('forgot_otp_digit_$i')),
          otp[i],
        );
        await tester.pump();
      }
      await tester.pumpAndSettle();

      expect(verifiedOtp, equals('482910'));
      expect(verifiedChallenge, equals('signed.challenge.email'));
      expect(find.byKey(const Key('forgot_new_password_field')), findsOneWidget);

      // Step 2: Enter valid new password & confirm
      await tester.enterText(
        find.byKey(const Key('forgot_new_password_field')),
        'ScholarReset2026!',
      );
      await tester.enterText(
        find.byKey(const Key('forgot_confirm_password_field')),
        'ScholarReset2026!',
      );
      await tester.pumpAndSettle();

      await tester.ensureVisible(
        find.byKey(const Key('forgot_reset_submit_button')),
      );
      await tester.tap(find.byKey(const Key('forgot_reset_submit_button')));
      await tester.pumpAndSettle();

      expect(resetPayload, isNotNull);
      expect(resetPayload!['studentId'], equals('2023305322'));
      expect(resetPayload!['resetToken'], equals('signed.reset.token.123'));
      expect(resetPayload!['newPassword'], equals('ScholarReset2026!'));
      expect(resetPayload!['confirmPassword'], equals('ScholarReset2026!'));
      expect(poppedResult, isTrue);
    });

    testWidgets('SMS flow blocks wrong OTP and never calls reset until valid OTP', (
      WidgetTester tester,
    ) async {
      tester.view.physicalSize = const Size(1080, 2200);
      tester.view.devicePixelRatio = 2.0;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      String? sentChannel;
      bool resetCalled = false;

      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.lightTheme,
          home: ForgotPasswordScreen(
            initialStudentId: '2023305322',
            onFetchChannels: ({required studentId}) async =>
                mockChannelsResponse(studentId),
            onSendOtp: ({required studentId, required channel}) async {
              sentChannel = channel;
              return {
                'success': true,
                'channel': channel,
                'challengeToken': 'signed.challenge.sms',
                'deliveryStatus': 'sent',
                'deliveryMessage': 'SMS OTP sent',
                'resendCooldown': 30,
                'expiresIn': 600,
                'availableChannels': {'email': true, 'sms': true},
                'channelCooldowns': {'email': 0, 'sms': 30},
              };
            },
            onVerifyOtp: ({
              required studentId,
              required otp,
              challengeToken,
            }) async {
              if (otp != '123456') {
                throw Exception('Invalid verification code. 4 attempts remaining.');
              }
              return {
                'success': true,
                'verified': true,
                'channel': 'sms',
                'resetToken': 'sms.reset.token',
              };
            },
            onResetPassword: ({
              required studentId,
              required resetToken,
              required newPassword,
              required confirmPassword,
            }) async {
              resetCalled = true;
              return {'success': true};
            },
          ),
        ),
      );

      // Lookup pre-filled Student ID
      await tester.tap(find.byKey(const Key('forgot_lookup_button')));
      await tester.pumpAndSettle();

      // Choose SMS
      await tester.tap(find.byKey(const Key('forgot_method_sms')));
      await tester.pumpAndSettle();
      await tester.ensureVisible(find.byKey(const Key('forgot_send_otp_button')));
      await tester.tap(find.byKey(const Key('forgot_send_otp_button')));
      await tester.pumpAndSettle();

      expect(sentChannel, equals('sms'));

      // Enter wrong OTP
      const wrongOtp = '999999';
      for (int i = 0; i < 6; i++) {
        await tester.enterText(
          find.byKey(Key('forgot_otp_digit_$i')),
          wrongOtp[i],
        );
        await tester.pump();
      }
      await tester.pumpAndSettle();

      // Error banner shown; still on Step 1; reset never called
      expect(find.byKey(const Key('forgot_error_banner')), findsOneWidget);
      expect(find.textContaining('Invalid verification code'), findsOneWidget);
      expect(find.byKey(const Key('forgot_new_password_field')), findsNothing);
      expect(resetCalled, isFalse);

      // Now enter valid OTP
      const goodOtp = '123456';
      for (int i = 0; i < 6; i++) {
        await tester.enterText(
          find.byKey(Key('forgot_otp_digit_$i')),
          goodOtp[i],
        );
        await tester.pump();
      }
      await tester.pumpAndSettle();

      // Advances cleanly to Step 2
      expect(find.byKey(const Key('forgot_new_password_field')), findsOneWidget);
      expect(find.textContaining('Identity verified via SMS OTP'), findsOneWidget);
    });

    testWidgets('Rejects admin identifier before calling backend lookup', (
      WidgetTester tester,
    ) async {
      bool fetchCalled = false;

      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.lightTheme,
          home: ForgotPasswordScreen(
            onFetchChannels: ({required studentId}) async {
              fetchCalled = true;
              return mockChannelsResponse(studentId);
            },
          ),
        ),
      );

      await tester.enterText(
        find.byKey(const Key('forgot_student_id_field')),
        'admin',
      );
      await tester.tap(find.byKey(const Key('forgot_lookup_button')));
      await tester.pumpAndSettle();

      expect(fetchCalled, isFalse);
      expect(find.byKey(const Key('forgot_error_banner')), findsOneWidget);
      expect(
        find.textContaining('student scholar accounts only'),
        findsOneWidget,
      );
    });

    testWidgets('Step 2 blocks mismatched or weak passwords before reset', (
      WidgetTester tester,
    ) async {
      tester.view.physicalSize = const Size(1080, 2200);
      tester.view.devicePixelRatio = 2.0;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      bool resetCalled = false;

      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.darkTheme,
          home: ForgotPasswordScreen(
            initialStudentId: '2023305322',
            onFetchChannels: ({required studentId}) async =>
                mockChannelsResponse(studentId),
            onSendOtp: ({required studentId, required channel}) async => {
              'success': true,
              'channel': channel,
              'challengeToken': 'tok',
              'deliveryStatus': 'sent',
              'resendCooldown': 30,
              'expiresIn': 600,
              'availableChannels': {'email': true, 'sms': true},
            },
            onVerifyOtp: ({
              required studentId,
              required otp,
              challengeToken,
            }) async =>
                {
                  'success': true,
                  'verified': true,
                  'channel': 'email',
                  'resetToken': 'reset.tok',
                },
            onResetPassword: ({
              required studentId,
              required resetToken,
              required newPassword,
              required confirmPassword,
            }) async {
              resetCalled = true;
              return {'success': true};
            },
          ),
        ),
      );

      // Reach Step 2
      await tester.tap(find.byKey(const Key('forgot_lookup_button')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('forgot_method_email')));
      await tester.pumpAndSettle();
      await tester.ensureVisible(find.byKey(const Key('forgot_send_otp_button')));
      await tester.tap(find.byKey(const Key('forgot_send_otp_button')));
      await tester.pumpAndSettle();

      for (int i = 0; i < 6; i++) {
        await tester.enterText(find.byKey(Key('forgot_otp_digit_$i')), '5');
        await tester.pump();
      }
      await tester.pumpAndSettle();

      // Try weak password + mismatch
      await tester.enterText(
        find.byKey(const Key('forgot_new_password_field')),
        'weak',
      );
      await tester.enterText(
        find.byKey(const Key('forgot_confirm_password_field')),
        'mismatch',
      );
      await tester.pumpAndSettle();

      await tester.ensureVisible(
        find.byKey(const Key('forgot_reset_submit_button')),
      );
      await tester.tap(find.byKey(const Key('forgot_reset_submit_button')));
      await tester.pumpAndSettle();

      expect(resetCalled, isFalse);
      expect(find.textContaining('Passwords do not match'), findsWidgets);
    });

    testWidgets('Step 1 channel switcher switches from Email to SMS cleanly', (
      WidgetTester tester,
    ) async {
      tester.view.physicalSize = const Size(1080, 2200);
      tester.view.devicePixelRatio = 2.0;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      final sentChannels = <String>[];

      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.lightTheme,
          home: ForgotPasswordScreen(
            initialStudentId: '2023305322',
            onFetchChannels: ({required studentId}) async =>
                mockChannelsResponse(studentId),
            onSendOtp: ({required studentId, required channel}) async {
              sentChannels.add(channel);
              return {
                'success': true,
                'channel': channel,
                'challengeToken': 'tok.$channel',
                'deliveryStatus': 'sent',
                'resendCooldown': 30,
                'expiresIn': 600,
                'availableChannels': {'email': true, 'sms': true},
                'channelCooldowns': {
                  'email': channel == 'email' ? 30 : 0,
                  'sms': channel == 'sms' ? 30 : 0,
                },
              };
            },
          ),
        ),
      );

      await tester.tap(find.byKey(const Key('forgot_lookup_button')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('forgot_method_email')));
      await tester.pumpAndSettle();
      await tester.ensureVisible(find.byKey(const Key('forgot_send_otp_button')));
      await tester.tap(find.byKey(const Key('forgot_send_otp_button')));
      await tester.pumpAndSettle();

      expect(sentChannels, equals(['email']));

      // Switch to SMS tab in Step 1
      await tester.tap(find.byKey(const Key('forgot_channel_sms')));
      await tester.pumpAndSettle();

      expect(sentChannels, equals(['email', 'sms']));
      expect(find.text('0917 ••• 8899'), findsOneWidget);
    });
  });

  group('LoginScreen Forgot Password integration', () {
    testWidgets('LoginScreen shows Forgot Password? link and pre-fills Student ID', (
      WidgetTester tester,
    ) async {
      tester.view.physicalSize = const Size(1080, 2200);
      tester.view.devicePixelRatio = 2.0;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.lightTheme,
          home: const LoginScreen(),
        ),
      );
      await tester.pumpAndSettle();

      final forgotBtn = find.byKey(const Key('login_forgot_password_button'));
      expect(forgotBtn, findsOneWidget);
      expect(find.text('Forgot Password?'), findsOneWidget);

      // Type a Student ID into the first TextFormField on LoginScreen
      final loginFields = find.byType(TextFormField);
      await tester.enterText(loginFields.first, '2023305322');
      await tester.pump();

      await tester.ensureVisible(forgotBtn);
      await tester.tap(forgotBtn);
      await tester.pumpAndSettle();

      // ForgotPasswordScreen opened with Student ID pre-filled
      expect(find.byKey(const Key('forgot_student_id_field')), findsOneWidget);
      final idField = tester.widget<TextFormField>(
        find.byKey(const Key('forgot_student_id_field')),
      );
      expect(idField.controller?.text, equals('2023305322'));
    });
  });
}
