<?php

namespace App\Services;

use Illuminate\Support\Facades\Cache;

class DocumentOcrService
{
    private const MONTH_NAMES = [
        'JAN' => 1, 'JANUARY' => 1, 'ENE' => 1, 'ENERO' => 1,
        'FEB' => 2, 'FEBRUARY' => 2, 'PEB' => 2, 'PEBRERO' => 2,
        'MAR' => 3, 'MARCH' => 3, 'MARSO' => 3,
        'APR' => 4, 'APRIL' => 4, 'ABR' => 4, 'ABRIL' => 4,
        'MAY' => 5, 'MAYO' => 5,
        'JUN' => 6, 'JUNE' => 6, 'HUN' => 6, 'HUNYO' => 6,
        'JUL' => 7, 'JULY' => 7, 'HUL' => 7, 'HULYO' => 7,
        'AUG' => 8, 'AUGUST' => 8, 'AGO' => 8, 'AGOSTO' => 8,
        'SEP' => 9, 'SEPT' => 9, 'SEPTEMBER' => 9, 'SET' => 9, 'SETYEMBRE' => 9,
        'OCT' => 10, 'OCTOBER' => 10, 'OKT' => 10, 'OKTUBRE' => 10,
        'NOV' => 11, 'NOVEMBER' => 11, 'NOB' => 11, 'NOBYEMBRE' => 11,
        'DEC' => 12, 'DECEMBER' => 12, 'DIS' => 12, 'DISYEMBRE' => 12,
    ];

    public function callOcrSpace(string $base64Data, int $engine = 2, bool $isPdf = false, int $timeoutSec = 12): array
    {
        $cleanB64 = preg_replace('/^data:[^;]+;base64,/i', '', trim($base64Data)) ?? '';
        if ($cleanB64 === '') {
            return ['text' => '', 'engine' => "ocrspace_e{$engine}", 'error' => 'Empty payload'];
        }

        $cacheKey = 'ocr_raw_' . hash('sha256', "{$engine}|" . ($isPdf ? 'pdf' : 'img') . '|' . $cleanB64);
        $cached = Cache::get($cacheKey);
        if (is_array($cached)) {
            return array_merge($cached, ['cached' => true]);
        }

        $keys = config('scholardoc.ocr_space.keys', ['K87899142388957', 'helloworld']);
        if (empty($keys)) {
            $keys = ['helloworld'];
        }
        $endpoint = config('scholardoc.ocr_space.endpoint', 'https://api.ocr.space/parse/image');
        $mime = $isPdf ? 'application/pdf' : 'image/jpeg';

        $lastErr = 'OCR failed';
        foreach ($keys as $apiKey) {
            try {
                $form = [
                    'apikey' => $apiKey,
                    'language' => 'eng',
                    'isOverlayRequired' => 'false',
                    'OCREngine' => (string) $engine,
                    'scale' => 'true',
                    'detectOrientation' => 'true',
                    'base64Image' => "data:{$mime};base64,{$cleanB64}",
                ];
                if ($isPdf) {
                    $form['filetype'] = 'PDF';
                }

                $res = HttpHelper::client($timeoutSec)
                    ->withHeaders(['User-Agent' => 'ScholarDoc-OCR/2.0'])
                    ->asForm()
                    ->post($endpoint, $form);

                if (!$res->successful()) {
                    $lastErr = "HTTP {$res->status()}";
                    continue;
                }

                $json = $res->json();
                if (!is_array($json) || !empty($json['IsErroredOnProcessing'])) {
                    $lastErr = is_array($json['ErrorMessage'] ?? null)
                        ? implode('; ', $json['ErrorMessage'])
                        : (string) ($json['ErrorMessage'] ?? 'OCR processing error');
                    continue;
                }

                $parsed = $json['ParsedResults'] ?? [];
                $textParts = [];
                foreach ($parsed as $p) {
                    if (!empty($p['ParsedText'])) {
                        $textParts[] = trim((string) $p['ParsedText']);
                    }
                }
                $text = trim(implode("\n", $textParts));
                $result = ['text' => $text, 'engine' => "ocrspace_e{$engine}", 'cached' => false];
                if ($text !== '') {
                    Cache::put($cacheKey, $result, now()->addMinutes(60));
                }
                return $result;
            } catch (\Throwable $e) {
                $lastErr = $e->getMessage();
            }
        }

        return ['text' => '', 'engine' => "ocrspace_e{$engine}", 'error' => $lastErr, 'cached' => false];
    }

