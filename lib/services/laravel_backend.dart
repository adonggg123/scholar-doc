import 'dart:async';
import 'dart:convert';
import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';
import '../config/api_config.dart';

/// Exception thrown by Laravel Auth endpoints (drop-in replacement for AuthException).
class AuthException implements Exception {
  final String message;
  final String? statusCode;

  const AuthException(this.message, {this.statusCode});

  @override
  String toString() => 'AuthException(message: $message, statusCode: $statusCode)';
}

enum SignOutScope { global, local, others }

enum RealtimeSubscribeStatus { subscribed, timedOut, closed, channelError }

class UserAttributes {
  final String? email;
  final String? password;
  final Map<String, dynamic>? data;

  const UserAttributes({this.email, this.password, this.data});

  Map<String, dynamic> toJson() {
    final map = <String, dynamic>{};
    if (email != null) map['email'] = email;
    if (password != null) map['password'] = password;
    if (data != null) map['data'] = data;
    return map;
  }
}

class User {
  final String id;
  final String? email;
  final String? role;
  final Map<String, dynamic>? userMetadata;
  final Map<String, dynamic> appMetadata;
  final String? createdAt;

  const User({
    required this.id,
    this.email,
    this.role,
    this.userMetadata,
    this.appMetadata = const {},
    this.createdAt,
  });

  factory User.fromJson(Map<String, dynamic> json) {
    final rawMeta = json['user_metadata'];
    return User(
      id: (json['id'] ?? json['uid'] ?? '').toString(),
      email: json['email']?.toString(),
      role: json['role']?.toString(),
      userMetadata: rawMeta is Map<String, dynamic>
          ? rawMeta
          : (rawMeta is Map ? Map<String, dynamic>.from(rawMeta) : <String, dynamic>{}),
      createdAt: json['created_at']?.toString(),
    );
  }

  Map<String, dynamic> toJson() => {
        'id': id,
        'email': email,
        'role': role,
        'user_metadata': userMetadata ?? {},
        'created_at': createdAt,
      };
}

class Session {
  final String accessToken;
  final String? refreshToken;
  final User user;

  const Session({
    required this.accessToken,
    this.refreshToken,
    required this.user,
  });

  factory Session.fromJson(Map<String, dynamic> json) {
    final userMap = json['user'] is Map
        ? Map<String, dynamic>.from(json['user'] as Map)
        : <String, dynamic>{};
    return Session(
      accessToken: (json['access_token'] ?? '').toString(),
      refreshToken: json['refresh_token']?.toString(),
      user: User.fromJson(userMap),
    );
  }

  Map<String, dynamic> toJson() => {
        'access_token': accessToken,
        'refresh_token': refreshToken ?? accessToken,
        'user': user.toJson(),
      };
}

class AuthResponse {
  final Session? session;
  final User? user;

  const AuthResponse({this.session, this.user});
}

class UserResponse {
  final User? user;

  const UserResponse({this.user});
}

class FunctionResponse {
  final int status;
  final dynamic data;

  const FunctionResponse({required this.status, this.data});
}

/// Core HTTP request dispatcher targeting Laravel API via ApiConfig.
class _LaravelHttp {
  static Future<http.Response> request({
    required String method,
    required String path,
    Map<String, dynamic>? body,
    String? token,
    Duration timeout = const Duration(seconds: 15),
  }) async {
    final candidates = await ApiConfig.resolveFastCandidates();
    Object? lastError;

    for (final base in candidates) {
      final url = base.isEmpty ? path : '$base$path';
      final headers = <String, String>{
        'Content-Type': 'application/json',
        'Accept': 'application/json',
      };
      if (token != null && token.isNotEmpty) {
        headers['Authorization'] = 'Bearer $token';
      }

      try {
        late http.Response res;
        final uri = Uri.parse(url);
        final encoded = body != null ? jsonEncode(body) : null;

        switch (method.toUpperCase()) {
          case 'GET':
            res = await http.get(uri, headers: headers).timeout(timeout);
            break;
          case 'PUT':
            res = await http.put(uri, headers: headers, body: encoded).timeout(timeout);
            break;
          case 'PATCH':
            res = await http.patch(uri, headers: headers, body: encoded).timeout(timeout);
            break;
          case 'DELETE':
            res = await http.delete(uri, headers: headers, body: encoded).timeout(timeout);
            break;
          default:
            res = await http.post(uri, headers: headers, body: encoded).timeout(timeout);
        }

        if (base.isNotEmpty && res.statusCode < 500) {
          ApiConfig.setWorkingBaseUrl(base);
        }
        return res;
      } catch (e) {
        lastError = e;
      }
    }

    throw Exception('Unable to connect to ScholarDoc Laravel server: $lastError');
  }
}

