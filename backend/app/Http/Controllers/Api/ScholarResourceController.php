<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Services\AutoVerificationService;
use App\Services\SchemaRegistry;
use Carbon\Carbon;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;

class ScholarResourceController extends Controller
{
    // ── Students / Grantees ────────────────────────────────────────────────

    public function listStudents(Request $request): JsonResponse
    {
        $q = DB::table('student_grantees')->orderByDesc('created_at');
        if ($request->filled('status')) {
            $q->where('status', (string) $request->query('status'));
        }
        $rows = $q->get()->map(fn ($r) => SchemaRegistry::serializeRow('student_grantees', $r))->values()->all();
        return response()->json(['success' => true, 'data' => $rows, 'students' => $rows]);
    }

    public function getStudent(string $uid): JsonResponse
    {
        $row = DB::table('student_grantees')
            ->where('uid', $uid)
            ->orWhere('id', $uid)
            ->orWhere('student_no', $uid)
            ->orWhereRaw('LOWER(email_address) = ?', [strtolower($uid)])
            ->first();

        if (!$row) {
            return response()->json(['success' => false, 'data' => null, 'error' => 'Student not found.'], 404);
        }

        $ser = SchemaRegistry::serializeRow('student_grantees', $row);

        // Enrich missing contact/demographic fields from school_students if needed
        if (empty($ser['mobile_number']) || empty($ser['email_address']) || empty($ser['program_name'])) {
            $school = DB::table('school_students')->where('student_no', $ser['student_no'])->first();
            if ($school) {
                if (empty($ser['mobile_number']) && !empty($school->mobile_number)) {
                    $ser['mobile_number'] = $school->mobile_number;
                    $ser['contactNumber'] = $school->mobile_number;
                }
                if (empty($ser['email_address']) && !empty($school->email_address)) {
                    $ser['email_address'] = $school->email_address;
                    $ser['email'] = $school->email_address;
                }
                if (empty($ser['program_name']) && !empty($school->program_name)) {
                    $ser['program_name'] = $school->program_name;
                    $ser['course'] = $school->program_name;
                }
            }
        }

        return response()->json(['success' => true, 'data' => $ser, 'student' => $ser]);
    }

    public function createStudent(Request $request): JsonResponse
    {
        $prepared = SchemaRegistry::prepareWritePayload('student_grantees', $request->all(), true);
        $prepared = AutoVerificationService::applyAutoVerification($prepared, null);
        DB::table('student_grantees')->insert($prepared);
        $fresh = DB::table('student_grantees')->where('id', $prepared['id'])->first();
        $ser = SchemaRegistry::serializeRow('student_grantees', $fresh ?: $prepared);
        SchemaRegistry::recordRealtimeEvent('student_grantees', 'INSERT', $ser['id'], $ser);
        SchemaRegistry::syncGranteeToRelatedTables($ser);
        return response()->json(['success' => true, 'data' => $ser], 201);
    }

    public function updateStudent(Request $request, string $uid): JsonResponse
    {
        $existing = DB::table('student_grantees')
            ->where('uid', $uid)
            ->orWhere('id', $uid)
            ->orWhere('student_no', $uid)
            ->first();

        if (!$existing) {
            return response()->json(['success' => false, 'error' => 'Student not found.'], 404);
        }

        $payload = $request->all();

        // Merge documents / familyDetails JSON cleanly if partial object passed
        if (is_array($payload['documents'] ?? null)) {
            $prevDocs = json_decode((string) ($existing->documents ?? '{}'), true) ?: [];
            $payload['documents'] = array_merge($prevDocs, $payload['documents']);
        }
        $famIn = $payload['familyDetails'] ?? $payload['family_details'] ?? null;
        if (is_array($famIn)) {
            $prevFam = json_decode((string) ($existing->family_details ?? '{}'), true) ?: [];
            $payload['family_details'] = array_merge($prevFam, $famIn);
            unset($payload['familyDetails']);
        }

        $updateData = SchemaRegistry::prepareWritePayload('student_grantees', $payload, false);
        unset($updateData['id']);
        $updateData = AutoVerificationService::applyAutoVerification($updateData, $existing);

        if (!empty($updateData)) {
            DB::table('student_grantees')->where('id', $existing->id)->update($updateData);
        }

        $fresh = DB::table('student_grantees')->where('id', $existing->id)->first();
        $ser = SchemaRegistry::serializeRow('student_grantees', $fresh);
        SchemaRegistry::recordRealtimeEvent('student_grantees', 'UPDATE', $existing->id, $ser);
        SchemaRegistry::syncGranteeToRelatedTables($ser);

        return response()->json(['success' => true, 'data' => $ser, 'student' => $ser]);
    }

