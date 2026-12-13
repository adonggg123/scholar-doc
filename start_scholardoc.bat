@echo off
title ScholarDoc - Laravel + MySQL Server
echo =======================================================
echo   ScholarDoc Unified Web ^& Mobile Backend (Laravel)
echo =======================================================
echo   Make sure Apache ^& MySQL are STARTED in XAMPP!
echo.
echo   Landing Page:       http://localhost:8080/
echo   Unified Login:      http://localhost:8080/login.html
echo   Student Portal:     http://localhost:8080/student
echo   Admin Portal:       http://localhost:8080/admin
echo   Super Admin Portal: http://localhost:8080/superadmin
echo   phpMyAdmin (MySQL): http://localhost/phpmyadmin
echo =======================================================
echo.
cd /d "%~dp0backend"
php artisan serve --host=0.0.0.0 --port=8080
pause
