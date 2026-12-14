<?php

namespace Tests\Feature;

use App\Services\SuperAdminSubmissionNotificationService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

class SuperAdminSubmissionNotificationTest extends TestCase
{
    use RefreshDatabase;

    public function test_five_separate_requirement_notifications_collapse_into_one_for_superadmin(): void
    {
        $now = now()->utc()->toIso8601String();

        $fiveRequirements = [
            [
                'studentId' => 'superadmin',
                'title' => 'SA Number Submitted',
                'message' => 'CALUNOD, APRIL JOY D (2024301234) submitted Landbank SA Number (•••• •••• 7890) for AY 2026-2027 • 1st Semester.',
                'type' => 'info',
                'isRead' => false,
                'timestamp' => $now,
            ],
            [
                'studentId' => 'superadmin',
                'title' => 'ID Validation Submitted',
                'message' => 'CALUNOD, APRIL JOY D (2024301234) submitted verified Student ID & 3-Specimen Signature PDF for AY 2026-2027 • 1st Semester.',
                'type' => 'info',
                'isRead' => false,
                'timestamp' => $now,
            ],
            [
                'studentId' => 'superadmin',
                'title' => 'Certificate of Registration (COR) Uploaded',
                'message' => 'CALUNOD, APRIL JOY D (2024301234) uploaded an AI-verified COR PDF for AY 2026-2027 • 1st Semester.',
                'type' => 'info',
                'isRead' => false,
                'timestamp' => $now,
            ],
            [
                'studentId' => 'superadmin',
                'title' => 'ATM Card Proof Uploaded',
                'message' => 'Student CALUNOD, APRIL JOY D has uploaded ATM Card Proof for verification.',
                'type' => 'info',
                'isRead' => false,
                'timestamp' => $now,
            ],
            [
                'studentId' => 'superadmin',
                'title' => 'Deposit Slip Proof Uploaded',
                'message' => 'Student CALUNOD, APRIL JOY D has uploaded Deposit Slip Proof for verification.',
                'type' => 'info',
                'isRead' => false,
                'timestamp' => $now,
            ],
        ];

        foreach ($fiveRequirements as $payload) {
            $this->postJson('/api/db/query', [
                'table' => 'notifications',
                'action' => 'insert',
                'payload' => $payload,
                'returning' => true,
            ])->assertOk()->assertJsonPath('error', null);
        }

        $rows = DB::table('notifications')->where('studentId', 'superadmin')->get();
        $this->assertCount(1, $rows);
        $this->assertSame(SuperAdminSubmissionNotificationService::UNIFIED_TITLE, $rows[0]->title);
        $this->assertSame(
            'CALUNOD, APRIL JOY D (2024301234) uploaded scholarship requirements for AY 2026-2027 • 1st Semester.',
            $rows[0]->message
        );

        // Only 1 realtime INSERT event should have been recorded for notifications
        $realtimeCount = DB::table('realtime_events')
            ->where('table_name', 'notifications')
            ->where('event_type', 'INSERT')
            ->count();
        $this->assertSame(1, $realtimeCount);
    }

    public function test_single_file_upload_for_any_individual_requirement_sends_one_unified_notification(): void
    {
        $now = now()->utc()->toIso8601String();

        $this->postJson('/api/db/query', [
            'table' => 'notifications',
            'action' => 'insert',
            'payload' => [
                'studentId' => 'superadmin',
                'title' => 'Deposit Slip Proof Uploaded',
                'message' => 'DELA CRUZ, JUAN (2024309999) uploaded Deposit Slip Proof for AY 2026-2027 • 1st Semester.',
                'type' => 'info',
                'isRead' => false,
                'timestamp' => $now,
            ],
            'returning' => true,
        ])->assertOk()->assertJsonPath('error', null);

        $rows = DB::table('notifications')->where('studentId', 'superadmin')->get();
        $this->assertCount(1, $rows);
        $this->assertSame(SuperAdminSubmissionNotificationService::UNIFIED_TITLE, $rows[0]->title);
        $this->assertSame(
            'DELA CRUZ, JUAN (2024309999) uploaded scholarship requirements for AY 2026-2027 • 1st Semester.',
            $rows[0]->message
        );
    }

    public function test_different_students_uploading_simultaneously_each_receive_one_notification(): void
    {
        $now = now()->utc()->toIso8601String();

        $this->postJson('/api/db/query', [
            'table' => 'notifications',
            'action' => 'insert',
            'payload' => [
                [
                    'studentId' => 'superadmin',
                    'title' => 'SA Number Submitted',
                    'message' => 'Student ALICE SANTOS has submitted SA Number for verification.',
                    'type' => 'info',
                    'timestamp' => $now,
                ],
                [
                    'studentId' => 'superadmin',
                    'title' => 'ID Validation Submitted',
                    'message' => 'Student ALICE SANTOS has uploaded ID documents for validation.',
                    'type' => 'info',
                    'timestamp' => $now,
                ],
                [
                    'studentId' => 'superadmin',
                    'title' => 'Certificate of Registration (COR) Uploaded',
                    'message' => 'Student BOB REYES has uploaded Certificate of Registration (COR) for validation.',
                    'type' => 'info',
                    'timestamp' => $now,
                ],
                [
                    'studentId' => 'superadmin',
                    'title' => 'SA Number Submitted',
                    'message' => 'Student BOB REYES has submitted SA Number for verification.',
                    'type' => 'info',
                    'timestamp' => $now,
                ],
            ],
            'returning' => true,
        ])->assertOk()->assertJsonPath('error', null);

        $rows = DB::table('notifications')->where('studentId', 'superadmin')->get();
        $this->assertCount(2, $rows);
    }

