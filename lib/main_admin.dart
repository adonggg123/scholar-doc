import 'package:flutter/material.dart';
import 'services/laravel_backend.dart';
import 'theme/app_theme.dart';
import 'theme/theme_provider.dart';
import 'screens/admin/admin_login_screen.dart';
import 'package:google_fonts/google_fonts.dart';

void main() async {
  WidgetsFlutterBinding.ensureInitialized();
  
  // Configure fonts for web
  GoogleFonts.config.allowRuntimeFetching = true;
  try {
    await Supabase.initialize();
  } catch (e) {
    debugPrint('Laravel backend init error: $e');
  }
  runApp(const ScholarDocAdminApp());
}

class ScholarDocAdminApp extends StatelessWidget {
  const ScholarDocAdminApp({super.key});

  @override
  Widget build(BuildContext context) {
    return ValueListenableBuilder<ThemeMode>(
      valueListenable: ThemeProvider().themeNotifier,
      builder: (_, ThemeMode currentMode, _) {
        return MaterialApp(
          title: 'ScholarDoc Admin',
          debugShowCheckedModeBanner: false,
          theme: AppTheme.lightTheme,
          darkTheme: AppTheme.darkTheme,
          themeMode: currentMode,
          home: const AdminLoginScreen(),
        );
      },
    );
  }
}
