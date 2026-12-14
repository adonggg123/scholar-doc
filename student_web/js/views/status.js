// ScholarDoc Student Web — Verification Status View
// Mirrors lib/screens/status/status_tracking_screen.dart:
// Academic Period switcher + Archive warning + semester reset, 5-state banner,
// real official remarks only, 4-stage interactive timeline, masked SA display.

import {
    getCurrentTerm,
    syncActiveTerm,
    termsEqual,
    evaluateSubmissionForTerm,
    getAvailableTerms
} from '../services/academic_term.js';
import {
    parseDocumentsJson,
    getStudentSaNumber,
    formatMaskedSa,
    escapeHtml,
    formatDateTime,
    pickNonEmpty
} from '../services/profile_sync.js';

const sb = window.supabaseClient;
let selectedTerm = getCurrentTerm();

function normalizeStageState(raw, { hasSubmitted, fallbackDone = false }) {
    if (!hasSubmitted) return 'pending-upload';
    const s = String(raw || '').toLowerCase().trim();
    if (s.includes('verif') || s.includes('approv') || s.includes('valid') && !s.includes('invalid')) return 'done';
    if (s.includes('reject') || s.includes('denied') || s.includes('invalid')) return 'rejected';
    if (s.includes('correction') || s.includes('revision') || s.includes('resub') || s.includes('action')) return 'action';
    if (fallbackDone) return 'done';
    return 'pending';
}

