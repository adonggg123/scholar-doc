<?php

namespace Database\Seeders;

use App\Models\User;
use App\Services\SystemSettingsService;
use Illuminate\Database\Seeder;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Str;

class DatabaseSeeder extends Seeder
{
    public function run(): void
    {
        $now = now()->utc()->format('Y-m-d H:i:s');

        $defaults = [
            [
                'uid' => '113e5862-1fe2-437e-af92-10a1d719180c',
                'email' => 'registrar@scholardoc.com',
                'username' => 'Registrar',
                'role' => 'Admin',
                'password' => 'admin123',
            ],
            [
                'uid' => '30d1c526-034d-4f7b-a539-139464fdb676',
                'email' => 'superadmin@scholardoc.com',
                'username' => 'Super Admin',
                'role' => 'Super Admin',
                'password' => 'superadmin123',
            ],
        ];

        foreach ($defaults as $acc) {
            if (!DB::table('admins')->where('email', $acc['email'])->exists()) {
                DB::table('admins')->insert([
                    'uid' => $acc['uid'],
                    'email' => $acc['email'],
                    'username' => $acc['username'],
                    'role' => $acc['role'],
                    'created_at' => $now,
                    'updated_at' => $now,
                ]);
            }

            if (!User::where('email', $acc['email'])->exists()) {
                User::create([
                    'id' => $acc['uid'],
                    'name' => $acc['username'],
                    'email' => $acc['email'],
                    'username' => $acc['username'],
                    'role' => $acc['role'],
                    'password' => Hash::make($acc['password']),
                    'user_metadata' => [
                        'role' => $acc['role'],
                        'username' => $acc['username'],
                    ],
                ]);
            }
        }

        $settings = app(SystemSettingsService::class);
        if ($settings->getSetting('academic_term') === null) {
            $settings->setSetting('academic_term', [
                'academicYear' => config('scholardoc.default_academic_year', '2026-2027'),
                'academic_year' => config('scholardoc.default_academic_year', '2026-2027'),
                'semester' => config('scholardoc.default_semester', '1st Semester'),
                'updated_at' => now()->utc()->toIso8601String(),
            ]);
        }
        if ($settings->getSetting('notification_preferences') === null) {
            $settings->setSetting('notification_preferences', [
                'email_notifications' => true,
                'sms_alerts' => false,
            ]);
        }
    }
}
