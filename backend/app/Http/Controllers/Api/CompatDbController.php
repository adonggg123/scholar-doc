<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Services\AutoVerificationService;
use App\Services\FirebasePushService;
use App\Services\SchemaRegistry;
use App\Services\SemaphoreSmsService;
use App\Services\SuperAdminSubmissionNotificationService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

class CompatDbController extends Controller
{
    public function __construct(
        private readonly FirebasePushService $push,
        private readonly SemaphoreSmsService $sms,
    ) {
    }

    /**
     * Universal Supabase-compatible query endpoint for /js/laravel-client.js.
     * Supports: select, insert, update, upsert, delete, eq, neq, ilike, in, match, or, order, limit, range, single, maybeSingle, count/head.
     */
    public function query(Request $request): JsonResponse
    {
        $rawTable = (string) $request->input('table', '');
        $table = SchemaRegistry::resolveTable($rawTable);
        if (!$table) {
            return response()->json([
                'data' => null,
                'error' => ['message' => "Table \"{$rawTable}\" is not accessible."],
            ], 400);
        }

        $action = strtolower((string) $request->input('action', 'select'));
        $filters = is_array($request->input('filters')) ? $request->input('filters') : [];
        $orders = is_array($request->input('orders')) ? $request->input('orders') : [];
        $limit = $request->input('limit');
        $range = $request->input('range');
        $single = (bool) $request->input('single', false);
        $maybeSingle = (bool) $request->input('maybeSingle', false);
        $countMode = $request->input('count');
        $headOnly = (bool) $request->input('head', false);
        $returning = (bool) $request->input('returning', false);
        $onConflict = $request->input('onConflict');
        $payload = $request->input('payload');

        try {
            if ($action === 'select') {
                return $this->handleSelect($table, $filters, $orders, $limit, $range, $single, $maybeSingle, $countMode, $headOnly);
            }
            if ($action === 'insert') {
                return $this->handleInsert($table, $payload, $returning, $single, $maybeSingle);
            }
            if ($action === 'upsert') {
                return $this->handleUpsert($table, $payload, $onConflict, $returning, $single, $maybeSingle);
            }
            if ($action === 'update') {
                return $this->handleUpdate($table, $payload, $filters, $returning, $single, $maybeSingle);
            }
            if ($action === 'delete') {
                return $this->handleDelete($table, $filters, $returning, $single, $maybeSingle);
            }

            return response()->json([
                'data' => null,
                'error' => ['message' => "Unsupported action: {$action}"],
            ], 400);
        } catch (\Throwable $e) {
            return response()->json([
                'data' => null,
                'error' => ['message' => $e->getMessage()],
            ], 400);
        }
    }

    private function applyFilters($query, string $table, array $filters): void
    {
        foreach ($filters as $f) {
            if (!is_array($f) || empty($f['type'])) {
                continue;
            }
            $type = $f['type'];
            if ($type === 'or') {
                $expr = (string) ($f['expr'] ?? '');
                $this->applyOrExpression($query, $table, $expr);
                continue;
            }
            if ($type === 'match' && is_array($f['values'] ?? null)) {
                foreach ($f['values'] as $rawCol => $val) {
                    $col = SchemaRegistry::resolveColumn($table, (string) $rawCol);
                    if ($col) {
                        $val === null ? $query->whereNull($col) : $query->where($col, '=', $this->normalizeFilterValue($table, $col, $val));
                    }
                }
                continue;
            }

            $col = SchemaRegistry::resolveColumn($table, (string) ($f['column'] ?? ''));
            if (!$col) {
                continue;
            }
            $val = $f['value'] ?? null;

            switch ($type) {
                case 'eq':
                    $val === null ? $query->whereNull($col) : $query->where($col, '=', $this->normalizeFilterValue($table, $col, $val));
                    break;
                case 'neq':
                    $val === null ? $query->whereNotNull($col) : $query->where($col, '!=', $this->normalizeFilterValue($table, $col, $val));
                    break;
                case 'ilike':
                    $query->whereRaw("LOWER(`{$col}`) LIKE LOWER(?)", [(string) $val]);
                    break;
                case 'in':
                    $arr = is_array($val) ? $val : [];
                    if (empty($arr)) {
                        $query->whereRaw('1 = 0');
                    } else {
                        $query->whereIn($col, array_map(fn ($v) => $this->normalizeFilterValue($table, $col, $v), $arr));
                    }
                    break;
                case 'gte':
                    $query->where($col, '>=', $this->normalizeFilterValue($table, $col, $val));
                    break;
                case 'lte':
                    $query->where($col, '<=', $this->normalizeFilterValue($table, $col, $val));
                    break;
                case 'gt':
                    $query->where($col, '>', $this->normalizeFilterValue($table, $col, $val));
                    break;
                case 'lt':
                    $query->where($col, '<', $this->normalizeFilterValue($table, $col, $val));
                    break;
                case 'is':
                    if ($val === null || strtolower((string) $val) === 'null') {
                        $query->whereNull($col);
                    } else {
                        $query->where($col, '=', $this->normalizeFilterValue($table, $col, $val));
                    }
                    break;
                case 'not':
                    $op = strtolower((string) ($f['operator'] ?? 'is'));
                    if ($op === 'is' && ($val === null || strtolower((string) $val) === 'null')) {
                        $query->whereNotNull($col);
                    } else {
                        $query->where($col, '!=', $this->normalizeFilterValue($table, $col, $val));
                    }
                    break;
            }
        }
    }