function renderStatusTracking() {
    const profile = window.currentStudentProfile;
    if (!profile) return;

    const activeTerm = getCurrentTerm();
    const isArchive = !termsEqual(selectedTerm, activeTerm);
    const evalRes = evaluateSubmissionForTerm(profile, selectedTerm);
    const hasSubmitted = evalRes.hasSubmittedForTerm;
    const docs = parseDocumentsJson(profile);

    // Top Academic Period Bar
    const cycleBadge = document.getElementById('status-cycle-badge');
    const selectedTermEl = document.getElementById('status-selected-term');
    const archiveBanner = document.getElementById('status-archive-banner');
    const archiveMsg = document.getElementById('status-archive-msg');

    if (cycleBadge) {
        cycleBadge.textContent = isArchive ? 'ARCHIVE' : 'CURRENT CYCLE';
        cycleBadge.className = isArchive ? 'badge badge-warning' : 'badge badge-success';
    }
    if (selectedTermEl) selectedTermEl.textContent = selectedTerm.displayString;
    if (archiveBanner) archiveBanner.classList.toggle('hidden', !isArchive);
    if (archiveMsg) {
        archiveMsg.textContent = `Viewing archived records for ${selectedTerm.displayString}. Active cycle is ${activeTerm.displayString}.`;
    }

    // 5-State Main Banner
    const overallRaw = String(profile.status || '').trim().toLowerCase();
    const requiresResub = profile.requiresResubmission === true;
    const bannerEl = document.getElementById('status-main-banner');
    const bannerIcon = document.getElementById('status-banner-icon');
    const bannerTitle = document.getElementById('status-banner-title');
    const bannerSub = document.getElementById('status-banner-subtitle');
    const dateLabel = document.getElementById('status-banner-date-label');
    const dateVal = document.getElementById('status-banner-date-val');

    let bannerClass = 'status-banner-none';
    let iconName = 'file-clock';
    let titleText = 'No Submission Yet';
    let subText = `You have not uploaded your requirements for ${selectedTerm.displayString}.`;

    if (hasSubmitted) {
        if (requiresResub || overallRaw.includes('correction') || overallRaw.includes('revision') || overallRaw.includes('action')) {
            bannerClass = 'status-banner-warning';
            iconName = 'alert-triangle';
            titleText = 'Action Required';
            subText = 'Administrator requested revisions on one or more submitted documents.';
        } else if (overallRaw.includes('reject') || overallRaw.includes('denied')) {
            bannerClass = 'status-banner-rejected';
            iconName = 'x-circle';
            titleText = 'Submission Denied';
            subText = 'Your submission was denied. Please review remarks and resubmit.';
        } else if (overallRaw.includes('verif') || overallRaw.includes('approv')) {
            bannerClass = 'status-banner-approved';
            iconName = 'badge-check';
            titleText = 'Requirements Verified';
            subText = `All documentary requirements for ${selectedTerm.displayString} are approved.`;
        } else {
            bannerClass = 'status-banner-pending';
            iconName = 'hourglass';
            titleText = 'Under Evaluation';
            subText = 'Your documents have been received and are being verified by the Scholarship Office.';
        }
    }

    if (bannerEl) bannerEl.className = `status-banner-card ${bannerClass}`;
    if (bannerIcon) bannerIcon.innerHTML = `<i data-lucide="${iconName}" style="width:26px;height:26px;color:#fff;"></i>`;
    if (bannerTitle) bannerTitle.textContent = titleText;
    if (bannerSub) bannerSub.textContent = subText;
    if (dateLabel) dateLabel.textContent = hasSubmitted ? 'SUBMITTED ON' : 'STATUS';
    if (dateVal) {
        dateVal.textContent = hasSubmitted
            ? formatDateTime(evalRes.submittedAt || profile.updatedAt || profile.updated_at).full
            : (isArchive ? 'No Record Found' : `Awaiting ${selectedTerm.semester} Upload`);
    }

    // Official Administrator Remarks (ONLY real remarks when submitted for this term)
    const remarks = pickNonEmpty([profile.adminRemarks, profile.admin_remarks, docs.adminRemarks]);
    const remarksCard = document.getElementById('status-remarks-card');
    const remarksText = document.getElementById('status-remarks-text');
    const showRemarks = Boolean(hasSubmitted && remarks);
    remarksCard?.classList.toggle('hidden', !showRemarks);
    if (remarksText && showRemarks) remarksText.textContent = remarks;

    // 4-Stage Milestones
    const overallVerified = hasSubmitted && (overallRaw.includes('verif') || overallRaw.includes('approv'));
    const stage1State = 'done';
    const stage2State = hasSubmitted
        ? (requiresResub ? 'action' : (overallRaw.includes('reject') ? 'rejected' : 'done'))
        : 'pending-upload';

    const saStatusRaw = pickNonEmpty([profile.saVerificationStatus, profile.sa_verification_status, docs.saVerificationStatus, docs.sa_verification_status]);
    const saConfirmed = docs.saAdminConfirmed === true || docs.sa_admin_confirmed === true;
    const stage3State = normalizeStageState(saStatusRaw, { hasSubmitted, fallbackDone: overallVerified || hasSubmitted });

    const idStatusRaw = pickNonEmpty([profile.idValidationStatus, profile.id_validation_status, docs.idValidationStatus, docs.id_validation_status]);
    const idConfirmed = docs.idAdminConfirmed === true || docs.id_admin_confirmed === true;
    const stage4State = normalizeStageState(idStatusRaw, { hasSubmitted, fallbackDone: overallVerified || hasSubmitted });

    const stages = [
        {
            title: '1. Account Registration & Eligibility',
            subtitle: 'Verified official scholarship grantee record in USTP database.',
            state: stage1State,
            badge: 'Verified',
            clickable: false
        },
        {
            title: '2. Requirements & Proof Submission',
            subtitle: hasSubmitted
                ? `Uploaded packet for ${selectedTerm.displayString} (ID, Signature, COR, Banking Proof).`
                : `Upload your Student ID, Digital Signature, COR PDF, and ATM/Deposit Slip for ${selectedTerm.displayString}.`,
            state: stage2State,
            badge: hasSubmitted
                ? (stage2State === 'action' ? 'Needs Correction' : stage2State === 'rejected' ? 'Denied' : 'Submitted')
                : 'Awaiting Upload',
            clickable: !hasSubmitted || stage2State === 'action' || stage2State === 'rejected'
        },
        {
            title: '3. Savings Account (SA) Number Verification',
            subtitle: hasSubmitted
                ? `Landbank SA Account: ${formatMaskedSa(getStudentSaNumber(profile))} • Status: ${saStatusRaw || 'Verified'}${stage3State === 'done' ? (saConfirmed ? ' • Confirmed by Admin' : ' • Auto-Verified') : ''}`
                : 'Pending Landbank SA number submission and banking proof verification.',
            state: stage3State,
            badge: stage3State === 'done'
                ? (saConfirmed ? 'Verified • Confirmed' : 'Verified')
                : stage3State === 'action' ? 'Needs Correction'
                    : stage3State === 'rejected' ? 'Rejected'
                        : hasSubmitted ? (saStatusRaw || 'Verified') : 'Not Started',
            clickable: !hasSubmitted || stage3State === 'action' || stage3State === 'rejected'
        },
        {
            title: '4. ID Card, Digital Signature & COR Validation',
            subtitle: hasSubmitted
                ? `ID Validation: ${idStatusRaw || 'Verified'}${stage4State === 'done' ? (idConfirmed ? ' • Confirmed by Admin' : ' • Auto-Verified') : ''} • COR: ${docs.corValidated ? 'AI Verified' : (docs.corUrl ? 'Uploaded' : 'Not Uploaded')}`
                : 'Pending School ID validation sticker, digital signature, and COR verification.',
            state: stage4State,
            badge: stage4State === 'done'
                ? (idConfirmed ? 'Verified • Confirmed' : 'Verified')
                : stage4State === 'action' ? 'Needs Correction'
                    : stage4State === 'rejected' ? 'Rejected'
                        : hasSubmitted ? (idStatusRaw || 'Verified') : 'Not Started',
            clickable: !hasSubmitted || stage4State === 'action' || stage4State === 'rejected'
        }
    ];

    const completedCount = stages.filter((s) => s.state === 'done').length;
    const pct = Math.round((completedCount / 4) * 100);
    const pctEl = document.getElementById('status-progress-pct');
    const fillEl = document.getElementById('status-progress-fill');
    const progSub = document.getElementById('status-progress-subtitle');
    if (pctEl) pctEl.textContent = `${pct}%`;
    if (fillEl) fillEl.style.width = `${pct}%`;
    if (progSub) progSub.textContent = `${completedCount} of 4 verification milestones completed`;

    const stateMeta = {
        done: { cls: 'stage-done', icon: 'check', badgeCls: 'badge-success' },
        pending: { cls: 'stage-pending', icon: 'clock', badgeCls: 'badge-info' },
        action: { cls: 'stage-action', icon: 'alert-triangle', badgeCls: 'badge-warning' },
        rejected: { cls: 'stage-rejected', icon: 'x', badgeCls: 'badge-error' },
        'pending-upload': { cls: '', icon: 'circle-dashed', badgeCls: 'badge-neutral' }
    };

    const timelineEl = document.getElementById('status-timeline-list');
    if (timelineEl) {
        timelineEl.innerHTML = stages.map((st) => {
            const m = stateMeta[st.state] || stateMeta['pending-upload'];
            return `
                <div class="timeline-stage ${m.cls}">
                    <div class="timeline-node"><i data-lucide="${m.icon}" style="width:16px;height:16px;"></i></div>
                    <div class="timeline-stage-card ${st.clickable && !isArchive ? 'clickable' : ''}" data-clickable="${st.clickable && !isArchive ? '1' : '0'}">
                        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
                            <strong style="font-size:14px;color:var(--text-primary);">${escapeHtml(st.title)}</strong>
                            <span class="badge ${m.badgeCls}">${escapeHtml(st.badge)}</span>
                        </div>
                        <p style="margin:6px 0 0 0;font-size:12.5px;color:var(--text-secondary);line-height:1.5;">
                            ${escapeHtml(st.subtitle)}
                        </p>
                        ${st.clickable && !isArchive ? `
                            <div style="margin-top:8px;font-size:11.5px;font-weight:700;color:var(--primary-color);display:inline-flex;align-items:center;gap:4px;">
                                Complete this step <i data-lucide="arrow-right" style="width:12px;height:12px;"></i>
                            </div>
                        ` : ''}
                    </div>
                </div>
            `;
        }).join('');

        timelineEl.querySelectorAll('.timeline-stage-card[data-clickable="1"]').forEach((card) => {
            card.addEventListener('click', () => window.loadView?.('submit'));
        });
    }

    // Primary CTA button label
    const primaryCta = document.getElementById('status-primary-cta');
    if (primaryCta) {
        if (isArchive) {
            primaryCta.innerHTML = `<i data-lucide="rotate-ccw"></i> Switch to Active Cycle (${escapeHtml(activeTerm.academicYear)})`;
            primaryCta.onclick = () => {
                selectedTerm = getCurrentTerm();
                renderStatusTracking();
            };
        } else if (!hasSubmitted) {
            primaryCta.innerHTML = `<i data-lucide="upload-cloud"></i> Submit Requirements for AY ${escapeHtml(selectedTerm.academicYear)}`;
            primaryCta.onclick = () => window.loadView?.('submit');
        } else if (requiresResub || overallRaw.includes('correction') || overallRaw.includes('reject')) {
            primaryCta.innerHTML = `<i data-lucide="refresh-cw"></i> Resubmit / Fix Requirements`;
            primaryCta.onclick = () => window.loadView?.('submit');
        } else {
            primaryCta.innerHTML = `<i data-lucide="file-check"></i> Update / Review Documents`;
            primaryCta.onclick = () => window.loadView?.('submit');
        }
    }

    if (window.lucide) window.lucide.createIcons();
}

