// ScholarDoc Student Web — Submit Documents View
// Full Mobile App Parity (submit_documents_screen.dart + id_capture_screen.dart + document_crop_screen.dart):
// 3-Step workflow (Guide -> Files -> Final), 10-12 digit SA validation, Interactive Crop & 4-Filter Modal,
// Client Blur/Brightness Quality Check, Front/Back/ATM Document AI OCR, 3-Signature A4 PDF + Preview Modal,
// Locked COR PDF Gate with Name/AY/Sem Validation, Cloudinary Uploads & Complete DB/Notification Sync.

import {
    getCurrentTerm,
    syncActiveTerm,
    evaluateSubmissionForTerm
} from '../services/academic_term.js';
import {
    loadImageElement,
    processDocumentImage,
    scanFrontId,
    scanBackId,
    scanAtmProof,
    validateCorPdfFile,
    isPdfMagicBytes
} from '../services/document_ai.js';
import { StorageService } from '../services/storage.js';
import { NotificationService } from '../services/notifications.js';
import {
    getStudentDisplayName,
    getStudentNumber,
    getStudentSaNumber,
    getStudentContactNumber,
    parseDocumentsJson,
    parseFamilyDetails,
    updateStudentGranteeRecord,
    syncGranteeToRelatedTables,
    logStudentAudit,
    escapeHtml,
    pickNonEmpty,
    formatMaskedSa
} from '../services/profile_sync.js';

const sb = window.supabaseClient;
const uid = window.currentStudentUid;
let profile = window.currentStudentProfile || {};
let activeTerm = getCurrentTerm();

let currentStep = 0;

// Document & verification state
const state = {
    saNumber: '',
    // Front ID
    frontImgEl: null,
    frontProcessed: null, // { dataUrl, base64, quality }
    frontNameMatches: false,
    frontDetectedName: '',
    frontEngine: '',
    frontUploadedUrl: '',
    // Back ID
    backImgEl: null,
    backProcessed: null,
    stickerValidated: false,
    backBirthdateMatches: true,
    backDetectedBirthdate: '',
    backAcademicYear: '',
    backSemester: '',
    backEngine: '',
    backUploadedUrl: '',
    // Signature
    sigHasStroke: false,
    sigDataUrl: '',
    // Compiled ID Packet PDF
    compiledPdfBlob: null,
    compiledPdfObjectUrl: '',
    compiledPdfName: '',
    compiledPdfConfirmed: false,
    existingSubmissionPdfUrl: '',
    // COR PDF
    corFile: null,
    corUrl: '',
    corFileName: '',
    corValidated: false,
    corResult: null,
    // ATM Card Proof
    atmCardUrl: '',
    atmCardFileName: '',
    atmVerified: false,
    atmDetectedSa: '',
    atmDetectedName: '',
    // Deposit Slip Proof
    depositSlipUrl: '',
    depositSlipFileName: ''
};

// Track object URLs for teardown cleanup
const blobUrls = new Set();
function trackBlobUrl(url) {
    if (url) blobUrls.add(url);
    return url;
}

// ─── Stepper Navigation ─────────────────────────────────────────────────────
function setStep(stepIdx) {
    currentStep = stepIdx;
    for (let i = 0; i < 3; i++) {
        const pane = document.getElementById(`step-pane-${i}`);
        const stepEl = document.getElementById(`stepper-${i}`);
        if (pane) pane.classList.toggle('hidden', i !== stepIdx);
        if (stepEl) {
            stepEl.classList.toggle('active', i === stepIdx);
            stepEl.classList.toggle('completed', i < stepIdx);
        }
    }
    if (stepIdx === 1) {
        // Resize signature canvas AFTER pane becomes visible (critical fix!)
        requestAnimationFrame(() => initOrResizeSignatureCanvas());
    }
    if (stepIdx === 2) {
        renderFinalReviewSummary();
    }
    if (window.lucide) window.lucide.createIcons();
}

// ─── Hydrate Initial State from Live Profile ────────────────────────────────
async function initSubmitView() {
    await window.refreshStudentProfile?.();
    await syncActiveTerm({ supabaseClient: sb, studentUid: uid });
    profile = window.currentStudentProfile || {};
    activeTerm = getCurrentTerm();

    const fullName = getStudentDisplayName(profile);
    const studentNo = getStudentNumber(profile);
    const dob = pickNonEmpty([profile.date_of_birth, profile.birthdate]);
    const evalRes = evaluateSubmissionForTerm(profile, activeTerm);
    const docs = parseDocumentsJson(profile);

    const termBadge = document.getElementById('submit-active-term-badge');
    const guideTermLabel = document.getElementById('guide-term-label');
    const summaryEl = document.getElementById('submit-student-summary');
    const existingBadge = document.getElementById('submit-existing-badge');
    const identityBox = document.getElementById('submit-identity-box');

    if (termBadge) termBadge.innerHTML = `<i data-lucide="calendar-days"></i> ${escapeHtml(activeTerm.displayString)}`;
    if (guideTermLabel) guideTermLabel.textContent = activeTerm.displayString;
    if (summaryEl) summaryEl.textContent = `${fullName} (${studentNo || 'ID Pending'})`;
    if (identityBox) {
        identityBox.innerHTML = `
            <div><strong>${escapeHtml(fullName)}</strong></div>
            <div>ID: ${escapeHtml(studentNo || '—')} ${dob ? `• DOB: ${escapeHtml(dob)}` : ''}</div>
        `;
    }
    if (existingBadge) {
        if (evalRes.hasSubmittedForTerm) {
            existingBadge.textContent = `Submitted for ${activeTerm.semester}`;
            existingBadge.className = 'badge badge-success';
        } else {
            existingBadge.textContent = `Awaiting ${activeTerm.semester} Upload`;
            existingBadge.className = 'badge badge-warning';
        }
    }

    // Pre-fill SA number from live profile
    const existingSa = getStudentSaNumber(profile).replace(/\D/g, '');
    const saInput = document.getElementById('submit-sa-input');
    if (saInput && existingSa) {
        saInput.value = existingSa;
        state.saNumber = existingSa;
    }
    validateSaInput();

    // Restore already-uploaded files for THIS active term (if student is revising/continuing)
    if (evalRes.hasSubmittedForTerm) {
        if (profile.submissionPdfUrl || profile.submission_pdf_url || docs.submissionPdfUrl) {
            state.existingSubmissionPdfUrl = profile.submissionPdfUrl || profile.submission_pdf_url || docs.submissionPdfUrl;
            state.compiledPdfName = profile.submissionPdfName || profile.submission_pdf_name || docs.submissionPdfName || 'ID_Verification_Packet.pdf';
            state.frontNameMatches = docs.frontNameMatches !== false;
            state.stickerValidated = profile.stickerValidated === true || profile.sticker_validated === true || docs.stickerValidated === true;
            state.compiledPdfConfirmed = Boolean(state.existingSubmissionPdfUrl && state.stickerValidated);
            if (state.compiledPdfConfirmed) {
                const badge = document.getElementById('id-card-overall-badge');
                if (badge) { badge.textContent = 'Previously Verified'; badge.className = 'badge badge-success'; }
                const statusEl = document.getElementById('compiled-pdf-status');
                if (statusEl) {
                    statusEl.innerHTML = `<span style="color:#059669;font-weight:600;">Existing verified ID packet on file (${escapeHtml(state.compiledPdfName)}).</span> Re-upload above only if replacing.`;
                }
                unlockCorCard();
            }
        }
        if (docs.corUrl) {
            state.corUrl = docs.corUrl;
            state.corFileName = docs.corFileName || 'COR.pdf';
            state.corValidated = docs.corValidated === true;
            renderCorUploadedState();
        }
        if (profile.atmCardUrl || profile.atm_card_url || docs.atmCardUrl) {
            state.atmCardUrl = profile.atmCardUrl || profile.atm_card_url || docs.atmCardUrl;
            state.atmCardFileName = profile.atmCardFileName || docs.atmCardFileName || 'ATM_Card_Proof';
            state.atmVerified = docs.atmVerified !== false;
            renderAtmUploadedState();
        }
        if (docs.depositSlipUrl) {
            state.depositSlipUrl = docs.depositSlipUrl;
            state.depositSlipFileName = docs.depositSlipFileName || 'Deposit_Slip_Proof';
            renderDepositUploadedState();
        }
    }

    if (window.lucide) window.lucide.createIcons();
}