    private function normalizeFilterValue(string $table, string $col, mixed $val): mixed
    {
        $boolCols = SchemaRegistry::BOOLEAN_COLUMNS[$table] ?? [];
        if (in_array($col, $boolCols, true)) {
            return filter_var($val, FILTER_VALIDATE_BOOLEAN) ? 1 : 0;
        }
        $tsCols = SchemaRegistry::TIMESTAMP_COLUMNS[$table] ?? [];
        if (in_array($col, $tsCols, true) && is_string($val)) {
            return SchemaRegistry::normalizeTimestamp($val) ?? $val;
        }
        return $val;
    }

    /**
     * Parses flat PostgREST .or('col.eq.val,col2.ilike.%val%') respecting double-quoted values.
     */
    private function applyOrExpression($query, string $table, string $expr): void
    {
        $clauses = $this->splitTopLevelCommas($expr);
        $parsed = [];
        foreach ($clauses as $clause) {
            $clause = trim($clause);
            if ($clause === '') {
                continue;
            }
            if (!preg_match('/^"?([A-Za-z0-9_]+)"?\.(eq|neq|ilike|like|gt|gte|lt|lte|is)\.(.*)$/s', $clause, $m)) {
                continue;
            }
            $col = SchemaRegistry::resolveColumn($table, $m[1]);
            if (!$col) {
                continue;
            }
            $op = strtolower($m[2]);
            $val = trim($m[3]);
            if (strlen($val) >= 2 && $val[0] === '"' && $val[strlen($val) - 1] === '"') {
                $val = stripcslashes(substr($val, 1, -1));
            }
            $parsed[] = [$col, $op, $val];
        }

        if (empty($parsed)) {
            return;
        }

        $query->where(function ($sub) use ($parsed, $table) {
            foreach ($parsed as [$col, $op, $val]) {
                switch ($op) {
                    case 'eq':
                        $sub->orWhere($col, '=', $this->normalizeFilterValue($table, $col, $val));
                        break;
                    case 'neq':
                        $sub->orWhere($col, '!=', $this->normalizeFilterValue($table, $col, $val));
                        break;
                    case 'ilike':
                    case 'like':
                        $sub->orWhereRaw("LOWER(`{$col}`) LIKE LOWER(?)", [$val]);
                        break;
                    case 'is':
                        if (strtolower($val) === 'null') {
                            $sub->orWhereNull($col);
                        } else {
                            $sub->orWhere($col, '=', $this->normalizeFilterValue($table, $col, $val));
                        }
                        break;
                    case 'gt':
                        $sub->orWhere($col, '>', $this->normalizeFilterValue($table, $col, $val));
                        break;
                    case 'gte':
                        $sub->orWhere($col, '>=', $this->normalizeFilterValue($table, $col, $val));
                        break;
                    case 'lt':
                        $sub->orWhere($col, '<', $this->normalizeFilterValue($table, $col, $val));
                        break;
                    case 'lte':
                        $sub->orWhere($col, '<=', $this->normalizeFilterValue($table, $col, $val));
                        break;
                }
            }
        });
    }

    private function splitTopLevelCommas(string $expr): array
    {
        $parts = [];
        $buf = '';
        $inQuotes = false;
        $escaped = false;
        $len = strlen($expr);
        for ($i = 0; $i < $len; $i++) {
            $ch = $expr[$i];
            if ($escaped) {
                $buf .= $ch;
                $escaped = false;
                continue;
            }
            if ($ch === '\\' && $inQuotes) {
                $buf .= $ch;
                $escaped = true;
                continue;
            }
            if ($ch === '"') {
                $inQuotes = !$inQuotes;
                $buf .= $ch;
                continue;
            }
            if ($ch === ',' && !$inQuotes) {
                $parts[] = $buf;
                $buf = '';
                continue;
            }
            $buf .= $ch;
        }
        if ($buf !== '') {
            $parts[] = $buf;
        }
        return $parts;
    }

