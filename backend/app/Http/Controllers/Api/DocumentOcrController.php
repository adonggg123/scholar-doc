<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Services\DocumentOcrService;
use App\Services\SystemSettingsService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

class DocumentOcrController extends Controller
{
    public function __construct(
        private readonly DocumentOcrService $ocr,
        private readonly SystemSettingsService $settings,
    ) {
    }

    public function scanSticker(Request $request): JsonResponse
    {
        $image = (string) $request->input('image', '');
        if ($image === '') {
            return response()->json(['success' => false, 'error' => 'No image provided'], 400);
        }

        $term = $this->settings->getAcademicTerm();
        $targetYear = (string) ($request->input('academicYear') ?? $request->input('currentYear') ?? $term['academicYear']);
        $targetSem = (string) ($request->input('semester') ?? $request->input('currentSem') ?? $term['semester']);
        $expectedBday = $request->input('expectedBirthdate') ?? $request->input('birthdate');

        $ocrRes = $this->ocr->callDocumentOcr($image, true);
        $rawText = (string) ($ocrRes['text'] ?? '');
        $sticker = $this->ocr->parseStickerText($rawText, $targetYear, $targetSem);
        $bday = $this->ocr->verifyBirthdateMatch($rawText, $expectedBday ? (string) $expectedBday : null);

        return response()->json(array_merge($sticker, [
            'success' => true,
            'birthdate' => $bday['detectedBirthdate'],
            'birthdateMatches' => $bday['matches'],
            'rawText' => $rawText,
            'text' => $rawText,
            'extractedText' => $rawText,
            'engine' => $ocrRes['engine'] ?? 'ocrspace_e2',
            'cached' => !empty($ocrRes['cached']),
        ]));
    }

    public function scanFrontId(Request $request): JsonResponse
    {
        $image = (string) $request->input('image', '');
        if ($image === '') {
            return response()->json(['success' => false, 'error' => 'No image provided'], 400);
        }

        $expectedName = (string) ($request->input('expectedName') ?? $request->input('fullName') ?? $request->input('name') ?? '');
        $ocrRes = $this->ocr->callDocumentOcr($image, false, $expectedName ?: null);
        $rawText = (string) ($ocrRes['text'] ?? '');
        $nameRes = $this->ocr->verifyNameMatch($rawText, $expectedName);

        return response()->json([
            'success' => true,
            'nameMatches' => $nameRes['matches'],
            'detectedName' => $nameRes['detectedName'],
            'confidence' => $nameRes['confidence'],
            'engine' => $ocrRes['engine'] ?? 'ocrspace_e2',
            'rawText' => $rawText,
            'message' => $nameRes['message'],
            'cached' => !empty($ocrRes['cached']),
        ]);
    }

    public function scanBackId(Request $request): JsonResponse
    {
        $image = (string) $request->input('image', '');
        if ($image === '') {
            return response()->json(['success' => false, 'error' => 'No image provided'], 400);
        }

        $term = $this->settings->getAcademicTerm();
        $targetYear = (string) ($request->input('academicYear') ?? $request->input('currentYear') ?? $term['academicYear']);
        $targetSem = (string) ($request->input('semester') ?? $request->input('currentSem') ?? $term['semester']);
        $expectedBday = $request->input('expectedBirthdate') ?? $request->input('birthdate');

        $ocrRes = $this->ocr->callDocumentOcr($image, true);
        $rawText = (string) ($ocrRes['text'] ?? '');
        $sticker = $this->ocr->parseStickerText($rawText, $targetYear, $targetSem);
        $bday = $this->ocr->verifyBirthdateMatch($rawText, $expectedBday ? (string) $expectedBday : null);

        $bdayValid = $bday['detectedBirthdate'] ? ($bday['matches'] === true) : true;
        $isValid = $sticker['isValid'] && $bdayValid;

        return response()->json([
            'success' => true,
            'stickerFound' => $sticker['stickerFound'],
            'academicYear' => $sticker['academicYear'],
            'semester' => $sticker['semester'],
            'hasValidationStamp' => $sticker['hasValidationStamp'],
            'yearMatches' => $sticker['yearMatches'],
            'semesterMatches' => $sticker['semesterMatches'],
            'birthdate' => $bday['detectedBirthdate'],
            'birthdateMatches' => $bday['matches'],
            'isValid' => $isValid,
            'engine' => $ocrRes['engine'] ?? 'ocrspace_e2',
            'rawText' => $rawText,
            'message' => $isValid ? $sticker['message'] : (!$bdayValid ? $bday['message'] : $sticker['message']),
            'cached' => !empty($ocrRes['cached']),
        ]);
    }

    public function scanAtmProof(Request $request): JsonResponse
    {
        $image = (string) $request->input('image', '');
        if ($image === '') {
            return response()->json(['success' => false, 'error' => 'No image provided'], 400);
        }

        $expectedName = (string) ($request->input('expectedName') ?? $request->input('fullName') ?? $request->input('name') ?? '');
        $expectedSa = (string) ($request->input('expectedSaNumber') ?? $request->input('saNumber') ?? $request->input('sa_number') ?? '');

        $ocrRes = $this->ocr->callDocumentOcr($image, false, $expectedName ?: null);
        $rawText = (string) ($ocrRes['text'] ?? '');
        $atm = $this->ocr->verifyAtmProof($rawText, $expectedName, $expectedSa);

        return response()->json(array_merge($atm, [
            'success' => true,
            'engine' => $ocrRes['engine'] ?? 'ocrspace_e2',
            'rawText' => $rawText,
            'cached' => !empty($ocrRes['cached']),
        ]));
    }

    public function scanCor(Request $request): JsonResponse
    {
        $pdf = (string) ($request->input('pdf') ?? $request->input('file') ?? '');
        if ($pdf === '') {
            return response()->json(['success' => false, 'error' => 'No PDF provided'], 400);
        }

        $pass1 = $this->ocr->callOcrSpace($pdf, 2, true, 20);
        $rawText = (string) ($pass1['text'] ?? '');
        $engine = $pass1['engine'] ?? 'ocrspace_e2';
        $cached = !empty($pass1['cached']);

        $alphaLen = strlen(preg_replace('/[^A-Za-z0-9]/', '', $rawText) ?? '');
        if ($alphaLen < 40) {
            $pass2 = $this->ocr->callOcrSpace($pdf, 1, true, 20);
            if (strlen((string) ($pass2['text'] ?? '')) > strlen($rawText)) {
                $rawText = (string) $pass2['text'];
                $engine = $pass2['engine'] ?? 'ocrspace_e1';
                $cached = !empty($pass2['cached']);
            }
        }

        return response()->json([
            'success' => true,
            'rawText' => $rawText,
            'text' => $rawText,
            'engine' => $engine,
            'cached' => $cached,
        ]);
    }
}