// ─── SA Number Validation (10-12 Digits Only) ───────────────────────────────
function validateSaInput() {
    const input = document.getElementById('submit-sa-input');
    const badge = document.getElementById('sa-validation-badge');
    const hint = document.getElementById('sa-input-hint');
    if (!input) return false;

    const digits = input.value.replace(/\D/g, '').slice(0, 12);
    if (input.value !== digits) input.value = digits;
    state.saNumber = digits;

    const isValid = digits.length >= 10 && digits.length <= 12;
    if (badge) {
        if (!digits.length) {
            badge.textContent = 'Required';
            badge.className = 'badge badge-neutral';
        } else if (isValid) {
            badge.textContent = `Valid ${digits.length}-Digit SA`;
            badge.className = 'badge badge-success';
        } else {
            badge.textContent = `${digits.length}/10–12 Digits`;
            badge.className = 'badge badge-warning';
        }
    }
    if (hint) {
        hint.textContent = isValid
            ? `Formatted: ${formatMaskedSa(digits)} — ready for ATM proof verification.`
            : 'Must be 10 to 12 numeric digits without spaces or dashes.';
    }
    return isValid;
}

document.getElementById('submit-sa-input')?.addEventListener('input', validateSaInput);

// ─── Interactive Document Crop & Filter Modal ───────────────────────────────
const cropSession = {
    imgEl: null,
    rotationDeg: 0,
    filterMode: 'original',
    topPct: 0,
    bottomPct: 0,
    leftPct: 0,
    rightPct: 0,
    lastResult: null,
    onApply: null
};

function openDocumentCropModal(imgEl, { title = 'Adjust & Enhance Document', defaultPreset = 'id', onApply }) {
    cropSession.imgEl = imgEl;
    cropSession.rotationDeg = 0;
    cropSession.filterMode = 'original';
    cropSession.onApply = onApply;

    applyCropPreset(defaultPreset);

    const titleEl = document.getElementById('crop-modal-title');
    if (titleEl) titleEl.textContent = title;

    document.querySelectorAll('#crop-filter-chips .filter-chip').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.filter === 'original');
    });

    document.getElementById('doc-crop-modal')?.classList.add('open');
    renderCropModalPreview();
    if (window.lucide) window.lucide.createIcons();
}

function applyCropPreset(preset) {
    if (preset === 'id') {
        cropSession.topPct = 5;
        cropSession.bottomPct = 5;
        cropSession.leftPct = 4;
        cropSession.rightPct = 4;
    } else {
        cropSession.topPct = 0;
        cropSession.bottomPct = 0;
        cropSession.leftPct = 0;
        cropSession.rightPct = 0;
    }
    syncCropSliders();
}

function syncCropSliders() {
    const pairs = [
        ['crop-top-range', 'crop-top-val', cropSession.topPct],
        ['crop-bottom-range', 'crop-bottom-val', cropSession.bottomPct],
        ['crop-left-range', 'crop-left-val', cropSession.leftPct],
        ['crop-right-range', 'crop-right-val', cropSession.rightPct]
    ];
    for (const [rId, vId, val] of pairs) {
        const r = document.getElementById(rId);
        const v = document.getElementById(vId);
        if (r) r.value = String(val);
        if (v) v.textContent = `${val}%`;
    }
}

function renderCropModalPreview() {
    if (!cropSession.imgEl) return;
    const x = cropSession.leftPct / 100;
    const y = cropSession.topPct / 100;
    const w = Math.max(0.25, 1 - (cropSession.leftPct + cropSession.rightPct) / 100);
    const h = Math.max(0.25, 1 - (cropSession.topPct + cropSession.bottomPct) / 100);

    const processed = processDocumentImage(cropSession.imgEl, {
        cropNorm: { x, y, w, h },
        rotationDeg: cropSession.rotationDeg,
        filterMode: cropSession.filterMode,
        maxDim: 1500
    });
    cropSession.lastResult = processed;

    const previewCanvas = document.getElementById('crop-preview-canvas');
    if (previewCanvas) {
        previewCanvas.width = processed.canvas.width;
        previewCanvas.height = processed.canvas.height;
        previewCanvas.getContext('2d').drawImage(processed.canvas, 0, 0);
    }

    const q = processed.quality;
    const qText = document.getElementById('crop-quality-text');
    const qBadge = document.getElementById('crop-quality-badge');
    const applyBtn = document.getElementById('crop-apply-btn');

    if (qText) qText.textContent = q.message;
    if (qBadge) {
        qBadge.textContent = q.isClear
            ? `Sharp (${q.blurScore.toFixed(0)})`
            : q.isTooDark ? 'Too Dark' : `Blurry (${q.blurScore.toFixed(0)})`;
        qBadge.className = q.isClear ? 'badge badge-success' : 'badge badge-error';
    }
    if (applyBtn) {
        applyBtn.disabled = !q.isClear;
    }
}

function closeCropModal() {
    document.getElementById('doc-crop-modal')?.classList.remove('open');
}

document.getElementById('crop-modal-close')?.addEventListener('click', closeCropModal);
document.getElementById('crop-cancel-btn')?.addEventListener('click', closeCropModal);
document.getElementById('crop-rotate-btn')?.addEventListener('click', () => {
    cropSession.rotationDeg = (cropSession.rotationDeg + 90) % 360;
    renderCropModalPreview();
});
document.getElementById('crop-preset-id')?.addEventListener('click', () => {
    applyCropPreset('id');
    renderCropModalPreview();
});
document.getElementById('crop-preset-full')?.addEventListener('click', () => {
    applyCropPreset('full');
    renderCropModalPreview();
});
document.querySelectorAll('#crop-filter-chips .filter-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
        document.querySelectorAll('#crop-filter-chips .filter-chip').forEach((c) => c.classList.remove('active'));
        chip.classList.add('active');
        cropSession.filterMode = chip.dataset.filter || 'original';
        renderCropModalPreview();
    });
});

['top', 'bottom', 'left', 'right'].forEach((side) => {
    document.getElementById(`crop-${side}-range`)?.addEventListener('input', (e) => {
        const val = Number(e.target.value) || 0;
        cropSession[`${side}Pct`] = val;
        const label = document.getElementById(`crop-${side}-val`);
        if (label) label.textContent = `${val}%`;
        renderCropModalPreview();
    });
});