class LaravelAuthClient {
  static const String _sessionPrefsKey = 'scholardoc_laravel_session_v1';

  Session? _session;

  User? get currentUser => _session?.user;
  Session? get currentSession => _session;

  Future<void> restoreSession() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final raw = prefs.getString(_sessionPrefsKey);
      if (raw != null && raw.isNotEmpty) {
        final decoded = jsonDecode(raw);
        if (decoded is Map<String, dynamic> && (decoded['access_token'] ?? '').toString().isNotEmpty) {
          _session = Session.fromJson(decoded);
        }
      }
    } catch (e) {
      debugPrint('LaravelAuthClient: Failed to restore session: $e');
    }
  }

  Future<void> _persistSession(Session? session) async {
    _session = session;
    try {
      final prefs = await SharedPreferences.getInstance();
      if (session == null) {
        await prefs.remove(_sessionPrefsKey);
      } else {
        await prefs.setString(_sessionPrefsKey, jsonEncode(session.toJson()));
      }
    } catch (e) {
      debugPrint('LaravelAuthClient: Failed to persist session: $e');
    }
  }

  Future<AuthResponse> signInWithPassword({
    String? email,
    String? phone,
    required String password,
  }) async {
    final res = await _LaravelHttp.request(
      method: 'POST',
      path: '/api/auth/compat/signin',
      body: {'email': email ?? phone ?? '', 'password': password},
    );
    final json = _decodeMap(res.body);
    if (res.statusCode >= 400 || json['error'] != null) {
      final err = json['error'];
      final msg = err is Map ? (err['message']?.toString() ?? 'Invalid login credentials') : (json['message']?.toString() ?? 'Invalid login credentials');
      throw AuthException(msg, statusCode: res.statusCode.toString());
    }

    final data = json['data'] is Map ? Map<String, dynamic>.from(json['data'] as Map) : <String, dynamic>{};
    final sessionMap = data['session'] is Map ? Map<String, dynamic>.from(data['session'] as Map) : null;
    final userMap = data['user'] is Map ? Map<String, dynamic>.from(data['user'] as Map) : null;

    final session = sessionMap != null ? Session.fromJson(sessionMap) : null;
    final user = session?.user ?? (userMap != null ? User.fromJson(userMap) : null);

    if (session != null) {
      await _persistSession(session);
    }

    return AuthResponse(session: session, user: user);
  }

  Future<AuthResponse> signUp({
    String? email,
    String? phone,
    required String password,
    Map<String, dynamic>? data,
  }) async {
    final res = await _LaravelHttp.request(
      method: 'POST',
      path: '/api/auth/compat/signup',
      body: {
        'email': email ?? phone ?? '',
        'password': password,
        'options': {'data': data ?? {}},
      },
    );
    final json = _decodeMap(res.body);
    if (res.statusCode >= 400 || json['error'] != null) {
      final err = json['error'];
      final msg = err is Map ? (err['message']?.toString() ?? 'Sign up failed') : (json['message']?.toString() ?? 'Sign up failed');
      throw AuthException(msg, statusCode: res.statusCode.toString());
    }

    final respData = json['data'] is Map ? Map<String, dynamic>.from(json['data'] as Map) : <String, dynamic>{};
    final sessionMap = respData['session'] is Map ? Map<String, dynamic>.from(respData['session'] as Map) : null;
    final userMap = respData['user'] is Map ? Map<String, dynamic>.from(respData['user'] as Map) : null;

    final session = sessionMap != null ? Session.fromJson(sessionMap) : null;
    final user = session?.user ?? (userMap != null ? User.fromJson(userMap) : null);

    if (session != null) {
      await _persistSession(session);
    }

    return AuthResponse(session: session, user: user);
  }

  Future<UserResponse> updateUser(UserAttributes attributes) async {
    final tok = _session?.accessToken;
    if (tok == null || tok.isEmpty) {
      throw const AuthException('Not authenticated', statusCode: '401');
    }
    final res = await _LaravelHttp.request(
      method: 'PUT',
      path: '/api/auth/compat/user',
      token: tok,
      body: attributes.toJson(),
    );
    final json = _decodeMap(res.body);
    if (res.statusCode >= 400 || json['error'] != null) {
      final err = json['error'];
      final msg = err is Map ? (err['message']?.toString() ?? 'Update user failed') : 'Update user failed';
      throw AuthException(msg, statusCode: res.statusCode.toString());
    }

    final respData = json['data'] is Map ? Map<String, dynamic>.from(json['data'] as Map) : <String, dynamic>{};
    final userMap = respData['user'] is Map ? Map<String, dynamic>.from(respData['user'] as Map) : null;
    final updatedUser = userMap != null ? User.fromJson(userMap) : _session?.user;

    if (updatedUser != null && _session != null) {
      await _persistSession(Session(
        accessToken: _session!.accessToken,
        refreshToken: _session!.refreshToken,
        user: updatedUser,
      ));
    }

    return UserResponse(user: updatedUser);
  }

  Future<void> signOut({SignOutScope scope = SignOutScope.local}) async {
    final tok = _session?.accessToken;
    if (tok != null && tok.isNotEmpty) {
      try {
        await _LaravelHttp.request(
          method: 'POST',
          path: '/api/auth/compat/signout',
          token: tok,
          body: {'scope': scope.name},
        );
      } catch (_) {}
    }
    if (scope != SignOutScope.others) {
      await _persistSession(null);
    }
  }
}

