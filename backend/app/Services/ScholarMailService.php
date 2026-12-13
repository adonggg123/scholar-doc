<?php

namespace App\Services;

use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Str;

class ScholarMailService
{
    public function isConfigured(): bool
    {
        return trim((string) config('mail.mailers.smtp.username', '')) !== ''
            && trim((string) config('mail.mailers.smtp.password', '')) !== '';
    }

    public function sendHtml(string $to, string $subject, string $html, ?string $plainText = null): array
    {
        if (!$this->isConfigured()) {
            return ['success' => false, 'error' => 'Gmail SMTP credentials are not configured in backend/.env.'];
        }

        $startMs = (int) round(microtime(true) * 1000);
        try {
            Mail::html($html, function ($message) use ($to, $subject) {
                $message->to($to)->subject($subject);
            });
            $latencyMs = max(1, ((int) round(microtime(true) * 1000)) - $startMs);
            return ['success' => true, 'latencyMs' => $latencyMs];
        } catch (\Throwable $e) {
            return ['success' => false, 'error' => $e->getMessage()];
        }
    }

    public function recordEmailLog(array $data): void
    {
        try {
            $now = now()->utc()->format('Y-m-d H:i:s');
            DB::table('grantee_email_logs')->insert([
                'id' => (string) Str::uuid(),
                'student_id' => $data['student_id'] ?? null,
                'grantee_uid' => $data['grantee_uid'] ?? null,
                'recipient_email' => (string) ($data['recipient_email'] ?? ''),
                'scholarship_name' => $data['scholarship_name'] ?? null,
                'status' => $data['status'] ?? 'sent',
                'error_message' => $data['error_message'] ?? null,
                'sent_at' => $now,
                'created_at' => $now,
            ]);
        } catch (\Throwable) {
        }
    }

    private function buildOtpEmailHtml(string $badge, string $heading, string $intro, string $otp, string $studentName, string $studentId): string
    {
        $safeName = htmlspecialchars($studentName ?: 'Scholar', ENT_QUOTES, 'UTF-8');
        $safeId = htmlspecialchars($studentId, ENT_QUOTES, 'UTF-8');
        $safeOtp = htmlspecialchars($otp, ENT_QUOTES, 'UTF-8');
        $safeBadge = htmlspecialchars($badge, ENT_QUOTES, 'UTF-8');
        $safeHeading = htmlspecialchars($heading, ENT_QUOTES, 'UTF-8');
        $safeIntro = htmlspecialchars($intro, ENT_QUOTES, 'UTF-8');

        return <<<HTML
<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"></head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1e293b;">
  <div style="max-width:560px;margin:28px auto;background:#ffffff;border-radius:16px;overflow:hidden;box-shadow:0 12px 32px rgba(15,50,96,0.12);border:1px solid #e2e8f0;">
    <div style="background:linear-gradient(135deg,#0F3260 0%,#1E3A8A 100%);padding:28px 24px;text-align:center;border-bottom:4px solid #FBC02D;">
      <div style="display:inline-block;background:rgba(251,192,45,0.18);color:#FDE047;font-size:11px;font-weight:700;letter-spacing:1.2px;text-transform:uppercase;padding:6px 14px;border-radius:999px;margin-bottom:10px;">
        {$safeBadge}
      </div>
      <h1 style="margin:0;color:#ffffff;font-size:22px;font-weight:800;">{$safeHeading}</h1>
      <p style="margin:6px 0 0;color:#cbd5e1;font-size:13px;">USTP ScholarDoc Scholarship Portal</p>
    </div>
    <div style="padding:28px 26px;">
      <p style="margin:0 0 12px;font-size:15px;">Hello <strong>{$safeName}</strong> ({$safeId}),</p>
      <p style="margin:0 0 20px;font-size:14px;line-height:1.6;color:#475569;">{$safeIntro}</p>
      <div style="background:#f8fafc;border:2px dashed #0F3260;border-radius:12px;padding:20px;text-align:center;margin:20px 0;">
        <div style="font-size:11px;font-weight:700;letter-spacing:1.4px;text-transform:uppercase;color:#64748b;margin-bottom:8px;">Your 6-Digit Verification Code</div>
        <div style="font-size:34px;font-weight:900;letter-spacing:10px;color:#0F3260;font-family:'Courier New',monospace;">{$safeOtp}</div>
      </div>
      <p style="margin:16px 0 0;font-size:13px;color:#64748b;line-height:1.5;">
        This code expires in <strong>10 minutes</strong>. Do not share this verification code with anyone. If you did not request this, please ignore this email.
      </p>
    </div>
    <div style="background:#f8fafc;padding:16px 24px;text-align:center;border-top:1px solid #e2e8f0;font-size:12px;color:#94a3b8;">
      ScholarDoc &bull; Digital Scholarship Verification &amp; Billing Management System
    </div>
  </div>
</body>
</html>
HTML;
    }