document.getElementById('crop-apply-btn')?.addEventListener('click', async () => {
    if (!cropSession.lastResult) return;
    if (!cropSession.lastResult.quality.isClear) {
        window.showToast?.('Image Quality Too Low', cropSession.lastResult.quality.message, 'error');
        return;
    }
    const result = cropSession.lastResult;
    const cb = cropSession.onApply;
    closeCropModal();
    if (typeof cb === 'function') await cb(result);
});

// ─── Front ID Scan Flow ─────────────────────────────────────────────────────
async function handleFrontIdSelected(file) {
    if (!file) return;
    try {
        const imgEl = await loadImageElement(file);
        state.frontImgEl = imgEl;
        openDocumentCropModal(imgEl, {
            title: 'Crop & Enhance Front Student ID',
            defaultPreset: 'id',
            onApply: async (processed) => {
                state.frontProcessed = processed;
                state.compiledPdfConfirmed = false;
                renderFrontIdPreview(processed.dataUrl);
                await runFrontIdOcr();
            }
        });
    } catch (e) {
        window.showToast?.('Invalid Image', e.message, 'error');
    }
}

function renderFrontIdPreview(dataUrl) {
    const box = document.getElementById('front-id-preview');
    if (box) {
        box.innerHTML = `<img src="${dataUrl}" alt="Front ID Preview" style="max-height:145px;max-width:100%;border-radius:10px;border:1px solid var(--border-color);object-fit:contain;">`;
    }
}

async function runFrontIdOcr() {
    if (!state.frontProcessed) return;
    const badge = document.getElementById('front-id-status-badge');
    const fb = document.getElementById('front-id-feedback');
    const zone = document.getElementById('front-id-zone');
    const retryBtn = document.getElementById('btn-front-retry');

    if (badge) { badge.textContent = 'Scanning OCR...'; badge.className = 'badge badge-info'; }
    if (fb) fb.textContent = 'Verifying student name on Front ID via ScholarDoc Document AI...';
    retryBtn?.classList.add('hidden');

    try {
        const expectedName = getStudentDisplayName(profile);
        const res = await scanFrontId({
            base64Image: state.frontProcessed.base64,
            expectedName
        });

        state.frontNameMatches = Boolean(res?.nameMatches);
        state.frontDetectedName = res?.detectedName || '';
        state.frontEngine = res?.engine || 'ScholarDoc Document AI';

        if (state.frontNameMatches) {
            if (badge) { badge.textContent = 'Verified'; badge.className = 'badge badge-success'; }
            if (fb) fb.innerHTML = `<span style="color:#059669;font-weight:600;">${escapeHtml(res.message || `Name verified (${state.frontDetectedName || expectedName}).`)}</span>`;
            zone?.classList.add('verified');
            zone?.classList.remove('failed');
        } else {
            if (badge) { badge.textContent = 'Name Mismatch'; badge.className = 'badge badge-error'; }
            if (fb) fb.innerHTML = `<span style="color:#DC2626;font-weight:600;">${escapeHtml(res.message || 'Name on Front ID does not match your registered profile.')}</span>`;
            zone?.classList.add('failed');
            zone?.classList.remove('verified');
            retryBtn?.classList.remove('hidden');
            window.showToast?.('Front ID Mismatch', res.message || 'Please adjust crop or upload a clearer Front ID.', 'warning');
        }
    } catch (err) {
        state.frontNameMatches = false;
        if (badge) { badge.textContent = 'Scan Error'; badge.className = 'badge badge-warning'; }
        if (fb) fb.innerHTML = `<span style="color:#D97706;">OCR request failed: ${escapeHtml(err.message)}. Click Retry OCR.</span>`;
        retryBtn?.classList.remove('hidden');
    }
    updateIdCardOverallBadge();
}

// ─── Back ID Scan Flow (with Upper-68% ROI Retry) ───────────────────────────
async function handleBackIdSelected(file) {
    if (!file) return;
    try {
        const imgEl = await loadImageElement(file);
        state.backImgEl = imgEl;
        openDocumentCropModal(imgEl, {
            title: 'Crop & Enhance Back Student ID (Validation Sticker)',
            defaultPreset: 'id',
            onApply: async (processed) => {
                state.backProcessed = processed;
                state.compiledPdfConfirmed = false;
                renderBackIdPreview(processed.dataUrl);
                await runBackIdOcr();
            }
        });
    } catch (e) {
        window.showToast?.('Invalid Image', e.message, 'error');
    }
}

function renderBackIdPreview(dataUrl) {
    const box = document.getElementById('back-id-preview');
    if (box) {
        box.innerHTML = `<img src="${dataUrl}" alt="Back ID Preview" style="max-height:145px;max-width:100%;border-radius:10px;border:1px solid var(--border-color);object-fit:contain;">`;
    }
}

async function runBackIdOcr() {
    if (!state.backProcessed) return;
    const badge = document.getElementById('back-id-status-badge');
    const fb = document.getElementById('back-id-feedback');
    const zone = document.getElementById('back-id-zone');
    const retryBtn = document.getElementById('btn-back-retry');

    if (badge) { badge.textContent = 'Scanning Sticker...'; badge.className = 'badge badge-info'; }
    if (fb) fb.textContent = `Checking validation sticker for ${activeTerm.displayString} & birthdate...`;
    retryBtn?.classList.add('hidden');

    try {
        const expectedBirthdate = pickNonEmpty([profile.date_of_birth, profile.birthdate]);
        const res = await scanBackId({
            base64Image: state.backProcessed.base64,
            upperRoiBase64: state.backProcessed.upperRoiBase64,
            expectedBirthdate,
            academicYear: activeTerm.academicYear,
            semester: activeTerm.semester
        });

        state.stickerValidated = Boolean(res?.isValid);
        state.backBirthdateMatches = res?.birthdateMatches !== false;
        state.backDetectedBirthdate = res?.birthdate || '';
        state.backAcademicYear = res?.academicYear || '';
        state.backSemester = res?.semester || '';
        state.backEngine = res?.engine || 'ScholarDoc Document AI';

        if (state.stickerValidated && state.backBirthdateMatches) {
            if (badge) { badge.textContent = 'Sticker Verified'; badge.className = 'badge badge-success'; }
            if (fb) fb.innerHTML = `<span style="color:#059669;font-weight:600;">${escapeHtml(res.message || `Validation sticker matched ${activeTerm.displayString}.`)}</span>`;
            zone?.classList.add('verified');
            zone?.classList.remove('failed');
        } else {
            if (badge) { badge.textContent = 'Sticker Mismatch'; badge.className = 'badge badge-error'; }
            if (fb) fb.innerHTML = `<span style="color:#DC2626;font-weight:600;">${escapeHtml(res.message || 'Validation sticker did not match the active academic term.')}</span>`;
            zone?.classList.add('failed');
            zone?.classList.remove('verified');
            retryBtn?.classList.remove('hidden');
            window.showToast?.('Back ID Sticker Check', res.message || 'Please upload a clearer photo showing the active validation sticker.', 'warning');
        }
    } catch (err) {
        state.stickerValidated = false;
        if (badge) { badge.textContent = 'Scan Error'; badge.className = 'badge badge-warning'; }
        if (fb) fb.innerHTML = `<span style="color:#D97706;">OCR request failed: ${escapeHtml(err.message)}. Click Retry OCR.</span>`;
        retryBtn?.classList.remove('hidden');
    }
    updateIdCardOverallBadge();
}