    public function callDocumentOcr(string $base64Image, bool $isSticker = false, ?string $expectedName = null): array
    {
        $pass1 = $this->callOcrSpace($base64Image, 2, false, 12);
        $text = $pass1['text'] ?? '';
        $engine = $pass1['engine'] ?? 'ocrspace_e2';
        $cached = !empty($pass1['cached']);

        $needsPass2 = false;
        if ($isSticker) {
            $hasYear = (bool) preg_match('/(?:202[0-9]|203[0-5])\s*[-–—\/\\\\~_\.\s]+\s*(?:202[0-9]|203[0-5]|\d{2})/i', $text);
            $hasSem = (bool) preg_match('/(?:1\s*st|2\s*nd|first|second|sem(?:ester)?)/i', $text);
            $needsPass2 = !$hasYear || !$hasSem || strlen($text) < 15;
        } else {
            $needsPass2 = strlen($text) < 15;
            if (!$needsPass2 && $expectedName) {
                $check = $this->verifyNameMatch($text, $expectedName);
                if (!$check['matches']) {
                    $needsPass2 = true;
                }
            }
        }

        if ($needsPass2) {
            $pass2 = $this->callOcrSpace($base64Image, 1, false, 12);
            if (!empty($pass2['text'])) {
                $text = trim($text . "\n" . $pass2['text']);
                $engine = 'ocrspace_e2+e1';
                $cached = $cached && !empty($pass2['cached']);
            }
        }

        return ['text' => $text, 'engine' => $engine, 'cached' => $cached];
    }

    public function cleanOcrGlyphs(string $str): string
    {
        $s = strtoupper($str);
        $s = str_replace(['Ñ', 'ñ'], 'N', $s);
        $s = str_replace(['VV', 'RN'], ['W', 'M'], $s);
        $s = preg_replace('/[0]/', 'O', $s) ?? $s;
        $s = preg_replace('/[1|!]/', 'I', $s) ?? $s;
        $s = preg_replace('/[5\$]/', 'S', $s) ?? $s;
        $s = preg_replace('/8/', 'B', $s) ?? $s;
        $s = preg_replace('/2/', 'Z', $s) ?? $s;
        $s = preg_replace('/3/', 'E', $s) ?? $s;
        $s = preg_replace('/[4@]/', 'A', $s) ?? $s;
        return $s;
    }

    public function normalizeName(string $str): string
    {
        $s = strtoupper(str_replace(['Ñ', 'ñ'], 'N', $str));
        $s = preg_replace('/[^A-Z0-9\s]/', ' ', $s) ?? $s;
        $s = preg_replace('/\b(MR|MS|MRS|STUDENT|NAME|HON|DR|JR|SR|II|III|IV)\b/', ' ', $s) ?? $s;
        $s = preg_replace('/\s+/', ' ', $s) ?? $s;
        return trim($s);
    }

    private function tokenMatchesText(string $token, string $rawUpper, array $rawWords): bool
    {
        $tok = trim($token);
        if ($tok === '') {
            return false;
        }
        if (strlen($tok) === 1) {
            return (bool) preg_match('/\b' . preg_quote($tok, '/') . '\.?\s|\s' . preg_quote($tok, '/') . '\.?\b/', $rawUpper);
        }
        if (preg_match('/\b' . preg_quote($tok, '/') . '\b/', $rawUpper)) {
            return true;
        }
        if (strlen($tok) >= 3 && str_contains($rawUpper, $tok)) {
            return true;
        }
        $cleanTok = $this->cleanOcrGlyphs($tok);
        $cleanRaw = $this->cleanOcrGlyphs($rawUpper);
        if (strlen($cleanTok) >= 3 && str_contains($cleanRaw, $cleanTok)) {
            return true;
        }
        foreach ($rawWords as $rw) {
            $lenDiff = abs(strlen($rw) - strlen($tok));
            if (strlen($tok) >= 3 && $lenDiff <= 1 && levenshtein($tok, $rw) <= 1) {
                return true;
            }
            if (strlen($tok) >= 7 && $lenDiff <= 2 && levenshtein($tok, $rw) <= 2) {
                return true;
            }
            $crw = $this->cleanOcrGlyphs($rw);
            if (strlen($cleanTok) >= 3 && abs(strlen($crw) - strlen($cleanTok)) <= 1 && levenshtein($cleanTok, $crw) <= 1) {
                return true;
            }
        }
        return false;
    }

