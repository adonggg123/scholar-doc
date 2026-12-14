<?php

namespace App\Services;

use Carbon\Carbon;
use Illuminate\Support\Facades\DB;

/**
 * Consolidates and deduplicates Super Admin notifications triggered when a
 * student uploads requirement files (Student ID, Digital Signature, COR,
 * Landbank SA / ATM Card Proof, or Deposit Slip Proof) so Super Admin always
 * receives a single unified notification per student upload instead of separate
 * alerts for each requirement.
 */
class SuperAdminSubmissionNotificationService
{
    public const UNIFIED_TITLE = 'New Submission: Student Requirement Uploaded';
    public const DEDUP_WINDOW_SECONDS = 120;

    /**
     * Check whether a notification payload is targeted at Super Admin.
     */
    public static function isSuperAdminTarget(array $row): bool
    {
        $target = strtolower(trim((string) ($row['studentId'] ?? '')));
        return $target === 'superadmin';
    }

    /**
     * Determine whether a Super Admin notification represents a student
     * requirement upload/submission (either unified or legacy per-requirement).
     */
    public static function isStudentRequirementSubmission(array $row): bool
    {
        if (!self::isSuperAdminTarget($row)) {
            return false;
        }

        if (!empty($row['announcementId'])) {
            return false;
        }

        $title = strtolower(trim((string) ($row['title'] ?? '')));
        $msg = strtolower(trim((string) ($row['message'] ?? '')));
        $combined = trim($title . ' ' . $msg);

        if ($combined === '') {
            return false;
        }

        // Strict exclusions: never touch status changes, admin actions, registrar uploads, or system updates
        foreach (['status change:', 'record update:', '[status]', '[update]'] as $excludedPrefix) {
            if (str_starts_with($title, $excludedPrefix)) {
                return false;
            }
        }

        if (str_contains($title, 'sa verification:') || str_contains($title, 'id validation:')) {
            return false;
        }

        if (str_starts_with($msg, 'admin ') || str_starts_with($msg, 'marked ') || str_starts_with($msg, 'registrar ')) {
            return false;
        }

        $excludedKeywords = [
            'masterlist',
            'new grantees',
            'school student',
            'school record',
            'enrollment data',
            'annex 5',
            'annex5',
            'annex form',
            'form 2',
            'form 3',
            'profile updated',
            'student registered',
            'announcement',
            'password',
            'settings',
            'academic term',
            'admin_active_academic_term',
        ];
        foreach ($excludedKeywords as $kw) {
            if (str_contains($combined, $kw)) {
                return false;
            }
        }

        // Exclude verification outcome alerts (allow "ai-verified" / "verified student id" in submission text)
        foreach (['approved', 'rejected', 'revision required', 'flagged for'] as $outcomeKw) {
            if (str_contains($title, $outcomeKw)) {
                return false;
            }
        }
        if (preg_match('/\bverified\b/', $title) && !str_contains($title, 'ai-verified')) {
            return false;
        }

        // Positive match: unified requirement submission notifications
        $unifiedPatterns = [
            'student requirement',
            'requirement uploaded',
            'requirement submitted',
            'requirements uploaded',
            'requirements submitted',
            'requirement file',
            'scholarship requirement',
            'documentary requirement',
            'student documents submitted',
            'documents submitted',
            'document submission',
        ];
        foreach ($unifiedPatterns as $pat) {
            if (str_contains($combined, $pat)) {
                return true;
            }
        }

        // Positive match: legacy / per-requirement notifications for any of the 5 requirements
        $hasUploadVerb = str_contains($combined, 'submitted') || str_contains($combined, 'uploaded') || str_contains($combined, 'upload');
        if (!$hasUploadVerb) {
            return false;
        }

        $requirementKeywords = [
            'sa number',
            'id validation submitted',
            'id document',
            'student id',
            'certificate of registration',
            'cor pdf',
            'cor uploaded',
            '(cor)',
            'atm card',
            'atm proof',
            'deposit slip',
            'bank deposit',
            'digital signature',
            'specimen signature',
        ];
        foreach ($requirementKeywords as $reqKw) {
            if (str_contains($combined, $reqKw)) {
                return true;
            }
        }

        return false;
    }