    private function handleSelect(
        string $table,
        array $filters,
        array $orders,
        mixed $limit,
        mixed $range,
        bool $single,
        bool $maybeSingle,
        mixed $countMode,
        bool $headOnly
    ): JsonResponse {
        $baseQuery = DB::table($table);
        $this->applyFilters($baseQuery, $table, $filters);

        $count = null;
        if ($countMode === 'exact' || $headOnly) {
            $count = (clone $baseQuery)->count();
        }

        if ($headOnly) {
            return response()->json(['data' => null, 'count' => $count, 'error' => null]);
        }

        foreach ($orders as $ord) {
            $col = SchemaRegistry::resolveColumn($table, (string) ($ord['column'] ?? ''));
            if ($col) {
                $dir = (!isset($ord['ascending']) || $ord['ascending']) ? 'asc' : 'desc';
                $baseQuery->orderBy($col, $dir);
            }
        }

        if (is_array($range) && isset($range['from'], $range['to'])) {
            $from = max(0, (int) $range['from']);
            $to = max($from, (int) $range['to']);
            $baseQuery->offset($from)->limit(($to - $from) + 1);
        } elseif ($limit !== null) {
            $baseQuery->limit(max(0, (int) $limit));
        }

        $rows = $baseQuery->get()->map(fn ($r) => SchemaRegistry::serializeRow($table, $r))->values()->all();

        if ($single) {
            if (count($rows) === 0) {
                return response()->json(['data' => null, 'count' => $count, 'error' => ['message' => 'No rows found', 'code' => 'PGRST116']]);
            }
            return response()->json(['data' => $rows[0], 'count' => $count, 'error' => null]);
        }
        if ($maybeSingle) {
            return response()->json(['data' => $rows[0] ?? null, 'count' => $count, 'error' => null]);
        }

        return response()->json(['data' => $rows, 'count' => $count, 'error' => null]);
    }

    private function handleInsert(string $table, mixed $payload, bool $returning, bool $single, bool $maybeSingle): JsonResponse
    {
        if (!is_array($payload)) {
            return response()->json(['data' => null, 'error' => ['message' => 'Insert payload must be an object or array.']], 400);
        }

        $rows = array_is_list($payload) ? $payload : [$payload];
        $pk = SchemaRegistry::primaryKey($table);
        $inserted = [];

        foreach ($rows as $row) {
            if (!is_array($row)) {
                continue;
            }
            $prepared = SchemaRegistry::prepareWritePayload($table, $row, true);
            if (empty($prepared)) {
                continue;
            }
            if ($table === 'notifications') {
                $dedup = SuperAdminSubmissionNotificationService::prepareOrDeduplicate($prepared);
                if ($dedup['duplicate'] && $dedup['existing']) {
                    $inserted[] = SchemaRegistry::serializeRow($table, $dedup['existing']);
                    continue;
                }
                $prepared = $dedup['prepared'];
            } elseif ($table === 'student_grantees') {
                $prepared = AutoVerificationService::applyAutoVerification($prepared, null);
            }
            DB::table($table)->insert($prepared);

            $pkVal = $prepared[$pk] ?? null;
            $fresh = $pkVal !== null ? DB::table($table)->where($pk, $pkVal)->first() : null;
            $serialized = $fresh ? SchemaRegistry::serializeRow($table, $fresh) : SchemaRegistry::serializeRow($table, $prepared);
            $inserted[] = $serialized;

            SchemaRegistry::recordRealtimeEvent($table, 'INSERT', $pkVal !== null ? (string) $pkVal : null, $serialized);
            if ($table === 'student_grantees') {
                SchemaRegistry::syncGranteeToRelatedTables($serialized);
            } elseif ($table === 'notifications') {
                $this->handleStudentNotificationSideEffects($serialized);
            }
        }

        return $this->formatMutationResponse($inserted, $returning, $single, $maybeSingle);
    }

