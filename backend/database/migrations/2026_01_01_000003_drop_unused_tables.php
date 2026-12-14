<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        // Unused Laravel default tables (app uses CACHE_STORE=file, QUEUE_CONNECTION=sync, SESSION_DRIVER=file, and OTP recovery via otp_sessions)
        Schema::dropIfExists('cache');
        Schema::dropIfExists('cache_locks');
        Schema::dropIfExists('jobs');
        Schema::dropIfExists('job_batches');
        Schema::dropIfExists('failed_jobs');
        Schema::dropIfExists('sessions');
        Schema::dropIfExists('password_reset_tokens');

        // Unused legacy masterlist tables not present in Supabase
        Schema::dropIfExists('scholar_masterlist');
        Schema::dropIfExists('non_qualified_masterlist');
    }

    public function down(): void
    {
        // Intentionally left empty; unused tables do not need restoration.
    }
};