    public function verifyNameMatch(string $rawText, string $expectedName): array
    {
        $normExpected = $this->normalizeName($expectedName);
        if ($normExpected === '') {
            return ['matches' => true, 'detectedName' => '', 'confidence' => 1.0, 'message' => 'No expected name supplied.'];
        }

        $rawUpper = strtoupper(str_replace(['Ñ', 'ñ'], 'N', $rawText));
        $normRaw = $this->normalizeName($rawText);

        if (str_contains($normRaw, $normExpected) || str_contains($this->cleanOcrGlyphs($normRaw), $this->cleanOcrGlyphs($normExpected))) {
            return [
                'matches' => true,
                'detectedName' => $normExpected,
                'confidence' => 0.98,
                'message' => 'The name on your school ID matches your registered profile.',
            ];
        }

        $expTokens = array_values(array_filter(explode(' ', $normExpected)));
        $rawWords = array_values(array_filter(explode(' ', $normRaw)));

        $surnameTokens = [];
        $givenTokens = [];
        if (str_contains($expectedName, ',')) {
            [$left, $right] = array_pad(explode(',', $expectedName, 2), 2, '');
            $surnameTokens = array_values(array_filter(explode(' ', $this->normalizeName($left))));
            $rightTokens = array_values(array_filter(explode(' ', $this->normalizeName($right))));
            $givenTokens = count($rightTokens) > 1 ? array_slice($rightTokens, 0, -1) : $rightTokens;
        } else {
            $n = count($expTokens);
            if ($n === 1) {
                $surnameTokens = $expTokens;
                $givenTokens = $expTokens;
            } elseif ($n === 2) {
                $givenTokens = [$expTokens[0]];
                $surnameTokens = [$expTokens[1]];
            } else {
                $lastTwo = $expTokens[$n - 2] . ' ' . $expTokens[$n - 1];
                if ($n >= 4 && $expTokens[$n - 3] === 'DE' && in_array($expTokens[$n - 2], ['LA', 'LOS'], true)) {
                    $surnameTokens = array_slice($expTokens, $n - 3);
                    $givenTokens = [$expTokens[0]];
                } elseif (preg_match('/^(DE|DELA|DELOS|SAN|STA|STO)\s+/i', $lastTwo)) {
                    $surnameTokens = array_slice($expTokens, $n - 2);
                    $givenTokens = [$expTokens[0]];
                } else {
                    $givenTokens = array_slice($expTokens, 0, $n - 2);
                    $surnameTokens = [$expTokens[$n - 1]];
                }
            }
        }

        $surnameMatches = false;
        foreach ($surnameTokens as $st) {
            if ($this->tokenMatchesText($st, $rawUpper, $rawWords)) {
                $surnameMatches = true;
                break;
            }
        }
        $givenMatches = false;
        foreach ($givenTokens as $gt) {
            if ($this->tokenMatchesText($gt, $rawUpper, $rawWords)) {
                $givenMatches = true;
                break;
            }
        }

        $matchedTokens = array_values(array_filter($expTokens, fn ($t) => $this->tokenMatchesText($t, $rawUpper, $rawWords)));
        $tokenRatio = count($expTokens) > 0 ? count($matchedTokens) / count($expTokens) : 0.0;

        $lines = array_values(array_filter(array_map(fn ($l) => $this->normalizeName($l), preg_split('/[\r\n]+/', $rawText) ?: []), fn ($l) => strlen($l) >= 3));
        $bestLine = '';
        $bestScore = 0.0;
        foreach ($lines as $line) {
            $ltoks = array_values(array_filter(explode(' ', $line)));
            $hit = 0;
            foreach ($expTokens as $et) {
                foreach ($ltoks as $lt) {
                    if ($this->tokenMatchesText($et, $lt, [$lt])) {
                        $hit++;
                        break;
                    }
                }
            }
            $score = $hit / max(count($expTokens), 1);
            if ($score > $bestScore) {
                $bestScore = $score;
                $bestLine = $line;
            }
        }

        $isMatch = ($surnameMatches && $givenMatches)
            || ($tokenRatio >= 0.50 && ($surnameMatches || $givenMatches))
            || $bestScore >= 0.50
            || (count($expTokens) <= 2 && ($surnameMatches || $givenMatches));

        return [
            'matches' => $isMatch,
            'detectedName' => $bestLine ?: implode(' ', $matchedTokens),
            'confidence' => max($tokenRatio, $bestScore, ($surnameMatches && $givenMatches) ? 0.95 : 0.70),
            'message' => $isMatch
                ? 'The name on your school ID matches your registered profile.'
                : 'The name on your school ID does not match your registered profile. Please scan your own valid school ID again.',
        ];
    }