    public function resetSubmission(string $uid): JsonResponse
    {
        $existing = DB::table('student_grantees')->where('uid', $uid)->orWhere('id', $uid)->orWhere('student_no', $uid)->first();
        if (!$existing) {
            return response()->json(['success' => false, 'error' => 'Student not found.'], 404);
        }
        DB::table('student_grantees')->where('id', $existing->id)->update([
            'sa_number' => null,
            'submission_pdf_url' => null,
            'submission_pdf_name' => null,
            'pdf_verified' => 0,
            'submitted_at' => null,
            'status' => 'Missing',
            'requires_resubmission' => 1,
            'updated_at' => now()->utc()->format('Y-m-d H:i:s'),
        ]);
        $fresh = SchemaRegistry::serializeRow('student_grantees', DB::table('student_grantees')->where('id', $existing->id)->first());
        SchemaRegistry::recordRealtimeEvent('student_grantees', 'UPDATE', $existing->id, $fresh);
        return response()->json(['success' => true, 'data' => $fresh]);
    }

    public function batchUpsertStudents(Request $request): JsonResponse
    {
        $rows = $request->input('students', $request->all());
        if (!is_array($rows)) {
            return response()->json(['success' => false, 'error' => 'Expected array of students.'], 400);
        }
        $count = 0;
        foreach ($rows as $r) {
            if (!is_array($r)) {
                continue;
            }
            $studentNo = trim((string) ($r['student_no'] ?? $r['studentId'] ?? ''));
            $uid = trim((string) ($r['uid'] ?? $r['id'] ?? ''));
            $existing = null;
            if ($uid !== '') {
                $existing = DB::table('student_grantees')->where('uid', $uid)->orWhere('id', $uid)->first();
            }
            if (!$existing && $studentNo !== '') {
                $existing = DB::table('student_grantees')->where('student_no', $studentNo)->first();
            }
            if ($existing) {
                $upd = SchemaRegistry::prepareWritePayload('student_grantees', $r, false);
                unset($upd['id']);
                DB::table('student_grantees')->where('id', $existing->id)->update($upd);
            } else {
                $ins = SchemaRegistry::prepareWritePayload('student_grantees', $r, true);
                DB::table('student_grantees')->insert($ins);
            }
            $count++;
        }
        return response()->json(['success' => true, 'updated' => $count]);
    }

    public function fixScholarshipTypo(): JsonResponse
    {
        $sCount = DB::table('student_grantees')->where('scholarship_name', 'STUFAH')->update(['scholarship_name' => 'StuFAP']);
        $pCount = DB::table('scholarships')->where('name', 'STUFAH')->update(['name' => 'StuFAP']);
        return response()->json(['success' => true, 'studentsFixed' => $sCount, 'scholarshipsFixed' => $pCount]);
    }

    // ── Announcements ──────────────────────────────────────────────────────

    public function listAnnouncements(Request $request): JsonResponse
    {
        $q = DB::table('announcements')->orderByDesc('createdAt');
        if ($request->query('active') === 'true') {
            $q->where('isActive', 1);
        }
        $rows = $q->get()->map(fn ($r) => SchemaRegistry::serializeRow('announcements', $r))->values()->all();
        return response()->json(['success' => true, 'data' => $rows, 'announcements' => $rows]);
    }

    public function getAnnouncement(string $id): JsonResponse
    {
        $row = DB::table('announcements')->where('id', $id)->first();
        if (!$row) {
            DB::table('notifications')->where('announcementId', $id)->delete();
            return response()->json(['success' => false, 'data' => null, 'error' => 'Announcement not found.'], 404);
        }
        return response()->json(['success' => true, 'data' => SchemaRegistry::serializeRow('announcements', $row)]);
    }

    public function createAnnouncement(Request $request): JsonResponse
    {
        $prepared = SchemaRegistry::prepareWritePayload('announcements', $request->all(), true);
        DB::table('announcements')->insert($prepared);
        $ser = SchemaRegistry::serializeRow('announcements', $prepared);
        SchemaRegistry::recordRealtimeEvent('announcements', 'INSERT', $ser['id'], $ser);
        return response()->json(['success' => true, 'data' => $ser], 201);
    }

    public function updateAnnouncement(Request $request, string $id): JsonResponse
    {
        $upd = SchemaRegistry::prepareWritePayload('announcements', $request->all(), false);
        unset($upd['id']);
        DB::table('announcements')->where('id', $id)->update($upd);
        $fresh = DB::table('announcements')->where('id', $id)->first();
        $ser = $fresh ? SchemaRegistry::serializeRow('announcements', $fresh) : null;
        SchemaRegistry::recordRealtimeEvent('announcements', 'UPDATE', $id, $ser);
        return response()->json(['success' => true, 'data' => $ser]);
    }

