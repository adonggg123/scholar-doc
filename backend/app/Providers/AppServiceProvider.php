<?php

namespace App\Providers;

use Illuminate\Support\Facades\Schema;
use Illuminate\Support\ServiceProvider;

class AppServiceProvider extends ServiceProvider
{
    public function register(): void
    {
        //
    }

    public function boot(): void
    {
        // Ensure compatibility with XAMPP MariaDB 10.4 utf8mb4 index length limit (767 bytes)
        Schema::defaultStringLength(191);
    }
}
