<?php

namespace App\Services;

/**
 * Automatically sets SA Verification and ID Validation statuses to "Verified"
 * whenever a student submits SA/ID requirement records without requiring manual
 * admin approval, while preserving explicit Missing/Rejected flags and admin
 * confirmation metadata (`saAdminConfirmed` / `idAdminConfirmed`).
 */
class AutoVerificationService
{
    private static function isPlaceholderSa(mixed $val): bool
    {
        if ($val === null) {
            return true;
        }
        $s = trim((string) $val);
        if ($s === '') {
            return true;
        }
        $upper = strtoupper($s);
        if (in_array($upper, [
            'N/A', 'NA', 'NONE', 'NULL', 'UNDEFINED', 'PENDING',
            'UNASSIGNED', 'NOT SPECIFIED', 'NOT SUBMITTED YET', '-', '--',
        ], true)) {
            return true;
        }
        if (preg_match('/^\d{4}-TES-\d+$/i', $s) || preg_match('/^TES-\d+$/i', $s)) {
            return true;
        }
        return false;
    }

    private static function decodeDocs(mixed $raw): array
    {
        if (is_array($raw)) {
            return $raw;
        }
        if (is_string($raw) && trim($raw) !== '') {
            $decoded = json_decode($raw, true);
            if (is_array($decoded)) {
                return $decoded;
            }
        }
        return [];
    }

    private static function hasNonEmpty(array $values): bool
    {
        foreach ($values as $v) {
            if ($v !== null && trim((string) $v) !== '' && strtolower(trim((string) $v)) !== 'null') {
                return true;
            }
        }
        return false;
    }