class LaravelFunctionsClient {
  final LaravelAuthClient _auth;

  LaravelFunctionsClient(this._auth);

  Future<FunctionResponse> invoke(String functionName, {Object? body}) async {
    final mapBody = body is Map<String, dynamic>
        ? body
        : (body is Map ? Map<String, dynamic>.from(body) : <String, dynamic>{});

    String path = '/api/send-grantee-notification';
    String method = 'POST';
    if (functionName == 'send-sms-notification') {
      if (mapBody['action'] == 'account') {
        path = '/api/sms/account';
        method = 'GET';
      } else {
        path = '/api/sms/send';
      }
    }

    final res = await _LaravelHttp.request(
      method: method,
      path: path,
      token: _auth.currentSession?.accessToken,
      body: method == 'GET' ? null : mapBody,
    );
    return FunctionResponse(
      status: res.statusCode,
      data: _decodeAny(res.body),
    );
  }
}

class RealtimeChannel {
  final String name;
  final LaravelAuthClient _auth;
  Timer? _heartbeatTimer;
  String? _trackedUid;

  RealtimeChannel(this.name, this._auth);

  RealtimeChannel onPresenceSync(void Function(dynamic payload) callback) {
    return this;
  }

  RealtimeChannel subscribe([void Function(RealtimeSubscribeStatus status, [Object? error])? callback]) {
    if (callback != null) {
      Future.microtask(() => callback(RealtimeSubscribeStatus.subscribed));
    }
    return this;
  }

  Future<void> track(Map<String, dynamic> payload) async {
    _trackedUid = payload['user_id']?.toString() ?? _auth.currentUser?.id;
    await _sendHeartbeat();
    _heartbeatTimer?.cancel();
    _heartbeatTimer = Timer.periodic(const Duration(seconds: 45), (_) => _sendHeartbeat());
  }

