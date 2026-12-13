<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Foundation\Auth\User as Authenticatable;
use Illuminate\Notifications\Notifiable;
use Laravel\Sanctum\HasApiTokens;

class User extends Authenticatable
{
    use HasApiTokens, HasFactory, HasUuids, Notifiable;

    public $incrementing = false;
    protected $keyType = 'string';

    protected $fillable = [
        'id',
        'name',
        'email',
        'username',
        'student_no',
        'role',
        'password',
        'user_metadata',
        'email_verified_at',
    ];

    protected $hidden = [
        'password',
        'remember_token',
    ];

    protected function casts(): array
    {
        return [
            'email_verified_at' => 'datetime',
            'password' => 'hashed',
            'user_metadata' => 'array',
        ];
    }

    public function toCompatUser(): array
    {
        $meta = is_array($this->user_metadata) ? $this->user_metadata : [];
        if ($this->role && !isset($meta['role'])) {
            $meta['role'] = $this->role;
        }
        if ($this->username && !isset($meta['username'])) {
            $meta['username'] = $this->username;
        }
        if ($this->student_no && !isset($meta['student_no'])) {
            $meta['student_no'] = $this->student_no;
        }
        if ($this->name && !isset($meta['full_name'])) {
            $meta['full_name'] = $this->name;
        }

        return [
            'id' => (string) $this->id,
            'uid' => (string) $this->id,
            'email' => $this->email,
            'username' => $this->username,
            'student_no' => $this->student_no,
            'role' => $this->role ?? 'Student',
            'user_metadata' => $meta,
            'created_at' => optional($this->created_at)->toIso8601String(),
            'updated_at' => optional($this->updated_at)->toIso8601String(),
        ];
    }
}