function updateIdCardOverallBadge() {
    const badge = document.getElementById('id-card-overall-badge');
    if (!badge) return;
    if (state.compiledPdfConfirmed && (state.compiledPdfBlob || state.existingSubmissionPdfUrl)) {
        badge.textContent = 'Packet Ready';
        badge.className = 'badge badge-success';
    } else if (state.frontNameMatches && state.stickerValidated && state.backBirthdateMatches) {
        badge.textContent = 'ID Verified — Sign & Compile';
        badge.className = 'badge badge-info';
    } else {
        badge.textContent = 'Verification Required';
        badge.className = 'badge badge-warning';
    }
}

// ─── Handwritten Digital Signature Pad (Resize-Safe + Stroke Distance Check) ─
let sigCanvas = null;
let sigCtx = null;
let sigDrawing = false;
let sigDragDist = 0;
let sigLastPt = null;
let sigBound = false;

function initOrResizeSignatureCanvas() {
    sigCanvas = document.getElementById('signature-canvas');
    if (!sigCanvas) return;
    const rect = sigCanvas.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 40) return;

    // Preserve previous drawing across resize
    const prevData = state.sigHasStroke ? sigCanvas.toDataURL('image/png') : null;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    sigCanvas.width = Math.round(rect.width * dpr);
    sigCanvas.height = Math.round(rect.height * dpr);
    sigCtx = sigCanvas.getContext('2d');
    sigCtx.scale(dpr, dpr);
    sigCtx.lineCap = 'round';
    sigCtx.lineJoin = 'round';
    sigCtx.lineWidth = 2.4;
    sigCtx.strokeStyle = '#0F172A';

    if (prevData) {
        const img = new Image();
        img.onload = () => sigCtx.drawImage(img, 0, 0, rect.width, rect.height);
        img.src = prevData;
    }

    if (!sigBound) {
        sigBound = true;
        const getPt = (e) => {
            const r = sigCanvas.getBoundingClientRect();
            const touch = e.touches ? e.touches[0] : e;
            return { x: touch.clientX - r.left, y: touch.clientY - r.top };
        };
        const onStart = (e) => {
            e.preventDefault();
            sigDrawing = true;
            sigLastPt = getPt(e);
            sigCtx.beginPath();
            sigCtx.moveTo(sigLastPt.x, sigLastPt.y);
        };
        const onMove = (e) => {
            if (!sigDrawing) return;
            e.preventDefault();
            const pt = getPt(e);
            sigDragDist += Math.hypot(pt.x - sigLastPt.x, pt.y - sigLastPt.y);
            sigCtx.lineTo(pt.x, pt.y);
            sigCtx.stroke();
            sigLastPt = pt;
            if (sigDragDist >= 14 && !state.sigHasStroke) {
                state.sigHasStroke = true;
                updateSigBadge();
            }
        };
        const onEnd = () => {
            if (!sigDrawing) return;
            sigDrawing = false;
            if (state.sigHasStroke) {
                state.sigDataUrl = sigCanvas.toDataURL('image/png');
            }
        };

        sigCanvas.addEventListener('mousedown', onStart);
        sigCanvas.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onEnd);
        sigCanvas.addEventListener('touchstart', onStart, { passive: false });
        sigCanvas.addEventListener('touchmove', onMove, { passive: false });
        window.addEventListener('touchend', onEnd);

        const onResize = () => {
            if (currentStep === 1) initOrResizeSignatureCanvas();
        };
        window.addEventListener('resize', onResize);

        window.registerViewCleanup?.(() => {
            window.removeEventListener('mouseup', onEnd);
            window.removeEventListener('touchend', onEnd);
            window.removeEventListener('resize', onResize);
        });
    }
}

function updateSigBadge() {
    const b = document.getElementById('sig-status-badge');
    if (!b) return;
    b.textContent = state.sigHasStroke ? 'Signed' : 'Unsigned';
    b.className = state.sigHasStroke ? 'badge badge-success' : 'badge badge-neutral';
}

document.getElementById('btn-clear-signature')?.addEventListener('click', () => {
    if (sigCanvas && sigCtx) {
        sigCtx.clearRect(0, 0, sigCanvas.width, sigCanvas.height);
    }
    sigDragDist = 0;
    state.sigHasStroke = false;
    state.sigDataUrl = '';
    state.compiledPdfConfirmed = false;
    updateSigBadge();
    updateIdCardOverallBadge();
});

// ─── Generate Landscape A4 ID Packet PDF (Front + Back + 3 Specimen Signatures) ─
async function generateIdPacketPdf() {
    if (!state.frontProcessed || !state.frontNameMatches) {
        window.showToast?.('Front ID Required', 'Please upload and pass OCR verification for your Front Student ID first.', 'warning');
        return;
    }
    if (!state.backProcessed || !state.stickerValidated || !state.backBirthdateMatches) {
        window.showToast?.('Back ID Required', 'Please upload and pass Validation Sticker verification for your Back Student ID first.', 'warning');
        return;
    }
    if (!state.sigHasStroke || !sigCanvas) {
        window.showToast?.('Signature Required', 'Please draw your handwritten digital signature on the pad.', 'warning');
        return;
    }

    const JsPDF = window.jspdf?.jsPDF;
    if (!JsPDF) {
        window.showToast?.('PDF Generator Unavailable', 'jsPDF library failed to load. Please refresh the page.', 'error');
        return;
    }

    state.sigDataUrl = sigCanvas.toDataURL('image/png');
    const doc = new JsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });

    const fullName = getStudentDisplayName(profile);
    const studentNo = getStudentNumber(profile);

    // Header
    doc.setFillColor(15, 50, 96);
    doc.rect(0, 0, 297, 22, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(14);
    doc.text('SCHOLARDOC — STUDENT ID & SPECIMEN SIGNATURE VERIFICATION PACKET', 14, 11);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.5);
    doc.text(`USTP Oroquieta City Campus  |  ${activeTerm.displayString}  |  Student: ${fullName} (${studentNo})`, 14, 17.5);

    // Front & Back ID Boxes (side-by-side)
    doc.setTextColor(31, 41, 55);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.text('FRONT STUDENT ID (OCR VERIFIED)', 14, 33);
    doc.text('BACK STUDENT ID & VALIDATION STICKER (OCR VERIFIED)', 154, 33);

    doc.setDrawColor(203, 213, 225);
    doc.roundedRect(14, 36, 128, 82, 3, 3);
    doc.roundedRect(154, 36, 128, 82, 3, 3);

    // Always JPEG data URLs from processDocumentImage -> never breaks on PNG/WEBP inputs!
    doc.addImage(state.frontProcessed.dataUrl, 'JPEG', 17, 39, 122, 76);
    doc.addImage(state.backProcessed.dataUrl, 'JPEG', 157, 39, 122, 76);

    // 3 Specimen Signatures Row (100% parity with Mobile App id_capture_screen.dart)
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.text('THREE (3) SPECIMEN SIGNATURES', 14, 131);

    const sigBoxW = 84;
    const sigBoxH = 42;
    const gap = 8.5;
    for (let i = 0; i < 3; i++) {
        const bx = 14 + i * (sigBoxW + gap);
        doc.setDrawColor(203, 213, 225);
        doc.roundedRect(bx, 135, sigBoxW, sigBoxH, 3, 3);
        doc.addImage(state.sigDataUrl, 'PNG', bx + 4, 138, sigBoxW - 8, sigBoxH - 12);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(8.5);
        doc.setTextColor(100, 116, 139);
        doc.text(`Specimen Signature #${i + 1}`, bx + sigBoxW / 2, 174, { align: 'center' });
    }

    // Footer audit strip
    doc.setFontSize(8.5);
    doc.setTextColor(100, 116, 139);
    doc.text(
        `Generated via ScholarDoc Student Portal on ${new Date().toLocaleString()} • SA: ${state.saNumber || 'Pending'}`,
        14,
        196
    );

    const blob = doc.output('blob');
    state.compiledPdfBlob = blob;
    state.compiledPdfName = `ScholarDoc_ID_${studentNo || 'Student'}_${activeTerm.academicYear}.pdf`;
    state.compiledPdfObjectUrl = trackBlobUrl(URL.createObjectURL(blob));

    openPdfPreviewModal();
}