    private function parseDateParts(?string $dateStr): ?array
    {
        if (!$dateStr) {
            return null;
        }
        $s = strtoupper(trim($dateStr));
        if (preg_match('/(\d{4})[-\/\.](\d{1,2})[-\/\.](\d{1,2})/', $s, $m)) {
            return ['year' => (int) $m[1], 'month' => (int) $m[2], 'day' => (int) $m[3]];
        }
        if (preg_match('/(\d{1,2})[-\/\.](\d{1,2})[-\/\.](\d{4})/', $s, $m)) {
            $p1 = (int) $m[1];
            $p2 = (int) $m[2];
            $yr = (int) $m[3];
            return $p1 > 12 ? ['year' => $yr, 'month' => $p2, 'day' => $p1] : ['year' => $yr, 'month' => $p1, 'day' => $p2];
        }
        if (preg_match('/([A-Z]{3,12})\.?\s+(\d{1,2}),?\s+(\d{4})/', $s, $m) && isset(self::MONTH_NAMES[$m[1]])) {
            return ['year' => (int) $m[3], 'month' => self::MONTH_NAMES[$m[1]], 'day' => (int) $m[2]];
        }
        if (preg_match('/(\d{1,2})\s+([A-Z]{3,12})\.?,?\s+(\d{4})/', $s, $m) && isset(self::MONTH_NAMES[$m[2]])) {
            return ['year' => (int) $m[3], 'month' => self::MONTH_NAMES[$m[2]], 'day' => (int) $m[1]];
        }
        return null;
    }

    public function verifyBirthdateMatch(string $rawText, ?string $expectedBirthdate): array
    {
        $exp = $this->parseDateParts($expectedBirthdate);
        if (!$exp) {
            return ['matches' => true, 'detectedBirthdate' => null, 'message' => 'No expected birthdate provided.'];
        }

        $datesEqual = function (array $a, array $b): bool {
            if ($a['year'] !== $b['year']) {
                return false;
            }
            return ($a['month'] === $b['month'] && $a['day'] === $b['day'])
                || ($a['month'] === $b['day'] && $a['day'] === $b['month']);
        };

        $hasExplicitMismatch = false;
        if (preg_match('/(?:DOB|D\.O\.B|BIRTH\s*DATE|DATE\s*OF\s*BIRTH|BIRTHDAY|KAPANGANAKAN)[\s:.-]*([^\r\n]{6,40})/i', $rawText, $m)) {
            $parsed = $this->parseDateParts($m[1]);
            if ($parsed) {
                $fmt = sprintf('%04d-%02d-%02d', $parsed['year'], $parsed['month'], $parsed['day']);
                if ($datesEqual($parsed, $exp)) {
                    return ['matches' => true, 'detectedBirthdate' => $fmt, 'message' => 'Birthdate matches your profile.'];
                }
                $hasExplicitMismatch = true;
            }
        }

        // General date patterns in text
        if (preg_match_all('/\b(?:\d{4}[-\/\.]\d{1,2}[-\/\.]\d{1,2}|\d{1,2}[-\/\.]\d{1,2}[-\/\.]\d{4}|[A-Za-z]{3,12}\.?\s+\d{1,2},?\s+\d{4}|\d{1,2}\s+[A-Za-z]{3,12}\.?,?\s+\d{4})\b/', $rawText, $allMatches)) {
            foreach ($allMatches[0] as $cand) {
                $parsed = $this->parseDateParts($cand);
                if ($parsed && $datesEqual($parsed, $exp)) {
                    $fmt = sprintf('%04d-%02d-%02d', $parsed['year'], $parsed['month'], $parsed['day']);
                    return ['matches' => true, 'detectedBirthdate' => $fmt, 'message' => 'Birthdate matches your profile.'];
                }
            }
        }

        // Fallback year + day check
        if (str_contains($rawText, (string) $exp['year']) && preg_match('/\b0?' . $exp['day'] . '\b/', $rawText)) {
            $fmt = sprintf('%04d-%02d-%02d', $exp['year'], $exp['month'], $exp['day']);
            return ['matches' => true, 'detectedBirthdate' => $fmt, 'message' => 'Birthdate verified from ID text.'];
        }

        if ($hasExplicitMismatch) {
            return ['matches' => false, 'detectedBirthdate' => 'mismatch', 'message' => 'Birthdate on ID does not match your registered profile.'];
        }

        return ['matches' => true, 'detectedBirthdate' => null, 'message' => 'Birthdate not printed on back of ID card.'];
    }