// ─── Term Selector Modal ────────────────────────────────────────────────────
function openTermModal() {
    const modal = document.getElementById('status-term-modal');
    const optionsEl = document.getElementById('status-term-options');
    if (!modal || !optionsEl) return;

    const activeTerm = getCurrentTerm();
    const terms = getAvailableTerms(window.currentStudentProfile);

    optionsEl.innerHTML = terms.map((t, idx) => {
        const isCurrent = termsEqual(t, activeTerm);
        const isSelected = termsEqual(t, selectedTerm);
        return `
            <button type="button" class="btn ${isSelected ? 'btn-primary' : 'btn-secondary'}" data-term-idx="${idx}"
                style="justify-content:space-between;width:100%;padding:12px 14px;">
                <span>${escapeHtml(t.displayString)}</span>
                <span class="badge ${isCurrent ? 'badge-success' : 'badge-neutral'}" style="${isSelected ? 'background:rgba(255,255,255,0.2);color:#fff;' : ''}">
                    ${isCurrent ? 'Active' : 'Archive'}
                </span>
            </button>
        `;
    }).join('');

    optionsEl.querySelectorAll('button[data-term-idx]').forEach((btn) => {
        btn.addEventListener('click', () => {
            selectedTerm = terms[Number(btn.dataset.termIdx)] || activeTerm;
            modal.classList.remove('open');
            renderStatusTracking();
        });
    });

    modal.classList.add('open');
}

