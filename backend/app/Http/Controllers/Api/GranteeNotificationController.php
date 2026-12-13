<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Services\ScholarMailService;
use App\Services\SchemaRegistry;
use App\Services\SemaphoreSmsService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

class GranteeNotificationController extends Controller
{
    public function __construct(
        private readonly ScholarMailService $mail,
        private readonly SemaphoreSmsService $sms,
    ) {
    }

    public function send(Request $request): JsonResponse
    {
        $mode = strtolower((string) $request->input('mode', 'single'));
        $channel = strtolower((string) $request->input('channel', 'email'));

        if ($mode === 'batch') {
            $limit = max(1, min(500, (int) $request->input('limit', 100)));
            $force = (bool) $request->input('force', false);

            $q = DB::table('student_grantees')->limit($limit);
            if (!$force) {
                if ($channel === 'sms') {
                    $q->whereNull('sms_sent_at');
                } else {
                    $q->whereNull('email_sent_at');
                }
            }

            $rows = $q->get();
            $sent = 0;
            $emailSent = 0;
            $smsSent = 0;
            $skipped = 0;
            $failed = 0;
            $details = [];

            foreach ($rows as $row) {
                $g = SchemaRegistry::serializeRow('student_grantees', $row);
                $emailRes = null;
                $smsRes = null;

                if ($channel === 'email' || $channel === 'both') {
                    $emailRes = $this->mail->sendGranteeConfirmationEmail($g, $force);
                    if (!empty($emailRes['success']) && empty($emailRes['skipped'])) {
                        $emailSent++;
                    }
                }
                if ($channel === 'sms') {
                    $smsRes = $this->sms->sendStudentSmsNotification([
                        'studentId' => $g['student_no'],
                        'uid' => $g['uid'],
                        'phone' => $g['mobile_number'],
                        'eventType' => 'grantee_confirmed',
                        'fullName' => $g['full_name'],
                        'force' => $force,
                    ]);
                    if (!empty($smsRes['success']) && empty($smsRes['skipped'])) {
                        $smsSent++;
                    }
                }

                $ok = ($emailRes && !empty($emailRes['success'])) || ($smsRes && !empty($smsRes['success']));
                $wasSkipped = ($emailRes && !empty($emailRes['skipped'])) || ($smsRes && !empty($smsRes['skipped']));
                if ($ok && !$wasSkipped) {
                    $sent++;
                } elseif ($wasSkipped) {
                    $skipped++;
                } else {
                    $failed++;
                }

                $details[] = [
                    'student_id' => $g['student_no'],
                    'email' => $emailRes,
                    'sms' => $smsRes,
                ];
            }

            return response()->json([
                'success' => true,
                'message' => "Batch complete: {$sent} sent, {$skipped} skipped, {$failed} failed.",
                'total' => $rows->count(),
                'sent' => $sent,
                'emailSent' => $emailSent,
                'smsSent' => $smsSent,
                'skipped' => $skipped,
                'failed' => $failed,
                'details' => $details,
            ]);
        }

        // Single mode
        $force = $request->input('force', true) !== false;
        $studentId = trim((string) ($request->input('student_id') ?? $request->input('uid') ?? $request->input('student_no') ?? $request->input('studentId') ?? ''));
        $email = trim((string) $request->input('email', ''));
        $phone = trim((string) ($request->input('phone') ?? $request->input('mobile_number') ?? $request->input('contactNumber') ?? ''));

        $row = null;
        if ($studentId !== '') {
            $row = DB::table('student_grantees')
                ->where('id', $studentId)
                ->orWhere('uid', $studentId)
                ->orWhere('student_no', $studentId)
                ->first();
        }
        if (!$row && $email !== '') {
            $row = DB::table('student_grantees')->whereRaw('LOWER(email_address) = ?', [strtolower($email)])->first();
        }

        if ($row) {
            $grantee = SchemaRegistry::serializeRow('student_grantees', $row);
            if ($email !== '' && empty($grantee['email_address'])) {
                $grantee['email_address'] = $email;
            }
            if ($phone !== '' && empty($grantee['mobile_number'])) {
                $grantee['mobile_number'] = $phone;
            }
        } elseif ($email !== '' || $phone !== '') {
            $grantee = [
                'id' => null,
                'uid' => null,
                'student_no' => $studentId ?: 'N/A',
                'full_name' => $request->input('full_name') ?? $request->input('fullName') ?? 'Student Grantee',
                'program_name' => $request->input('course') ?? $request->input('program_name') ?? 'Enrolled Program',
                'scholarship_name' => $request->input('scholarship_name') ?? $request->input('scholarshipName') ?? 'CHED TES',
                'sa_number' => $request->input('sa_number') ?? $request->input('saNumber') ?? '',
                'email_address' => $email,
                'mobile_number' => $phone,
            ];
        } else {
            return response()->json(['success' => false, 'error' => 'Grantee record not found and no email/phone provided.'], 404);
        }

        $emailRes = null;
        $smsRes = null;
        if ($channel === 'email' || $channel === 'both') {
            $emailRes = $this->mail->sendGranteeConfirmationEmail($grantee, $force);
        }
        if ($channel === 'sms') {
            $smsRes = $this->sms->sendStudentSmsNotification([
                'studentId' => $grantee['student_no'],
                'uid' => $grantee['uid'] ?? null,
                'phone' => $grantee['mobile_number'] ?? $phone,
                'eventType' => 'grantee_confirmed',
                'fullName' => $grantee['full_name'] ?? 'Scholar',
                'force' => $force,
            ]);
        }

        $overallSuccess = ($emailRes && !empty($emailRes['success'])) || ($smsRes && !empty($smsRes['success']));
        $msg = $overallSuccess
            ? 'Grantee notification sent successfully.'
            : ($emailRes['error'] ?? $smsRes['error'] ?? 'Failed to send grantee notification.');

        return response()->json([
            'success' => $overallSuccess,
            'student_id' => $grantee['student_no'] ?? $studentId,
            'email' => $emailRes,
            'sms' => $smsRes,
            'message' => $msg,
            'error' => $overallSuccess ? null : $msg,
        ], $overallSuccess ? 200 : 400);
    }

    public function pollWatcher(): JsonResponse
    {
        return response()->json(['success' => true, 'message' => 'Grantee emails are dispatched manually via Super Admin Send Email.']);
    }
}