    public function parseStickerText(string $rawText, string $targetYear, string $targetSem): array
    {
        $clean = str_replace(['–', '—', '−', '/', '\\', '~', ' to ', ' until '], '-', $rawText);
        $clean = preg_replace('/2[oO](\d{2})/', '20$1', $clean) ?? $clean;
        $clean = preg_replace('/(\d)[oO]/', '${1}0', $clean) ?? $clean;
        $clean = preg_replace('/[oO](\d)/', '0${1}', $clean) ?? $clean;
        $clean = preg_replace('/202[sS]/', '2025', $clean) ?? $clean;
        $clean = preg_replace('/202[bB]/', '2026', $clean) ?? $clean;
        $clean = preg_replace('/20\s+(\d{2})/', '20$1', $clean) ?? $clean;

        $normTargetYear = preg_replace('/\s+/', '', str_replace(['–', '—', '/'], '-', $targetYear)) ?? $targetYear;
        $detectedYear = null;

        // Priority 1: lines near sticker keywords
        $lines = preg_split('/[\r\n]+/', $clean) ?: [];
        foreach ($lines as $line) {
            if (preg_match('/sem|registrar|valid|ustp|campus/i', $line)) {
                if (preg_match('/(202[0-9]|203[0-5])\s*-\s*(202[0-9]|203[0-5]|\d{2})/', $line, $m)) {
                    $start = (int) $m[1];
                    $end = strlen($m[2]) === 2 ? (int) ('20' . $m[2]) : (int) $m[2];
                    if ($end === $start + 1) {
                        $detectedYear = "{$start}-{$end}";
                        break;
                    }
                }
            }
        }

        if (!$detectedYear && str_contains(str_replace(' ', '', $clean), $normTargetYear)) {
            $detectedYear = $normTargetYear;
        }
        if (!$detectedYear && preg_match('/(?:A\.?\s*Y\.?|S\.?\s*Y\.?|ACADEMIC\s*YEAR|SCHOOL\s*YEAR)[\s:.-]*(202[0-9]|203[0-5])\s*-\s*(202[0-9]|203[0-5]|\d{2})/i', $clean, $m)) {
            $start = (int) $m[1];
            $end = strlen($m[2]) === 2 ? (int) ('20' . $m[2]) : (int) $m[2];
            $detectedYear = "{$start}-{$end}";
        }
        if (!$detectedYear && preg_match_all('/(202[0-9]|203[0-5])\s*-\s*(202[0-9]|203[0-5]|\d{2})/', $clean, $matches, PREG_SET_ORDER)) {
            foreach ($matches as $m) {
                $start = (int) $m[1];
                $end = strlen($m[2]) === 2 ? (int) ('20' . $m[2]) : (int) $m[2];
                if ($end === $start + 1) {
                    $detectedYear = "{$start}-{$end}";
                    break;
                }
            }
        }

        $detectSem = function (string $txt): ?string {
            if (preg_match('/\b(?:2\s*(?:nd|rd)|second|sem\s*2|term\s*2|ii\s*sem)\b/i', $txt)) {
                return '2nd Semester';
            }
            if (preg_match('/\b(?:1\s*(?:st|sl|si)|first|ist|sem\s*1|term\s*1|i\s*sem)\b/i', $txt)) {
                return '1st Semester';
            }
            if (preg_match('/\b(?:summer|midyear|mid-year)\b/i', $txt)) {
                return 'Summer';
            }
            return null;
        };

        $detectedSem = null;
        foreach ($lines as $line) {
            if (preg_match('/sem|term|valid|registrar|202\d/i', $line)) {
                $s = $detectSem($line);
                if ($s) {
                    $detectedSem = $s;
                    break;
                }
            }
        }
        if (!$detectedSem) {
            $detectedSem = $detectSem($clean);
        }

        $hasValidationStamp = (bool) preg_match('/VALIDATED|VALID|VALIDO|VALIDATION|ENROLLED|REGISTRAR|USTP|OROQUIETA|PANAON|CLAVERIA|JASAAN|ALUBIJID|CDO|OFFICIAL|CHED|UNIFAST|VALI[0O]ATED|REG1STRAR|ENR[0O]LLED/i', $rawText);

        $normTargetSem = $detectSem($targetSem) ?? $targetSem;
        $yearMatches = $detectedYear !== null && strcasecmp($detectedYear, $normTargetYear) === 0;
        $semMatches = $detectedSem !== null && strcasecmp($detectedSem, $normTargetSem) === 0;
        $isValid = $yearMatches && $semMatches;
        $stickerFound = ($detectedYear !== null) || ($detectedSem !== null) || $hasValidationStamp;

        $msg = $isValid
            ? "Validation sticker confirmed for AY {$detectedYear} ({$detectedSem})."
            : ($stickerFound
                ? 'Validation sticker detected, but academic year or semester does not match the current term.'
                : 'No validation sticker was detected on the back of your ID.');

        return [
            'stickerFound' => $stickerFound,
            'isValid' => $isValid,
            'yearMatches' => $yearMatches,
            'semesterMatches' => $semMatches,
            'academicYear' => $detectedYear,
            'semester' => $detectedSem,
            'hasValidationStamp' => $hasValidationStamp,
            'currentYear' => $normTargetYear,
            'currentSem' => $normTargetSem,
            'message' => $msg,
        ];
    }