    public function test_rest_notifications_store_endpoint_also_normalizes_and_deduplicates(): void
    {
        $now = now()->utc()->toIso8601String();

        $this->postJson('/api/notifications', [
            'studentId' => 'superadmin',
            'title' => 'SA Number Submitted',
            'message' => 'Student MARIA CLARA has submitted SA Number for verification.',
            'type' => 'info',
            'timestamp' => $now,
        ])->assertCreated()
            ->assertJsonPath('data.title', SuperAdminSubmissionNotificationService::UNIFIED_TITLE);

        $this->postJson('/api/notifications', [
            'studentId' => 'superadmin',
            'title' => 'ID Validation Submitted',
            'message' => 'Student MARIA CLARA has uploaded ID documents for validation.',
            'type' => 'info',
            'timestamp' => $now,
        ])->assertOk()
            ->assertJsonPath('deduplicated', true);

        $this->assertSame(1, DB::table('notifications')->where('studentId', 'superadmin')->count());
    }

    public function test_non_requirement_superadmin_notifications_are_not_altered_or_deduplicated(): void
    {
        $now = now()->utc()->toIso8601String();

        $nonRequirementPayloads = [
            [
                'studentId' => 'superadmin',
                'title' => 'Status Change: Verified',
                'message' => 'Marked SA Number as Verified for CALUNOD, APRIL JOY D.',
                'type' => 'success',
                'timestamp' => $now,
            ],
            [
                'studentId' => 'superadmin',
                'title' => 'ID Validation: Verified',
                'message' => 'Admin verified ID Validation for CALUNOD, APRIL JOY D.',
                'type' => 'success',
                'timestamp' => $now,
            ],
            [
                'studentId' => 'superadmin',
                'title' => 'New Submission: School Student Records Uploaded',
                'message' => 'Registrar uploaded "ENROLLMENT DATA.xlsx" containing 1635 school student records.',
                'type' => 'info',
                'timestamp' => $now,
            ],
            [
                'studentId' => 'superadmin',
                'title' => 'New Submission: New Grantees Masterlist Uploaded (TES)',
                'message' => 'Successfully uploaded and saved 5 new scholarship grantees.',
                'type' => 'success',
                'timestamp' => $now,
            ],
            [
                'studentId' => 'superadmin',
                'title' => 'Annex 5 Verification Saved by Registrar',
                'message' => 'Registrar saved Annex 5 verification for 2026-2027 • 1st Semester.',
                'type' => 'success',
                'timestamp' => $now,
            ],
            [
                'studentId' => 'superadmin',
                'title' => 'Student Profile Updated',
                'message' => 'CALUNOD, APRIL JOY D updated their profile information.',
                'type' => 'info',
                'timestamp' => $now,
            ],
        ];

        foreach ($nonRequirementPayloads as $payload) {
            $this->postJson('/api/db/query', [
                'table' => 'notifications',
                'action' => 'insert',
                'payload' => $payload,
                'returning' => true,
            ])->assertOk()->assertJsonPath('data.0.title', $payload['title']);
        }

        $this->assertSame(count($nonRequirementPayloads), DB::table('notifications')->where('studentId', 'superadmin')->count());
    }

    public function test_same_student_uploading_again_after_window_creates_new_notification(): void
    {
        $firstTs = now()->utc()->subMinutes(5)->toIso8601String();
        $secondTs = now()->utc()->toIso8601String();

        $this->postJson('/api/db/query', [
            'table' => 'notifications',
            'action' => 'insert',
            'payload' => [
                'studentId' => 'superadmin',
                'title' => 'New Submission: Student Requirement Uploaded',
                'message' => 'CALUNOD, APRIL JOY D (2024301234) uploaded scholarship requirements for AY 2026-2027 • 1st Semester.',
                'type' => 'info',
                'timestamp' => $firstTs,
            ],
        ])->assertOk();

        $this->postJson('/api/db/query', [
            'table' => 'notifications',
            'action' => 'insert',
            'payload' => [
                'studentId' => 'superadmin',
                'title' => 'New Submission: Student Requirement Uploaded',
                'message' => 'CALUNOD, APRIL JOY D (2024301234) uploaded scholarship requirements for AY 2026-2027 • 1st Semester.',
                'type' => 'info',
                'timestamp' => $secondTs,
            ],
        ])->assertOk();

        $this->assertSame(2, DB::table('notifications')->where('studentId', 'superadmin')->count());
    }
}