  Future<void> _sendHeartbeat() async {
    if (_trackedUid == null || _trackedUid!.isEmpty) return;
    try {
      await _LaravelHttp.request(
        method: 'POST',
        path: '/api/presence/heartbeat',
        token: _auth.currentSession?.accessToken,
        body: {'uid': _trackedUid},
      );
    } catch (_) {}
  }

  Future<void> untrack() async {
    _heartbeatTimer?.cancel();
    _heartbeatTimer = null;
    if (_trackedUid != null && _trackedUid!.isNotEmpty) {
      try {
        await _LaravelHttp.request(
          method: 'POST',
          path: '/api/presence/offline',
          token: _auth.currentSession?.accessToken,
          body: {'uid': _trackedUid},
        );
      } catch (_) {}
    }
  }
}

/// Polling stream matching Supabase `.from(table).stream(primaryKey: ...)` contract.
class LaravelStreamBuilder extends Stream<List<Map<String, dynamic>>> {
  final String _table;
  final LaravelAuthClient _auth;
  final List<Map<String, dynamic>> _filters = [];
  final List<Map<String, dynamic>> _orders = [];
  int? _limit;

  LaravelStreamBuilder(this._table, this._auth);

  LaravelStreamBuilder eq(String column, Object value) {
    _filters.add({'type': 'eq', 'column': column, 'value': value});
    return this;
  }

  LaravelStreamBuilder neq(String column, Object value) {
    _filters.add({'type': 'neq', 'column': column, 'value': value});
    return this;
  }

  LaravelStreamBuilder gte(String column, Object value) {
    _filters.add({'type': 'gte', 'column': column, 'value': value});
    return this;
  }

  LaravelStreamBuilder lte(String column, Object value) {
    _filters.add({'type': 'lte', 'column': column, 'value': value});
    return this;
  }

  LaravelStreamBuilder order(String column, {bool ascending = false}) {
    _orders.add({'column': column, 'ascending': ascending});
    return this;
  }

  LaravelStreamBuilder limit(int count) {
    _limit = count;
    return this;
  }

  Future<List<Map<String, dynamic>>> _fetchSnapshot() async {
    final res = await _LaravelHttp.request(
      method: 'POST',
      path: '/api/db/query',
      token: _auth.currentSession?.accessToken,
      body: {
        'table': _table,
        'action': 'select',
        'columns': '*',
        'filters': _filters,
        'orders': _orders,
        'limit': _limit,
      },
    );
    final json = _decodeMap(res.body);
    final data = json['data'];
    if (data is List) {
      return data
          .whereType<Map>()
          .map((e) => Map<String, dynamic>.from(e))
          .toList();
    }
    return <Map<String, dynamic>>[];
  }

  @override
  StreamSubscription<List<Map<String, dynamic>>> listen(
    void Function(List<Map<String, dynamic>> event)? onData, {
    Function? onError,
    void Function()? onDone,
    bool? cancelOnError,
  }) {
    late StreamController<List<Map<String, dynamic>>> controller;
    Timer? timer;
    bool closed = false;

    Future<void> poll() async {
      if (closed) return;
      try {
        final rows = await _fetchSnapshot();
        if (!closed && !controller.isClosed) {
          controller.add(rows);
        }
      } catch (e, st) {
        if (!closed && !controller.isClosed) {
          controller.addError(e, st);
        }
      }
    }

    controller = StreamController<List<Map<String, dynamic>>>(
      onListen: () {
        poll();
        timer = Timer.periodic(const Duration(seconds: 12), (_) => poll());
      },
      onCancel: () {
        closed = true;
        timer?.cancel();
        timer = null;
      },
    );

    return controller.stream.listen(
      onData,
      onError: onError,
      onDone: onDone,
      cancelOnError: cancelOnError,
    );
  }
}