    /**
     * Extract normalized student identity and optional term from a submission message.
     *
     * @return array{key: string, display: string, studentNo: ?string, term: ?string}
     */
    public static function extractStudentIdentity(string $message): array
    {
        $cleanMsg = trim($message);
        $term = null;
        if (preg_match('/\bfor\s+((?:AY\s*)?\d{4}\s*[-–]\s*\d{4}(?:\s*[•|,\/-]\s*[^.]+?)?)(?:\s+verification)?\.?$/iu', $cleanMsg, $tm)) {
            $term = trim($tm[1]);
        }

        $name = '';
        $studentNo = null;
        if (preg_match('/^(?:student\s+)?(.+?)\s+(?:has\s+)?(?:submitted|uploaded)\b/iu', $cleanMsg, $m)) {
            $rawStudent = trim($m[1]);
            if (preg_match('/^(.*?)\s*\(([^)]+)\)\s*$/u', $rawStudent, $pm)) {
                $name = trim($pm[1]);
                $candNo = trim($pm[2]);
                if ($candNo !== '' && strcasecmp($candNo, 'unknown id') !== 0) {
                    $studentNo = $candNo;
                }
            } else {
                $name = $rawStudent;
            }
        }

        $normalizedName = strtolower((string) preg_replace('/\s+/', ' ', trim($name)));
        $display = $name !== ''
            ? ($studentNo !== null ? "{$name} ({$studentNo})" : $name)
            : '';

        return [
            'key' => $normalizedName,
            'display' => $display,
            'studentNo' => $studentNo,
            'term' => $term,
        ];
    }

    /**
     * Normalize a student requirement submission notification into the single
     * unified Super Admin notification format.
     */
    public static function normalizeRow(array $prepared): array
    {
        if (!self::isStudentRequirementSubmission($prepared)) {
            return $prepared;
        }

        $identity = self::extractStudentIdentity((string) ($prepared['message'] ?? ''));

        $prepared['title'] = self::UNIFIED_TITLE;
        if ($identity['display'] !== '') {
            if ($identity['term'] !== null && $identity['term'] !== '') {
                $prepared['message'] = "{$identity['display']} uploaded scholarship requirements for {$identity['term']}.";
            } else {
                $prepared['message'] = "{$identity['display']} uploaded scholarship requirements for verification.";
            }
        } elseif (trim((string) ($prepared['message'] ?? '')) === '') {
            $prepared['message'] = 'A student uploaded scholarship requirements for verification.';
        }

        if (empty($prepared['type'])) {
            $prepared['type'] = 'info';
        }

        return $prepared;
    }

    /**
     * Find a recent Super Admin student requirement submission notification for
     * the same student within the deduplication window.
     */
    public static function findRecentDuplicate(array $normalizedPrepared): ?object
    {
        if (!self::isStudentRequirementSubmission($normalizedPrepared)) {
            return null;
        }

        $tsRaw = $normalizedPrepared['timestamp'] ?? null;
        try {
            $targetTs = $tsRaw ? Carbon::parse((string) $tsRaw, 'UTC') : now()->utc();
        } catch (\Throwable) {
            $targetTs = now()->utc();
        }

        $since = $targetTs->copy()->subSeconds(self::DEDUP_WINDOW_SECONDS)->format('Y-m-d H:i:s');
        $until = $targetTs->copy()->addSeconds(self::DEDUP_WINDOW_SECONDS)->format('Y-m-d H:i:s');

        $recentRows = DB::table('notifications')
            ->where('studentId', 'superadmin')
            ->where('timestamp', '>=', $since)
            ->where('timestamp', '<=', $until)
            ->orderByDesc('timestamp')
            ->limit(25)
            ->get();

        if ($recentRows->isEmpty()) {
            return null;
        }

        $incoming = self::extractStudentIdentity((string) ($normalizedPrepared['message'] ?? ''));

        foreach ($recentRows as $cand) {
            $candArr = (array) $cand;
            if (!self::isStudentRequirementSubmission($candArr)) {
                continue;
            }

            $existing = self::extractStudentIdentity((string) ($cand->message ?? ''));

            if ($incoming['studentNo'] !== null && $existing['studentNo'] !== null
                && strcasecmp($incoming['studentNo'], $existing['studentNo']) === 0) {
                return $cand;
            }

            if ($incoming['key'] !== '' && $existing['key'] !== ''
                && $incoming['key'] === $existing['key']) {
                return $cand;
            }

            if ($incoming['key'] === '' && $existing['key'] === ''
                && trim((string) ($cand->message ?? '')) === trim((string) ($normalizedPrepared['message'] ?? ''))) {
                return $cand;
            }
        }

        return null;
    }

    /**
     * Normalize and check for a recent duplicate before inserting into `notifications`.
     *
     * @return array{duplicate: bool, existing: ?object, prepared: array}
     */
    public static function prepareOrDeduplicate(array $prepared): array
    {
        if (!self::isStudentRequirementSubmission($prepared)) {
            return [
                'duplicate' => false,
                'existing' => null,
                'prepared' => $prepared,
            ];
        }

        $normalized = self::normalizeRow($prepared);
        $existing = self::findRecentDuplicate($normalized);

        if ($existing !== null) {
            return [
                'duplicate' => true,
                'existing' => $existing,
                'prepared' => $normalized,
            ];
        }

        return [
            'duplicate' => false,
            'existing' => null,
            'prepared' => $normalized,
        ];
    }
}