function openPdfPreviewModal() {
    const modal = document.getElementById('pdf-preview-modal');
    const iframe = document.getElementById('pdf-preview-iframe');
    if (iframe && state.compiledPdfObjectUrl) {
        iframe.src = state.compiledPdfObjectUrl;
    }
    modal?.classList.add('open');
}

document.getElementById('btn-compile-id-pdf')?.addEventListener('click', generateIdPacketPdf);
document.getElementById('btn-preview-compiled-pdf')?.addEventListener('click', openPdfPreviewModal);
document.getElementById('pdf-preview-close')?.addEventListener('click', () => {
    document.getElementById('pdf-preview-modal')?.classList.remove('open');
});
document.getElementById('pdf-preview-cancel')?.addEventListener('click', () => {
    document.getElementById('pdf-preview-modal')?.classList.remove('open');
});
document.getElementById('pdf-preview-confirm')?.addEventListener('click', () => {
    state.compiledPdfConfirmed = true;
    document.getElementById('pdf-preview-modal')?.classList.remove('open');
    document.getElementById('btn-preview-compiled-pdf')?.classList.remove('hidden');
    const statusEl = document.getElementById('compiled-pdf-status');
    if (statusEl) {
        statusEl.innerHTML = `<span style="color:#059669;font-weight:700;">ID Packet Confirmed (${escapeHtml(state.compiledPdfName)})</span> — COR upload is now unlocked!`;
    }
    updateIdCardOverallBadge();
    unlockCorCard();
    window.showToast?.('ID Packet Confirmed', 'Certificate of Registration (COR) upload is now unlocked.', 'success');
});

// ─── Card 2: COR PDF Locked Gate & Validation ───────────────────────────────
function unlockCorCard() {
    const card = document.getElementById('card-cor-upload');
    const sub = document.getElementById('cor-card-subtitle');
    const badge = document.getElementById('cor-status-badge');
    const btn = document.getElementById('btn-cor-upload');

    card?.classList.remove('locked-card-overlay');
    if (sub) sub.textContent = `Upload your official COR PDF for ${activeTerm.displayString} (Name, AY & Semester auto-verified).`;
    if (btn) btn.disabled = false;
    if (badge && !state.corValidated) {
        badge.innerHTML = 'Unlocked — Pending';
        badge.className = 'badge badge-info';
    }
}

function renderCorUploadedState() {
    const badge = document.getElementById('cor-status-badge');
    const viewBtn = document.getElementById('btn-cor-view');
    const zone = document.getElementById('cor-dropzone');
    const preview = document.getElementById('cor-preview-box');
    if (badge) {
        badge.textContent = state.corValidated ? 'COR Verified' : 'Uploaded';
        badge.className = state.corValidated ? 'badge badge-success' : 'badge badge-info';
    }
    if (viewBtn && state.corUrl) {
        viewBtn.href = state.corUrl;
        viewBtn.classList.remove('hidden');
    }
    if (preview && state.corFileName) {
        preview.innerHTML = `
            <i data-lucide="file-check-2" style="width:30px;height:30px;color:#059669;"></i>
            <strong style="font-size:13px;color:var(--text-primary);">${escapeHtml(state.corFileName)}</strong>
        `;
    }
    zone?.classList.toggle('verified', Boolean(state.corValidated));
    if (window.lucide) window.lucide.createIcons();
}

async function handleCorPdfSelected(file) {
    if (!file) return;
    if (!state.compiledPdfConfirmed) {
        window.showToast?.('Locked', 'Complete and confirm your Student ID & Signature packet first.', 'warning');
        return;
    }

    const badge = document.getElementById('cor-status-badge');
    const fb = document.getElementById('cor-feedback');
    const checksGrid = document.getElementById('cor-checks-grid');
    const zone = document.getElementById('cor-dropzone');
    const btn = document.getElementById('btn-cor-upload');

    if (btn) btn.disabled = true;
    if (badge) { badge.textContent = 'Validating COR...'; badge.className = 'badge badge-info'; }
    if (fb) fb.textContent = 'Checking PDF signature and reading COR text...';

    try {
        const res = await validateCorPdfFile(file, {
            expectedName: getStudentDisplayName(profile),
            targetTerm: activeTerm,
            onProgress: (msg) => { if (fb) fb.textContent = msg; }
        });
        state.corResult = res;

        if (checksGrid) {
            checksGrid.classList.remove('hidden');
            checksGrid.innerHTML = `
                <span class="badge ${res.nameMatches ? 'badge-success' : 'badge-error'}">
                    Name: ${res.nameMatches ? 'Matched' : 'Mismatch'}
                </span>
                <span class="badge ${res.yearMatches ? 'badge-success' : 'badge-error'}">
                    AY: ${escapeHtml(res.detectedAcademicYear || 'Not Found')}
                </span>
                <span class="badge ${res.semesterMatches ? 'badge-success' : 'badge-error'}">
                    Semester: ${escapeHtml(res.detectedSemester || 'Not Found')}
                </span>
            `;
        }

        if (!res.isValid) {
            state.corValidated = false;
            if (badge) { badge.textContent = 'COR Failed'; badge.className = 'badge badge-error'; }
            if (fb) fb.innerHTML = `<span style="color:#DC2626;font-weight:600;">${escapeHtml(res.message)}</span>`;
            zone?.classList.add('failed');
            zone?.classList.remove('verified');
            window.showToast?.('COR Validation Failed', res.message, 'error');
            return;
        }

        if (fb) fb.textContent = 'COR verified! Uploading securely to Cloudinary...';
        const uploadedUrl = await StorageService.uploadFile(file, 'submissions/cor', 'raw');
        state.corFile = file;
        state.corUrl = uploadedUrl;
        state.corFileName = file.name;
        state.corValidated = true;

        zone?.classList.remove('failed');
        zone?.classList.add('verified');
        if (fb) fb.innerHTML = `<span style="color:#059669;font-weight:600;">${escapeHtml(res.message)}</span>`;
        renderCorUploadedState();
        window.showToast?.('COR Verified & Uploaded', `COR matched ${activeTerm.displayString}.`, 'success');
    } catch (err) {
        state.corValidated = false;
        if (badge) { badge.textContent = 'Upload Error'; badge.className = 'badge badge-error'; }
        if (fb) fb.innerHTML = `<span style="color:#DC2626;">${escapeHtml(err.message)}</span>`;
        window.showToast?.('COR Error', err.message, 'error');
    } finally {
        if (btn) btn.disabled = false;
    }
}

