<?php

namespace Tests\Feature;

use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Tests\TestCase;

class AutoVerificationTest extends TestCase
{
    use RefreshDatabase;

    public function test_pending_student_submission_automatically_verifies_sa_and_id_without_admin_approval(): void
    {
        $uid = (string) Str::uuid();
        $now = now()->utc()->toIso8601String();

        // Seed grantee with "No Submission Yet"
        $this->postJson('/api/db/query', [
            'table' => 'student_grantees',
            'action' => 'insert',
            'payload' => [
                'uid' => $uid,
                'student_no' => '2026301111',
                'full_name' => 'SANTOS, MARIA CLARA',
                'status' => 'No Submission Yet',
                'sa_verification_status' => 'No Submission Yet',
                'id_validation_status' => 'No Submission Yet',
                'documents' => [
                    'saVerificationStatus' => 'No Submission Yet',
                    'idValidationStatus' => 'No Submission Yet',
                ],
            ],
            'returning' => true,
        ])->assertOk()
            ->assertJsonPath('data.0.status', 'No Submission Yet')
            ->assertJsonPath('data.0.saVerificationStatus', 'No Submission Yet')
            ->assertJsonPath('data.0.idValidationStatus', 'No Submission Yet');

        // Simulate legacy client submitting with 'Pending' statuses
        $updRes = $this->postJson('/api/db/query', [
            'table' => 'student_grantees',
            'action' => 'update',
            'filters' => [
                ['type' => 'eq', 'column' => 'uid', 'value' => $uid],
            ],
            'payload' => [
                'status' => 'Pending',
                'saNumber' => '1234567890',
                'saVerificationStatus' => 'Pending',
                'idValidationStatus' => 'Pending',
                'submissionPdfUrl' => 'https://example.com/id_packet.pdf',
                'atmCardUrl' => 'https://example.com/atm.jpg',
                'submittedAt' => $now,
                'requiresResubmission' => false,
                'documents' => [
                    'saNumber' => '1234567890',
                    'saVerificationStatus' => 'Pending',
                    'idValidationStatus' => 'Pending',
                    'submissionPdfUrl' => 'https://example.com/id_packet.pdf',
                    'corUrl' => 'https://example.com/cor.pdf',
                ],
            ],
            'returning' => true,
        ])->assertOk()->assertJsonPath('error', null);

        $updRes->assertJsonPath('data.0.status', 'Verified')
            ->assertJsonPath('data.0.saVerificationStatus', 'Verified')
            ->assertJsonPath('data.0.idValidationStatus', 'Verified')
            ->assertJsonPath('data.0.documents.saVerificationStatus', 'Verified')
            ->assertJsonPath('data.0.documents.idValidationStatus', 'Verified')
            ->assertJsonPath('data.0.documents.saAdminConfirmed', false)
            ->assertJsonPath('data.0.documents.idAdminConfirmed', false);
    }

    public function test_admin_can_confirm_submitted_sa_and_id_information_as_correct(): void
    {
        $uid = (string) Str::uuid();
        $now = now()->utc()->toIso8601String();

        $this->postJson('/api/db/query', [
            'table' => 'student_grantees',
            'action' => 'insert',
            'payload' => [
                'uid' => $uid,
                'student_no' => '2026302222',
                'full_name' => 'REYES, JOSE',
                'status' => 'Verified',
                'saNumber' => '9876543210',
                'saVerificationStatus' => 'Verified',
                'idValidationStatus' => 'Verified',
                'submissionPdfUrl' => 'https://example.com/id.pdf',
                'submittedAt' => $now,
                'documents' => [
                    'saVerificationStatus' => 'Verified',
                    'idValidationStatus' => 'Verified',
                    'saAdminConfirmed' => false,
                    'idAdminConfirmed' => false,
                ],
            ],
            'returning' => true,
        ])->assertOk();

        // Admin confirms SA information is correct
        $confirmSaRes = $this->postJson('/api/db/query', [
            'table' => 'student_grantees',
            'action' => 'update',
            'filters' => [
                ['type' => 'eq', 'column' => 'uid', 'value' => $uid],
            ],
            'payload' => [
                'status' => 'Verified',
                'saVerificationStatus' => 'Verified',
                'documents' => [
                    'saVerificationStatus' => 'Verified',
                    'idValidationStatus' => 'Verified',
                    'saAdminConfirmed' => true,
                    'saConfirmedAt' => $now,
                    'saConfirmedBy' => 'Super Admin',
                    'idAdminConfirmed' => false,
                ],
                'adminRemarks' => 'SA Account and name match ATM card proof.',
                'requiresResubmission' => false,
            ],
            'returning' => true,
        ])->assertOk();

        $confirmSaRes->assertJsonPath('data.0.saVerificationStatus', 'Verified')
            ->assertJsonPath('data.0.documents.saAdminConfirmed', true)
            ->assertJsonPath('data.0.documents.saConfirmedBy', 'Super Admin')
            ->assertJsonPath('data.0.documents.idAdminConfirmed', false);

        // Admin confirms ID information is correct
        $confirmIdRes = $this->postJson('/api/db/query', [
            'table' => 'student_grantees',
            'action' => 'update',
            'filters' => [
                ['type' => 'eq', 'column' => 'uid', 'value' => $uid],
            ],
            'payload' => [
                'status' => 'Verified',
                'idValidationStatus' => 'Verified',
                'documents' => [
                    'saVerificationStatus' => 'Verified',
                    'idValidationStatus' => 'Verified',
                    'saAdminConfirmed' => true,
                    'saConfirmedAt' => $now,
                    'saConfirmedBy' => 'Super Admin',
                    'idAdminConfirmed' => true,
                    'idConfirmedAt' => $now,
                    'idConfirmedBy' => 'Super Admin',
                ],
                'adminRemarks' => 'ID and COR verified correct.',
                'requiresResubmission' => false,
            ],
            'returning' => true,
        ])->assertOk();

        $confirmIdRes->assertJsonPath('data.0.idValidationStatus', 'Verified')
            ->assertJsonPath('data.0.documents.saAdminConfirmed', true)
            ->assertJsonPath('data.0.documents.idAdminConfirmed', true)
            ->assertJsonPath('data.0.documents.idConfirmedBy', 'Super Admin');
    }

