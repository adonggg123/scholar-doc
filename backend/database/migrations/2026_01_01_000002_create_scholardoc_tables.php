<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        // 1. Admins (Registrar & Super Admin)
        Schema::create('admins', function (Blueprint $table) {
            $table->uuid('uid')->primary();
            $table->string('email', 191)->unique();
            $table->string('username', 191)->nullable()->index();
            $table->string('role', 50)->default('Admin');
            $table->timestamps();
        });

        // 2. Unified Student Grantees (canonical student table for Web & Flutter)
        Schema::create('student_grantees', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->char('uid', 36)->nullable()->index();
            $table->string('student_no', 64)->unique();
            $table->string('full_name', 191)->default('');
            $table->string('first_name', 120)->nullable();
            $table->string('last_name', 120)->nullable();
            $table->string('program_name', 191)->nullable();
            $table->string('year_level', 64)->nullable();
            $table->string('section', 64)->nullable();
            $table->string('date_of_birth', 64)->nullable();
            $table->integer('age')->nullable();
            $table->string('gender', 32)->nullable();
            $table->string('civil_status', 64)->nullable()->default('Single');
            $table->string('religion', 128)->nullable();
            $table->string('mobile_number', 64)->nullable();
            $table->string('email_address', 191)->nullable()->index();
            $table->string('father_full_name', 191)->nullable();
            $table->string('father_occupation', 191)->nullable();
            $table->string('mother_full_name', 191)->nullable();
            $table->string('mother_occupation', 191)->nullable();
            $table->string('status', 64)->nullable()->default('Enrolled')->index();
            $table->string('scholarship_name', 128)->nullable()->default('CHED TES');
            $table->string('scholarship_id', 64)->nullable();
            $table->string('year_became_scholar', 32)->nullable();
            $table->string('payouts_received', 32)->nullable();
            $table->string('role', 32)->nullable()->default('student');
            $table->string('sa_number', 128)->nullable();
            $table->text('submission_pdf_url')->nullable();
            $table->string('submission_pdf_name', 191)->nullable();
            $table->text('id_front_url')->nullable();
            $table->text('id_back_url')->nullable();
            $table->text('atm_card_url')->nullable();
            $table->string('atm_card_file_name', 191)->nullable();
            $table->text('deposit_slip_url')->nullable();
            $table->string('deposit_slip_file_name', 191)->nullable();
            $table->string('atm_proof_type', 64)->nullable();
            $table->text('cor_url')->nullable();
            $table->string('cor_file_name', 191)->nullable();
            $table->boolean('pdf_verified')->default(false);
            $table->string('academic_year', 64)->nullable();
            $table->string('semester', 64)->nullable();
            $table->boolean('sticker_validated')->default(false);
            $table->timestamp('submitted_at')->nullable();
            $table->boolean('requires_resubmission')->default(false);
            $table->text('admin_remarks')->nullable();
            $table->string('id_validation_status', 64)->nullable();
            $table->string('sa_verification_status', 64)->nullable();
            $table->text('profile_picture_url')->nullable();
            $table->boolean('is_online')->default(false);
            $table->timestamp('last_seen')->nullable();
            $table->longText('documents')->nullable();
            $table->longText('family_details')->nullable();
            $table->timestamp('email_sent_at')->nullable();
            $table->string('email_status', 64)->nullable()->default('pending');
            $table->string('email_sent_to', 191)->nullable();
            $table->text('email_error')->nullable();
            $table->timestamp('sms_sent_at')->nullable();
            $table->string('sms_status', 64)->nullable()->default('pending');
            $table->string('sms_sent_to', 64)->nullable();
            $table->text('sms_error')->nullable();
            $table->string('sms_message_id', 128)->nullable();
            $table->timestamp('created_at')->nullable();
            $table->timestamp('updated_at')->nullable();
        });

        // 3. School Students (Registrar master enrollment registry)
        Schema::create('school_students', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->string('student_no', 64)->unique();
            $table->string('full_name', 191)->default('');
            $table->string('program_name', 191)->nullable();
            $table->string('year_level', 64)->nullable();
            $table->string('date_of_birth', 64)->nullable();
            $table->integer('age')->nullable();
            $table->string('gender', 32)->nullable();
            $table->string('civil_status', 64)->nullable();
            $table->string('religion', 128)->nullable();
            $table->string('mobile_number', 64)->nullable();
            $table->string('email_address', 191)->nullable();
            $table->string('father_full_name', 191)->nullable();
            $table->string('father_occupation', 191)->nullable();
            $table->string('mother_full_name', 191)->nullable();
            $table->string('mother_occupation', 191)->nullable();
            $table->string('scholarship_name', 128)->nullable();
            $table->string('academic_year', 64)->nullable()->index();
            $table->string('semester', 64)->nullable();
            $table->timestamp('created_at')->nullable();
            $table->timestamp('updated_at')->nullable();
        });

        // 4. New Grantees Masterlist
        Schema::create('new_grantees_masterlist', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->string('student_id', 64)->nullable()->index();
            $table->string('last_name', 191)->nullable();
            $table->string('first_name', 191)->nullable();
            $table->string('middle_name', 191)->nullable()->default('');
            $table->string('name', 191)->default('');
            $table->string('course', 191)->nullable();
            $table->string('batch', 64)->nullable();
            $table->string('academic_year', 64)->nullable();
            $table->string('semester', 64)->nullable();
            $table->string('scholarship_name', 128)->nullable();
            $table->timestamp('created_at')->nullable();
            $table->timestamp('updated_at')->nullable();
        });

        // 5. Scholar Masterlist (continuing / historical masterlist)
        Schema::create('scholar_masterlist', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->string('student_id', 64)->nullable()->index();
            $table->string('last_name', 191)->nullable();
            $table->string('first_name', 191)->nullable();
            $table->string('middle_name', 191)->nullable()->default('');
            $table->string('name', 191)->default('');
            $table->string('course', 191)->nullable();
            $table->string('batch', 64)->nullable();
            $table->string('academic_year', 64)->nullable();
            $table->string('semester', 64)->nullable();
            $table->string('scholarship_name', 128)->nullable();
            $table->timestamp('created_at')->nullable();
            $table->timestamp('updated_at')->nullable();
        });

        // 6. Non-Qualified Masterlist
        Schema::create('non_qualified_masterlist', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->string('last_name', 191)->default('');
            $table->string('first_name', 191)->default('');
            $table->string('middle_name', 191)->nullable()->default('');
            $table->string('name', 191)->default('');
            $table->string('batch', 64)->nullable()->default('Batch 1');
            $table->string('reason', 191)->nullable()->default('Non-Qualified');
            $table->timestamp('created_at')->nullable();
            $table->timestamp('updated_at')->nullable();
        });

        // 7. CHED Annex 5 - Form 2 (Enrolled / Qualified Grantees for Billing)
        Schema::create('annex_form_2', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->string('control_number', 64)->nullable();
            $table->string('student_number', 64)->nullable()->index();
            $table->string('tes_application_number', 128)->nullable()->default('N/A');
            $table->string('last_name', 191)->default('');
            $table->string('given_name', 191)->default('');
            $table->string('middle_initial', 32)->nullable()->default('');
            $table->string('sex_at_birth', 16)->nullable()->default('M');
            $table->string('birthdate', 64)->nullable();
            $table->string('degree_program', 191)->nullable();
            $table->string('year_level', 32)->nullable()->default('1');
            $table->string('email_address', 191)->nullable();
            $table->string('phone_number', 64)->nullable();
            $table->string('tes_batch', 64)->nullable()->default('1')->index();
            $table->decimal('tes_amount', 12, 2)->default(10000.00);
            $table->decimal('pwd_amount', 12, 2)->default(0.00);
            $table->decimal('total_amount', 12, 2)->default(10000.00);
            $table->string('academic_year', 64)->nullable()->default('2026-2027');
            $table->string('semester', 64)->nullable()->default('1st Semester');
            $table->string('hei_name', 191)->nullable()->default('USTP Oroquieta');
            $table->string('hei_campus', 191)->nullable()->default('Oroquieta Campus');
            $table->timestamp('created_at')->nullable();
            $table->timestamp('updated_at')->nullable();

            $table->index(['academic_year', 'semester'], 'annex2_ay_sem_idx');
        });

        // 8. CHED Annex 5 - Form 3 (Not Included / Special Status Grantees)
        Schema::create('annex_form_3', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->string('control_number', 64)->nullable();
            $table->string('student_number', 64)->nullable()->index();
            $table->string('tes_application_number', 128)->nullable()->default('N/A');
            $table->string('last_name', 191)->default('');
            $table->string('given_name', 191)->default('');
            $table->string('middle_initial', 32)->nullable()->default('');
            $table->string('sex_at_birth', 16)->nullable()->default('M');
            $table->string('birthdate', 64)->nullable();
            $table->string('degree_program', 191)->nullable();
            $table->string('year_level', 32)->nullable()->default('1');
            $table->string('status', 64)->default('Not enrolled')->index();
            $table->text('remarks')->nullable();
            $table->string('academic_year', 64)->nullable()->default('2026-2027');
            $table->string('semester', 64)->nullable()->default('1st Semester');
            $table->string('hei_name', 191)->nullable()->default('USTP Oroquieta');
            $table->string('hei_campus', 191)->nullable()->default('Oroquieta Campus');
            $table->timestamp('created_at')->nullable();
            $table->timestamp('updated_at')->nullable();

            $table->index(['academic_year', 'semester'], 'annex3_ay_sem_idx');
        });

        // 9. Announcements
        Schema::create('announcements', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->string('title', 255);
            $table->longText('content');
            $table->string('type', 64)->default('General');
            $table->boolean('isActive')->default(true)->index();
            $table->timestamp('createdAt')->nullable();
            $table->boolean('push_sent')->default(false);
            $table->timestamp('push_sent_at')->nullable();
            $table->boolean('sms_sent')->default(false);
            $table->timestamp('sms_sent_at')->nullable();
        });

        // 10. Notifications (student, admin, superadmin, and system registry entries)
        Schema::create('notifications', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->string('studentId', 191)->index();
            $table->string('title', 255)->default('');
            $table->longText('message')->nullable();
            $table->string('type', 64)->default('info');
            $table->boolean('isRead')->default(false);
            $table->timestamp('timestamp')->nullable()->index();
            $table->string('announcementId', 64)->nullable()->index();
        });

        // 11. Scholarships
        Schema::create('scholarships', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->string('name', 191);
            $table->text('description')->nullable();
            $table->longText('requiredDocuments')->nullable();
            $table->boolean('isActive')->default(true)->index();
            $table->timestamps();
        });

        // 12. Audit Logs
        Schema::create('audit_logs', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->text('action');
            $table->string('userName', 191)->nullable();
            $table->string('adminId', 64)->nullable();
            $table->string('adminName', 191)->nullable();
            $table->string('targetUser', 191)->nullable();
            $table->string('role', 64)->nullable();
            $table->string('studentId', 191)->nullable()->index();
            $table->string('ipAddress', 64)->nullable();
            $table->timestamp('timestamp')->nullable()->index();
        });

        // 13. Reports
        Schema::create('reports', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->string('title', 255);
            $table->string('fileName', 255)->nullable();
            $table->string('status', 64)->default('Generated');
            $table->timestamp('createdAt')->nullable();
        });

        // 14. System Settings (academic term, notification preferences, appearance, banners)
        Schema::create('system_settings', function (Blueprint $table) {
            $table->string('key', 191)->primary();
            $table->longText('value')->nullable();
            $table->timestamps();
        });

        // 15. SMS Logs (Semaphore audit trail)
        Schema::create('sms_logs', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->string('student_id', 64)->nullable()->index();
            $table->string('grantee_uid', 64)->nullable();
            $table->string('recipient_phone', 64);
            $table->text('message');
            $table->string('event_type', 64)->default('general');
            $table->string('status', 32)->default('queued');
            $table->string('semaphore_message_id', 128)->nullable();
            $table->string('network', 64)->nullable();
            $table->text('error_message')->nullable();
            $table->timestamp('sent_at')->nullable()->index();
            $table->timestamp('created_at')->nullable();
        });

        // 16. Grantee Email Logs (Gmail SMTP audit trail)
        Schema::create('grantee_email_logs', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->string('student_id', 64)->nullable()->index();
            $table->string('grantee_uid', 64)->nullable();
            $table->string('recipient_email', 191);
            $table->string('scholarship_name', 191)->nullable();
            $table->string('status', 32)->default('sent');
            $table->text('error_message')->nullable();
            $table->timestamp('sent_at')->nullable()->index();
            $table->timestamp('created_at')->nullable();
        });

        // 17. User FCM Tokens (Firebase push device tokens)
        Schema::create('user_fcm_tokens', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->string('user_id', 64)->index();
            $table->string('student_id', 64)->nullable()->index();
            $table->string('fcm_token', 512);
            $table->char('token_hash', 64)->unique();
            $table->string('device_type', 32)->default('android');
            $table->timestamps();
        });

        // 18. OTP Sessions (persistent MySQL OTP storage across restarts)
        Schema::create('otp_sessions', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->string('purpose', 64)->index();
            $table->string('student_id', 64)->index();
            $table->string('grantee_uid', 64)->nullable();
            $table->string('challenge_id', 64)->unique();
            $table->string('channel', 16)->default('sms');
            $table->string('otp_hash', 64);
            $table->longText('valid_hashes')->nullable();
            $table->unsignedTinyInteger('attempts')->default(0);
            $table->unsignedSmallInteger('resend_count')->default(1);
            $table->timestamp('resend_window_start')->nullable();
            $table->timestamp('sms_last_sent_at')->nullable();
            $table->timestamp('email_last_sent_at')->nullable();
            $table->string('delivery_status', 32)->default('sending');
            $table->text('delivery_message')->nullable();
            $table->text('delivery_error')->nullable();
            $table->integer('delivery_latency_ms')->nullable();
            $table->string('masked_phone', 64)->nullable();
            $table->string('masked_email', 191)->nullable();
            $table->timestamp('expires_at')->nullable()->index();
            $table->timestamp('consumed_at')->nullable();
            $table->timestamps();

            $table->index(['purpose', 'student_id'], 'otp_purpose_student_idx');
        });

        // 19. Realtime Events (for Web & Mobile live updates)
        Schema::create('realtime_events', function (Blueprint $table) {
            $table->id();
            $table->string('table_name', 64)->index();
            $table->string('event_type', 16);
            $table->string('record_id', 64)->nullable();
            $table->longText('new_record')->nullable();
            $table->longText('old_record')->nullable();
            $table->timestamp('created_at')->useCurrent()->index();
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('realtime_events');
        Schema::dropIfExists('otp_sessions');
        Schema::dropIfExists('user_fcm_tokens');
        Schema::dropIfExists('grantee_email_logs');
        Schema::dropIfExists('sms_logs');
        Schema::dropIfExists('system_settings');
        Schema::dropIfExists('reports');
        Schema::dropIfExists('audit_logs');
        Schema::dropIfExists('scholarships');
        Schema::dropIfExists('notifications');
        Schema::dropIfExists('announcements');
        Schema::dropIfExists('annex_form_3');
        Schema::dropIfExists('annex_form_2');
        Schema::dropIfExists('non_qualified_masterlist');
        Schema::dropIfExists('scholar_masterlist');
        Schema::dropIfExists('new_grantees_masterlist');
        Schema::dropIfExists('school_students');
        Schema::dropIfExists('student_grantees');
        Schema::dropIfExists('admins');
    }
};
