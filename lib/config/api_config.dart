import 'dart:async';
import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;

/// Centralized API and Backend configuration for ScholarDoc.
/// Automatically handles routing between local development and production deployment.
class ApiConfig {
  ApiConfig._();

  /// Default production URL for the ScholarDoc Laravel + MySQL backend.
  /// Can be overridden at build time via:
  /// `flutter build apk --dart-define=API_URL=https://your-laravel-domain.com`
  static const String defaultProductionUrl = 'http://192.168.0.107:8080';

  /// Optional override passed via compiler flag: --dart-define=API_URL=...
  static const String _envUrl = String.fromEnvironment('API_URL', defaultValue: '');

  static String? _workingBaseUrl;

  /// Returns candidate URLs in priority order for the current platform:
  /// - Release APK on physical devices: uses [defaultProductionUrl]
  /// - Android debug (Physical device via adb reverse): http://127.0.0.1:8080
  /// - Android debug (Host Wi-Fi LAN): http://192.168.8.124:8080
  /// - Android debug (Emulator): http://10.0.2.2:8080
  /// - Web: '' (relative paths)
  /// - Desktop / iOS Simulator: http://localhost:8080
  static List<String> get candidateUrls {
    if (kIsWeb) return [''];

    if (_envUrl.trim().isNotEmpty) {
      final trimmed = _envUrl.trim();
      return [trimmed.endsWith('/') ? trimmed.substring(0, trimmed.length - 1) : trimmed];
    }

    if (kReleaseMode) {
      return [defaultProductionUrl];
    }

    try {
      if (defaultTargetPlatform == TargetPlatform.android) {
        return [
          'http://127.0.0.1:8080',       // Physical device via adb reverse tcp:8080 tcp:8080 (Laravel)
          'http://127.0.0.1:8000',       // Physical device via adb reverse tcp:8000 tcp:8000 (php artisan serve default)
          'http://192.168.0.107:8080',   // Active Host PC Wi-Fi LAN IP (port 8080)
          'http://192.168.0.107:8000',   // Active Host PC Wi-Fi LAN IP (port 8000)
          'http://10.0.2.2:8080',        // Android Emulator loopback (port 8080)
          'http://10.0.2.2:8000',        // Android Emulator loopback (port 8000)
          'http://192.168.254.104:8080', // Alternative Host PC LAN IP
          defaultProductionUrl,
        ];
      }
    } catch (_) {}

    return [
      'http://localhost:8080',
      'http://127.0.0.1:8080',
      'http://localhost:8000',
      'http://127.0.0.1:8000',
      'http://192.168.0.107:8080',
      'http://192.168.254.104:8080',
      defaultProductionUrl,
    ];
  }

  /// Resolves the active backend base URL.
  static String get baseUrl {
    if (_workingBaseUrl != null) return _workingBaseUrl!;
    final list = candidateUrls;
    return list.isNotEmpty ? list.first : defaultProductionUrl;
  }

  /// Caches a confirmed responsive URL so subsequent calls connect instantly without probing.
  static void setWorkingBaseUrl(String url) {
    final trimmed = url.trim();
    _workingBaseUrl = trimmed.endsWith('/') ? trimmed.substring(0, trimmed.length - 1) : trimmed;
  }

  /// Clears a stale cached URL (e.g., if device switched between USB and Wi-Fi).
  static void clearWorkingBaseUrl() {
    _workingBaseUrl = null;
  }

  /// Races all candidate URLs IN PARALLEL against `/api/ping` so the fastest reachable
  /// route (USB adb reverse, Wi-Fi LAN, or Emulator) wins in ~10-30ms without sequential timeouts.
  static Future<List<String>> resolveFastCandidates() async {
    if (kIsWeb) return [''];
    final all = candidateUrls;
    if (all.length <= 1) return all;

    if (_workingBaseUrl != null && _workingBaseUrl!.isNotEmpty) {
      return <String>{_workingBaseUrl!, ...all}.toList();
    }

    final completer = Completer<String?>();
    int remaining = all.length;

    for (final candidate in all) {
      if (candidate.isEmpty) {
        remaining--;
        if (remaining == 0 && !completer.isCompleted) completer.complete(null);
        continue;
      }
      http
          .get(Uri.parse('$candidate/api/ping'))
          .timeout(const Duration(milliseconds: 1800))
          .then((res) {
        if (res.statusCode == 200 && !completer.isCompleted) {
          setWorkingBaseUrl(candidate);
          completer.complete(candidate);
        } else {
          remaining--;
          if (remaining == 0 && !completer.isCompleted) completer.complete(null);
        }
      }).catchError((_) {
        remaining--;
        if (remaining == 0 && !completer.isCompleted) completer.complete(null);
      });
    }

    final winner = await completer.future;
    if (winner != null) {
      return <String>{winner, ...all}.toList();
    }
    return <String>{defaultProductionUrl, ...all}.toList();
  }
}