// ─── Card 3: Landbank ATM Card Proof (AI Verified) ──────────────────────────
function renderAtmUploadedState() {
    const badge = document.getElementById('atm-status-badge');
    const viewBtn = document.getElementById('btn-atm-view');
    const zone = document.getElementById('atm-dropzone');
    const preview = document.getElementById('atm-preview-box');
    if (badge) {
        badge.textContent = state.atmVerified ? 'AI Verified' : 'Uploaded';
        badge.className = state.atmVerified ? 'badge badge-success' : 'badge badge-info';
    }
    if (viewBtn && state.atmCardUrl) {
        viewBtn.href = state.atmCardUrl;
        viewBtn.classList.remove('hidden');
    }
    if (preview && state.atmCardUrl) {
        const isImg = !state.atmCardUrl.toLowerCase().endsWith('.pdf');
        preview.innerHTML = isImg
            ? `<img src="${escapeHtml(state.atmCardUrl)}" alt="ATM Proof" style="max-height:110px;max-width:100%;border-radius:8px;object-fit:contain;">`
            : `<i data-lucide="file-check" style="width:28px;height:28px;color:#059669;"></i><strong style="font-size:12.5px;">${escapeHtml(state.atmCardFileName)}</strong>`;
    }
    zone?.classList.add('verified');
    zone?.classList.remove('failed');
    if (window.lucide) window.lucide.createIcons();
}

async function handleAtmFileSelected(file) {
    if (!file) return;
    if (!validateSaInput()) {
        window.showToast?.('Enter SA Number First', 'Please enter your valid 10–12 digit Landbank SA Number before uploading ATM Proof.', 'warning');
        document.getElementById('submit-sa-input')?.focus();
        return;
    }

    const badge = document.getElementById('atm-status-badge');
    const fb = document.getElementById('atm-feedback');
    const zone = document.getElementById('atm-dropzone');

    const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
    if (isPdf) {
        const buf = await file.arrayBuffer();
        if (!isPdfMagicBytes(new Uint8Array(buf))) {
            window.showToast?.('Invalid PDF', 'Selected ATM proof PDF is not a valid PDF document.', 'error');
            return;
        }
        try {
            if (badge) { badge.textContent = 'Uploading...'; badge.className = 'badge badge-info'; }
            const url = await StorageService.uploadFile(file, 'submissions/atm', 'raw');
            state.atmCardUrl = url;
            state.atmCardFileName = file.name;
            state.atmVerified = true;
            if (fb) fb.innerHTML = `<span style="color:#059669;font-weight:600;">PDF uploaded for admin SA verification.</span>`;
            renderAtmUploadedState();
            window.showToast?.('ATM Proof Uploaded', file.name, 'success');
        } catch (err) {
            if (badge) { badge.textContent = 'Failed'; badge.className = 'badge badge-error'; }
            window.showToast?.('Upload Failed', err.message, 'error');
        }
        return;
    }

    try {
        const imgEl = await loadImageElement(file);
        openDocumentCropModal(imgEl, {
            title: 'Crop & Verify Landbank ATM Card Proof',
            defaultPreset: 'id',
            onApply: async (processed) => {
                if (badge) { badge.textContent = 'Verifying ATM...'; badge.className = 'badge badge-info'; }
                if (fb) fb.textContent = 'Verifying Account Holder Name & SA Number via Document AI...';
                try {
                    const res = await scanAtmProof({
                        base64Image: processed.base64,
                        expectedName: getStudentDisplayName(profile),
                        expectedSaNumber: state.saNumber
                    });
                    if (!res?.isValid) {
                        state.atmVerified = false;
                        if (badge) { badge.textContent = 'ATM Mismatch'; badge.className = 'badge badge-error'; }
                        if (fb) fb.innerHTML = `<span style="color:#DC2626;font-weight:600;">${escapeHtml(res.message || 'ATM proof does not match your name or SA number.')}</span>`;
                        zone?.classList.add('failed');
                        zone?.classList.remove('verified');
                        window.showToast?.('ATM Verification Failed', res.message || 'Check your SA number or upload a clearer photo.', 'error');
                        return;
                    }
                    if (fb) fb.textContent = 'ATM proof verified! Uploading securely...';
                    const url = await StorageService.uploadDataUrl(processed.dataUrl, `ATM_Proof_${getStudentNumber(profile) || 'student'}.jpg`, 'submissions/atm', 'image');
                    state.atmCardUrl = url;
                    state.atmCardFileName = file.name;
                    state.atmVerified = true;
                    state.atmDetectedSa = res.detectedSaNumber || state.saNumber;
                    state.atmDetectedName = res.detectedName || '';
                    if (fb) fb.innerHTML = `<span style="color:#059669;font-weight:600;">${escapeHtml(res.message || 'ATM account holder & SA number verified!')}</span>`;
                    renderAtmUploadedState();
                    window.showToast?.('ATM Proof Verified', 'Account holder name and SA number matched.', 'success');
                } catch (err) {
                    if (badge) { badge.textContent = 'Error'; badge.className = 'badge badge-error'; }
                    if (fb) fb.innerHTML = `<span style="color:#DC2626;">${escapeHtml(err.message)}</span>`;
                    window.showToast?.('ATM Verification Error', err.message, 'error');
                }
            }
        });
    } catch (e) {
        window.showToast?.('Invalid Image', e.message, 'error');
    }
}

// ─── Card 4: Deposit Slip Proof ─────────────────────────────────────────────
function renderDepositUploadedState() {
    const badge = document.getElementById('deposit-status-badge');
    const viewBtn = document.getElementById('btn-deposit-view');
    const zone = document.getElementById('deposit-dropzone');
    const preview = document.getElementById('deposit-preview-box');
    if (badge) { badge.textContent = 'Uploaded'; badge.className = 'badge badge-success'; }
    if (viewBtn && state.depositSlipUrl) {
        viewBtn.href = state.depositSlipUrl;
        viewBtn.classList.remove('hidden');
    }
    if (preview && state.depositSlipUrl) {
        const isImg = !state.depositSlipUrl.toLowerCase().endsWith('.pdf');
        preview.innerHTML = isImg
            ? `<img src="${escapeHtml(state.depositSlipUrl)}" alt="Deposit Slip" style="max-height:110px;max-width:100%;border-radius:8px;object-fit:contain;">`
            : `<i data-lucide="file-check" style="width:28px;height:28px;color:#059669;"></i><strong style="font-size:12.5px;">${escapeHtml(state.depositSlipFileName)}</strong>`;
    }
    zone?.classList.add('verified');
    if (window.lucide) window.lucide.createIcons();
}