/// Fluent query builder matching Supabase Dart client.
/// Uses `T = List<Map<String, dynamic>>` for `.select()` and `T = dynamic` for mutations
/// (matching `PostgrestFilterBuilder<T>` so `.update(...).catchError((_) {})` compiles cleanly).
class LaravelFilterBuilder<T> implements Future<T> {
  final String _table;
  final String _action;
  final dynamic _payload;
  final String? _onConflict;
  final LaravelAuthClient _auth;
  final List<Map<String, dynamic>> _filters = [];
  final List<Map<String, dynamic>> _orders = [];
  int? _limit;
  bool _returning = false;
  Future<T>? _cachedFuture;

  LaravelFilterBuilder(
    this._table,
    this._action,
    this._auth, {
    dynamic payload,
    String? onConflict,
  })  : _payload = payload,
        _onConflict = onConflict;

  LaravelFilterBuilder<List<Map<String, dynamic>>> select([String columns = '*']) {
    final next = LaravelFilterBuilder<List<Map<String, dynamic>>>(
      _table,
      _action,
      _auth,
      payload: _payload,
      onConflict: _onConflict,
    );
    next._filters.addAll(_filters);
    next._orders.addAll(_orders);
    next._limit = _limit;
    next._returning = _action != 'select';
    return next;
  }

  LaravelFilterBuilder<T> eq(String column, Object value) {
    _filters.add({'type': 'eq', 'column': column, 'value': value});
    return this;
  }

  LaravelFilterBuilder<T> neq(String column, Object value) {
    _filters.add({'type': 'neq', 'column': column, 'value': value});
    return this;
  }

  LaravelFilterBuilder<T> ilike(String column, String pattern) {
    _filters.add({'type': 'ilike', 'column': column, 'value': pattern});
    return this;
  }

  LaravelFilterBuilder<T> inFilter(String column, List<dynamic> values) {
    _filters.add({'type': 'in', 'column': column, 'value': values});
    return this;
  }

  LaravelFilterBuilder<T> gte(String column, Object value) {
    _filters.add({'type': 'gte', 'column': column, 'value': value});
    return this;
  }

  LaravelFilterBuilder<T> lte(String column, Object value) {
    _filters.add({'type': 'lte', 'column': column, 'value': value});
    return this;
  }

  LaravelFilterBuilder<T> gt(String column, Object value) {
    _filters.add({'type': 'gt', 'column': column, 'value': value});
    return this;
  }

  LaravelFilterBuilder<T> lt(String column, Object value) {
    _filters.add({'type': 'lt', 'column': column, 'value': value});
    return this;
  }

  LaravelFilterBuilder<T> not(String column, String operator, Object? value) {
    _filters.add({'type': 'not', 'column': column, 'operator': operator, 'value': value});
    return this;
  }

  LaravelFilterBuilder<T> or(String filters) {
    _filters.add({'type': 'or', 'expr': filters});
    return this;
  }

  LaravelFilterBuilder<T> order(String column, {bool ascending = true}) {
    _orders.add({'column': column, 'ascending': ascending});
    return this;
  }

  LaravelFilterBuilder<T> limit(int count) {
    _limit = count;
    return this;
  }

  Future<Map<String, dynamic>> single() async {
    final rows = await _execute(single: true);
    if (rows.isEmpty) {
      throw Exception('No rows found in $_table');
    }
    return rows.first;
  }

  Future<Map<String, dynamic>?> maybeSingle() async {
    final rows = await _execute(maybeSingle: true);
    return rows.isEmpty ? null : rows.first;
  }

  Future<List<Map<String, dynamic>>> _execute({
    bool single = false,
    bool maybeSingle = false,
  }) async {
    final res = await _LaravelHttp.request(
      method: 'POST',
      path: '/api/db/query',
      token: _auth.currentSession?.accessToken,
      body: {
        'table': _table,
        'action': _action,
        'columns': '*',
        'payload': _payload,
        'filters': _filters,
        'orders': _orders,
        'limit': _limit,
        'single': single,
        'maybeSingle': maybeSingle,
        'returning': _returning,
        'onConflict': _onConflict,
      },
    );

    final json = _decodeMap(res.body);
    if (res.statusCode >= 400 || json['error'] != null) {
      final err = json['error'];
      final msg = err is Map ? (err['message']?.toString() ?? 'Database error') : (json['message']?.toString() ?? 'Database error');
      throw Exception(msg);
    }

    final data = json['data'];
    if (data is List) {
      return data
          .whereType<Map>()
          .map((e) => Map<String, dynamic>.from(e))
          .toList();
    }
    if (data is Map) {
      return [Map<String, dynamic>.from(data)];
    }
    return <Map<String, dynamic>>[];
  }

