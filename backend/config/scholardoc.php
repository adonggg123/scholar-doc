<?php

return [
    'web_root' => realpath(base_path(env('SCHOLARDOC_WEB_ROOT', '..'))) ?: dirname(base_path()),
    'ca_bundle' => file_exists(storage_path('certs/cacert.pem')) ? storage_path('certs/cacert.pem') : null,
    'app_download_url' => env('APP_DOWNLOAD_URL', 'https://github.com/adonggg123/ScholarDoc_New/releases/download/v1.0.0/ScholarDoc.apk'),
    'release_page_url' => env('APP_RELEASE_PAGE_URL', 'https://github.com/adonggg123/ScholarDoc_New/releases/tag/v1.0.0'),
    'otp_signing_secret' => env('OTP_SIGNING_SECRET', env('APP_KEY', 'scholardoc-otp-signing-secret')),
    'semaphore' => [
        'api_key' => env('SEMAPHORE_API_KEY', ''),
        'sender_name' => env('SEMAPHORE_SENDER_NAME', 'ScholarDoc'),
        'base_url' => 'https://api.semaphore.co/api/v4',
    ],
    'ocr_space' => [
        'keys' => array_values(array_filter(array_map('trim', explode(',', env('OCR_SPACE_API_KEYS', 'K87899142388957,helloworld'))))),
        'endpoint' => 'https://api.ocr.space/parse/image',
    ],
    'firebase' => [
        'project_id' => env('FIREBASE_PROJECT_ID', 'scholardoc-40e03'),
        'service_account_path' => env('FIREBASE_SERVICE_ACCOUNT', dirname(base_path()) . DIRECTORY_SEPARATOR . 'serviceAccountKey.json'),
    ],
    'default_academic_year' => env('SCHOLARDOC_ACADEMIC_YEAR', '2026-2027'),
    'default_semester' => env('SCHOLARDOC_SEMESTER', '1st Semester'),
];