    public function sendOtpEmail(string $purpose, string $to, string $otp, string $studentName, string $studentId, ?string $granteeUid = null): array
    {
        [$badge, $heading, $intro, $subject, $logTag] = match ($purpose) {
            'password_change' => [
                'Password Change Verification',
                'Confirm Password Change',
                'Use the 6-digit verification code below to authorize changing your ScholarDoc account password.',
                "[ScholarDoc] {$otp} is your password change verification code",
                'PASSWORD_CHANGE_OTP',
            ],
            'forgot_password' => [
                'Password Reset Verification',
                'ScholarDoc Recovery Code',
                'Use the 6-digit recovery code below to reset your forgotten ScholarDoc account password.',
                "[ScholarDoc] {$otp} is your password reset verification code",
                'FORGOT_PASSWORD_OTP',
            ],
            default => [
                'First-Login 2FA Verification',
                'Verify Your Scholar Account',
                'Welcome to ScholarDoc! Enter the 6-digit security code below to complete your first-login verification.',
                "[ScholarDoc] {$otp} is your verification code",
                'FIRST_LOGIN_OTP',
            ],
        };

        $html = $this->buildOtpEmailHtml($badge, $heading, $intro, $otp, $studentName, $studentId);
        $res = $this->sendHtml($to, $subject, $html);

        $this->recordEmailLog([
            'student_id' => $studentId,
            'grantee_uid' => $granteeUid,
            'recipient_email' => $to,
            'scholarship_name' => $logTag,
            'status' => $res['success'] ? 'sent' : 'failed',
            'error_message' => $res['error'] ?? null,
        ]);

        return $res;
    }