async function handleDepositFileSelected(file) {
    if (!file) return;
    const badge = document.getElementById('deposit-status-badge');
    const fb = document.getElementById('deposit-feedback');
    const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');

    const uploadAction = async (uploadPromise, name) => {
        if (badge) { badge.textContent = 'Uploading...'; badge.className = 'badge badge-info'; }
        const url = await uploadPromise;
        state.depositSlipUrl = url;
        state.depositSlipFileName = name;
        if (fb) fb.innerHTML = `<span style="color:#059669;font-weight:600;">Deposit slip uploaded cleanly.</span>`;
        renderDepositUploadedState();
        window.showToast?.('Deposit Slip Uploaded', name, 'success');
    };

    try {
        if (isPdf) {
            const buf = await file.arrayBuffer();
            if (!isPdfMagicBytes(new Uint8Array(buf))) {
                window.showToast?.('Invalid PDF', 'Selected deposit slip is not a valid PDF.', 'error');
                return;
            }
            await uploadAction(StorageService.uploadFile(file, 'submissions/deposit', 'raw'), file.name);
        } else {
            const imgEl = await loadImageElement(file);
            openDocumentCropModal(imgEl, {
                title: 'Crop & Enhance Deposit Slip Proof',
                defaultPreset: 'full',
                onApply: async (processed) => {
                    try {
                        await uploadAction(
                            StorageService.uploadDataUrl(processed.dataUrl, `Deposit_Slip_${getStudentNumber(profile) || 'student'}.jpg`, 'submissions/deposit', 'image'),
                            file.name
                        );
                    } catch (err) {
                        if (badge) { badge.textContent = 'Failed'; badge.className = 'badge badge-error'; }
                        window.showToast?.('Upload Failed', err.message, 'error');
                    }
                }
            });
        }
    } catch (err) {
        if (badge) { badge.textContent = 'Failed'; badge.className = 'badge badge-error'; }
        window.showToast?.('Upload Error', err.message, 'error');
    }
}

// ─── Step 1 -> Step 2 Gate & Final Review ───────────────────────────────────
function validateStep1BeforeFinal() {
    if (!validateSaInput()) {
        window.showToast?.('Invalid SA Number', 'Please enter a valid 10–12 digit Landbank SA Number.', 'warning');
        return false;
    }
    if (!state.compiledPdfConfirmed || (!state.compiledPdfBlob && !state.existingSubmissionPdfUrl)) {
        window.showToast?.('ID Packet Required', 'Please verify your Front & Back ID, sign, and confirm your compiled ID Packet PDF.', 'warning');
        return false;
    }
    if (!state.corUrl || !state.corValidated) {
        window.showToast?.('Verified COR Required', 'Please upload a valid Certificate of Registration (COR) PDF matching your name and active term.', 'warning');
        return false;
    }
    if (!state.atmCardUrl && !state.depositSlipUrl) {
        window.showToast?.('Banking Proof Required', 'Please upload your Landbank ATM Card Proof and/or Deposit Slip Proof.', 'warning');
        return false;
    }
    if (state.atmCardUrl && !state.atmVerified) {
        window.showToast?.('ATM Proof Unverified', 'Your uploaded ATM proof did not pass AI verification. Please re-upload a clearer image.', 'warning');
        return false;
    }
    return true;
}

function renderFinalReviewSummary() {
    const el = document.getElementById('final-review-summary');
    if (!el) return;
    const rows = [
        ['Student Name', getStudentDisplayName(profile)],
        ['Student ID', getStudentNumber(profile) || '—'],
        ['Active Term', activeTerm.displayString],
        ['Landbank SA Number', `${state.saNumber} (${formatMaskedSa(state.saNumber)})`],
        ['ID & 3-Signature Packet', `${state.compiledPdfName || 'ID Packet PDF'} (Verified)`],
        ['Certificate of Registration', `${state.corFileName || 'COR.pdf'} (AI Verified)`],
        ['Landbank ATM Proof', state.atmCardUrl ? `${state.atmCardFileName} (Verified)` : 'Not Attached'],
        ['Deposit Slip Proof', state.depositSlipUrl ? `${state.depositSlipFileName} (Attached)` : 'Not Attached']
    ];
    el.innerHTML = rows.map(([k, v]) => `
        <div style="padding:12px 14px;border-radius:11px;background:var(--surface-muted);border:1px solid var(--border-color);">
            <div style="font-size:11px;font-weight:700;text-transform:uppercase;color:var(--text-secondary);">${escapeHtml(k)}</div>
            <div style="font-size:13.5px;font-weight:700;color:var(--text-primary);margin-top:3px;word-break:break-word;">${escapeHtml(v)}</div>
        </div>
    `).join('');
}

