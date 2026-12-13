<?php

namespace App\Services;

use Illuminate\Http\Client\PendingRequest;
use Illuminate\Support\Facades\Http;

class HttpHelper
{
    public static function client(int $timeoutSeconds = 10): PendingRequest
    {
        $caBundle = config('scholardoc.ca_bundle');
        $options = [];
        if ($caBundle && file_exists($caBundle)) {
            $options['verify'] = $caBundle;
        }

        return Http::withOptions($options)->timeout($timeoutSeconds);
    }
}