    public function verifyAtmProof(string $rawText, string $expectedName, string $expectedSaNumber): array
    {
        $cleanExpectedSa = preg_replace('/\D+/', '', $expectedSaNumber) ?? '';
        $allDigits = preg_replace('/\D+/', '', $rawText) ?? '';

        $candidates = [];
        if (preg_match_all('/\b\d{9,18}\b/', $rawText, $m1)) {
            $candidates = array_merge($candidates, $m1[0]);
        }
        if (preg_match_all('/\b\d{3,6}[\s\-]\d{3,6}[\s\-]\d{2,6}\b/', $rawText, $m2)) {
            foreach ($m2[0] as $c) {
                $candidates[] = preg_replace('/\D+/', '', $c) ?? '';
            }
        }
        if (preg_match_all('/(?:SA|ACCOUNT|ACCT)[\s#:.-]*([\d\s\-]{8,22})/i', $rawText, $m3)) {
            foreach ($m3[1] as $c) {
                $candidates[] = preg_replace('/\D+/', '', $c) ?? '';
            }
        }

        $candidates = array_values(array_unique(array_filter($candidates, fn ($d) => strlen($d) >= 9)));
        $detectedSa = $candidates[0] ?? null;
        $saMatches = false;

        if ($cleanExpectedSa !== '') {
            if (str_contains($allDigits, $cleanExpectedSa)) {
                $saMatches = true;
                $detectedSa = $cleanExpectedSa;
            } else {
                foreach ($candidates as $cand) {
                    if ($cand === $cleanExpectedSa || str_contains($cand, $cleanExpectedSa) || str_contains($cleanExpectedSa, $cand)) {
                        $saMatches = true;
                        $detectedSa = $cand;
                        break;
                    }
                }
            }
        } else {
            $saMatches = true;
        }

        $nameRes = $this->verifyNameMatch($rawText, $expectedName);
        $nameMatches = (bool) $nameRes['matches'];
        $isValid = $saMatches && $nameMatches;

        $msg = $isValid
            ? 'Landbank ATM / Deposit Slip verified: both account number and account holder name match.'
            : (!$saMatches && !$nameMatches
                ? 'Neither the SA number nor account holder name matched the uploaded ATM proof.'
                : (!$saMatches
                    ? 'The SA number on the ATM proof does not match the entered SA number.'
                    : 'The account holder name on the ATM proof does not match your registered profile.'));

        return [
            'isValid' => $isValid,
            'saMatches' => $saMatches,
            'nameMatches' => $nameMatches,
            'detectedSaNumber' => $detectedSa,
            'detectedName' => $nameRes['detectedName'] ?? '',
            'message' => $msg,
        ];
    }
}
