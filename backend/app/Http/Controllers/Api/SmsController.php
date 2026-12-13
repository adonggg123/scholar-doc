<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Services\SchemaRegistry;
use App\Services\SemaphoreSmsService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

class SmsController extends Controller
{
    public function __construct(
        private readonly SemaphoreSmsService $sms,
    ) {
    }

    public function account(): JsonResponse
    {
        return response()->json($this->sms->getAccountInfo());
    }

    public function send(Request $request): JsonResponse
    {
        $payload = $request->all();
        $studentId = $payload['student_id'] ?? $payload['studentId'] ?? $payload['uid'] ?? $payload['student_no'] ?? $payload['studentNo'] ?? null;

        $res = $this->sms->sendStudentSmsNotification([
            'studentId' => $studentId,
            'uid' => $payload['uid'] ?? $studentId,
            'studentNo' => $payload['student_no'] ?? $payload['studentNo'] ?? $studentId,
            'phone' => $payload['phone'] ?? $payload['mobile_number'] ?? $payload['contactNumber'] ?? $payload['number'] ?? null,
            'eventType' => $payload['event_type'] ?? $payload['eventType'] ?? 'custom',
            'title' => $payload['title'] ?? $payload['notificationTitle'] ?? '',
            'customMessage' => $payload['message'] ?? $payload['customMessage'] ?? $payload['custom_message'] ?? '',
            'feedback' => $payload['feedback'] ?? '',
            'fullName' => $payload['fullName'] ?? $payload['full_name'] ?? null,
            'force' => (bool) ($payload['force'] ?? false),
        ]);

        return response()->json($res, !empty($res['success']) ? 200 : 400);
    }

    public function batch(Request $request): JsonResponse
    {
        $studentIds = $request->input('student_ids');
        $eventType = (string) $request->input('event_type', 'grantee_confirmed');
        $message = (string) $request->input('message', '');
        $force = (bool) $request->input('force', false);
        $limit = max(1, min(500, (int) $request->input('limit', 50)));

        $q = DB::table('student_grantees');
        if (is_array($studentIds) && !empty($studentIds)) {
            $q->where(function ($sub) use ($studentIds) {
                $sub->whereIn('student_no', $studentIds)
                    ->orWhereIn('uid', $studentIds)
                    ->orWhereIn('id', $studentIds);
            });
        } else {
            if (!$force) {
                $q->whereNull('sms_sent_at');
            }
            $q->limit($limit);
        }

        $students = $q->get();
        if ($students->isEmpty()) {
            return response()->json([
                'success' => true,
                'total' => 0,
                'sent' => 0,
                'skipped' => 0,
                'failed' => 0,
                'message' => 'No eligible students found for SMS dispatch.',
            ]);
        }

        $sent = 0;
        $skipped = 0;
        $failed = 0;
        $details = [];

        foreach ($students as $st) {
            $r = $this->sms->sendStudentSmsNotification([
                'studentId' => $st->student_no,
                'uid' => $st->uid,
                'phone' => $st->mobile_number,
                'eventType' => $eventType,
                'customMessage' => $message,
                'fullName' => $st->full_name,
                'force' => $force,
            ]);
            $details[] = $r;
            if (!empty($r['success']) && empty($r['skipped'])) {
                $sent++;
            } elseif (!empty($r['skipped'])) {
                $skipped++;
            } else {
                $failed++;
            }
        }

        return response()->json([
            'success' => true,
            'total' => $students->count(),
            'sent' => $sent,
            'skipped' => $skipped,
            'failed' => $failed,
            'details' => $details,
        ]);
    }

    public function broadcast(Request $request): JsonResponse
    {
        $message = trim((string) $request->input('message', ''));
        $title = trim((string) $request->input('title', 'ScholarDoc Alert'));
        if ($message === '') {
            return response()->json(['success' => false, 'error' => 'Message content is required.'], 400);
        }

        $students = DB::table('student_grantees')->select('student_no', 'uid', 'mobile_number')->get();
        $phoneMap = [];
        foreach ($students as $s) {
            $p = $this->sms->normalizePhilippineMobile($s->mobile_number);
            if ($p && !isset($phoneMap[$p])) {
                $phoneMap[$p] = $s;
            }
        }

        $uniquePhones = array_keys($phoneMap);
        if (empty($uniquePhones)) {
            return response()->json(['success' => true, 'count' => 0, 'message' => 'No registered student mobile numbers found.']);
        }

        $cleanTitle = mb_substr($title, 0, 35);
        $smsText = "[ScholarDoc] {$cleanTitle}: " . mb_substr($message, 0, 110);

        $sentCount = 0;
        $failCount = 0;

        foreach (array_chunk($uniquePhones, 50) as $chunk) {
            $res = $this->sms->sendSms($chunk, $smsText);
            if (!empty($res['success'])) {
                $sentCount += count($chunk);
            } else {
                $failCount += count($chunk);
            }
            foreach ($chunk as $ph) {
                $st = $phoneMap[$ph];
                $this->sms->recordSmsLog([
                    'studentId' => $st->student_no,
                    'granteeUid' => $st->uid,
                    'recipientPhone' => $ph,
                    'message' => $smsText,
                    'eventType' => 'broadcast',
                    'status' => !empty($res['success']) ? 'sent' : 'failed',
                    'messageId' => $res['message_id'] ?? null,
                    'errorMessage' => $res['error'] ?? null,
                ]);
            }
        }

        return response()->json([
            'success' => true,
            'totalNumbers' => count($uniquePhones),
            'sentCount' => $sentCount,
            'failCount' => $failCount,
            'message' => "SMS broadcast completed. Delivered: {$sentCount}, Failed: {$failCount}",
        ]);
    }

    public function logs(Request $request): JsonResponse
    {
        $studentId = trim((string) ($request->query('studentId') ?? $request->query('student_id') ?? ''));
        $limit = max(1, min(200, (int) $request->query('limit', 50)));

        $q = DB::table('sms_logs')->orderByDesc('sent_at')->limit($limit);
        if ($studentId !== '') {
            $q->where(function ($sub) use ($studentId) {
                $sub->where('student_id', $studentId)->orWhere('grantee_uid', $studentId);
            });
        }

        $rows = $q->get()->map(fn ($r) => SchemaRegistry::serializeRow('sms_logs', $r))->values()->all();
        return response()->json(['success' => true, 'logs' => $rows, 'data' => $rows]);
    }

    public function pollWatcher(): JsonResponse
    {
        return response()->json(['success' => true, 'message' => 'SMS notifications are dispatched directly on demand in Laravel.']);
    }
}