    public function sendGranteeConfirmationEmail(array $grantee, bool $force = false): array
    {
        $studentNo = (string) ($grantee['student_no'] ?? $grantee['studentId'] ?? 'N/A');
        $fullName = (string) ($grantee['full_name'] ?? $grantee['fullName'] ?? 'Student Grantee');
        $targetEmail = trim((string) ($grantee['email_address'] ?? $grantee['email'] ?? ''));
        $course = (string) ($grantee['program_name'] ?? $grantee['course'] ?? 'Enrolled Program');
        $scholarshipName = (string) ($grantee['scholarship_name'] ?? $grantee['scholarshipName'] ?? 'CHED TES');
        $saNumber = (string) ($grantee['sa_number'] ?? $grantee['saNumber'] ?? '');
        $ay = (string) ($grantee['academic_year'] ?? $grantee['academicYear'] ?? '');
        $sem = (string) ($grantee['semester'] ?? '');
        $academicTerm = trim($ay . ($ay && $sem ? ' • ' : '') . $sem);

        if (!$force && !empty($grantee['email_sent_at'])) {
            return ['success' => true, 'skipped' => true, 'student_id' => $studentNo, 'email' => $targetEmail, 'message' => 'Email already sent.'];
        }

        if ($targetEmail === '' || !filter_var($targetEmail, FILTER_VALIDATE_EMAIL)) {
            return ['success' => false, 'student_id' => $studentNo, 'error' => 'No valid recipient email address found.'];
        }

        $downloadUrl = (string) config('scholardoc.app_download_url');
        $releaseUrl = (string) config('scholardoc.release_page_url');

        $safeName = htmlspecialchars($fullName, ENT_QUOTES, 'UTF-8');
        $safeNo = htmlspecialchars($studentNo, ENT_QUOTES, 'UTF-8');
        $safeCourse = htmlspecialchars($course, ENT_QUOTES, 'UTF-8');
        $safeSch = htmlspecialchars($scholarshipName, ENT_QUOTES, 'UTF-8');
        $safeSaRow = ($saNumber !== '' && strtoupper($saNumber) !== 'N/A')
            ? '<tr><td style="padding:8px 12px;color:#64748b;font-size:13px;border-bottom:1px solid #e2e8f0;">SA Number</td><td style="padding:8px 12px;font-weight:700;color:#0F3260;font-size:13px;border-bottom:1px solid #e2e8f0;">' . htmlspecialchars($saNumber, ENT_QUOTES, 'UTF-8') . '</td></tr>'
            : '';
        $safeTermRow = $academicTerm !== ''
            ? '<tr><td style="padding:8px 12px;color:#64748b;font-size:13px;">Academic Term</td><td style="padding:8px 12px;font-weight:700;color:#0F3260;font-size:13px;">' . htmlspecialchars($academicTerm, ENT_QUOTES, 'UTF-8') . '</td></tr>'
            : '';

        $html = <<<HTML
<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"></head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1e293b;">
  <div style="max-width:600px;margin:28px auto;background:#ffffff;border-radius:16px;overflow:hidden;box-shadow:0 12px 32px rgba(15,50,96,0.12);border:1px solid #e2e8f0;">
    <div style="background:linear-gradient(135deg,#0F3260 0%,#172554 100%);padding:30px 24px;text-align:center;border-bottom:4px solid #FBC02D;">
      <div style="display:inline-block;background:rgba(251,192,45,0.2);color:#FDE047;font-size:11px;font-weight:800;letter-spacing:1.3px;text-transform:uppercase;padding:6px 14px;border-radius:999px;margin-bottom:12px;">
        Official Grantee Notice
      </div>
      <h1 style="margin:0;color:#ffffff;font-size:23px;font-weight:800;">Congratulations, Scholar!</h1>
      <p style="margin:8px 0 0;color:#cbd5e1;font-size:13px;">USTP Oroquieta &bull; ScholarDoc Verification &amp; Billing System</p>
    </div>
    <div style="padding:28px 26px;">
      <p style="margin:0 0 14px;font-size:15px;">Dear <strong>{$safeName}</strong>,</p>
      <p style="margin:0 0 18px;font-size:14px;line-height:1.65;color:#334155;">
        We are pleased to inform you that you have been officially confirmed as a <strong>{$safeSch}</strong> Grantee. Please review your verified details below and complete your document requirements in ScholarDoc.
      </p>
      <table style="width:100%;border-collapse:collapse;background:#f8fafc;border-radius:10px;overflow:hidden;border:1px solid #e2e8f0;margin-bottom:22px;">
        <tr><td style="padding:8px 12px;color:#64748b;font-size:13px;border-bottom:1px solid #e2e8f0;">Student ID</td><td style="padding:8px 12px;font-weight:700;color:#0F3260;font-size:13px;border-bottom:1px solid #e2e8f0;">{$safeNo}</td></tr>
        <tr><td style="padding:8px 12px;color:#64748b;font-size:13px;border-bottom:1px solid #e2e8f0;">Program / Course</td><td style="padding:8px 12px;font-weight:700;color:#0F3260;font-size:13px;border-bottom:1px solid #e2e8f0;">{$safeCourse}</td></tr>
        <tr><td style="padding:8px 12px;color:#64748b;font-size:13px;border-bottom:1px solid #e2e8f0;">Scholarship Program</td><td style="padding:8px 12px;font-weight:700;color:#0F3260;font-size:13px;border-bottom:1px solid #e2e8f0;">{$safeSch}</td></tr>
        {$safeSaRow}
        {$safeTermRow}
      </table>
      <div style="background:#ecfdf5;border:1px solid #a7f3d0;border-radius:12px;padding:18px;text-align:center;margin-bottom:20px;">
        <div style="font-weight:800;color:#065f46;font-size:15px;margin-bottom:8px;">Get the ScholarDoc Mobile App</div>
        <p style="margin:0 0 14px;font-size:13px;color:#047857;">Sign in using your <strong>Student ID</strong> as both username and initial password.</p>
        <a href="{$downloadUrl}" style="display:inline-block;background:#059669;color:#ffffff;text-decoration:none;font-weight:700;font-size:14px;padding:12px 24px;border-radius:10px;">Download ScholarDoc APK</a>
        <div style="margin-top:10px;font-size:12px;"><a href="{$releaseUrl}" style="color:#047857;">View Release Notes on GitHub</a></div>
      </div>
    </div>
    <div style="background:#f8fafc;padding:16px 24px;text-align:center;border-top:1px solid #e2e8f0;font-size:12px;color:#94a3b8;">
      ScholarDoc &bull; Digital Scholarship Verification &amp; Billing Management System
    </div>
  </div>
</body>
</html>
HTML;

        $subject = "[ScholarDoc] Official Notice: You are confirmed as a {$scholarshipName} Grantee - {$fullName}";
        $res = $this->sendHtml($targetEmail, $subject, $html);

        $now = now()->utc()->format('Y-m-d H:i:s');
        $granteeId = $grantee['id'] ?? null;
        if ($granteeId) {
            DB::table('student_grantees')->where('id', $granteeId)->update([
                'email_sent_at' => $res['success'] ? $now : null,
                'email_status' => $res['success'] ? 'sent' : 'failed',
                'email_sent_to' => $targetEmail,
                'email_error' => $res['error'] ?? null,
                'updated_at' => $now,
            ]);
        }

        $this->recordEmailLog([
            'student_id' => $studentNo,
            'grantee_uid' => $grantee['uid'] ?? $granteeId,
            'recipient_email' => $targetEmail,
            'scholarship_name' => $scholarshipName,
            'status' => $res['success'] ? 'sent' : 'failed',
            'error_message' => $res['error'] ?? null,
        ]);

        return [
            'success' => $res['success'],
            'student_id' => $studentNo,
            'email' => $targetEmail,
            'error' => $res['error'] ?? null,
        ];
    }
}
