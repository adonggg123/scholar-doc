<?php

use App\Http\Controllers\WebPortalController;
use Illuminate\Support\Facades\Route;

// Direct APK downloads
Route::any('/download/apk', [WebPortalController::class, 'downloadApk']);
Route::any('/download/ScholarDoc.apk', [WebPortalController::class, 'downloadApk']);

// Serve ScholarDoc web portals (landing, login, otp, download, student_web, admin_web, superadmin_web, assets)
Route::get('/', [WebPortalController::class, 'serve']);
Route::get('/{any}', [WebPortalController::class, 'serve'])
    ->where('any', '^(?!api(?:/|$)|up$).*$');
