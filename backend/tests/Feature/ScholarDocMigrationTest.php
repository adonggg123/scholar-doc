<?php

namespace Tests\Feature;

use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Str;
use Tests\TestCase;

class ScholarDocMigrationTest extends TestCase
{
    use RefreshDatabase;

    public function test_health_ping_and_public_stats(): void
    {
        $this->getJson('/api/ping')
            ->assertOk()
            ->assertJson(['ok' => true]);

        $this->getJson('/api/public/stats')
            ->assertOk()
            ->assertJson(['success' => true, 'activeScholars' => 0]);

        $this->getJson('/api/public/scholarships')
            ->assertOk()
            ->assertJson(['success' => true, 'scholarships' => []]);
    }

    public function test_compat_db_crud_aliases_or_filter_and_annex_sync(): void
    {
        $studentNo = '2026309999';
        $uid = (string) Str::uuid();

        // Insert into annex_form_2 and school_students first
        $this->postJson('/api/db/query', [
            'table' => 'school_students',
            'action' => 'insert',
            'payload' => [
                'student_no' => $studentNo,
                'full_name' => 'DELA CRUZ, JUAN',
                'program_name' => 'BSIT',
                'year_level' => '2',
                'email_address' => 'old@example.com',
                'mobile_number' => '09171112222',
            ],
            'returning' => true,
        ])->assertOk()->assertJsonPath('error', null);

        $this->postJson('/api/db/query', [
            'table' => 'annex_form_2',
            'action' => 'insert',
            'payload' => [
                'student_number' => $studentNo,
                'last_name' => 'DELA CRUZ',
                'given_name' => 'JUAN',
                'degree_program' => 'BSIT',
                'year_level' => '2',
                'email_address' => 'old@example.com',
            ],
            'returning' => true,
        ])->assertOk()->assertJsonPath('error', null);

        // Insert grantee using mixed camelCase + snake_case payload
        $insRes = $this->postJson('/api/db/query', [
            'table' => 'student_grantees',
            'action' => 'insert',
            'payload' => [
                'uid' => $uid,
                'studentId' => $studentNo,
                'fullName' => 'DELA CRUZ, JUAN',
                'course' => 'BSCS',
                'year' => '3rd Year',
                'email' => 'juan@gmail.com',
                'contactNumber' => '09179998888',
                'saNumber' => '1234567890',
                'gender' => 'Male',
                'documents' => ['first_login_completed' => true],
            ],
            'returning' => true,
        ])->assertOk();

        $insRes->assertJsonPath('data.0.student_no', $studentNo)
            ->assertJsonPath('data.0.studentId', $studentNo)
            ->assertJsonPath('data.0.fullName', 'DELA CRUZ, JUAN')
            ->assertJsonPath('data.0.saNumber', '1234567890');

        // Verify automatic sync to annex_form_2 & school_students (replaces Postgres trigger)
        $annexRow = DB::table('annex_form_2')->where('student_number', $studentNo)->first();
        $this->assertNotNull($annexRow);
        $this->assertSame('juan@gmail.com', $annexRow->email_address);
        $this->assertSame('09179998888', $annexRow->phone_number);
        $this->assertSame('1234567890', $annexRow->tes_application_number);
        $this->assertSame('3', $annexRow->year_level);
        $this->assertSame('M', $annexRow->sex_at_birth);

        // Verify legacy 'students' table alias queries student_grantees seamlessly
        $this->postJson('/api/db/query', [
            'table' => 'students',
            'action' => 'select',
            'filters' => [
                ['type' => 'or', 'expr' => "student_no.eq.{$studentNo},studentId.eq.{$studentNo}"],
            ],
        ])->assertOk()->assertJsonCount(1, 'data');

        // Verify exact head count
        $this->postJson('/api/db/query', [
            'table' => 'student_grantees',
            'action' => 'select',
            'count' => 'exact',
            'head' => true,
        ])->assertOk()->assertJson(['data' => null, 'count' => 1, 'error' => null]);

        // Verify realtime changes feed recorded events
        $this->getJson('/api/realtime/changes?since=0')
            ->assertOk()
            ->assertJsonStructure(['latestId', 'events']);
    }