    private function handleUpsert(string $table, mixed $payload, mixed $onConflict, bool $returning, bool $single, bool $maybeSingle): JsonResponse
    {
        if (!is_array($payload)) {
            return response()->json(['data' => null, 'error' => ['message' => 'Upsert payload must be an object or array.']], 400);
        }

        $rows = array_is_list($payload) ? $payload : [$payload];
        $pk = SchemaRegistry::primaryKey($table);
        $conflictCol = $onConflict ? (SchemaRegistry::resolveColumn($table, (string) $onConflict) ?? $pk) : $pk;
        if ($table === 'user_fcm_tokens' && $conflictCol === 'fcm_token') {
            $conflictCol = 'token_hash';
        }

        $affected = [];
        foreach ($rows as $row) {
            if (!is_array($row)) {
                continue;
            }
            $prepared = SchemaRegistry::prepareWritePayload($table, $row, true);
            if (empty($prepared)) {
                continue;
            }
            $conflictVal = $prepared[$conflictCol] ?? null;
            $existing = $conflictVal !== null ? DB::table($table)->where($conflictCol, $conflictVal)->first() : null;

            if ($existing) {
                $updateData = SchemaRegistry::prepareWritePayload($table, $row, false);
                unset($updateData[$pk]);
                if ($table === 'student_grantees') {
                    $updateData = AutoVerificationService::applyAutoVerification($updateData, $existing);
                }
                if (!empty($updateData)) {
                    DB::table($table)->where($pk, $existing->{$pk})->update($updateData);
                }
                $fresh = DB::table($table)->where($pk, $existing->{$pk})->first();
                $serialized = $fresh ? SchemaRegistry::serializeRow($table, $fresh) : SchemaRegistry::serializeRow($table, $existing);
                $affected[] = $serialized;
                SchemaRegistry::recordRealtimeEvent($table, 'UPDATE', (string) $existing->{$pk}, $serialized);
            } else {
                if ($table === 'student_grantees') {
                    $prepared = AutoVerificationService::applyAutoVerification($prepared, null);
                }
                DB::table($table)->insert($prepared);
                $pkVal = $prepared[$pk] ?? null;
                $fresh = $pkVal !== null ? DB::table($table)->where($pk, $pkVal)->first() : null;
                $serialized = $fresh ? SchemaRegistry::serializeRow($table, $fresh) : SchemaRegistry::serializeRow($table, $prepared);
                $affected[] = $serialized;
                SchemaRegistry::recordRealtimeEvent($table, 'INSERT', $pkVal !== null ? (string) $pkVal : null, $serialized);
            }

            if ($table === 'student_grantees' && !empty($serialized)) {
                SchemaRegistry::syncGranteeToRelatedTables($serialized);
            }
        }

        return $this->formatMutationResponse($affected, $returning, $single, $maybeSingle);
    }

    private function handleUpdate(string $table, mixed $payload, array $filters, bool $returning, bool $single, bool $maybeSingle): JsonResponse
    {
        if (!is_array($payload)) {
            return response()->json(['data' => null, 'error' => ['message' => 'Update payload must be an object.']], 400);
        }

        $updateData = SchemaRegistry::prepareWritePayload($table, $payload, false);
        if (empty($updateData)) {
            return response()->json(['data' => [], 'error' => null]);
        }

        $pk = SchemaRegistry::primaryKey($table);
        $selectQuery = DB::table($table);
        $this->applyFilters($selectQuery, $table, $filters);
        $beforeRows = $selectQuery->get();

        if ($beforeRows->isEmpty()) {
            return $this->formatMutationResponse([], $returning, $single, $maybeSingle);
        }

        $pkValues = $beforeRows->pluck($pk)->all();
        if ($table === 'student_grantees') {
            foreach ($beforeRows as $beforeRow) {
                $rowUpdate = AutoVerificationService::applyAutoVerification($updateData, $beforeRow);
                DB::table($table)->where($pk, $beforeRow->{$pk})->update($rowUpdate);
            }
        } else {
            DB::table($table)->whereIn($pk, $pkValues)->update($updateData);
        }

        $afterRows = DB::table($table)->whereIn($pk, $pkValues)->get();
        $serialized = [];
        $beforeByPk = $beforeRows->keyBy($pk);

        foreach ($afterRows as $row) {
            $newSer = SchemaRegistry::serializeRow($table, $row);
            $oldObj = $beforeByPk->get($row->{$pk});
            $oldSer = $oldObj ? SchemaRegistry::serializeRow($table, $oldObj) : null;
            $serialized[] = $newSer;

            SchemaRegistry::recordRealtimeEvent($table, 'UPDATE', (string) $row->{$pk}, $newSer, $oldSer);
            if ($table === 'student_grantees') {
                SchemaRegistry::syncGranteeToRelatedTables($newSer);
            }
        }

        return $this->formatMutationResponse($serialized, $returning, $single, $maybeSingle);
    }