document.getElementById('status-switch-term-btn')?.addEventListener('click', openTermModal);
document.getElementById('close-term-modal-btn')?.addEventListener('click', () => {
    document.getElementById('status-term-modal')?.classList.remove('open');
});
document.getElementById('status-term-modal')?.addEventListener('click', (e) => {
    if (e.target.id === 'status-term-modal') e.target.classList.remove('open');
});

document.getElementById('status-back-active-btn')?.addEventListener('click', () => {
    selectedTerm = getCurrentTerm();
    renderStatusTracking();
});

document.getElementById('status-history-cta')?.addEventListener('click', () => window.loadView?.('history'));

document.getElementById('status-refresh-btn')?.addEventListener('click', async () => {
    await window.refreshStudentProfile?.();
    await syncActiveTerm({ supabaseClient: sb, studentUid: window.currentStudentUid });
    selectedTerm = getCurrentTerm();
    renderStatusTracking();
    window.showToast?.('Status Synced', 'Loaded latest verification milestones.', 'success');
});

const onProfileUpdated = () => renderStatusTracking();
window.addEventListener('scholardoc:profile-updated', onProfileUpdated);
window.registerViewCleanup?.(() => {
    window.removeEventListener('scholardoc:profile-updated', onProfileUpdated);
});

// Init
renderStatusTracking();