    public function test_compat_auth_signin_user_update_and_signout(): void
    {
        $uid = (string) Str::uuid();
        User::create([
            'id' => $uid,
            'name' => 'Super Admin',
            'email' => 'superadmin@scholardoc.com',
            'username' => 'Super Admin',
            'role' => 'Super Admin',
            'password' => Hash::make('superadmin123'),
            'user_metadata' => ['role' => 'Super Admin', 'username' => 'Super Admin'],
        ]);

        $loginRes = $this->postJson('/api/auth/compat/signin', [
            'email' => 'superadmin@scholardoc.com',
            'password' => 'superadmin123',
        ])->assertOk();

        $token = $loginRes->json('data.session.access_token');
        $this->assertNotEmpty($token);
        $loginRes->assertJsonPath('data.user.id', $uid);

        $this->withHeader('Authorization', 'Bearer ' . $token)
            ->getJson('/api/auth/compat/user')
            ->assertOk()
            ->assertJsonPath('data.user.email', 'superadmin@scholardoc.com');

        $this->withHeader('Authorization', 'Bearer ' . $token)
            ->putJson('/api/auth/compat/user', ['data' => ['custom_flag' => true]])
            ->assertOk()
            ->assertJsonPath('data.user.user_metadata.custom_flag', true);

        $this->withHeader('Authorization', 'Bearer ' . $token)
            ->postJson('/api/auth/compat/signout')
            ->assertOk()
            ->assertJson(['success' => true]);
    }

    public function test_academic_term_and_appearance_settings(): void
    {
        // Point web_root to a temp dir so tests never mutate the project's system_settings.json
        $tmpDir = sys_get_temp_dir() . DIRECTORY_SEPARATOR . 'scholardoc_test_' . Str::random(8);
        @mkdir($tmpDir, 0775, true);
        config(['scholardoc.web_root' => $tmpDir]);

        $this->postJson('/api/academic-term/update', [
            'academicYear' => '2026-2027',
            'semester' => '2nd Semester',
        ])->assertOk()->assertJson([
            'success' => true,
            'academicYear' => '2026-2027',
            'semester' => '2nd Semester',
        ]);

        $this->getJson('/api/academic-term/current')
            ->assertOk()
            ->assertJson([
                'academicYear' => '2026-2027',
                'semester' => '2nd Semester',
            ]);

        $this->getJson('/api/appearance')
            ->assertOk()
            ->assertJson(['success' => true]);

        @unlink($tmpDir . DIRECTORY_SEPARATOR . 'system_settings.json');
        @rmdir($tmpDir);
    }

    public function test_web_portals_and_laravel_client_adapter_are_served(): void
    {
        $this->get('/')->assertOk();
        $this->get('/login.html')->assertOk();
        $this->get('/otp.html')->assertOk();
        $this->get('/student_web/dashboard.html')->assertOk();
        $this->get('/admin_web/admin.html')->assertOk();
        $this->get('/superadmin_web/superadmin.html')->assertOk();
        $this->get('/js/laravel-client.js')->assertOk();
        // Ensure sensitive backend files cannot be accessed
        $this->get('/.env')->assertNotFound();
        $this->get('/server.js')->assertNotFound();
    }

    public function test_supabase_export_importer_loads_all_records_and_enables_login(): void
    {
        $exportPath = storage_path('app/supabase_export.json');
        $this->assertFileExists($exportPath);

        $this->artisan('scholardoc:import-supabase', ['--file' => $exportPath])
            ->assertExitCode(0);

        $this->assertSame(2, DB::table('admins')->count());
        $this->assertSame(7, DB::table('student_grantees')->count());
        $this->assertSame(1635, DB::table('school_students')->count());
        $this->assertSame(7, DB::table('annex_form_2')->count());
        $this->assertSame(30, DB::table('notifications')->count());
        $this->assertSame(15, DB::table('audit_logs')->count());
        $this->assertSame(9, DB::table('sms_logs')->count());
        $this->assertSame(1, DB::table('grantee_email_logs')->count());

        // Verify seeded Super Admin and Registrar login work cleanly
        $this->postJson('/api/auth/compat/signin', [
            'email' => 'superadmin@scholardoc.com',
            'password' => 'superadmin123',
        ])->assertOk()->assertJsonPath('data.user.role', 'Super Admin');

        $this->postJson('/api/auth/compat/signin', [
            'email' => 'registrar@scholardoc.com',
            'password' => 'admin123',
        ])->assertOk()->assertJsonPath('data.user.role', 'Admin');

        // Verify public stats reflects imported 7 student_grantees
        $this->getJson('/api/public/stats')
            ->assertOk()
            ->assertJson(['success' => true, 'activeScholars' => 7]);
    }
}