    public function archiveAnnouncement(string $id): JsonResponse
    {
        DB::table('announcements')->where('id', $id)->update(['isActive' => 0]);
        DB::table('notifications')->where('announcementId', $id)->delete();
        SchemaRegistry::recordRealtimeEvent('announcements', 'UPDATE', $id, ['id' => $id, 'isActive' => false]);
        return response()->json(['success' => true]);
    }

    public function deleteAnnouncement(string $id): JsonResponse
    {
        DB::table('announcements')->where('id', $id)->delete();
        DB::table('notifications')->where('announcementId', $id)->delete();
        SchemaRegistry::recordRealtimeEvent('announcements', 'DELETE', $id);
        return response()->json(['success' => true]);
    }

    // ── Scholarships ───────────────────────────────────────────────────────

    public function listScholarships(Request $request): JsonResponse
    {
        $q = DB::table('scholarships')->orderBy('name', 'asc');
        if ($request->query('active') === 'true') {
            $q->where('isActive', 1);
        }
        $rows = $q->get()->map(fn ($r) => SchemaRegistry::serializeRow('scholarships', $r))->values()->all();
        return response()->json(['success' => true, 'data' => $rows, 'scholarships' => $rows]);
    }

    public function getScholarship(string $id): JsonResponse
    {
        $row = DB::table('scholarships')->where('id', $id)->first();
        if (!$row) {
            return response()->json(['success' => false, 'data' => null], 404);
        }
        return response()->json(['success' => true, 'data' => SchemaRegistry::serializeRow('scholarships', $row)]);
    }

    public function createScholarship(Request $request): JsonResponse
    {
        $prepared = SchemaRegistry::prepareWritePayload('scholarships', $request->all(), true);
        DB::table('scholarships')->insert($prepared);
        $ser = SchemaRegistry::serializeRow('scholarships', $prepared);
        SchemaRegistry::recordRealtimeEvent('scholarships', 'INSERT', $ser['id'], $ser);
        return response()->json(['success' => true, 'data' => $ser], 201);
    }

    public function updateScholarship(Request $request, string $id): JsonResponse
    {
        $upd = SchemaRegistry::prepareWritePayload('scholarships', $request->all(), false);
        unset($upd['id']);
        DB::table('scholarships')->where('id', $id)->update($upd);
        $fresh = DB::table('scholarships')->where('id', $id)->first();
        $ser = $fresh ? SchemaRegistry::serializeRow('scholarships', $fresh) : null;
        SchemaRegistry::recordRealtimeEvent('scholarships', 'UPDATE', $id, $ser);
        return response()->json(['success' => true, 'data' => $ser]);
    }

    public function deleteScholarship(string $id): JsonResponse
    {
        DB::table('scholarships')->where('id', $id)->delete();
        SchemaRegistry::recordRealtimeEvent('scholarships', 'DELETE', $id);
        return response()->json(['success' => true]);
    }

    public function resetScholarshipRequirements(): JsonResponse
    {
        $standard = json_encode(['Certificate of Registration (COR)', 'Validated School ID', 'Landbank SA Number']);
        DB::table('scholarships')->update(['requiredDocuments' => $standard, 'updated_at' => now()->utc()->format('Y-m-d H:i:s')]);
        return response()->json(['success' => true]);
    }

    // ── Audit Logs ─────────────────────────────────────────────────────────

    public function listAuditLogs(Request $request): JsonResponse
    {
        $limit = max(1, min(500, (int) $request->query('limit', 100)));
        $studentId = trim((string) ($request->query('studentId') ?? ''));

        $q = DB::table('audit_logs')->orderByDesc('timestamp')->limit($limit);
        if ($studentId !== '') {
            $q->where('studentId', $studentId);
        }
        $logs = $q->get()->map(fn ($r) => SchemaRegistry::serializeRow('audit_logs', $r))->values()->all();

        // Preload profilePictureUrl to eliminate N+1 queries in Flutter AuditLogScreen
        $ids = array_values(array_unique(array_filter(array_column($logs, 'studentId'))));
        if (!empty($ids)) {
            $pics = DB::table('student_grantees')
                ->whereIn('student_no', $ids)
                ->orWhereIn('uid', $ids)
                ->select('student_no', 'uid', 'profile_picture_url')
                ->get();
            $picMap = [];
            foreach ($pics as $p) {
                if ($p->profile_picture_url) {
                    if ($p->student_no) {
                        $picMap[$p->student_no] = $p->profile_picture_url;
                    }
                    if ($p->uid) {
                        $picMap[$p->uid] = $p->profile_picture_url;
                    }
                }
            }
            foreach ($logs as &$log) {
                $sid = $log['studentId'] ?? '';
                if ($sid !== '' && isset($picMap[$sid])) {
                    $log['profilePictureUrl'] = $picMap[$sid];
                }
            }
            unset($log);
        }

        return response()->json(['success' => true, 'data' => $logs, 'logs' => $logs]);
    }