    public function test_explicit_missing_or_rejected_status_is_preserved_and_not_overridden(): void
    {
        $uid = (string) Str::uuid();
        $now = now()->utc()->toIso8601String();

        $this->postJson('/api/db/query', [
            'table' => 'student_grantees',
            'action' => 'insert',
            'payload' => [
                'uid' => $uid,
                'student_no' => '2026303333',
                'full_name' => 'CRUZ, ANA',
                'status' => 'Verified',
                'saNumber' => '1122334455',
                'saVerificationStatus' => 'Verified',
                'idValidationStatus' => 'Verified',
                'submissionPdfUrl' => 'https://example.com/id.pdf',
                'submittedAt' => $now,
                'documents' => [
                    'saVerificationStatus' => 'Verified',
                    'idValidationStatus' => 'Verified',
                ],
            ],
        ])->assertOk();

        // Admin requests resubmission (Missing) on SA
        $missingRes = $this->postJson('/api/db/query', [
            'table' => 'student_grantees',
            'action' => 'update',
            'filters' => [
                ['type' => 'eq', 'column' => 'uid', 'value' => $uid],
            ],
            'payload' => [
                'status' => 'Missing Documents',
                'saVerificationStatus' => 'Missing',
                'requiresResubmission' => true,
                'adminRemarks' => 'Blurred ATM photo',
                'documents' => [
                    'saVerificationStatus' => 'Missing',
                    'saAdminConfirmed' => false,
                    'idValidationStatus' => 'Verified',
                ],
            ],
            'returning' => true,
        ])->assertOk();

        $missingRes->assertJsonPath('data.0.status', 'Missing Documents')
            ->assertJsonPath('data.0.saVerificationStatus', 'Missing')
            ->assertJsonPath('data.0.requiresResubmission', true);
    }

    public function test_rest_update_student_endpoint_also_auto_verifies_pending_submission(): void
    {
        $uid = (string) Str::uuid();
        $now = now()->utc()->toIso8601String();

        DB::table('student_grantees')->insert([
            'id' => $uid,
            'uid' => $uid,
            'student_no' => '2026304444',
            'full_name' => 'GARCIA, PAOLO',
            'status' => 'No Submission Yet',
            'sa_verification_status' => 'No Submission Yet',
            'id_validation_status' => 'No Submission Yet',
        ]);

        $res = $this->putJson("/api/students/{$uid}", [
            'status' => 'Pending',
            'saNumber' => '5544332211',
            'saVerificationStatus' => 'Pending',
            'idValidationStatus' => 'Pending',
            'submissionPdfUrl' => 'https://example.com/doc.pdf',
            'submittedAt' => $now,
            'documents' => [
                'saVerificationStatus' => 'Pending',
                'idValidationStatus' => 'Pending',
                'corUrl' => 'https://example.com/cor.pdf',
            ],
        ])->assertOk();

        $res->assertJsonPath('data.status', 'Verified')
            ->assertJsonPath('data.saVerificationStatus', 'Verified')
            ->assertJsonPath('data.idValidationStatus', 'Verified');
    }
}