  Future<T> _ensureFuture() {
    return _cachedFuture ??= _execute().then((rows) => rows as T);
  }

  @override
  Stream<T> asStream() => _ensureFuture().asStream();

  @override
  Future<T> catchError(Function onError, {bool Function(Object error)? test}) =>
      _ensureFuture().catchError(onError, test: test);

  @override
  Future<R> then<R>(FutureOr<R> Function(T value) onValue, {Function? onError}) =>
      _ensureFuture().then(onValue, onError: onError);

  @override
  Future<T> timeout(Duration timeLimit, {FutureOr<T> Function()? onTimeout}) =>
      _ensureFuture().timeout(timeLimit, onTimeout: onTimeout);

  @override
  Future<T> whenComplete(FutureOr<void> Function() action) =>
      _ensureFuture().whenComplete(action);
}

class LaravelTableQuery {
  final String _table;
  final LaravelAuthClient _auth;

  LaravelTableQuery(this._table, this._auth);

  LaravelFilterBuilder<List<Map<String, dynamic>>> select([String columns = '*']) =>
      LaravelFilterBuilder<List<Map<String, dynamic>>>(_table, 'select', _auth);

  LaravelFilterBuilder<dynamic> insert(dynamic values) =>
      LaravelFilterBuilder<dynamic>(_table, 'insert', _auth, payload: values);

  LaravelFilterBuilder<dynamic> update(Map<String, dynamic> values) =>
      LaravelFilterBuilder<dynamic>(_table, 'update', _auth, payload: values);

  LaravelFilterBuilder<dynamic> upsert(dynamic values, {String? onConflict}) =>
      LaravelFilterBuilder<dynamic>(_table, 'upsert', _auth, payload: values, onConflict: onConflict);

  LaravelFilterBuilder<dynamic> delete() =>
      LaravelFilterBuilder<dynamic>(_table, 'delete', _auth);

  LaravelStreamBuilder stream({required List<String> primaryKey}) =>
      LaravelStreamBuilder(_table, _auth);
}

/// Main Laravel client replacing SupabaseClient across Flutter services & screens.
class SupabaseClient {
  final LaravelAuthClient auth = LaravelAuthClient();
  late final LaravelFunctionsClient functions = LaravelFunctionsClient(auth);

  LaravelTableQuery from(String table) => LaravelTableQuery(table, auth);

  RealtimeChannel channel(String name) => RealtimeChannel(name, auth);

  Future<void> removeChannel(RealtimeChannel channel) async {
    await channel.untrack();
  }
}

/// Singleton entrypoint replacing Supabase.initialize / Supabase.instance.client.
class Supabase {
  static final Supabase instance = Supabase._();
  final SupabaseClient client = SupabaseClient();
  bool _initialized = false;

  Supabase._();

  static Future<Supabase> initialize({
    String? url,
    String? anonKey,
  }) async {
    if (!instance._initialized) {
      await instance.client.auth.restoreSession();
      instance._initialized = true;
    }
    return instance;
  }
}

Map<String, dynamic> _decodeMap(String body) {
  try {
    final decoded = jsonDecode(body);
    if (decoded is Map<String, dynamic>) return decoded;
    if (decoded is Map) return Map<String, dynamic>.from(decoded);
  } catch (_) {}
  return <String, dynamic>{};
}

dynamic _decodeAny(String body) {
  try {
    return jsonDecode(body);
  } catch (_) {
    return body;
  }
}