// ─── Final Submission Commit (100% Mobile App Parity) ───────────────────────
async function commitFinalSubmission() {
    const confirmBox = document.getElementById('final-confirm-checkbox');
    if (!confirmBox?.checked) {
        window.showToast?.('Confirmation Required', 'Please check the authenticity declaration before submitting.', 'warning');
        return;
    }

    const submitBtn = document.getElementById('btn-final-submit');
    if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.innerHTML = '<div class="sync-spinner" style="border-color:#fff;border-top-color:transparent;"></div> Submitting Application...';
    }

    try {
        const studentNo = getStudentNumber(profile);
        const fullName = getStudentDisplayName(profile);
        const nowIso = new Date().toISOString();

        // 1. Upload compiled ID PDF + Front/Back ID + Signature PNG to Cloudinary (when newly generated)
        let pdfUrl = state.existingSubmissionPdfUrl;
        let frontUrl = profile.idFrontUrl || profile.id_front_url || '';
        let backUrl = profile.idBackUrl || profile.id_back_url || '';
        let signatureUrl = parseDocumentsJson(profile).signatureUrl || '';

        if (state.compiledPdfBlob) {
            pdfUrl = await StorageService.uploadBytes(
                state.compiledPdfBlob,
                state.compiledPdfName || `ID_Packet_${studentNo}.pdf`,
                'submissions/id_packets',
                'application/pdf'
            );
        }
        if (state.frontProcessed?.dataUrl) {
            frontUrl = await StorageService.uploadDataUrl(
                state.frontProcessed.dataUrl,
                `Front_ID_${studentNo}.jpg`,
                'submissions/ids',
                'image'
            );
        }
        if (state.backProcessed?.dataUrl) {
            backUrl = await StorageService.uploadDataUrl(
                state.backProcessed.dataUrl,
                `Back_ID_${studentNo}.jpg`,
                'submissions/ids',
                'image'
            );
        }
        if (state.sigDataUrl) {
            signatureUrl = await StorageService.uploadDataUrl(
                state.sigDataUrl,
                `Signature_${studentNo}.png`,
                'submissions/signatures',
                'image'
            );
        }

        // 2. Build merged `documents` JSONB + whitelisted top-level columns
        const existingDocs = parseDocumentsJson(profile);
        const existingFam = parseFamilyDetails(profile);
        const mergedDocs = {
            ...existingDocs,
            saNumber: state.saNumber,
            sa_number: state.saNumber,
            saVerificationStatus: 'Verified',
            sa_verification_status: 'Verified',
            idValidationStatus: 'Verified',
            id_validation_status: 'Verified',
            corValidationStatus: 'Verified',
            cor_validation_status: 'Verified',
            saAdminConfirmed: false,
            sa_admin_confirmed: false,
            saConfirmedAt: null,
            sa_confirmed_at: null,
            saConfirmedBy: null,
            sa_confirmed_by: null,
            idAdminConfirmed: false,
            id_admin_confirmed: false,
            idConfirmedAt: null,
            id_confirmed_at: null,
            idConfirmedBy: null,
            id_confirmed_by: null,
            academicYear: activeTerm.academicYear,
            semester: activeTerm.semester,
            submittedAt: nowIso,
            submissionPdfUrl: pdfUrl,
            submissionPdfName: state.compiledPdfName,
            idFrontUrl: frontUrl,
            idBackUrl: backUrl,
            signatureUrl,
            frontNameMatches: state.frontNameMatches,
            frontDetectedName: state.frontDetectedName,
            stickerValidated: state.stickerValidated,
            backBirthdateMatches: state.backBirthdateMatches,
            backDetectedBirthdate: state.backDetectedBirthdate,
            corUrl: state.corUrl,
            corFileName: state.corFileName,
            corValidated: state.corValidated,
            corAcademicYear: state.corResult?.detectedAcademicYear || activeTerm.academicYear,
            corSemester: state.corResult?.detectedSemester || activeTerm.semester,
            corDetectedName: state.corResult?.detectedName || fullName,
            corUploadedAt: nowIso,
            atmCardUrl: state.atmCardUrl || existingDocs.atmCardUrl || null,
            atmCardFileName: state.atmCardFileName || existingDocs.atmCardFileName || null,
            atmVerified: state.atmVerified,
            atmExtractedSaNumber: state.atmDetectedSa || state.saNumber,
            depositSlipUrl: state.depositSlipUrl || existingDocs.depositSlipUrl || null,
            depositSlipFileName: state.depositSlipFileName || existingDocs.depositSlipFileName || null
        };

        const payload = {
            status: 'Verified',
            saNumber: state.saNumber,
            sa_number: state.saNumber,
            saVerificationStatus: 'Verified',
            sa_verification_status: 'Verified',
            idValidationStatus: 'Verified',
            id_validation_status: 'Verified',
            submissionPdfUrl: pdfUrl,
            submission_pdf_url: pdfUrl,
            submissionPdfName: state.compiledPdfName,
            submission_pdf_name: state.compiledPdfName,
            pdfVerified: true,
            idFrontUrl: frontUrl,
            id_front_url: frontUrl,
            idBackUrl: backUrl,
            id_back_url: backUrl,
            atmCardUrl: state.atmCardUrl || null,
            atm_card_url: state.atmCardUrl || null,
            atmCardFileName: state.atmCardFileName || null,
            academicYear: activeTerm.academicYear,
            academic_year: activeTerm.academicYear,
            semester: activeTerm.semester,
            stickerValidated: Boolean(state.stickerValidated),
            sticker_validated: Boolean(state.stickerValidated),
            submittedAt: nowIso,
            submitted_at: nowIso,
            requiresResubmission: false,
            adminRemarks: null,
            admin_remarks: null,
            updated_at: nowIso,
            updatedAt: nowIso,
            familyDetails: { ...existingFam, saNumber: state.saNumber },
            documents: mergedDocs
        };

        await updateStudentGranteeRecord(sb, { uid, studentNo, payload });

        // 3. Sync school_students & annex_form_2
        await syncGranteeToRelatedTables(sb, {
            studentNo,
            saNumber: state.saNumber,
            academicYear: activeTerm.academicYear,
            semester: activeTerm.semester
        });

        // 4. Write audit log
        await logStudentAudit(sb, {
            action: `Submitted documentary requirements for ${activeTerm.displayString} (ID Packet, COR & Banking Proof)`,
            profile,
            uid,
            studentId: studentNo
        });

        // 5. Dispatch Student, Superadmin (single consolidated requirement alert), and Admin Notifications (+ Student SMS)
        await NotificationService.sendNotification({
            studentId: uid,
            title: 'Documents Verified & Submitted',
            message: `Your scholarship documentary requirements for ${activeTerm.displayString} have been automatically verified and recorded for admin confirmation.`,
            type: 'success'
        });

        const studentIdentifier = studentNo ? ` (${studentNo})` : '';
        await Promise.allSettled([
            NotificationService.sendNotification({
                studentId: 'superadmin',
                title: 'New Submission: Student Requirement Uploaded',
                message: `${fullName}${studentIdentifier} uploaded scholarship requirements for ${activeTerm.displayString}.`,
                type: 'info'
            }),
            NotificationService.sendNotification({
                studentId: 'admin',
                title: `New Submission: ${fullName}`,
                message: `${fullName}${studentIdentifier} submitted scholarship requirements for ${activeTerm.displayString}.`,
                type: 'info'
            })
        ]);

        const phone = getStudentContactNumber(profile);
        if (phone) {
            NotificationService.sendStudentSms({
                studentId: studentNo,
                uid,
                studentNo,
                phone,
                eventType: 'submission_received',
                title: 'Documents Submitted',
                message: `ScholarDoc: Your documentary requirements for ${activeTerm.displayString} have been automatically verified and recorded for admin confirmation.`
            });
        }

        await window.refreshStudentProfile?.();
        window.showToast?.('Requirements Verified!', `Your requirements for ${activeTerm.displayString} are now automatically verified.`, 'success');
        window.loadView?.('status');
    } catch (err) {
        console.error('[Submit Application]', err);
        window.showToast?.('Submission Failed', err.message || 'Could not complete submission.', 'error');
        if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.innerHTML = '<i data-lucide="send"></i> Submit Application';
            if (window.lucide) window.lucide.createIcons();
        }
    }
}

// ─── Wire All Buttons & Inputs ──────────────────────────────────────────────
document.getElementById('btn-step0-next')?.addEventListener('click', () => setStep(1));
document.getElementById('btn-step1-back')?.addEventListener('click', () => setStep(0));
document.getElementById('btn-step1-next')?.addEventListener('click', () => {
    if (validateStep1BeforeFinal()) setStep(2);
});
document.getElementById('btn-step2-back')?.addEventListener('click', () => setStep(1));
document.getElementById('btn-final-submit')?.addEventListener('click', commitFinalSubmission);

document.getElementById('stepper-0')?.addEventListener('click', () => setStep(0));
document.getElementById('stepper-1')?.addEventListener('click', () => setStep(1));
document.getElementById('stepper-2')?.addEventListener('click', () => {
    if (validateStep1BeforeFinal()) setStep(2);
});

// File trigger buttons
document.getElementById('btn-front-upload')?.addEventListener('click', () => document.getElementById('input-front-id-file')?.click());
document.getElementById('btn-front-camera')?.addEventListener('click', () => document.getElementById('input-front-id-camera')?.click());
document.getElementById('btn-front-retry')?.addEventListener('click', runFrontIdOcr);

document.getElementById('btn-back-upload')?.addEventListener('click', () => document.getElementById('input-back-id-file')?.click());
document.getElementById('btn-back-camera')?.addEventListener('click', () => document.getElementById('input-back-id-camera')?.click());
document.getElementById('btn-back-retry')?.addEventListener('click', runBackIdOcr);

document.getElementById('btn-cor-upload')?.addEventListener('click', () => document.getElementById('input-cor-pdf')?.click());
document.getElementById('btn-atm-upload')?.addEventListener('click', () => document.getElementById('input-atm-file')?.click());
document.getElementById('btn-deposit-upload')?.addEventListener('click', () => document.getElementById('input-deposit-file')?.click());

// File input change listeners (reset value afterwards so same file can be re-selected)
['input-front-id-file', 'input-front-id-camera'].forEach((id) => {
    document.getElementById(id)?.addEventListener('change', (e) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (file) handleFrontIdSelected(file);
    });
});
['input-back-id-file', 'input-back-id-camera'].forEach((id) => {
    document.getElementById(id)?.addEventListener('change', (e) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (file) handleBackIdSelected(file);
    });
});
document.getElementById('input-cor-pdf')?.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) handleCorPdfSelected(file);
});
document.getElementById('input-atm-file')?.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) handleAtmFileSelected(file);
});
document.getElementById('input-deposit-file')?.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) handleDepositFileSelected(file);
});

window.registerViewCleanup?.(() => {
    blobUrls.forEach((u) => { try { URL.revokeObjectURL(u); } catch (_) {} });
    blobUrls.clear();
});

// Init
initSubmitView();
