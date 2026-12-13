<?php

use App\Http\Controllers\Api\AuthCompatController;
use App\Http\Controllers\Api\CompatDbController;
use App\Http\Controllers\Api\DocumentOcrController;
use App\Http\Controllers\Api\GranteeNotificationController;
use App\Http\Controllers\Api\NotificationController;
use App\Http\Controllers\Api\OtpAuthController;
use App\Http\Controllers\Api\ScholarResourceController;
use App\Http\Controllers\Api\SettingsController;
use App\Http\Controllers\Api\SmsController;
use App\Http\Controllers\WebPortalController;
use Illuminate\Support\Facades\Route;

// ── Health & APK Download ──────────────────────────────────────────────────
Route::any('/ping', fn () => response()->json(['ok' => true, 'ts' => (int) round(microtime(true) * 1000)]));
Route::any('/download-apk', [WebPortalController::class, 'downloadApk']);

// ── Public Landing & Stats ─────────────────────────────────────────────────
Route::get('/public/stats', [SettingsController::class, 'publicStats']);
Route::get('/stats/active-scholars', [SettingsController::class, 'publicStats']);
Route::get('/public/scholarships', [SettingsController::class, 'publicScholarships']);
Route::get('/scholarships/public', [SettingsController::class, 'publicScholarships']);

// ── System Settings, Academic Term, Appearance & Banners ───────────────────
Route::get('/academic-term/current', [SettingsController::class, 'currentAcademicTerm']);
Route::post('/academic-term/update', [SettingsController::class, 'updateAcademicTerm']);

Route::get('/appearance', [SettingsController::class, 'getAppearance']);
Route::post('/appearance', [SettingsController::class, 'updateAppearance']);

Route::get('/banners', [SettingsController::class, 'getBanners']);
Route::post('/banners', [SettingsController::class, 'createBanner']);
Route::match(['post', 'put'], '/banners/update', [SettingsController::class, 'updateBanner']);
Route::put('/banners/{id}', [SettingsController::class, 'updateBanner']);
Route::match(['post', 'delete'], '/banners/delete', [SettingsController::class, 'deleteBanner']);
Route::delete('/banners/{id}', [SettingsController::class, 'deleteBanner']);
Route::post('/banners/reorder', [SettingsController::class, 'reorderBanners']);
Route::post('/banners/reset', [SettingsController::class, 'resetBanners']);

Route::get('/settings/notification-preferences', [SettingsController::class, 'getNotificationPreferences']);
Route::put('/settings/notification-preferences', [SettingsController::class, 'updateNotificationPreferences']);
Route::post('/settings/notification-preferences', [SettingsController::class, 'updateNotificationPreferences']);

// ── Web Compatibility DB & Realtime Layer ──────────────────────────────────
Route::post('/db/query', [CompatDbController::class, 'query']);
Route::get('/realtime/changes', [CompatDbController::class, 'realtimeChanges']);