    /**
     * Apply automatic "Verified" status for SA Verification & ID Validation on
     * student_grantees write payloads prepared by SchemaRegistry::prepareWritePayload.
     */
    public static function applyAutoVerification(array $prepared, ?object $existingRow = null): array
    {
        if (empty($prepared)) {
            return $prepared;
        }

        $requiresResub = !empty($prepared['requires_resubmission']);
        $inStatusLower = strtolower(trim((string) ($prepared['status'] ?? '')));

        // Never auto-verify explicit "No Submission Yet", "Missing", or "Rejected" updates
        if ($requiresResub || in_array($inStatusLower, ['no submission yet', 'missing', 'missing documents', 'rejected'], true)) {
            return $prepared;
        }

        $existingDocs = $existingRow ? self::decodeDocs($existingRow->documents ?? null) : [];
        $hasIncomingDocs = array_key_exists('documents', $prepared);
        $incomingDocs = $hasIncomingDocs ? self::decodeDocs($prepared['documents']) : [];
        $mergedDocs = array_merge($existingDocs, $incomingDocs);

        $inSaLower = strtolower(trim((string) (
            $prepared['sa_verification_status']
                ?? $incomingDocs['saVerificationStatus']
                ?? $incomingDocs['sa_verification_status']
                ?? ''
        )));
        $inIdLower = strtolower(trim((string) (
            $prepared['id_validation_status']
                ?? $incomingDocs['idValidationStatus']
                ?? $incomingDocs['id_validation_status']
                ?? ''
        )));

        $saNumber = $prepared['sa_number']
            ?? $mergedDocs['saNumber']
            ?? $mergedDocs['sa_number']
            ?? $mergedDocs['atmExtractedSaNumber']
            ?? ($existingRow->sa_number ?? null);

        $hasSaEvidence = !self::isPlaceholderSa($saNumber) || self::hasNonEmpty([
            $prepared['atm_card_url'] ?? null,
            $mergedDocs['atmCardUrl'] ?? null,
            $mergedDocs['atm_card_url'] ?? null,
            $mergedDocs['atmProofUrl'] ?? null,
            $mergedDocs['depositSlipUrl'] ?? null,
            $mergedDocs['deposit_slip_url'] ?? null,
            $existingRow->atm_card_url ?? null,
        ]);

        $hasIdEvidence = self::hasNonEmpty([
            $prepared['submission_pdf_url'] ?? null,
            $prepared['id_front_url'] ?? null,
            $prepared['id_back_url'] ?? null,
            $mergedDocs['submissionPdfUrl'] ?? null,
            $mergedDocs['submission_pdf_url'] ?? null,
            $mergedDocs['idFrontUrl'] ?? null,
            $mergedDocs['id_front_url'] ?? null,
            $mergedDocs['idBackUrl'] ?? null,
            $mergedDocs['id_back_url'] ?? null,
            $mergedDocs['corUrl'] ?? null,
            $mergedDocs['cor_url'] ?? null,
            $existingRow->submission_pdf_url ?? null,
            $existingRow->id_front_url ?? null,
            $existingRow->id_back_url ?? null,
        ]);

        $isFreshSubmission = !empty($prepared['submitted_at']);
        $docsToWrite = $mergedDocs;
        $docsChanged = false;

        $saAutoVerified = false;
        if (
            $hasSaEvidence
            && !in_array($inSaLower, ['missing', 'rejected', 'no submission yet'], true)
            && ($inSaLower === 'pending' || ($isFreshSubmission && $inSaLower === ''))
        ) {
            $prepared['sa_verification_status'] = 'Verified';
            $docsToWrite['saVerificationStatus'] = 'Verified';
            $docsToWrite['sa_verification_status'] = 'Verified';
            if ($isFreshSubmission && !array_key_exists('saAdminConfirmed', $incomingDocs) && !array_key_exists('sa_admin_confirmed', $incomingDocs)) {
                $docsToWrite['saAdminConfirmed'] = false;
                $docsToWrite['sa_admin_confirmed'] = false;
                $docsToWrite['saConfirmedAt'] = null;
                $docsToWrite['sa_confirmed_at'] = null;
                $docsToWrite['saConfirmedBy'] = null;
                $docsToWrite['sa_confirmed_by'] = null;
            }
            $saAutoVerified = true;
            $docsChanged = true;
        }

        $idAutoVerified = false;
        if (
            $hasIdEvidence
            && !in_array($inIdLower, ['missing', 'rejected', 'no submission yet'], true)
            && ($inIdLower === 'pending' || ($isFreshSubmission && $inIdLower === ''))
        ) {
            $prepared['id_validation_status'] = 'Verified';
            $docsToWrite['idValidationStatus'] = 'Verified';
            $docsToWrite['id_validation_status'] = 'Verified';
            $docsToWrite['corValidationStatus'] = 'Verified';
            $docsToWrite['cor_validation_status'] = 'Verified';
            if ($isFreshSubmission && !array_key_exists('idAdminConfirmed', $incomingDocs) && !array_key_exists('id_admin_confirmed', $incomingDocs)) {
                $docsToWrite['idAdminConfirmed'] = false;
                $docsToWrite['id_admin_confirmed'] = false;
                $docsToWrite['idConfirmedAt'] = null;
                $docsToWrite['id_confirmed_at'] = null;
                $docsToWrite['idConfirmedBy'] = null;
                $docsToWrite['id_confirmed_by'] = null;
            }
            $idAutoVerified = true;
            $docsChanged = true;
        }

        // If a fresh submission arrived with 'Verified' directly, ensure admin confirmation starts as false unless explicitly passed
        if ($isFreshSubmission && !array_key_exists('saAdminConfirmed', $incomingDocs) && !array_key_exists('sa_admin_confirmed', $incomingDocs) && $hasSaEvidence && $inSaLower === 'verified') {
            $docsToWrite['saAdminConfirmed'] = false;
            $docsToWrite['sa_admin_confirmed'] = false;
            $docsChanged = true;
        }
        if ($isFreshSubmission && !array_key_exists('idAdminConfirmed', $incomingDocs) && !array_key_exists('id_admin_confirmed', $incomingDocs) && $hasIdEvidence && $inIdLower === 'verified') {
            $docsToWrite['idAdminConfirmed'] = false;
            $docsToWrite['id_admin_confirmed'] = false;
            $docsChanged = true;
        }

        $effectiveSaLower = strtolower(trim((string) (
            $prepared['sa_verification_status']
                ?? $docsToWrite['saVerificationStatus']
                ?? $docsToWrite['sa_verification_status']
                ?? ($existingRow->sa_verification_status ?? '')
        )));
        $effectiveIdLower = strtolower(trim((string) (
            $prepared['id_validation_status']
                ?? $docsToWrite['idValidationStatus']
                ?? $docsToWrite['id_validation_status']
                ?? ($existingRow->id_validation_status ?? '')
        )));

        if (
            $inStatusLower === 'pending'
            && ($saAutoVerified || $idAutoVerified)
            && !in_array($effectiveSaLower, ['missing', 'rejected'], true)
            && !in_array($effectiveIdLower, ['missing', 'rejected'], true)
        ) {
            $prepared['status'] = 'Verified';
        }

        if ($docsChanged) {
            $prepared['documents'] = json_encode($docsToWrite, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        }

        return $prepared;
    }
}
