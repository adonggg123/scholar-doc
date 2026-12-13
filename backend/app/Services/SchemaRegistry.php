<?php

namespace App\Services;

use Carbon\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;

class SchemaRegistry
{
    /**
     * Tables exposed through the compatibility query layer.
     * Legacy aliases ('students', 'presence') map transparently to 'student_grantees'.
     */
    public const TABLE_ALIASES = [
        'students' => 'student_grantees',
        'presence' => 'student_grantees',
    ];

    /**
     * Exact column allowlist per physical MySQL table.
     */
    public const TABLE_COLUMNS = [
        'admins' => [
            'uid', 'email', 'username', 'role', 'created_at', 'updated_at',
        ],
        'student_grantees' => [
            'id', 'uid', 'student_no', 'full_name', 'first_name', 'last_name',
            'program_name', 'year_level', 'section', 'date_of_birth', 'age',
            'gender', 'civil_status', 'religion', 'mobile_number', 'email_address',
            'father_full_name', 'father_occupation', 'mother_full_name', 'mother_occupation',
            'status', 'scholarship_name', 'scholarship_id', 'year_became_scholar',
            'payouts_received', 'role', 'sa_number', 'submission_pdf_url', 'submission_pdf_name',
            'id_front_url', 'id_back_url', 'atm_card_url', 'atm_card_file_name',
            'deposit_slip_url', 'deposit_slip_file_name', 'atm_proof_type',
            'cor_url', 'cor_file_name', 'pdf_verified', 'academic_year', 'semester',
            'sticker_validated', 'submitted_at', 'requires_resubmission', 'admin_remarks',
            'id_validation_status', 'sa_verification_status', 'profile_picture_url',
            'is_online', 'last_seen', 'documents', 'family_details',
            'email_sent_at', 'email_status', 'email_sent_to', 'email_error',
            'sms_sent_at', 'sms_status', 'sms_sent_to', 'sms_error', 'sms_message_id',
            'created_at', 'updated_at',
        ],
        'school_students' => [
            'id', 'student_no', 'full_name', 'program_name', 'year_level', 'date_of_birth',
            'age', 'gender', 'civil_status', 'religion', 'mobile_number', 'email_address',
            'father_full_name', 'father_occupation', 'mother_full_name', 'mother_occupation',
            'scholarship_name', 'academic_year', 'semester', 'created_at', 'updated_at',
        ],
        'new_grantees_masterlist' => [
            'id', 'student_id', 'last_name', 'first_name', 'middle_name', 'name',
            'course', 'batch', 'academic_year', 'semester', 'scholarship_name',
            'created_at', 'updated_at',
        ],
        'scholar_masterlist' => [
            'id', 'student_id', 'last_name', 'first_name', 'middle_name', 'name',
            'course', 'batch', 'academic_year', 'semester', 'scholarship_name',
            'created_at', 'updated_at',
        ],
        'non_qualified_masterlist' => [
            'id', 'last_name', 'first_name', 'middle_name', 'name',
            'batch', 'reason', 'created_at', 'updated_at',
        ],
        'annex_form_2' => [
            'id', 'control_number', 'student_number', 'tes_application_number',
            'last_name', 'given_name', 'middle_initial', 'sex_at_birth', 'birthdate',
            'degree_program', 'year_level', 'email_address', 'phone_number',
            'tes_batch', 'tes_amount', 'pwd_amount', 'total_amount',
            'academic_year', 'semester', 'hei_name', 'hei_campus',
            'created_at', 'updated_at',
        ],
        'annex_form_3' => [
            'id', 'control_number', 'student_number', 'tes_application_number',
            'last_name', 'given_name', 'middle_initial', 'sex_at_birth', 'birthdate',
            'degree_program', 'year_level', 'status', 'remarks',
            'academic_year', 'semester', 'hei_name', 'hei_campus',
            'created_at', 'updated_at',
        ],
        'announcements' => [
            'id', 'title', 'content', 'type', 'isActive', 'createdAt',
            'push_sent', 'push_sent_at', 'sms_sent', 'sms_sent_at',
        ],
        'notifications' => [
            'id', 'studentId', 'title', 'message', 'type', 'isRead',
            'timestamp', 'announcementId',
        ],
        'scholarships' => [
            'id', 'name', 'description', 'requiredDocuments', 'isActive',
            'created_at', 'updated_at',
        ],
        'audit_logs' => [
            'id', 'action', 'userName', 'adminId', 'adminName', 'targetUser',
            'role', 'studentId', 'ipAddress', 'timestamp',
        ],
        'reports' => [
            'id', 'title', 'fileName', 'status', 'createdAt',
        ],
        'system_settings' => [
            'key', 'value', 'created_at', 'updated_at',
        ],
        'sms_logs' => [
            'id', 'student_id', 'grantee_uid', 'recipient_phone', 'message',
            'event_type', 'status', 'semaphore_message_id', 'network',
            'error_message', 'sent_at', 'created_at',
        ],
        'grantee_email_logs' => [
            'id', 'student_id', 'grantee_uid', 'recipient_email', 'scholarship_name',
            'status', 'error_message', 'sent_at', 'created_at',
        ],
        'user_fcm_tokens' => [
            'id', 'user_id', 'student_id', 'fcm_token', 'token_hash',
            'device_type', 'created_at', 'updated_at',
        ],
    ];

