<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Services\FirebasePushService;
use App\Services\SchemaRegistry;
use App\Services\SemaphoreSmsService;
use App\Services\SuperAdminSubmissionNotificationService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;

class NotificationController extends Controller
{
    public function __construct(
        private readonly FirebasePushService $push,
        private readonly SemaphoreSmsService $sms,
    ) {
    }

    public function broadcastAnnouncement(Request $request): JsonResponse
    {
        $announcementId = trim((string) $request->input('announcementId', ''));
        $title = trim((string) $request->input('title', 'Announcement'));
        $content = trim((string) $request->input('content', ''));
        $type = trim((string) $request->input('type', 'General'));
        $forceResend = (bool) $request->input('forceResend', false);
        $sendSms = $request->input('sendSms', true) !== false;

        if ($announcementId !== '' && !$forceResend) {
            $ann = DB::table('announcements')->where('id', $announcementId)->first();
            if ($ann && !empty($ann->push_sent)) {
                return response()->json([
                    'success' => true,
                    'duplicatePrevented' => true,
                    'message' => 'Announcement push notification was already broadcast.',
                ]);
            }
        }

        $cleanPreview = trim((string) preg_replace('/\[Deadline:\s*[^\]]+\]/i', '', $content));
        if (mb_strlen($cleanPreview) > 140) {
            $cleanPreview = mb_substr($cleanPreview, 0, 140) . '...';
        }
        $notifType = $type === 'Deadline' ? 'warning' : 'info';
        $now = now()->utc()->format('Y-m-d H:i:s');

        // 1. In-app fan-out to all student_grantees
        $grantees = DB::table('student_grantees')->select('uid', 'student_no', 'mobile_number')->get();
        $insertedCount = 0;
        $seenUids = [];
        $rowsToInsert = [];

        foreach ($grantees as $g) {
            $uid = trim((string) ($g->uid ?: $g->student_no));
            if ($uid === '' || isset($seenUids[$uid])) {
                continue;
            }
            $seenUids[$uid] = true;
            $rowsToInsert[] = [
                'id' => (string) Str::uuid(),
                'studentId' => $uid,
                'title' => $title,
                'message' => $cleanPreview,
                'type' => $notifType,
                'isRead' => 0,
                'timestamp' => $now,
                'announcementId' => $announcementId ?: null,
            ];
        }

        if (!empty($rowsToInsert)) {
            foreach (array_chunk($rowsToInsert, 200) as $chunk) {
                DB::table('notifications')->insert($chunk);
            }
            $insertedCount = count($rowsToInsert);
            SchemaRegistry::recordRealtimeEvent('notifications', 'INSERT', $announcementId ?: null, $rowsToInsert[0]);
        }

        if ($announcementId !== '') {
            DB::table('announcements')->where('id', $announcementId)->update([
                'push_sent' => 1,
                'push_sent_at' => $now,
            ]);
        }

        // 2. FCM push broadcast
        $pushRes = $this->push->broadcastAnnouncementPush($announcementId, $title, $cleanPreview, $type);

        // 3. Optional SMS broadcast
        $smsSentCount = 0;
        $smsFailedCount = 0;
        if ($sendSms && $this->sms->isConfigured()) {
            $phoneMap = [];
            foreach ($grantees as $g) {
                $p = $this->sms->normalizePhilippineMobile($g->mobile_number);
                if ($p && !isset($phoneMap[$p])) {
                    $phoneMap[$p] = $g;
                }
            }
            $phones = array_keys($phoneMap);
            if (!empty($phones)) {
                $smsText = '[ScholarDoc] ' . mb_substr($title, 0, 35) . ': ' . mb_substr($cleanPreview, 0, 110);
                foreach (array_chunk($phones, 50) as $chunk) {
                    $res = $this->sms->sendSms($chunk, $smsText);
                    if (!empty($res['success'])) {
                        $smsSentCount += count($chunk);
                    } else {
                        $smsFailedCount += count($chunk);
                    }
                    foreach ($chunk as $ph) {
                        $st = $phoneMap[$ph];
                        $this->sms->recordSmsLog([
                            'studentId' => $st->student_no,
                            'granteeUid' => $st->uid,
                            'recipientPhone' => $ph,
                            'message' => $smsText,
                            'eventType' => 'announcement',
                            'status' => !empty($res['success']) ? 'sent' : 'failed',
                            'messageId' => $res['message_id'] ?? null,
                            'errorMessage' => $res['error'] ?? null,
                        ]);
                    }
                }
                if ($announcementId !== '' && $smsSentCount > 0) {
                    DB::table('announcements')->where('id', $announcementId)->update([
                        'sms_sent' => 1,
                        'sms_sent_at' => $now,
                    ]);
                }
            }
        }

        return response()->json([
            'success' => true,
            'tokensCount' => $pushRes['tokensCount'],
            'notificationHistoryCount' => $insertedCount,
            'pushSentCount' => $pushRes['pushSentCount'],
            'smsSentCount' => $smsSentCount,
            'smsFailedCount' => $smsFailedCount,
            'message' => 'Announcement broadcast completed.',
        ]);
    }

