<?php

namespace App\Console\Commands;

use App\Models\User;
use App\Services\SchemaRegistry;
use App\Services\SystemSettingsService;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Str;

class ImportSupabaseData extends Command
{
    protected $signature = 'scholardoc:import-supabase
        {--file= : Path to supabase_export.json (defaults to storage/app/supabase_export.json)}
        {--fresh : Truncate existing ScholarDoc tables before importing}';

    protected $description = 'Import exported Supabase tables into MySQL (phpMyAdmin) and seed ScholarDoc login accounts';

    public function handle(SystemSettingsService $settings): int
    {
        $file = $this->option('file') ?: storage_path('app/supabase_export.json');
        if (!file_exists($file)) {
            $this->error("Export file not found: {$file}");
            return self::FAILURE;
        }

        $dump = json_decode((string) file_get_contents($file), true);
        if (!is_array($dump) || !isset($dump['tables'])) {
            $this->error('Invalid JSON export structure.');
            return self::FAILURE;
        }

        $tablesOrder = [
            'admins',
            'student_grantees',
            'school_students',
            'new_grantees_masterlist',
            'scholar_masterlist',
            'non_qualified_masterlist',
            'annex_form_2',
            'annex_form_3',
            'announcements',
            'notifications',
            'scholarships',
            'audit_logs',
            'reports',
            'sms_logs',
            'grantee_email_logs',
            'user_fcm_tokens',
        ];

        if ($this->option('fresh')) {
            DB::statement('SET FOREIGN_KEY_CHECKS=0');
            foreach ($tablesOrder as $t) {
                if (DB::getSchemaBuilder()->hasTable($t)) {
                    DB::table($t)->truncate();
                }
            }
            DB::table('users')->truncate();
            DB::table('personal_access_tokens')->truncate();
            DB::table('otp_sessions')->truncate();
            DB::statement('SET FOREIGN_KEY_CHECKS=1');
            $this->info('Cleared existing tables.');
        }

        $totalImported = 0;
        foreach ($tablesOrder as $table) {
            $rows = $dump['tables'][$table] ?? [];
            if (!is_array($rows) || empty($rows)) {
                $this->line("  {$table}: 0 rows");
                continue;
            }

            $pk = SchemaRegistry::primaryKey($table);
            $batch = [];
            $imported = 0;

            foreach ($rows as $rawRow) {
                if (!is_array($rawRow)) {
                    continue;
                }
                $prepared = SchemaRegistry::prepareWritePayload($table, $rawRow, true);
                if (empty($prepared)) {
                    continue;
                }
                $batch[] = $prepared;

                if (count($batch) >= 200) {
                    $imported += $this->upsertBatch($table, $batch, $pk);
                    $batch = [];
                }
            }
            if (!empty($batch)) {
                $imported += $this->upsertBatch($table, $batch, $pk);
            }

            $totalImported += $imported;
            $this->info("  {$table}: imported {$imported} rows");
        }

        // Seed Users table for Admins
        $adminRows = DB::table('admins')->get();
        foreach ($adminRows as $adm) {
            $isSuper = stripos((string) $adm->role, 'super') !== false || stripos((string) $adm->email, 'superadmin') !== false;
            $defaultPwd = $isSuper ? 'superadmin123' : 'admin123';
            $email = strtolower(trim((string) $adm->email));

            $existing = User::find($adm->uid) ?? User::whereRaw('LOWER(email) = ?', [$email])->first();
            if (!$existing) {
                User::create([
                    'id' => (string) $adm->uid,
                    'name' => (string) ($adm->username ?: $adm->role),
                    'email' => $email,
                    'username' => (string) ($adm->username ?: ($isSuper ? 'superadmin' : 'admin')),
                    'role' => $isSuper ? 'Super Admin' : 'Admin',
                    'password' => Hash::make($defaultPwd),
                    'user_metadata' => [
                        'role' => $isSuper ? 'Super Admin' : 'Admin',
                        'username' => $adm->username,
                    ],
                ]);
                $this->info("  Seeded admin login: {$email} ({$adm->role})");
            }
        }

        // Seed Users table for imported Student Grantees (initial password = student_no)
        $grantees = DB::table('student_grantees')->get();
        $seededStudents = 0;
        foreach ($grantees as $g) {
            $studentNo = trim((string) $g->student_no);
            if ($studentNo === '') {
                continue;
            }
            $uid = trim((string) ($g->uid ?: $g->id));
            $docs = json_decode((string) ($g->documents ?? '{}'), true) ?: [];
            $authEmail = strtolower(trim((string) ($docs['auth_email'] ?? '')));
            if ($authEmail === '' || !str_contains($authEmail, '@')) {
                $safeLocal = preg_replace('/[^a-z0-9._-]/i', '', $studentNo) ?: 'student_' . Str::random(6);
                $authEmail = "{$safeLocal}@scholardoc.com";
            }

            $existing = User::find($uid)
                ?? User::where('student_no', $studentNo)->first()
                ?? User::whereRaw('LOWER(email) = ?', [$authEmail])->first();

            if (!$existing) {
                $userId = ($uid !== '' && !User::where('id', $uid)->exists()) ? $uid : (string) Str::uuid();
                User::create([
                    'id' => $userId,
                    'name' => (string) ($g->full_name ?: $studentNo),
                    'email' => $authEmail,
                    'student_no' => $studentNo,
                    'role' => 'Student',
                    'password' => Hash::make($studentNo),
                    'user_metadata' => [
                        'role' => 'Student',
                        'student_no' => $studentNo,
                        'full_name' => $g->full_name,
                        'first_login_completed' => !empty($docs['first_login_completed']),
                    ],
                ]);
                if ($g->uid !== $userId) {
                    DB::table('student_grantees')->where('id', $g->id)->update(['uid' => $userId]);
                }
                $seededStudents++;
            }
        }
        $this->info("  Seeded {$seededStudents} student login accounts (initial password = Student ID).");

        // Seed system_settings from local system_settings.json
        $local = $settings->readLocalJsonFile();
        $ay = $local['academicYear'] ?? config('scholardoc.default_academic_year', '2026-2027');
        $sem = $local['semester'] ?? config('scholardoc.default_semester', '1st Semester');
        $settings->setSetting('academic_term', [
            'academicYear' => $ay,
            'academic_year' => $ay,
            'semester' => $sem,
            'updated_at' => $local['term_updated_at'] ?? $local['updated_at'] ?? now()->utc()->toIso8601String(),
        ]);
        if (is_array($local['appearance'] ?? null)) {
            $settings->setSetting('appearance', $local['appearance']);
        }
        if ($settings->getSetting('notification_preferences') === null) {
            $settings->setSetting('notification_preferences', [
                'email_notifications' => true,
                'sms_alerts' => false,
            ]);
        }
        $this->info("  Seeded system_settings (AY {$ay} • {$sem}).");

        $this->newLine();
        $this->info("Done! Total rows imported into MySQL: {$totalImported}");
        return self::SUCCESS;
    }

    private function upsertBatch(string $table, array $batch, string $pk): int
    {
        $uniqueBy = $table === 'school_students'
            ? ['student_no']
            : ($table === 'student_grantees' ? ['student_no'] : [$pk]);

        $sampleCols = array_keys($batch[0]);
        $updateCols = array_values(array_diff($sampleCols, $uniqueBy, [$pk]));

        try {
            DB::table($table)->upsert($batch, $uniqueBy, $updateCols);
            return count($batch);
        } catch (\Throwable) {
            $ok = 0;
            foreach ($batch as $row) {
                try {
                    $keyVal = $row[$uniqueBy[0]] ?? $row[$pk] ?? null;
                    if ($keyVal !== null && DB::table($table)->where($uniqueBy[0], $keyVal)->exists()) {
                        $upd = $row;
                        unset($upd[$pk]);
                        DB::table($table)->where($uniqueBy[0], $keyVal)->update($upd);
                    } else {
                        DB::table($table)->insert($row);
                    }
                    $ok++;
                } catch (\Throwable) {
                }
            }
            return $ok;
        }
    }
}