// ── Auth (Web Compat + Flutter REST + OTP Flows) ───────────────────────────
Route::prefix('auth')->group(function () {
    // Web /js/laravel-client.js Supabase Auth drop-in endpoints
    Route::post('/compat/signin', [AuthCompatController::class, 'signIn']);
    Route::post('/compat/signup', [AuthCompatController::class, 'signUp']);
    Route::get('/compat/user', [AuthCompatController::class, 'user']);
    Route::put('/compat/user', [AuthCompatController::class, 'updateUser']);
    Route::post('/compat/signout', [AuthCompatController::class, 'signOut']);

    // Flutter clean auth endpoints
    Route::post('/admin-login', [AuthCompatController::class, 'adminLogin']);
    Route::post('/register', [AuthCompatController::class, 'registerStudent']);
    Route::get('/me', [AuthCompatController::class, 'user']);
    Route::post('/logout', [AuthCompatController::class, 'signOut']);
    Route::post('/password-change/update', [AuthCompatController::class, 'updateStudentPassword']);

    // First-login & Grantee Eligibility OTP flows (shared by Web & Flutter)
    Route::post('/validate-grantee', [OtpAuthController::class, 'validateGrantee']);
    Route::post('/student-login', [OtpAuthController::class, 'studentLogin']);
    Route::post('/otp/verify', [OtpAuthController::class, 'verifyFirstLoginOtp']);
    Route::post('/otp/resend', [OtpAuthController::class, 'resendFirstLoginOtp']);
    Route::post('/otp/send', [OtpAuthController::class, 'resendFirstLoginOtp']);
    Route::match(['get', 'post'], '/otp/delivery-status', [OtpAuthController::class, 'firstLoginDeliveryStatus']);
    Route::post('/otp/reset-first-login', [OtpAuthController::class, 'resetFirstLogin']);
    Route::match(['get', 'post'], '/otp/status', [OtpAuthController::class, 'firstLoginStatus']);

    // Password Change OTP flows
    Route::match(['get', 'post'], '/password-change/otp/channels', [OtpAuthController::class, 'passwordChangeChannels']);
    Route::post('/password-change/otp/send', [OtpAuthController::class, 'passwordChangeSend']);
    Route::match(['get', 'post'], '/password-change/otp/delivery-status', [OtpAuthController::class, 'passwordChangeDeliveryStatus']);
    Route::post('/password-change/otp/verify', [OtpAuthController::class, 'passwordChangeVerify']);
    Route::post('/password-change/otp/validate', [OtpAuthController::class, 'passwordChangeValidate']);

    // Forgot Password OTP & Reset flows
    Route::match(['get', 'post'], '/forgot-password/otp/channels', [OtpAuthController::class, 'forgotPasswordChannels']);
    Route::post('/forgot-password/otp/send', [OtpAuthController::class, 'forgotPasswordSend']);
    Route::match(['get', 'post'], '/forgot-password/otp/delivery-status', [OtpAuthController::class, 'forgotPasswordDeliveryStatus']);
    Route::post('/forgot-password/otp/verify', [OtpAuthController::class, 'forgotPasswordVerify']);
    Route::post('/forgot-password/reset', [OtpAuthController::class, 'forgotPasswordReset']);
});

// ── Document AI / OCR ──────────────────────────────────────────────────────
Route::prefix('document-ai')->group(function () {
    Route::post('/scan-sticker', [DocumentOcrController::class, 'scanSticker']);
    Route::post('/scan-front-id', [DocumentOcrController::class, 'scanFrontId']);
    Route::post('/scan-back-id', [DocumentOcrController::class, 'scanBackId']);
    Route::post('/scan-atm-proof', [DocumentOcrController::class, 'scanAtmProof']);
    Route::post('/scan-cor', [DocumentOcrController::class, 'scanCor']);
});

// ── SMS (Semaphore) ────────────────────────────────────────────────────────
Route::prefix('sms')->group(function () {
    Route::get('/account', [SmsController::class, 'account']);
    Route::post('/send', [SmsController::class, 'send']);
    Route::post('/batch', [SmsController::class, 'batch']);
    Route::post('/broadcast', [SmsController::class, 'broadcast']);
    Route::get('/logs', [SmsController::class, 'logs']);
    Route::match(['get', 'post'], '/poll-watcher', [SmsController::class, 'pollWatcher']);
});
Route::match(['get', 'post'], '/cron/sms-watcher', [SmsController::class, 'pollWatcher']);

// ── Grantee Email / SMS Notifications ──────────────────────────────────────
Route::post('/send-grantee-notification', [GranteeNotificationController::class, 'send']);
Route::match(['get', 'post'], '/grantees/poll-watcher', [GranteeNotificationController::class, 'pollWatcher']);
Route::match(['get', 'post'], '/cron/grantee-watcher', [GranteeNotificationController::class, 'pollWatcher']);

// ── Notifications, Broadcasts & FCM Tokens ─────────────────────────────────
Route::post('/notifications/broadcast-announcement', [NotificationController::class, 'broadcastAnnouncement']);
Route::post('/notifications/push', [NotificationController::class, 'pushSingle']);
Route::post('/announcements/delete', [NotificationController::class, 'deleteAnnouncementLegacy']);

