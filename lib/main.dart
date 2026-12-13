import 'package:flutter/material.dart';
import 'services/laravel_backend.dart';
import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'firebase_options.dart';
import 'theme/app_theme.dart';
import 'theme/theme_provider.dart';
import 'screens/auth/splash_screen.dart';
import 'services/academic_term_service.dart';
import 'services/push_notification_service.dart';
import 'package:google_fonts/google_fonts.dart';

final GlobalKey<NavigatorState> rootNavigatorKey = GlobalKey<NavigatorState>();

void main() async {
  WidgetsFlutterBinding.ensureInitialized();

  // Configure fonts for web
  GoogleFonts.config.allowRuntimeFetching = true;
  try {
    await Supabase.initialize();
    await AcademicTermService.initialize();
  } catch (e) {
    debugPrint('Laravel backend/AcademicTerm init error: $e');
  }

  // Initialize Firebase and Push Notification Service
  try {
    await Firebase.initializeApp(
      options: DefaultFirebaseOptions.currentPlatform,
    );
    FirebaseMessaging.onBackgroundMessage(firebaseMessagingBackgroundHandler);
    await PushNotificationService().initialize(navKey: rootNavigatorKey);
  } catch (e) {
    debugPrint('Firebase/Push initialization error: $e');
  }

  runApp(const ScholarDocApp());
}

class ScholarDocApp extends StatelessWidget {
  const ScholarDocApp({super.key});

  @override
  Widget build(BuildContext context) {
    return ValueListenableBuilder<ThemeMode>(
      valueListenable: ThemeProvider().themeNotifier,
      builder: (_, ThemeMode currentMode, _) {
        return MaterialApp(
          navigatorKey: rootNavigatorKey,
          title: 'ScholarDoc',
          debugShowCheckedModeBanner: false,
          theme: AppTheme.lightTheme,
          darkTheme: AppTheme.darkTheme,
          themeMode: currentMode,
          home: const SplashScreen(),
        );
      },
    );
  }
}