    /**
     * Bidirectional camelCase <-> snake_case alias mapping per table.
     * Maps incoming alias => physical MySQL column.
     */
    public const COLUMN_ALIASES = [
        'student_grantees' => [
            'studentId' => 'student_no',
            'fullName' => 'full_name',
            'firstName' => 'first_name',
            'lastName' => 'last_name',
            'course' => 'program_name',
            'year' => 'year_level',
            'birthdate' => 'date_of_birth',
            'email' => 'email_address',
            'contactNumber' => 'mobile_number',
            'phone_number' => 'mobile_number',
            'scholarshipName' => 'scholarship_name',
            'scholarshipId' => 'scholarship_id',
            'yearBecameScholar' => 'year_became_scholar',
            'scholarYearLevel' => 'year_became_scholar',
            'payoutsReceived' => 'payouts_received',
            'saNumber' => 'sa_number',
            'submissionPdfUrl' => 'submission_pdf_url',
            'submissionPdfName' => 'submission_pdf_name',
            'idFrontUrl' => 'id_front_url',
            'idBackUrl' => 'id_back_url',
            'atmCardUrl' => 'atm_card_url',
            'atmCardFileName' => 'atm_card_file_name',
            'depositSlipUrl' => 'deposit_slip_url',
            'depositSlipFileName' => 'deposit_slip_file_name',
            'atmProofType' => 'atm_proof_type',
            'corUrl' => 'cor_url',
            'corFileName' => 'cor_file_name',
            'pdfVerified' => 'pdf_verified',
            'academicYear' => 'academic_year',
            'stickerValidated' => 'sticker_validated',
            'submittedAt' => 'submitted_at',
            'requiresResubmission' => 'requires_resubmission',
            'adminRemarks' => 'admin_remarks',
            'familyDetails' => 'family_details',
            'idValidationStatus' => 'id_validation_status',
            'saVerificationStatus' => 'sa_verification_status',
            'profilePictureUrl' => 'profile_picture_url',
            'isOnline' => 'is_online',
            'lastSeen' => 'last_seen',
            'emailSentAt' => 'email_sent_at',
            'emailStatus' => 'email_status',
            'emailSentTo' => 'email_sent_to',
            'smsSentAt' => 'sms_sent_at',
            'smsStatus' => 'sms_status',
            'smsSentTo' => 'sms_sent_to',
            'smsMessageId' => 'sms_message_id',
            'createdAt' => 'created_at',
            'updatedAt' => 'updated_at',
        ],
        'annex_form_2' => [
            'student_no' => 'student_number',
            'studentId' => 'student_number',
            'sa_number' => 'tes_application_number',
            'saNumber' => 'tes_application_number',
            'course' => 'degree_program',
        ],
        'annex_form_3' => [
            'student_no' => 'student_number',
            'studentId' => 'student_number',
            'course' => 'degree_program',
        ],
        'announcements' => [
            'is_active' => 'isActive',
            'created_at' => 'createdAt',
        ],
        'notifications' => [
            'student_id' => 'studentId',
            'is_read' => 'isRead',
            'announcement_id' => 'announcementId',
            'created_at' => 'timestamp',
        ],
        'scholarships' => [
            'required_documents' => 'requiredDocuments',
            'is_active' => 'isActive',
        ],
        'audit_logs' => [
            'user_name' => 'userName',
            'admin_id' => 'adminId',
            'admin_name' => 'adminName',
            'target_user' => 'targetUser',
            'student_id' => 'studentId',
            'ip_address' => 'ipAddress',
            'created_at' => 'timestamp',
        ],
        'reports' => [
            'file_name' => 'fileName',
            'created_at' => 'createdAt',
        ],
    ];