Route::get('/notifications', [NotificationController::class, 'index']);
Route::post('/notifications', [NotificationController::class, 'store']);
Route::patch('/notifications/read-all', [NotificationController::class, 'markAllRead']);
Route::patch('/notifications/{id}/read', [NotificationController::class, 'markRead']);
Route::delete('/notifications/missing-requirements', [NotificationController::class, 'destroyMissingRequirements']);
Route::delete('/notifications/{id}', [NotificationController::class, 'destroy']);
Route::delete('/notifications', [NotificationController::class, 'destroyAll']);

Route::post('/fcm-tokens', [NotificationController::class, 'upsertFcmToken']);
Route::delete('/fcm-tokens', [NotificationController::class, 'deleteFcmToken']);

// ── Clean REST Resource Endpoints (Flutter & Admin Screens) ────────────────
Route::get('/students', [ScholarResourceController::class, 'listStudents']);
Route::post('/students', [ScholarResourceController::class, 'createStudent']);
Route::post('/students/batch-upsert', [ScholarResourceController::class, 'batchUpsertStudents']);
Route::get('/students/{uid}', [ScholarResourceController::class, 'getStudent']);
Route::put('/students/{uid}', [ScholarResourceController::class, 'updateStudent']);
Route::patch('/students/{uid}', [ScholarResourceController::class, 'updateStudent']);
Route::patch('/students/{uid}/status', [ScholarResourceController::class, 'updateStudent']);
Route::patch('/students/{uid}/id-validation', [ScholarResourceController::class, 'updateStudent']);
Route::patch('/students/{uid}/sa-verification', [ScholarResourceController::class, 'updateStudent']);
Route::post('/students/{uid}/reset-submission', [ScholarResourceController::class, 'resetSubmission']);

Route::post('/admin/maintenance/fix-scholarship-typo', [ScholarResourceController::class, 'fixScholarshipTypo']);

Route::get('/announcements', [ScholarResourceController::class, 'listAnnouncements']);
Route::post('/announcements', [ScholarResourceController::class, 'createAnnouncement']);
Route::get('/announcements/{id}', [ScholarResourceController::class, 'getAnnouncement']);
Route::put('/announcements/{id}', [ScholarResourceController::class, 'updateAnnouncement']);
Route::post('/announcements/{id}/archive', [ScholarResourceController::class, 'archiveAnnouncement']);
Route::delete('/announcements/{id}', [ScholarResourceController::class, 'deleteAnnouncement']);

Route::get('/scholarships', [ScholarResourceController::class, 'listScholarships']);
Route::post('/scholarships', [ScholarResourceController::class, 'createScholarship']);
Route::post('/scholarships/reset-requirements', [ScholarResourceController::class, 'resetScholarshipRequirements']);
Route::post('/scholarships/fix-typo', [ScholarResourceController::class, 'fixScholarshipTypo']);
Route::get('/scholarships/{id}', [ScholarResourceController::class, 'getScholarship']);
Route::put('/scholarships/{id}', [ScholarResourceController::class, 'updateScholarship']);
Route::delete('/scholarships/{id}', [ScholarResourceController::class, 'deleteScholarship']);

Route::get('/audit-logs', [ScholarResourceController::class, 'listAuditLogs']);
Route::post('/audit-logs', [ScholarResourceController::class, 'createAuditLog']);

Route::get('/reports', [ScholarResourceController::class, 'listReports']);
Route::post('/reports', [ScholarResourceController::class, 'createReport']);
Route::get('/reports/institutional-stats', [ScholarResourceController::class, 'institutionalStats']);
Route::get('/reports/throughput', [ScholarResourceController::class, 'throughput']);
Route::get('/reports/monthly-trend', [ScholarResourceController::class, 'monthlyTrend']);

Route::post('/presence/heartbeat', [ScholarResourceController::class, 'presenceHeartbeat']);
Route::post('/presence/offline', [ScholarResourceController::class, 'presenceOffline']);