    private function handleDelete(string $table, array $filters, bool $returning, bool $single, bool $maybeSingle): JsonResponse
    {
        $pk = SchemaRegistry::primaryKey($table);
        $selectQuery = DB::table($table);
        $this->applyFilters($selectQuery, $table, $filters);
        $beforeRows = $selectQuery->get();

        if ($beforeRows->isEmpty()) {
            return $this->formatMutationResponse([], $returning, $single, $maybeSingle);
        }

        $pkValues = $beforeRows->pluck($pk)->all();
        DB::table($table)->whereIn($pk, $pkValues)->delete();

        $deleted = [];
        foreach ($beforeRows as $row) {
            $oldSer = SchemaRegistry::serializeRow($table, $row);
            $deleted[] = $oldSer;
            SchemaRegistry::recordRealtimeEvent($table, 'DELETE', (string) $row->{$pk}, null, $oldSer);
        }

        return $this->formatMutationResponse($deleted, $returning, $single, $maybeSingle);
    }

    private function formatMutationResponse(array $rows, bool $returning, bool $single, bool $maybeSingle): JsonResponse
    {
        if ($single) {
            return response()->json(['data' => $rows[0] ?? null, 'error' => null]);
        }
        if ($maybeSingle) {
            return response()->json(['data' => $rows[0] ?? null, 'error' => null]);
        }
        return response()->json(['data' => $returning ? $rows : $rows, 'error' => null]);
    }

    /**
     * Replaces server.js Notification-to-Push/SMS Watcher cleanly for newly inserted student notifications.
     */
    private function handleStudentNotificationSideEffects(array $notif): void
    {
        $target = strtolower(trim((string) ($notif['studentId'] ?? '')));
        if ($target === '' || !empty($notif['announcementId'])) {
            return;
        }
        if (in_array($target, ['admin', 'superadmin', 'registrar'], true)
            || str_starts_with($target, 'admin_')
            || str_starts_with($target, 'superadmin_')) {
            return;
        }
        $type = strtolower((string) ($notif['type'] ?? ''));
        if (in_array($type, ['admin_activity', 'system_activity'], true)) {
            return;
        }
        $titleLower = strtolower(trim((string) ($notif['title'] ?? '')));
        foreach (['new submission:', 'record update:', 'status change:', '[submission]', '[update]', '[status]', '[registrar]', '[super admin]'] as $prefix) {
            if (str_starts_with($titleLower, $prefix)) {
                return;
            }
        }

        // 1. Best-effort FCM push notification
        try {
            $this->push->sendStudentPush(
                (string) $notif['studentId'],
                (string) ($notif['title'] ?? 'ScholarDoc'),
                (string) ($notif['message'] ?? ''),
                (string) ($notif['type'] ?? 'info'),
                (string) ($notif['id'] ?? '')
            );
        } catch (\Throwable) {
        }
    }

    /**
     * Lightweight polling feed for web .channel().on('postgres_changes', ...) subscriptions.
     */
    public function realtimeChanges(Request $request): JsonResponse
    {
        $sinceId = max(0, (int) $request->query('since', 0));
        $tablesParam = trim((string) $request->query('tables', ''));

        if ($sinceId === 0) {
            $latestId = (int) (DB::table('realtime_events')->max('id') ?? 0);
            return response()->json(['latestId' => $latestId, 'events' => []]);
        }

        $q = DB::table('realtime_events')->where('id', '>', $sinceId)->orderBy('id')->limit(100);
        if ($tablesParam !== '') {
            $tables = array_values(array_filter(array_map(fn ($t) => SchemaRegistry::resolveTable($t), explode(',', $tablesParam))));
            if (!empty($tables)) {
                $q->whereIn('table_name', $tables);
            }
        }

        $rows = $q->get();
        $latestId = $sinceId;
        $events = [];
        foreach ($rows as $row) {
            $latestId = max($latestId, (int) $row->id);
            $events[] = [
                'id' => (int) $row->id,
                'table' => $row->table_name,
                'eventType' => $row->event_type,
                'new' => $row->new_record ? json_decode($row->new_record, true) : null,
                'old' => $row->old_record ? json_decode($row->old_record, true) : null,
                'commit_timestamp' => SchemaRegistry::toIso($row->created_at),
            ];
        }

        return response()->json(['latestId' => $latestId, 'events' => $events]);
    }
}