    public function pushSingle(Request $request): JsonResponse
    {
        $target = (string) ($request->input('studentId') ?? $request->input('student_id') ?? $request->input('userId') ?? $request->input('uid') ?? '');
        $title = (string) $request->input('title', 'ScholarDoc');
        $message = (string) ($request->input('message') ?? $request->input('body') ?? '');
        $type = (string) $request->input('type', 'info');
        $notifId = (string) ($request->input('id') ?? $request->input('notifId') ?? '');
        $announcementId = (string) $request->input('announcementId', '');

        $res = $this->push->sendStudentPush($target, $title, $message, $type, $notifId, $announcementId);
        return response()->json($res);
    }

    public function deleteAnnouncementLegacy(Request $request): JsonResponse
    {
        $id = trim((string) $request->input('id', ''));
        if ($id === '') {
            return response()->json(['success' => false, 'error' => 'Missing announcement id'], 400);
        }

        DB::table('announcements')->where('id', $id)->delete();
        DB::table('notifications')->where('announcementId', $id)->delete();
        SchemaRegistry::recordRealtimeEvent('announcements', 'DELETE', $id);
        SchemaRegistry::recordRealtimeEvent('notifications', 'DELETE', $id);

        return response()->json([
            'success' => true,
            'message' => 'Announcement and notifications permanently deleted',
        ]);
    }

    // ── Flutter REST Notification Endpoints ────────────────────────────────

    public function index(Request $request): JsonResponse
    {
        $studentId = trim((string) ($request->query('studentId') ?? $request->query('student_id') ?? ''));
        $limit = max(1, min(300, (int) $request->query('limit', 100)));

        // Auto-prune notifications pointing to deleted/inactive announcements
        if ($studentId !== '') {
            try {
                $activeIds = DB::table('announcements')->where('isActive', 1)->pluck('id')->all();
                $orphanQuery = DB::table('notifications')
                    ->where('studentId', $studentId)
                    ->whereNotNull('announcementId')
                    ->where('announcementId', '!=', '');
                if (!empty($activeIds)) {
                    $orphanQuery->whereNotIn('announcementId', $activeIds);
                }
                $orphanQuery->delete();
            } catch (\Throwable) {
            }
        }

        $q = DB::table('notifications')->orderByDesc('timestamp')->limit($limit);
        if ($studentId !== '') {
            $q->where('studentId', $studentId);
        }

        $rows = $q->get()->map(fn ($r) => SchemaRegistry::serializeRow('notifications', $r))->values()->all();
        return response()->json(['success' => true, 'data' => $rows, 'notifications' => $rows]);
    }

    public function store(Request $request): JsonResponse
    {
        $prepared = SchemaRegistry::prepareWritePayload('notifications', $request->all(), true);
        $dedup = SuperAdminSubmissionNotificationService::prepareOrDeduplicate($prepared);
        if ($dedup['duplicate'] && $dedup['existing']) {
            $row = SchemaRegistry::serializeRow('notifications', $dedup['existing']);
            return response()->json(['success' => true, 'data' => $row, 'deduplicated' => true], 200);
        }
        $prepared = $dedup['prepared'];
        DB::table('notifications')->insert($prepared);
        $row = SchemaRegistry::serializeRow('notifications', $prepared);
        SchemaRegistry::recordRealtimeEvent('notifications', 'INSERT', $row['id'] ?? null, $row);

        // Best-effort FCM push for personal notifications
        $target = (string) ($row['studentId'] ?? '');
        if ($target !== '' && empty($row['announcementId'])) {
            try {
                $this->push->sendStudentPush($target, (string) ($row['title'] ?? 'ScholarDoc'), (string) ($row['message'] ?? ''), (string) ($row['type'] ?? 'info'), (string) ($row['id'] ?? ''));
            } catch (\Throwable) {
            }
        }

        return response()->json(['success' => true, 'data' => $row], 201);
    }