    public const JSON_COLUMNS = [
        'student_grantees' => ['documents', 'family_details'],
        'scholarships' => ['requiredDocuments'],
        'system_settings' => ['value'],
    ];

    public const BOOLEAN_COLUMNS = [
        'student_grantees' => ['pdf_verified', 'sticker_validated', 'requires_resubmission', 'is_online'],
        'announcements' => ['isActive', 'push_sent', 'sms_sent'],
        'notifications' => ['isRead'],
        'scholarships' => ['isActive'],
    ];

    public const TIMESTAMP_COLUMNS = [
        'admins' => ['created_at', 'updated_at'],
        'student_grantees' => ['submitted_at', 'last_seen', 'email_sent_at', 'sms_sent_at', 'created_at', 'updated_at'],
        'school_students' => ['created_at', 'updated_at'],
        'new_grantees_masterlist' => ['created_at', 'updated_at'],
        'scholar_masterlist' => ['created_at', 'updated_at'],
        'non_qualified_masterlist' => ['created_at', 'updated_at'],
        'annex_form_2' => ['created_at', 'updated_at'],
        'annex_form_3' => ['created_at', 'updated_at'],
        'announcements' => ['createdAt', 'push_sent_at', 'sms_sent_at'],
        'notifications' => ['timestamp'],
        'scholarships' => ['created_at', 'updated_at'],
        'audit_logs' => ['timestamp'],
        'reports' => ['createdAt'],
        'system_settings' => ['created_at', 'updated_at'],
        'sms_logs' => ['sent_at', 'created_at'],
        'grantee_email_logs' => ['sent_at', 'created_at'],
        'user_fcm_tokens' => ['created_at', 'updated_at'],
    ];

    public const PRIMARY_KEYS = [
        'admins' => 'uid',
        'system_settings' => 'key',
    ];

    public static function resolveTable(string $table): ?string
    {
        $clean = trim($table);
        if (isset(self::TABLE_ALIASES[$clean])) {
            $clean = self::TABLE_ALIASES[$clean];
        }
        return isset(self::TABLE_COLUMNS[$clean]) ? $clean : null;
    }

    public static function primaryKey(string $table): string
    {
        return self::PRIMARY_KEYS[$table] ?? 'id';
    }

    public static function resolveColumn(string $table, string $column): ?string
    {
        $col = trim($column, " \t\n\r\0\x0B\"'`");
        if (isset(self::COLUMN_ALIASES[$table][$col])) {
            $col = self::COLUMN_ALIASES[$table][$col];
        }
        return in_array($col, self::TABLE_COLUMNS[$table] ?? [], true) ? $col : null;
    }

    public static function normalizeTimestamp(mixed $val): ?string
    {
        if ($val === null || $val === '') {
            return null;
        }
        try {
            return Carbon::parse((string) $val)->utc()->format('Y-m-d H:i:s');
        } catch (\Throwable) {
            return null;
        }
    }

    public static function toIso(?string $val): ?string
    {
        if ($val === null || $val === '') {
            return null;
        }
        try {
            return Carbon::parse($val, 'UTC')->toIso8601String();
        } catch (\Throwable) {
            return $val;
        }
    }

