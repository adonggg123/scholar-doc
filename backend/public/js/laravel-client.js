/**
 * ScholarDoc Laravel + MySQL Drop-In Client Adapter
 * Replaces @supabase/supabase-js CDN cleanly across student_web, admin_web,
 * superadmin_web, login.html, and otp.html with 100% API & UI compatibility.
 */
(function (global) {
    'use strict';

    function resolveApiBase() {
        if (global.SCHOLARDOC_API_BASE) {
            return String(global.SCHOLARDOC_API_BASE).replace(/\/+$/, '');
        }
        if (global.location && global.location.protocol && global.location.protocol.startsWith('http')) {
            return global.location.origin;
        }
        return 'http://localhost:8080';
    }

    function createMemoryStorage() {
        const store = new Map();
        return {
            getItem: (k) => (store.has(k) ? store.get(k) : null),
            setItem: (k, v) => { store.set(k, String(v)); },
            removeItem: (k) => { store.delete(k); },
        };
    }

    function safeJsonParse(raw) {
        if (!raw) return null;
        try { return JSON.parse(raw); } catch (_) { return null; }
    }

    class LaravelQueryBuilder {
        constructor(client, table) {
            this._client = client;
            this._table = table;
            this._action = 'select';
            this._columns = '*';
            this._payload = null;
            this._filters = [];
            this._orders = [];
            this._limit = null;
            this._range = null;
            this._single = false;
            this._maybeSingle = false;
            this._count = null;
            this._head = false;
            this._returning = false;
            this._onConflict = null;
            this._promise = null;
        }

        select(columns = '*', options = {}) {
            if (this._action === 'select') {
                this._columns = columns || '*';
                if (options && options.count) this._count = options.count;
                if (options && options.head) this._head = Boolean(options.head);
            } else {
                // Post-mutation .insert(...).select() / .update(...).select() / .delete().select()
                this._returning = true;
            }
            return this;
        }

        insert(payload) {
            this._action = 'insert';
            this._payload = payload;
            return this;
        }

        update(payload) {
            this._action = 'update';
            this._payload = payload;
            return this;
        }

        upsert(payload, options = {}) {
            this._action = 'upsert';
            this._payload = payload;
            if (options && options.onConflict) {
                this._onConflict = options.onConflict;
            }
            return this;
        }

        delete() {
            this._action = 'delete';
            return this;
        }

        eq(column, value) {
            this._filters.push({ type: 'eq', column, value });
            return this;
        }

        neq(column, value) {
            this._filters.push({ type: 'neq', column, value });
            return this;
        }

        ilike(column, value) {
            this._filters.push({ type: 'ilike', column, value });
            return this;
        }

        in(column, values) {
            this._filters.push({ type: 'in', column, value: Array.isArray(values) ? values : [] });
            return this;
        }

        match(values) {
            this._filters.push({ type: 'match', values: values || {} });
            return this;
        }

        or(expr) {
            this._filters.push({ type: 'or', expr: String(expr || '') });
            return this;
        }

        gt(column, value) {
            this._filters.push({ type: 'gt', column, value });
            return this;
        }

        gte(column, value) {
            this._filters.push({ type: 'gte', column, value });
            return this;
        }

        lt(column, value) {
            this._filters.push({ type: 'lt', column, value });
            return this;
        }

        lte(column, value) {
            this._filters.push({ type: 'lte', column, value });
            return this;
        }

        is(column, value) {
            this._filters.push({ type: 'is', column, value });
            return this;
        }

        not(column, operator, value) {
            this._filters.push({ type: 'not', column, operator, value });
            return this;
        }

        order(column, options = {}) {
            this._orders.push({
                column,
                ascending: options && options.ascending !== undefined ? Boolean(options.ascending) : true,
            });
            return this;
        }

        limit(count) {
            this._limit = Number(count);
            return this;
        }

        range(from, to) {
            this._range = { from: Number(from), to: Number(to) };
            return this;
        }

        single() {
            this._single = true;
            return this;
        }

        maybeSingle() {
            this._maybeSingle = true;
            return this;
        }

        _execute() {
            if (this._promise) return this._promise;
            const body = {
                table: this._table,
                action: this._action,
                columns: this._columns,
                payload: this._payload,
                filters: this._filters,
                orders: this._orders,
                limit: this._limit,
                range: this._range,
                single: this._single,
                maybeSingle: this._maybeSingle,
                count: this._count,
                head: this._head,
                returning: this._returning,
                onConflict: this._onConflict,
            };

            const headers = { 'Content-Type': 'application/json', 'Accept': 'application/json' };
            const tok = this._client._getAccessToken();
            if (tok) headers['Authorization'] = 'Bearer ' + tok;

            this._promise = fetch(this._client._apiBase + '/api/db/query', {
                method: 'POST',
                headers,
                body: JSON.stringify(body),
            })
                .then(async (res) => {
                    const json = await res.json().catch(() => null);
                    if (!json) {
                        return { data: null, count: null, error: { message: 'HTTP ' + res.status } };
                    }
                    return {
                        data: json.data !== undefined ? json.data : null,
                        count: json.count !== undefined ? json.count : null,
                        error: json.error || (!res.ok ? { message: json.message || ('HTTP ' + res.status) } : null),
                    };
                })
                .catch((err) => ({
                    data: null,
                    count: null,
                    error: { message: err && err.message ? err.message : String(err) },
                }));

            return this._promise;
        }

        then(resolve, reject) {
            return this._execute().then(resolve, reject);
        }

        catch(reject) {
            return this._execute().catch(reject);
        }

        finally(onFinally) {
            return this._execute().finally(onFinally);
        }
    }

    class LaravelRealtimeChannel {
        constructor(client, name) {
            this._client = client;
            this.topic = name;
            this.name = name;
            this._bindings = [];
            this._subscribed = false;
        }

        on(eventType, filter, callback) {
            if (eventType === 'postgres_changes' && typeof callback === 'function') {
                this._bindings.push({
                    event: (filter && filter.event) ? String(filter.event).toUpperCase() : '*',
                    table: (filter && filter.table) ? String(filter.table) : '*',
                    filterExpr: (filter && filter.filter) ? String(filter.filter) : null,
                    callback,
                });
            }
            return this;
        }

        subscribe(statusCallback) {
            this._subscribed = true;
            this._client._registerChannel(this);
            if (typeof statusCallback === 'function') {
                setTimeout(() => {
                    try { statusCallback('SUBSCRIBED'); } catch (_) {}
                }, 20);
            }
            return this;
        }

        unsubscribe() {
            this._subscribed = false;
            this._client._unregisterChannel(this);
            return Promise.resolve('ok');
        }

        _dispatchEvent(ev) {
            if (!this._subscribed) return;
            for (const b of this._bindings) {
                const tableMatch = b.table === '*' || b.table === ev.table || (b.table === 'students' && ev.table === 'student_grantees');
                if (!tableMatch) continue;
                const eventMatch = b.event === '*' || b.event === String(ev.eventType || '').toUpperCase();
                if (!eventMatch) continue;

                if (b.filterExpr) {
                    const m = b.filterExpr.match(/^([^=]+)=eq\.(.+)$/);
                    if (m) {
                        const col = m[1].trim();
                        const expected = m[2].trim();
                        const rec = ev.new || ev.old || {};
                        if (String(rec[col] ?? '') !== expected) continue;
                    }
                }

                try {
                    b.callback({
                        schema: 'public',
                        table: ev.table,
                        eventType: ev.eventType,
                        new: ev.new || {},
                        old: ev.old || {},
                        commit_timestamp: ev.commit_timestamp || new Date().toISOString(),
                    });
                } catch (err) {
                    console.warn('[LaravelClient Realtime callback error]', err);
                }
            }
        }
    }

    class LaravelCompatClient {
        constructor(_url, _key, options = {}) {
            this._apiBase = resolveApiBase();
            const authOpts = (options && options.auth) || {};
            this._persistSession = authOpts.persistSession !== false;
            this._storageKey = authOpts.storageKey || 'scholardoc_laravel_auth_token';
            this._storage = this._persistSession
                ? (authOpts.storage || global.localStorage || createMemoryStorage())
                : createMemoryStorage();
            this._memSession = null;
            this._channels = [];
            this._pollTimer = null;
            this._lastEventId = 0;
            this._pollingInFlight = false;

            this.auth = this._createAuthApi();
            this.functions = {
                invoke: async (fnName, opts = {}) => {
                    const body = (opts && opts.body) || {};
                    let endpoint = '/api/send-grantee-notification';
                    if (fnName === 'send-sms-notification') {
                        endpoint = body.action === 'account' ? '/api/sms/account' : '/api/sms/send';
                    }
                    try {
                        const res = await fetch(this._apiBase + endpoint, {
                            method: endpoint === '/api/sms/account' ? 'GET' : 'POST',
                            headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
                            body: endpoint === '/api/sms/account' ? undefined : JSON.stringify(body),
                        });
                        const data = await res.json().catch(() => ({}));
                        return { data, error: res.ok ? null : { message: data.error || ('HTTP ' + res.status) } };
                    } catch (err) {
                        return { data: null, error: { message: err.message || String(err) } };
                    }
                },
            };
        }

        _readSession() {
            if (!this._persistSession) {
                return this._memSession;
            }
            try {
                const raw = this._storage.getItem(this._storageKey);
                const parsed = safeJsonParse(raw);
                if (parsed && parsed.access_token) {
                    this._memSession = parsed;
                    return parsed;
                }
            } catch (_) {}
            return this._memSession;
        }

        _writeSession(session) {
            this._memSession = session || null;
            if (!this._persistSession) return;
            try {
                if (session) {
                    this._storage.setItem(this._storageKey, JSON.stringify(session));
                } else {
                    this._storage.removeItem(this._storageKey);
                }
            } catch (_) {}
        }

        _getAccessToken() {
            const s = this._readSession();
            return (s && s.access_token) ? s.access_token : null;
        }

        _createAuthApi() {
            const self = this;
            return {
                async signInWithPassword({ email, password }) {
                    try {
                        const res = await fetch(self._apiBase + '/api/auth/compat/signin', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
                            body: JSON.stringify({ email, password }),
                        });
                        const json = await res.json().catch(() => ({}));
                        if (!res.ok || json.error) {
                            return {
                                data: { user: null, session: null },
                                error: json.error || { message: json.message || 'Invalid login credentials', status: res.status },
                            };
                        }
                        if (json.data && json.data.session) {
                            self._writeSession(json.data.session);
                        }
                        return { data: json.data, error: null };
                    } catch (err) {
                        return { data: { user: null, session: null }, error: { message: err.message || String(err) } };
                    }
                },

                async signUp({ email, password, options }) {
                    try {
                        const res = await fetch(self._apiBase + '/api/auth/compat/signup', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
                            body: JSON.stringify({ email, password, options: options || {} }),
                        });
                        const json = await res.json().catch(() => ({}));
                        if (!res.ok || json.error) {
                            return {
                                data: { user: null, session: null },
                                error: json.error || { message: json.message || 'Sign up failed', status: res.status },
                            };
                        }
                        if (json.data && json.data.session) {
                            self._writeSession(json.data.session);
                        }
                        return { data: json.data, error: null };
                    } catch (err) {
                        return { data: { user: null, session: null }, error: { message: err.message || String(err) } };
                    }
                },

                async getSession() {
                    const cached = self._readSession();
                    if (!cached || !cached.access_token) {
                        return { data: { session: null }, error: null };
                    }
                    try {
                        const res = await fetch(self._apiBase + '/api/auth/compat/user', {
                            headers: {
                                'Authorization': 'Bearer ' + cached.access_token,
                                'Accept': 'application/json',
                            },
                        });
                        if (res.ok) {
                            const json = await res.json().catch(() => null);
                            if (json && json.data && json.data.session) {
                                self._writeSession(json.data.session);
                                return { data: { session: json.data.session }, error: null };
                            }
                        } else if (res.status === 401) {
                            self._writeSession(null);
                            return { data: { session: null }, error: null };
                        }
                    } catch (_) {}
                    return { data: { session: cached }, error: null };
                },

                async setSession({ access_token, refresh_token }) {
                    if (!access_token) {
                        return { data: { session: null, user: null }, error: { message: 'Missing access token' } };
                    }
                    try {
                        const res = await fetch(self._apiBase + '/api/auth/compat/user', {
                            headers: {
                                'Authorization': 'Bearer ' + access_token,
                                'Accept': 'application/json',
                            },
                        });
                        const json = await res.json().catch(() => ({}));
                        if (!res.ok || !json.data || !json.data.session) {
                            return { data: { session: null, user: null }, error: json.error || { message: 'Invalid session token' } };
                        }
                        const sess = Object.assign({}, json.data.session, {
                            access_token,
                            refresh_token: refresh_token || access_token,
                        });
                        self._writeSession(sess);
                        return { data: { session: sess, user: sess.user }, error: null };
                    } catch (err) {
                        return { data: { session: null, user: null }, error: { message: err.message || String(err) } };
                    }
                },

                async getUser() {
                    const { data, error } = await this.getSession();
                    if (error || !data || !data.session) {
                        return { data: { user: null }, error };
                    }
                    return { data: { user: data.session.user || null }, error: null };
                },

                async updateUser(attributes = {}) {
                    const tok = self._getAccessToken();
                    if (!tok) {
                        return { data: { user: null }, error: { message: 'Not authenticated' } };
                    }
                    try {
                        const res = await fetch(self._apiBase + '/api/auth/compat/user', {
                            method: 'PUT',
                            headers: {
                                'Content-Type': 'application/json',
                                'Accept': 'application/json',
                                'Authorization': 'Bearer ' + tok,
                            },
                            body: JSON.stringify(attributes),
                        });
                        const json = await res.json().catch(() => ({}));
                        if (!res.ok || json.error) {
                            return { data: { user: null }, error: json.error || { message: json.message || 'Update failed' } };
                        }
                        const cached = self._readSession();
                        if (cached && json.data && json.data.user) {
                            cached.user = json.data.user;
                            self._writeSession(cached);
                        }
                        return { data: json.data, error: null };
                    } catch (err) {
                        return { data: { user: null }, error: { message: err.message || String(err) } };
                    }
                },

                async signOut(options = {}) {
                    const tok = self._getAccessToken();
                    const scope = (options && options.scope) ? String(options.scope) : 'local';
                    if (tok) {
                        try {
                            await fetch(self._apiBase + '/api/auth/compat/signout', {
                                method: 'POST',
                                headers: {
                                    'Content-Type': 'application/json',
                                    'Accept': 'application/json',
                                    'Authorization': 'Bearer ' + tok,
                                },
                                body: JSON.stringify({ scope }),
                            });
                        } catch (_) {}
                    }
                    if (scope !== 'others') {
                        self._writeSession(null);
                    }
                    return { error: null };
                },

                onAuthStateChange() {
                    return { data: { subscription: { unsubscribe() {} } } };
                },
            };
        }

        from(table) {
            return new LaravelQueryBuilder(this, table);
        }

        channel(name) {
            return new LaravelRealtimeChannel(this, name);
        }

        getChannels() {
            return this._channels.slice();
        }

        removeChannel(ch) {
            this._unregisterChannel(ch);
            return Promise.resolve('ok');
        }

        _registerChannel(ch) {
            if (!this._channels.includes(ch)) {
                this._channels.push(ch);
            }
            this._ensureRealtimePolling();
        }

        _unregisterChannel(ch) {
            this._channels = this._channels.filter((c) => c !== ch);
            if (this._channels.length === 0 && this._pollTimer) {
                clearInterval(this._pollTimer);
                this._pollTimer = null;
            }
        }

        _ensureRealtimePolling() {
            if (this._pollTimer) return;
            const poll = async () => {
                if (this._pollingInFlight || this._channels.length === 0) return;
                if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
                this._pollingInFlight = true;
                try {
                    const tables = new Set();
                    for (const ch of this._channels) {
                        for (const b of ch._bindings) {
                            if (b.table && b.table !== '*') tables.add(b.table);
                        }
                    }
                    const qs = new URLSearchParams({ since: String(this._lastEventId) });
                    if (tables.size > 0) qs.set('tables', Array.from(tables).join(','));
                    const res = await fetch(this._apiBase + '/api/realtime/changes?' + qs.toString(), {
                        headers: { 'Accept': 'application/json' },
                    });
                    if (res.ok) {
                        const json = await res.json();
                        if (typeof json.latestId === 'number') {
                            this._lastEventId = Math.max(this._lastEventId, json.latestId);
                        }
                        if (Array.isArray(json.events)) {
                            for (const ev of json.events) {
                                for (const ch of this._channels) {
                                    ch._dispatchEvent(ev);
                                }
                            }
                        }
                    }
                } catch (_) {
                } finally {
                    this._pollingInFlight = false;
                }
            };
            poll();
            this._pollTimer = setInterval(poll, 4000);
        }
    }

    global.supabase = {
        createClient(url, key, options) {
            return new LaravelCompatClient(url, key, options);
        },
    };
    global.ScholarDocLaravelClient = LaravelCompatClient;
})(window);