    public function markRead(string $id): JsonResponse
    {
        DB::table('notifications')->where('id', $id)->update(['isRead' => 1]);
        SchemaRegistry::recordRealtimeEvent('notifications', 'UPDATE', $id, ['id' => $id, 'isRead' => true]);
        return response()->json(['success' => true]);
    }

    public function markAllRead(Request $request): JsonResponse
    {
        $studentId = trim((string) ($request->input('studentId') ?? $request->query('studentId') ?? ''));
        if ($studentId === '') {
            return response()->json(['success' => false, 'error' => 'studentId is required'], 400);
        }
        DB::table('notifications')->where('studentId', $studentId)->where('isRead', 0)->update(['isRead' => 1]);
        SchemaRegistry::recordRealtimeEvent('notifications', 'UPDATE', $studentId);
        return response()->json(['success' => true]);
    }

    public function destroy(string $id): JsonResponse
    {
        DB::table('notifications')->where('id', $id)->delete();
        SchemaRegistry::recordRealtimeEvent('notifications', 'DELETE', $id);
        return response()->json(['success' => true]);
    }

    public function destroyAll(Request $request): JsonResponse
    {
        $studentId = trim((string) ($request->input('studentId') ?? $request->query('studentId') ?? ''));
        if ($studentId === '') {
            return response()->json(['success' => false, 'error' => 'studentId is required'], 400);
        }
        DB::table('notifications')->where('studentId', $studentId)->delete();
        SchemaRegistry::recordRealtimeEvent('notifications', 'DELETE', $studentId);
        return response()->json(['success' => true]);
    }

    public function destroyMissingRequirements(Request $request): JsonResponse
    {
        $studentId = trim((string) ($request->input('studentId') ?? $request->query('studentId') ?? ''));
        if ($studentId === '') {
            return response()->json(['success' => false, 'error' => 'studentId is required'], 400);
        }
        DB::table('notifications')
            ->where('studentId', $studentId)
            ->whereRaw('LOWER(title) LIKE ?', ['%missing requirements%'])
            ->delete();
        return response()->json(['success' => true]);
    }

    // ── FCM Token Registration ─────────────────────────────────────────────

    public function upsertFcmToken(Request $request): JsonResponse
    {
        $userId = trim((string) ($request->input('user_id') ?? $request->input('userId') ?? ''));
        $fcmToken = trim((string) ($request->input('fcm_token') ?? $request->input('token') ?? ''));
        if ($userId === '' || $fcmToken === '') {
            return response()->json(['success' => false, 'error' => 'user_id and fcm_token are required'], 400);
        }

        $now = now()->utc()->format('Y-m-d H:i:s');
        $hash = hash('sha256', $fcmToken);
        $existing = DB::table('user_fcm_tokens')->where('token_hash', $hash)->first();

        if ($existing) {
            DB::table('user_fcm_tokens')->where('id', $existing->id)->update([
                'user_id' => $userId,
                'student_id' => $request->input('student_id') ?? $existing->student_id,
                'device_type' => $request->input('device_type', 'android'),
                'updated_at' => $now,
            ]);
        } else {
            DB::table('user_fcm_tokens')->insert([
                'id' => (string) Str::uuid(),
                'user_id' => $userId,
                'student_id' => $request->input('student_id'),
                'fcm_token' => $fcmToken,
                'token_hash' => $hash,
                'device_type' => $request->input('device_type', 'android'),
                'created_at' => $now,
                'updated_at' => $now,
            ]);
        }

        return response()->json(['success' => true]);
    }

    public function deleteFcmToken(Request $request): JsonResponse
    {
        $fcmToken = trim((string) ($request->input('fcm_token') ?? $request->input('token') ?? $request->query('fcm_token') ?? ''));
        if ($fcmToken !== '') {
            DB::table('user_fcm_tokens')->where('token_hash', hash('sha256', $fcmToken))->delete();
        }
        return response()->json(['success' => true]);
    }
}