    /**
     * Prepare an incoming associative row for insert/update in MySQL.
     */
    public static function prepareWritePayload(string $table, array $input, bool $isInsert = false): array
    {
        $jsonCols = self::JSON_COLUMNS[$table] ?? [];
        $boolCols = self::BOOLEAN_COLUMNS[$table] ?? [];
        $tsCols = self::TIMESTAMP_COLUMNS[$table] ?? [];
        $out = [];

        foreach ($input as $rawKey => $value) {
            $col = self::resolveColumn($table, (string) $rawKey);
            if ($col === null) {
                continue;
            }
            if (in_array($col, $jsonCols, true)) {
                if (is_array($value) || is_object($value)) {
                    $out[$col] = json_encode($value, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
                } elseif (is_string($value) && $value !== '') {
                    $out[$col] = $value;
                } else {
                    $out[$col] = $value === null ? null : json_encode($value);
                }
            } elseif (in_array($col, $boolCols, true)) {
                $out[$col] = filter_var($value, FILTER_VALIDATE_BOOLEAN) ? 1 : 0;
            } elseif (in_array($col, $tsCols, true)) {
                $out[$col] = self::normalizeTimestamp($value);
            } else {
                $out[$col] = $value;
            }
        }

        // Special handling for user_fcm_tokens hash
        if ($table === 'user_fcm_tokens' && isset($out['fcm_token'])) {
            $out['token_hash'] = hash('sha256', (string) $out['fcm_token']);
        }

        // Auto-populate PK & timestamps on insert
        $pk = self::primaryKey($table);
        $now = now()->utc()->format('Y-m-d H:i:s');

        if ($isInsert) {
            if ($pk !== 'key' && empty($out[$pk])) {
                $out[$pk] = (string) Str::uuid();
            }
            if ($table === 'student_grantees' && empty($out['uid'])) {
                $out['uid'] = $out['id'];
            }
            if ($table === 'student_grantees' && !isset($out['documents'])) {
                $out['documents'] = '{}';
            }
            if ($table === 'student_grantees' && !isset($out['family_details'])) {
                $out['family_details'] = '{}';
            }
            if (in_array('created_at', self::TABLE_COLUMNS[$table], true) && empty($out['created_at'])) {
                $out['created_at'] = $now;
            }
            if (in_array('updated_at', self::TABLE_COLUMNS[$table], true) && empty($out['updated_at'])) {
                $out['updated_at'] = $now;
            }
            if (in_array('createdAt', self::TABLE_COLUMNS[$table], true) && empty($out['createdAt'])) {
                $out['createdAt'] = $now;
            }
            if (in_array('timestamp', self::TABLE_COLUMNS[$table], true) && empty($out['timestamp'])) {
                $out['timestamp'] = $now;
            }
            if (in_array('sent_at', self::TABLE_COLUMNS[$table], true) && empty($out['sent_at'])) {
                $out['sent_at'] = $now;
            }
        } else {
            if (in_array('updated_at', self::TABLE_COLUMNS[$table], true) && !array_key_exists('updated_at', $out)) {
                $out['updated_at'] = $now;
            }
        }

        return $out;
    }

    /**
     * Serialize a raw MySQL row into the exact shape expected by Web portals & Flutter.
     */
    public static function serializeRow(string $table, object|array $raw): array
    {
        $row = (array) $raw;
        $jsonCols = self::JSON_COLUMNS[$table] ?? [];
        $boolCols = self::BOOLEAN_COLUMNS[$table] ?? [];
        $tsCols = self::TIMESTAMP_COLUMNS[$table] ?? [];

        foreach ($jsonCols as $col) {
            if (array_key_exists($col, $row)) {
                if (is_string($row[$col]) && $row[$col] !== '') {
                    $decoded = json_decode($row[$col], true);
                    $row[$col] = json_last_error() === JSON_ERROR_NONE ? $decoded : ($col === 'requiredDocuments' ? [] : []);
                } elseif ($row[$col] === null) {
                    $row[$col] = $col === 'requiredDocuments' ? [] : (object) [];
                }
            }
        }

        foreach ($boolCols as $col) {
            if (array_key_exists($col, $row) && $row[$col] !== null) {
                $row[$col] = (bool) $row[$col];
            }
        }

        foreach ($tsCols as $col) {
            if (array_key_exists($col, $row) && $row[$col] !== null) {
                $row[$col] = self::toIso((string) $row[$col]);
            }
        }

        if ($table === 'student_grantees') {
            $docs = is_array($row['documents'] ?? null) ? $row['documents'] : [];
            $fam = is_array($row['family_details'] ?? null) ? $row['family_details'] : [];

            $row['documents'] = $docs;
            $row['family_details'] = $fam;
            $row['familyDetails'] = $fam;

            // Mirror dual camelCase & snake_case properties for 100% Web + Flutter compatibility
            $mirrors = [
                'studentId' => 'student_no',
                'fullName' => 'full_name',
                'firstName' => 'first_name',
                'lastName' => 'last_name',
                'course' => 'program_name',
                'year' => 'year_level',
                'birthdate' => 'date_of_birth',
                'email' => 'email_address',
                'contactNumber' => 'mobile_number',
                'scholarshipName' => 'scholarship_name',
                'scholarshipId' => 'scholarship_id',
                'yearBecameScholar' => 'year_became_scholar',
                'payoutsReceived' => 'payouts_received',
                'saNumber' => 'sa_number',
                'submissionPdfUrl' => 'submission_pdf_url',
                'submissionPdfName' => 'submission_pdf_name',
                'idFrontUrl' => 'id_front_url',
                'idBackUrl' => 'id_back_url',
                'atmCardUrl' => 'atm_card_url',
                'atmCardFileName' => 'atm_card_file_name',
                'depositSlipUrl' => 'deposit_slip_url',
                'depositSlipFileName' => 'deposit_slip_file_name',
                'atmProofType' => 'atm_proof_type',
                'corUrl' => 'cor_url',
                'corFileName' => 'cor_file_name',
                'pdfVerified' => 'pdf_verified',
                'academicYear' => 'academic_year',
                'stickerValidated' => 'sticker_validated',
                'submittedAt' => 'submitted_at',
                'requiresResubmission' => 'requires_resubmission',
                'adminRemarks' => 'admin_remarks',
                'idValidationStatus' => 'id_validation_status',
                'saVerificationStatus' => 'sa_verification_status',
                'profilePictureUrl' => 'profile_picture_url',
                'isOnline' => 'is_online',
                'lastSeen' => 'last_seen',
                'emailSentAt' => 'email_sent_at',
                'emailStatus' => 'email_status',
                'emailSentTo' => 'email_sent_to',
                'smsSentAt' => 'sms_sent_at',
                'smsStatus' => 'sms_status',
                'smsSentTo' => 'sms_sent_to',
                'smsMessageId' => 'sms_message_id',
                'createdAt' => 'created_at',
                'updatedAt' => 'updated_at',
            ];
            foreach ($mirrors as $camel => $snake) {
                if (array_key_exists($snake, $row)) {
                    $row[$camel] = $row[$snake];
                }
            }
        } elseif ($table === 'annex_form_2') {
            foreach (['tes_amount', 'pwd_amount', 'total_amount'] as $numCol) {
                if (isset($row[$numCol])) {
                    $row[$numCol] = (float) $row[$numCol];
                }
            }
            if (array_key_exists('student_number', $row)) {
                $row['student_no'] = $row['student_number'];
            }
        } elseif ($table === 'scholarships') {
            if (!is_array($row['requiredDocuments'] ?? null)) {
                $row['requiredDocuments'] = [];
            }
        }

        return $row;
    }

    /**
     * Replaces Postgres trigger trg_sync_student_to_annex_form_2:
     * Keeps annex_form_2 and school_students automatically synchronized whenever student_grantees changes.
     */
    public static function syncGranteeToRelatedTables(array $grantee): void
    {
        $studentNo = trim((string) ($grantee['student_no'] ?? $grantee['studentId'] ?? ''));
        if ($studentNo === '' || strtoupper($studentNo) === 'N/A') {
            return;
        }

        $email = $grantee['email_address'] ?? $grantee['email'] ?? null;
        $phone = $grantee['mobile_number'] ?? $grantee['contactNumber'] ?? null;
        $birthdate = $grantee['date_of_birth'] ?? $grantee['birthdate'] ?? null;
        $program = $grantee['program_name'] ?? $grantee['course'] ?? null;
        $sa = trim((string) ($grantee['sa_number'] ?? $grantee['saNumber'] ?? ''));

        $rawYr = (string) ($grantee['year_level'] ?? $grantee['year'] ?? '');
        $cleanYr = preg_match('/\d+/', $rawYr, $m) ? $m[0] : ($rawYr !== '' ? $rawYr : null);

        $rawGender = strtolower(trim((string) ($grantee['gender'] ?? '')));
        $cleanGender = null;
        if (str_starts_with($rawGender, 'm')) {
            $cleanGender = 'M';
        } elseif (str_starts_with($rawGender, 'f')) {
            $cleanGender = 'F';
        }

        $now = now()->utc()->format('Y-m-d H:i:s');

        // 1. Update annex_form_2
        $annexUpdate = ['updated_at' => $now];
        if ($email !== null && $email !== '') {
            $annexUpdate['email_address'] = $email;
        }
        if ($phone !== null && $phone !== '') {
            $annexUpdate['phone_number'] = $phone;
        }
        if ($birthdate !== null && $birthdate !== '') {
            $annexUpdate['birthdate'] = $birthdate;
        }
        if ($program !== null && $program !== '') {
            $annexUpdate['degree_program'] = $program;
        }
        if ($cleanYr !== null && $cleanYr !== '') {
            $annexUpdate['year_level'] = $cleanYr;
        }
        if ($cleanGender !== null) {
            $annexUpdate['sex_at_birth'] = $cleanGender;
        }
        if ($sa !== '' && strtoupper($sa) !== 'N/A' && strtolower($sa) !== 'null') {
            $annexUpdate['tes_application_number'] = $sa;
        }

        if (count($annexUpdate) > 1) {
            try {
                DB::table('annex_form_2')
                    ->where('student_number', $studentNo)
                    ->update($annexUpdate);
            } catch (\Throwable) {
            }
        }

        // 2. Update school_students
        $schoolUpdate = ['updated_at' => $now];
        if ($email !== null && $email !== '') {
            $schoolUpdate['email_address'] = $email;
        }
        if ($phone !== null && $phone !== '') {
            $schoolUpdate['mobile_number'] = $phone;
        }
        if ($birthdate !== null && $birthdate !== '') {
            $schoolUpdate['date_of_birth'] = $birthdate;
        }
        if ($program !== null && $program !== '') {
            $schoolUpdate['program_name'] = $program;
        }
        if ($cleanYr !== null && $cleanYr !== '') {
            $schoolUpdate['year_level'] = $cleanYr;
        }
        if ($cleanGender !== null) {
            $schoolUpdate['gender'] = $cleanGender;
        }

        if (count($schoolUpdate) > 1) {
            try {
                DB::table('school_students')
                    ->where('student_no', $studentNo)
                    ->update($schoolUpdate);
            } catch (\Throwable) {
            }
        }
    }

    /**
     * Record a lightweight realtime change event for live portal polling.
     */
    public static function recordRealtimeEvent(
        string $table,
        string $eventType,
        ?string $recordId = null,
        ?array $newRecord = null,
        ?array $oldRecord = null
    ): void {
        try {
            DB::table('realtime_events')->insert([
                'table_name' => $table,
                'event_type' => strtoupper($eventType),
                'record_id' => $recordId,
                'new_record' => $newRecord ? json_encode($newRecord, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) : null,
                'old_record' => $oldRecord ? json_encode($oldRecord, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) : null,
                'created_at' => now()->utc()->format('Y-m-d H:i:s'),
            ]);

            // Occasional prune to keep table small (~500 latest events)
            if (random_int(1, 20) === 1) {
                $cutoffId = DB::table('realtime_events')
                    ->orderByDesc('id')
                    ->offset(500)
                    ->limit(1)
                    ->value('id');
                if ($cutoffId) {
                    DB::table('realtime_events')->where('id', '<=', $cutoffId)->delete();
                }
            }
        } catch (\Throwable) {
        }
    }
}