    public function createAuditLog(Request $request): JsonResponse
    {
        $prepared = SchemaRegistry::prepareWritePayload('audit_logs', $request->all(), true);
        if (empty($prepared['ipAddress'])) {
            $prepared['ipAddress'] = $request->ip();
        }
        DB::table('audit_logs')->insert($prepared);
        $ser = SchemaRegistry::serializeRow('audit_logs', $prepared);
        SchemaRegistry::recordRealtimeEvent('audit_logs', 'INSERT', $ser['id'], $ser);
        return response()->json(['success' => true, 'data' => $ser], 201);
    }

    // ── Reports & Analytics ────────────────────────────────────────────────

    public function listReports(): JsonResponse
    {
        $rows = DB::table('reports')->orderByDesc('createdAt')->get()
            ->map(fn ($r) => SchemaRegistry::serializeRow('reports', $r))->values()->all();
        return response()->json(['success' => true, 'data' => $rows]);
    }

    public function createReport(Request $request): JsonResponse
    {
        $prepared = SchemaRegistry::prepareWritePayload('reports', $request->all(), true);
        DB::table('reports')->insert($prepared);
        $ser = SchemaRegistry::serializeRow('reports', $prepared);
        return response()->json(['success' => true, 'data' => $ser], 201);
    }

    public function institutionalStats(): JsonResponse
    {
        $statuses = DB::table('student_grantees')->pluck('status');
        $total = $statuses->count();
        $verified = 0;
        $pending = 0;
        $missing = 0;
        foreach ($statuses as $st) {
            $l = strtolower(trim((string) $st));
            if (in_array($l, ['verified', 'approved', 'completed'], true)) {
                $verified++;
            } elseif (in_array($l, ['pending', 'for review', 'under review', 'submitted'], true)) {
                $pending++;
            } else {
                $missing++;
            }
        }
        return response()->json([
            'success' => true,
            'total' => $total,
            'verified' => $verified,
            'pending' => $pending,
            'missing' => $missing,
        ]);
    }

    public function throughput(Request $request): JsonResponse
    {
        $tf = strtolower((string) $request->query('timeframe', 'week'));
        $days = match ($tf) {
            'month', '30d' => 30,
            'year', '1y' => 365,
            default => 7,
        };
        $since = Carbon::now('UTC')->subDays($days)->format('Y-m-d H:i:s');
        $students = DB::table('student_grantees')->where('created_at', '>=', $since)->get()
            ->map(fn ($r) => SchemaRegistry::serializeRow('student_grantees', $r))->values()->all();
        $logs = DB::table('audit_logs')->where('timestamp', '>=', $since)->get()
            ->map(fn ($r) => SchemaRegistry::serializeRow('audit_logs', $r))->values()->all();

        return response()->json(['success' => true, 'students' => $students, 'auditLogs' => $logs]);
    }

    public function monthlyTrend(): JsonResponse
    {
        $since = Carbon::now('UTC')->subMonths(6)->format('Y-m-d H:i:s');
        $students = DB::table('student_grantees')->where('created_at', '>=', $since)->get()
            ->map(fn ($r) => SchemaRegistry::serializeRow('student_grantees', $r))->values()->all();
        return response()->json(['success' => true, 'students' => $students]);
    }

    // ── Presence Heartbeat ─────────────────────────────────────────────────

    public function presenceHeartbeat(Request $request): JsonResponse
    {
        $uid = trim((string) ($request->input('uid') ?? $request->input('userId') ?? ''));
        if ($uid !== '') {
            DB::table('student_grantees')
                ->where('uid', $uid)
                ->orWhere('id', $uid)
                ->update([
                    'is_online' => 1,
                    'last_seen' => now()->utc()->format('Y-m-d H:i:s'),
                ]);
        }
        return response()->json(['success' => true]);
    }

    public function presenceOffline(Request $request): JsonResponse
    {
        $uid = trim((string) ($request->input('uid') ?? $request->input('userId') ?? ''));
        if ($uid !== '') {
            DB::table('student_grantees')
                ->where('uid', $uid)
                ->orWhere('id', $uid)
                ->update([
                    'is_online' => 0,
                    'last_seen' => now()->utc()->format('Y-m-d H:i:s'),
                ]);
        }
        return response()->json(['success' => true]);
    }
}
