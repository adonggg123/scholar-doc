// js/views/id_validation.js
import { SmsNotificationService } from '../services/sms_notification_service.js';
import { StudentSyncService } from '../services/student_sync_service.js';
import { AcademicYearService } from '../services/academic_year_service.js';
import { DocumentDownloadService } from '../services/document_download_service.js';
const supabase = window.supabaseClient;

let allImportedStudents = [];
let idStudents = [];
let filteredIdStudents = [];
let selectedIndex = 0;
let isUpdating = false;
const autoPersistedIdUids = new Set();

function getEffectiveIdStatus(s) {
    if (!s) return 'Verified';
    const raw = s.documents?.idValidationStatus || s.documents?.id_validation_status || s.idValidationStatus || s.id_validation_status || '';
    const lower = String(raw).toLowerCase().trim();
    if (lower === 'missing') return 'Missing';
    if (lower === 'rejected') return 'Rejected';
    // Automatically set ID Validation status to "Verified" without requiring admin approval
    return 'Verified';
}

function isIdAdminConfirmed(s) {
    if (!s) return false;
    const docs = s.documents || {};
    return docs.idAdminConfirmed === true || docs.id_admin_confirmed === true || s.idAdminConfirmed === true;
}

function getIdConfirmationMeta(s) {
    const docs = s?.documents || {};
    return {
        confirmed: isIdAdminConfirmed(s),
        confirmedAt: docs.idConfirmedAt || docs.id_confirmed_at || null,
        confirmedBy: docs.idConfirmedBy || docs.id_confirmed_by || 'Super Admin'
    };
}

function formatConfirmationTimestamp(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}

async function autoPersistPendingIdValidations(students = []) {
    for (const s of students) {
        if (!s || !s.uid || autoPersistedIdUids.has(s.uid)) continue;
        const raw = s.documents?.idValidationStatus || s.documents?.id_validation_status || s.idValidationStatus || s.id_validation_status || '';
        const lower = String(raw).toLowerCase().trim();
        if (lower === 'verified' || lower === 'approved' || lower === 'missing' || lower === 'rejected') continue;

        autoPersistedIdUids.add(s.uid);
        const nowIso = new Date().toISOString();
        const currentDocs = s.documents || {};
        const updatedDocs = {
            ...currentDocs,
            idValidationStatus: 'Verified',
            id_validation_status: 'Verified',
            corValidationStatus: 'Verified',
            cor_validation_status: 'Verified'
        };
        const currentSaLower = String(
            s.saVerificationStatus || s.sa_verification_status || currentDocs.saVerificationStatus || currentDocs.sa_verification_status || ''
        ).toLowerCase().trim();
        const currentOverallLower = String(s.status || '').toLowerCase().trim();
        const nextOverall = (currentSaLower === 'missing' || currentOverallLower === 'missing' || currentOverallLower === 'missing documents')
            ? 'Missing Documents'
            : ((currentSaLower === 'rejected' || currentOverallLower === 'rejected')
                ? 'Rejected'
                : (currentOverallLower === 'approved' ? 'Approved' : 'Verified'));

        s.idValidationStatus = 'Verified';
        s.id_validation_status = 'Verified';
        s.status = nextOverall;
        s.documents = updatedDocs;

        try {
            await supabase.from('student_grantees').update({
                status: nextOverall,
                idValidationStatus: 'Verified',
                id_validation_status: 'Verified',
                documents: updatedDocs,
                updatedAt: nowIso,
                updated_at: nowIso
            }).eq('uid', s.uid);
        } catch (err) {
            console.warn('Auto-persist ID Verified notice:', err);
        }
    }
}

// ── Helper: Resolve Authentic Batch ──────────────────────────────────
function resolveStudentBatch(record) {
    if (!record) return '';
    let raw = '';
    if (typeof record === 'string') {
        raw = record;
    } else {
        raw = record.batch ||
            record.tes_batch ||
            record.batch_name ||
            (record.documents && (record.documents.batch || record.documents.tes_batch)) ||
            '';
    }
    if (raw === undefined || raw === null) return '';
    let b = String(raw).trim();
    if (!b || b.toLowerCase() === 'null' || b.toLowerCase() === 'undefined') return '';
    if (b === '1' || b.toLowerCase() === 'batch 1') {
        return 'Batch 1.1';
    }
    if (!b.toLowerCase().startsWith('batch')) {
        return `Batch ${b}`;
    }
    return b.replace(/^batch\s*/i, 'Batch ');
}

function hasIdSubmission(s) {
    if (!s) return false;
    const hasPdf = !!(s.submissionPdfUrl || s.submission_pdf_url || (s.documents && (s.documents.submissionPdfUrl || s.documents.submission_pdf_url)));
    const hasFront = !!(s.idFrontUrl || s.id_front_url || (s.documents && (s.documents.idFrontUrl || s.documents.id_front_url)));
    const hasBack = !!(s.idBackUrl || s.id_back_url || (s.documents && (s.documents.idBackUrl || s.documents.id_back_url)));
    const hasCor = !!(s.corUrl || s.cor_url || (s.documents && (s.documents.corUrl || s.documents.cor_url)));
    const idStatus = s.documents?.idValidationStatus || s.documents?.id_validation_status || s.idValidationStatus || s.id_validation_status;
    const hasStatus = idStatus && String(idStatus).toLowerCase() !== 'no submission yet' && String(idStatus).toLowerCase() !== 'null';
    return hasPdf || hasFront || hasBack || hasCor || hasStatus;
}

// ── Load Data ───────────────────────────────────────────────────────
async function loadIdQueue() {
    const refreshBtn = document.getElementById('id-refresh-btn');
    if (refreshBtn) {
        refreshBtn.innerHTML = `<i class="icon-refresh-cw" style="font-size: 14px; animation: spin 0.8s linear infinite;"></i> <span>Syncing...</span>`;
    }

    try {
        let data = [];
        if (typeof StudentSyncService !== 'undefined' && typeof StudentSyncService.loadAndSyncStudents === 'function') {
            try {
                data = await StudentSyncService.loadAndSyncStudents();
            } catch (syncErr) {
                console.warn('StudentSyncService error in ID Validation, falling back to direct query:', syncErr);
            }
        }

        if (!Array.isArray(data) || data.length === 0) {
            let res = await supabase
                .from('student_grantees')
                .select('*')
                .order('created_at', { ascending: false });

            if (res.error) {
                res = await supabase.from('student_grantees').select('*').order('createdAt', { ascending: false });
            }
            if (res.error) {
                res = await supabase.from('student_grantees').select('*');
            }
            if (res.error) throw res.error;
            data = res.data || [];
        }

        allImportedStudents = data || [];

        // Filter students who have submitted documents
        idStudents = (data || []).filter(s => hasIdSubmission(s));

        // Automatically persist "Verified" for any submitted ID record still marked Pending/unset
        autoPersistPendingIdValidations(idStudents);

        // Update KPI summary cards
        updateKpis();

        // Populate dynamic batch filter options
        populateIdBatchFilter();

        // Apply filters
        filterIdQueue();

    } catch (e) {
        console.error('Error loading ID queue:', e);
        const container = document.getElementById('id-list-container');
        if (container) {
            container.innerHTML = `
                <div style="text-align: center; padding: 40px 20px; color: var(--error);">
                    <i class="icon-alert-triangle" style="font-size: 36px; margin-bottom: 12px; display: block;"></i>
                    <div style="font-weight: 700; font-size: 14px;">Error Loading ID Validation Queue</div>
                    <p style="font-size: 12px; color: var(--text-secondary); margin-top: 4px;">${e.message || 'Could not connect to database.'}</p>
                    <button class="btn" style="margin-top: 14px; background: var(--primary-color); color: white; padding: 6px 16px; border-radius: 8px; font-size: 12px;" onclick="loadIdQueue()">Retry</button>
                </div>
            `;
        }
    } finally {
        if (refreshBtn) {
            refreshBtn.innerHTML = `<i class="icon-refresh-cw" style="font-size: 14px; color: var(--primary-color);"></i> <span>Refresh</span>`;
        }
    }
}

// ── Update KPI Summary Cards ─────────────────────────────────────────
function updateKpis() {
    const total = idStudents.length;
    let pending = 0;
    let verified = 0;
    let missing = 0;
    let pdfCount = 0;

    idStudents.forEach(s => {
        const status = getEffectiveIdStatus(s);
        if (status === 'Verified' || status === 'Approved') {
            verified++;
        } else if (status === 'Missing') {
            missing++;
        } else {
            pending++;
        }

        const pdfUrl = s.submissionPdfUrl || s.submission_pdf_url || (s.documents && (s.documents.submissionPdfUrl || s.documents.submission_pdf_url));
        const corUrl = s.corUrl || s.cor_url || (s.documents && (s.documents.corUrl || s.documents.cor_url));
        if (pdfUrl || corUrl) {
            pdfCount++;
        }
    });

    const setKpi = (id, val) => {
        const el = document.getElementById(id);
        if (el) el.textContent = val;
    };

    setKpi('kpi-id-total', total);
    setKpi('kpi-id-pending', pending);
    setKpi('kpi-id-verified', verified);
    setKpi('kpi-id-missing', missing);
    setKpi('kpi-id-pdf', pdfCount);

    const downloadablePool = allImportedStudents.length > 0 ? allImportedStudents : idStudents;
    const downloadableCount = downloadablePool.filter(s => DocumentDownloadService.hasAnyRequirementDocument(s)).length;

    const bulkBadge = document.getElementById('bulk-count-badge');
    if (bulkBadge) bulkBadge.textContent = downloadableCount;
}

// ── Dynamic Batch Filter ─────────────────────────────────────────────
function populateIdBatchFilter() {
    const filterBatchEl = document.getElementById('id-filter-batch');
    if (!filterBatchEl) return;

    const currentVal = filterBatchEl.value || 'All';
    const batchSet = new Set();

    // Dynamically retrieve batches from all imported grantee records
    if (Array.isArray(allImportedStudents) && allImportedStudents.length > 0) {
        allImportedStudents.forEach(s => {
            const b = resolveStudentBatch(s);
            if (b) batchSet.add(b);
        });
    }

    // Also include any batches found on queue applicants
    idStudents.forEach(s => {
        const b = resolveStudentBatch(s);
        if (b) batchSet.add(b);
    });

    // Fallback if no records found yet
    if (batchSet.size === 0) {
        batchSet.add('Batch 1.2');
    }

    const sortedBatches = Array.from(batchSet).sort((a, b) => {
        return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
    });

    let optionsHtml = '<option value="All">All Batches</option>';
    sortedBatches.forEach(b => {
        optionsHtml += `<option value="${b}">${b}</option>`;
    });

    filterBatchEl.innerHTML = optionsHtml;
    if (sortedBatches.includes(currentVal) || currentVal === 'All') {
        filterBatchEl.value = currentVal;
    } else {
        filterBatchEl.value = 'All';
    }
}

// ── Search & Filter Logic ────────────────────────────────────────────
function filterIdQueue() {
    const searchInput = document.getElementById('id-search-input');
    const query = (searchInput ? searchInput.value : '').toLowerCase().trim();

    const batchFilter = document.getElementById('id-filter-batch')?.value || 'All';
    const statusFilter = document.getElementById('id-filter-status')?.value || 'All';
    const docFilter = document.getElementById('id-filter-doc')?.value || 'All';
    const courseFilter = document.getElementById('id-filter-course')?.value || 'All';
    const sortBy = document.getElementById('id-sort-by')?.value || 'latest';

    filteredIdStudents = idStudents.filter(s => {
        const name = (s.fullName || '').toLowerCase();
        const studentId = (s.studentId || s.id || '').toLowerCase();
        const course = (s.course || '').toUpperCase();
        const status = getEffectiveIdStatus(s);
        const confirmed = isIdAdminConfirmed(s);

        const hasFront = !!(s.idFrontUrl || s.documents?.idFrontUrl);
        const hasBack = !!(s.idBackUrl || s.documents?.idBackUrl);
        const hasPdf = !!(s.submissionPdfUrl || s.documents?.submissionPdfUrl);
        const hasCor = !!(s.corUrl || s.cor_url || s.documents?.corUrl || s.documents?.cor_url);

        // Search Match
        const matchQuery = !query || name.includes(query) || studentId.includes(query) || course.toLowerCase().includes(query);

        // Batch Match
        let matchBatch = batchFilter === 'All';
        if (!matchBatch) {
            const studentBatch = resolveStudentBatch(s);
            const selectedBatch = batchFilter.trim();
            const sNorm = studentBatch.toLowerCase().replace(/^batch\s*/i, '');
            const selNorm = selectedBatch.toLowerCase().replace(/^batch\s*/i, '');
            matchBatch = studentBatch.toLowerCase() === selectedBatch.toLowerCase() || sNorm === selNorm;
        }

        // Status Match
        let matchStatus = true;
        if (statusFilter === 'Verified') {
            matchStatus = status === 'Verified' || status === 'Approved';
        } else if (statusFilter === 'Unconfirmed') {
            matchStatus = (status === 'Verified' || status === 'Approved') && !confirmed;
        } else if (statusFilter === 'Confirmed') {
            matchStatus = (status === 'Verified' || status === 'Approved') && confirmed;
        } else if (statusFilter === 'Missing') {
            matchStatus = status === 'Missing';
        } else if (statusFilter === 'Rejected') {
            matchStatus = status === 'Rejected';
        }

        // Doc Type Match
        let matchDoc = true;
        if (docFilter === 'front_back') {
            matchDoc = hasFront || hasBack;
        } else if (docFilter === 'pdf') {
            matchDoc = hasPdf;
        } else if (docFilter === 'cor') {
            matchDoc = hasCor;
        }

        // Course Match
        let matchCourse = true;
        if (courseFilter !== 'All') {
            matchCourse = course.includes(courseFilter.toUpperCase());
        }

        return matchQuery && matchBatch && matchStatus && matchDoc && matchCourse;
    });

    // Sorting
    filteredIdStudents.sort((a, b) => {
        if (sortBy === 'name_asc') {
            return (a.fullName || '').localeCompare(b.fullName || '');
        } else if (sortBy === 'name_desc') {
            return (b.fullName || '').localeCompare(a.fullName || '');
        } else if (sortBy === 'id_num') {
            const idA = (a.studentId || a.id || '').toString();
            const idB = (b.studentId || b.id || '').toString();
            return idA.localeCompare(idB);
        } else {
            // Latest First
            const dateA = new Date(a.updatedAt || a.createdAt || 0).getTime();
            const dateB = new Date(b.updatedAt || b.createdAt || 0).getTime();
            return dateB - dateA;
        }
    });

    // Update Counts UI
    const matchedCountEl = document.getElementById('id-matched-count');
    const totalCountEl = document.getElementById('id-total-count');
    const queuePillEl = document.getElementById('id-queue-count-pill');
    if (matchedCountEl) matchedCountEl.textContent = filteredIdStudents.length;
    if (totalCountEl) totalCountEl.textContent = idStudents.length;
    if (queuePillEl) queuePillEl.textContent = filteredIdStudents.length;

    if (selectedIndex >= filteredIdStudents.length) {
        selectedIndex = Math.max(0, filteredIdStudents.length - 1);
    }

    renderQueue();
    renderPanel();
}

// ── Render Queue (Left) ─────────────────────────────────────────────
function renderQueue() {
    const container = document.getElementById('id-list-container');
    if (!container) return;

    if (filteredIdStudents.length === 0) {
        container.innerHTML = `
            <div style="text-align: center; padding: 50px 20px; color: var(--text-secondary);">
                <div style="width: 52px; height: 52px; border-radius: 50%; background: rgba(15, 50, 96, 0.05); display: inline-flex; align-items: center; justify-content: center; margin-bottom: 12px;">
                    <i class="icon-user-x" style="font-size: 24px; color: var(--text-secondary);"></i>
                </div>
                <div style="font-weight: 700; font-size: 14px; color: var(--text-primary);">No ID Submissions Found</div>
                <div style="font-size: 12px; color: var(--text-secondary); margin-top: 4px;">Try modifying your search or filter settings.</div>
            </div>
        `;
        return;
    }

    container.innerHTML = filteredIdStudents.map((s, index) => {
        const isSelected = index === selectedIndex;
        const name = s.fullName || 'Unnamed Student';
        const studentId = s.studentId || s.id || 'N/A';
        const course = s.course || 'N/A';
        const photo = s.profilePictureUrl || s.profileImageUrl || s.photoUrl || s.photoURL;
        const status = getEffectiveIdStatus(s);
        const confirmed = isIdAdminConfirmed(s);

        const hasFront = !!(s.idFrontUrl || s.documents?.idFrontUrl);
        const hasBack = !!(s.idBackUrl || s.documents?.idBackUrl);
        const hasPdf = !!(s.submissionPdfUrl || s.documents?.submissionPdfUrl);
        const hasCor = !!(s.corUrl || s.cor_url || s.documents?.corUrl || s.documents?.cor_url);

        // Status Badge Chip
        let statusBadgeHtml = '';
        if (status === 'Verified' || status === 'Approved') {
            const confirmPill = confirmed
                ? `<span style="padding: 2px 7px; border-radius: 6px; background: rgba(37, 99, 235, 0.12); color: #2563EB; border: 1px solid rgba(37, 99, 235, 0.3); font-size: 9px; font-weight: 800; display: inline-flex; align-items: center; gap: 3px;"><i class="icon-shield-check" style="font-size: 10px;"></i> CONFIRMED</span>`
                : `<span style="padding: 2px 7px; border-radius: 6px; background: rgba(245, 158, 11, 0.12); color: #D97706; border: 1px solid rgba(245, 158, 11, 0.3); font-size: 9px; font-weight: 800; display: inline-flex; align-items: center; gap: 3px;"><i class="icon-clock" style="font-size: 10px;"></i> TO CONFIRM</span>`;
            statusBadgeHtml = `
                <span style="display: inline-flex; align-items: center; gap: 4px; flex-shrink: 0;">
                    <span style="padding: 2px 7px; border-radius: 6px; background: rgba(16, 185, 129, 0.12); color: #10B981; border: 1px solid rgba(16, 185, 129, 0.3); font-size: 9px; font-weight: 800; display: inline-flex; align-items: center; gap: 3px;">
                        <i class="icon-check" style="font-size: 10px;"></i> VERIFIED
                    </span>
                    ${confirmPill}
                </span>
            `;
        } else if (status === 'Missing') {
            statusBadgeHtml = `
                <span style="padding: 2px 7px; border-radius: 6px; background: rgba(249, 115, 22, 0.12); color: #F97316; border: 1px solid rgba(249, 115, 22, 0.3); font-size: 9px; font-weight: 800; display: inline-flex; align-items: center; gap: 3px;">
                    <i class="icon-alert-circle" style="font-size: 10px;"></i> MISSING
                </span>
            `;
        } else {
            statusBadgeHtml = `
                <span style="padding: 2px 7px; border-radius: 6px; background: rgba(107, 114, 128, 0.12); color: #6B7280; border: 1px solid rgba(107, 114, 128, 0.3); font-size: 9px; font-weight: 800;">
                    REJECTED
                </span>
            `;
        }

        // Avatar
        let avatarHtml = '';
        if (photo) {
            avatarHtml = `
                <div style="padding: 2px; border-radius: 50%; border: 1.5px solid #FBC02D; box-shadow: 0 2px 6px rgba(0,0,0,0.08); display: flex; flex-shrink: 0;">
                    <img src="${photo}" style="width: 36px; height: 36px; border-radius: 50%; object-fit: cover;">
                </div>
            `;
        } else {
            const initials = name.split(' ').map(n => n[0]).filter(Boolean).slice(0, 2).join('').toUpperCase() || 'ST';
            avatarHtml = `
                <div style="width: 40px; height: 40px; border-radius: 50%; background: linear-gradient(135deg, rgba(15, 50, 96, 0.1), rgba(212, 175, 55, 0.2)); border: 1.5px solid rgba(212, 175, 55, 0.4); display: flex; align-items: center; justify-content: center; font-weight: 800; font-size: 13px; color: var(--primary-color); flex-shrink: 0;">
                    ${initials}
                </div>
            `;
        }

        // Document Badges
        let docBadgesHtml = '';
        if (hasFront && hasBack) {
            docBadgesHtml += `<span style="font-size: 9px; font-weight: 700; color: #2563EB; background: rgba(37, 99, 235, 0.08); padding: 1px 5px; border-radius: 4px;">Front+Back ID</span>`;
        } else if (hasFront) {
            docBadgesHtml += `<span style="font-size: 9px; font-weight: 700; color: #2563EB; background: rgba(37, 99, 235, 0.08); padding: 1px 5px; border-radius: 4px;">Front ID</span>`;
        } else if (hasBack) {
            docBadgesHtml += `<span style="font-size: 9px; font-weight: 700; color: #2563EB; background: rgba(37, 99, 235, 0.08); padding: 1px 5px; border-radius: 4px;">Back ID</span>`;
        }
        if (hasPdf) {
            docBadgesHtml += `<span style="font-size: 9px; font-weight: 700; color: #7C3AED; background: rgba(124, 58, 237, 0.08); padding: 1px 5px; border-radius: 4px;">PDF Dossier</span>`;
        }
        if (hasCor) {
            docBadgesHtml += `<span style="font-size: 9px; font-weight: 700; color: #059669; background: rgba(5, 150, 105, 0.08); padding: 1px 5px; border-radius: 4px; display: inline-flex; align-items: center; gap: 2px;"><i class="icon-file-check" style="font-size: 9px;"></i> COR</span>`;
        }

        const b = resolveStudentBatch(s);
        let batchBadgeHtml = '';
        if (b) {
            batchBadgeHtml = `<span style="font-size: 10px; color: #1E3A8A; font-weight: 700; background: rgba(30, 58, 138, 0.08); padding: 1px 6px; border-radius: 4px;">${b}</span>`;
        }

        return `
            <div class="id-list-item ${isSelected ? 'selected' : ''}" 
                 style="padding: 14px 18px; display: flex; align-items: center; gap: 14px; border-bottom: 1px solid var(--border-color); user-select: none;"
                 onclick="selectIdStudent(${index})">
                ${avatarHtml}
                <div style="flex: 1; min-width: 0;">
                    <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 3px;">
                        <div style="font-weight: 800; font-size: 13px; color: var(--text-primary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${name}</div>
                        ${statusBadgeHtml}
                    </div>
                    <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 2px;">
                        <span style="font-size: 11px; color: var(--text-secondary); font-weight: 600;">ID: ${studentId}</span>
                        <span style="color: var(--border-color); font-size: 10px;">•</span>
                        <span style="font-size: 10px; color: var(--text-secondary); background: rgba(0,0,0,0.04); padding: 1px 5px; border-radius: 4px;">${course}</span>
                        ${batchBadgeHtml}
                        ${docBadgesHtml}
                    </div>
                </div>
                <i class="icon-chevron-right" style="font-size: 16px; color: ${isSelected ? 'var(--primary-color)' : 'rgba(150,150,150,0.4)'}; flex-shrink: 0;"></i>
            </div>
        `;
    }).join('');

    if (window.lucide) window.lucide.createIcons();
}

// ── Render Panel (Right) ────────────────────────────────────────────
function renderPanel() {
    const container = document.getElementById('id-panel-container');
    if (!container) return;

    if (filteredIdStudents.length === 0) {
        container.innerHTML = `
            <div style="text-align: center; padding: 60px 24px; color: var(--text-secondary);">
                <i class="icon-user-x" style="font-size: 48px; color: rgba(15, 50, 96, 0.2); margin-bottom: 14px; display: block;"></i>
                <h3 style="margin: 0 0 6px 0; font-size: 16px; font-weight: 700; color: var(--text-primary);">No Student Selected</h3>
                <p style="margin: 0; font-size: 12px; color: var(--text-secondary);">Select an applicant from the list to review their ID card and signature files.</p>
            </div>
        `;
        return;
    }

    const s = filteredIdStudents[selectedIndex];
    if (!s) return;

    const name = s.fullName || s.full_name || 'Unnamed Student';
    const studentId = s.studentId || s.student_no || s.id || 'N/A';
    const course = s.course || s.program_name || 'N/A';
    const year = s.year || s.year_level || 'N/A';
    const photo = s.profilePictureUrl || s.profileImageUrl || s.photoUrl || s.photoURL;
    const currentRemarks = s.adminRemarks || s.admin_remarks || '';
    const status = getEffectiveIdStatus(s);
    const confirmMeta = getIdConfirmationMeta(s);
    const confirmedTimeLabel = formatConfirmationTimestamp(confirmMeta.confirmedAt);

    let validationStatusBannerHtml = '';
    if (status === 'Verified' && confirmMeta.confirmed) {
        validationStatusBannerHtml = `
            <div style="padding: 12px 14px; border-radius: 12px; background: rgba(16, 185, 129, 0.09); border: 1.5px solid rgba(16, 185, 129, 0.3); margin-bottom: 14px; display: flex; align-items: flex-start; gap: 10px;">
                <i class="icon-shield-check" style="font-size: 18px; color: #059669; flex-shrink: 0; margin-top: 1px;"></i>
                <div style="flex: 1;">
                    <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;">
                        <span style="font-size: 12px; font-weight: 800; color: #059669;">Status: Verified • Information Confirmed</span>
                        <span style="padding: 2px 8px; border-radius: 12px; background: rgba(37, 99, 235, 0.12); color: #2563EB; font-size: 10px; font-weight: 800;">CONFIRMED</span>
                    </div>
                    <div style="font-size: 11px; color: var(--text-secondary); margin-top: 3px; line-height: 1.4;">
                        Confirmed correct by <strong>${confirmMeta.confirmedBy}</strong>${confirmedTimeLabel ? ` on ${confirmedTimeLabel}` : ''}.
                    </div>
                </div>
            </div>
        `;
    } else if (status === 'Verified') {
        validationStatusBannerHtml = `
            <div style="padding: 12px 14px; border-radius: 12px; background: rgba(37, 99, 235, 0.06); border: 1.5px solid rgba(37, 99, 235, 0.25); margin-bottom: 14px; display: flex; align-items: flex-start; gap: 10px;">
                <i class="icon-check-circle" style="font-size: 18px; color: #10B981; flex-shrink: 0; margin-top: 1px;"></i>
                <div style="flex: 1;">
                    <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;">
                        <span style="font-size: 12px; font-weight: 800; color: var(--text-primary);">Status: Verified (Automatic)</span>
                        <span style="padding: 2px 8px; border-radius: 12px; background: rgba(245, 158, 11, 0.15); color: #B45309; font-size: 10px; font-weight: 800;">AWAITING CONFIRMATION</span>
                    </div>
                    <div style="font-size: 11px; color: var(--text-secondary); margin-top: 3px; line-height: 1.4;">
                        Automatically marked Verified upon submission. Review the Student ID, digital signature, and COR below, then confirm that the submitted information is correct.
                    </div>
                </div>
            </div>
        `;
    } else if (status === 'Missing') {
        validationStatusBannerHtml = `
            <div style="padding: 12px 14px; border-radius: 12px; background: rgba(249, 115, 22, 0.08); border: 1.5px solid rgba(249, 115, 22, 0.3); margin-bottom: 14px; display: flex; align-items: flex-start; gap: 10px;">
                <i class="icon-alert-circle" style="font-size: 18px; color: #EA580C; flex-shrink: 0; margin-top: 1px;"></i>
                <div style="flex: 1;">
                    <div style="font-size: 12px; font-weight: 800; color: #EA580C;">Status: Missing — Resubmission Requested</div>
                    <div style="font-size: 11px; color: var(--text-secondary); margin-top: 3px; line-height: 1.4;">
                        Student was asked to resubmit corrected ID/COR documents, or you may confirm the current submission as correct below.
                    </div>
                </div>
            </div>
        `;
    } else {
        validationStatusBannerHtml = `
            <div style="padding: 12px 14px; border-radius: 12px; background: rgba(239, 68, 68, 0.08); border: 1.5px solid rgba(239, 68, 68, 0.3); margin-bottom: 14px; display: flex; align-items: flex-start; gap: 10px;">
                <i class="icon-x-circle" style="font-size: 18px; color: #DC2626; flex-shrink: 0; margin-top: 1px;"></i>
                <div style="flex: 1;">
                    <div style="font-size: 12px; font-weight: 800; color: #DC2626;">Status: Rejected</div>
                    <div style="font-size: 11px; color: var(--text-secondary); margin-top: 3px; line-height: 1.4;">
                        This ID submission was previously rejected. You may confirm it as correct below if resolved.
                    </div>
                </div>
            </div>
        `;
    }

    // Queue Navigation Counts
    const currentPos = selectedIndex + 1;
    const totalPos = filteredIdStudents.length;

    // Avatar
    let avatarHtml = '';
    if (photo) {
        avatarHtml = `
            <div style="padding: 3px; border-radius: 50%; border: 2px solid #FBC02D; box-shadow: 0 4px 14px rgba(0,0,0,0.12); display: inline-flex;">
                <img src="${photo}" style="width: 64px; height: 64px; border-radius: 50%; object-fit: cover;">
            </div>
        `;
    } else {
        const initials = name.split(' ').map(n => n[0]).filter(Boolean).slice(0, 2).join('').toUpperCase() || 'ST';
        avatarHtml = `
            <div style="width: 64px; height: 64px; border-radius: 50%; background: linear-gradient(135deg, rgba(15, 50, 96, 0.15), rgba(212, 175, 55, 0.25)); border: 2px solid #FBC02D; display: inline-flex; align-items: center; justify-content: center; font-weight: 800; font-size: 20px; color: var(--primary-color);">
                ${initials}
            </div>
        `;
    }

    // Front ID & Back ID Display Cards
    const frontUrl = s.idFrontUrl || s.id_front_url || s.documents?.idFrontUrl || s.documents?.id_front_url;
    const backUrl = s.idBackUrl || s.id_back_url || s.documents?.idBackUrl || s.documents?.id_back_url;
    const pdfUrl = s.submissionPdfUrl || s.submission_pdf_url || s.documents?.submissionPdfUrl || s.documents?.submission_pdf_url;
    const pdfName = s.submissionPdfName || s.submission_pdf_name || (s.documents && (s.documents.submissionPdfName || s.documents.submission_pdf_name)) || 'Submission_Requirement_Dossier.pdf';
    const corUrl = s.corUrl || s.cor_url || (s.documents && (s.documents.corUrl || s.documents.cor_url));
    const corName = s.corFileName || s.cor_file_name || (s.documents && (s.documents.corFileName || s.documents.cor_file_name)) || 'Certificate_of_Registration.pdf';
    const corValidated = s.corValidated ?? s.cor_validated ?? (s.documents && (s.documents.corValidated ?? s.documents.cor_validated));
    const corNameMatches = s.corNameMatches ?? s.cor_name_matches ?? (s.documents && (s.documents.corNameMatches ?? s.documents.cor_name_matches));
    const corYearMatches = s.corYearMatches ?? s.cor_year_matches ?? (s.documents && (s.documents.corYearMatches ?? s.documents.cor_year_matches));
    const corSemesterMatches = s.corSemesterMatches ?? s.cor_semester_matches ?? (s.documents && (s.documents.corSemesterMatches ?? s.documents.cor_semester_matches));
    const corExtractedName = s.corExtractedName || s.cor_extracted_name || (s.documents && (s.documents.corExtractedName || s.documents.cor_extracted_name));
    const corAcademicYear = s.corAcademicYear || s.cor_academic_year || (s.documents && (s.documents.corAcademicYear || s.documents.cor_academic_year));
    const corSemester = s.corSemester || s.cor_semester || (s.documents && (s.documents.corSemester || s.documents.cor_semester));

    let idCardsSection = '';
    if (frontUrl || backUrl) {
        idCardsSection = `
            <div style="margin-bottom: 16px;">
                <div style="font-size: 12px; font-weight: 800; color: var(--text-primary); margin-bottom: 10px; display: flex; align-items: center; gap: 6px;">
                    <i class="icon-id-card" style="font-size: 14px; color: var(--primary-color);"></i> Student ID Card Photos
                </div>

                <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px;">
                    <!-- Front ID Card -->
                    <div style="border: 1px solid var(--border-color); border-radius: 12px; background: rgba(15, 50, 96, 0.02); padding: 10px; display: flex; flex-direction: column;">
                        <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px;">
                            <span style="font-size: 11px; font-weight: 800; color: var(--text-primary);">Front ID</span>
                            ${frontUrl ? `<span style="font-size: 9px; font-weight: 700; color: #10B981; background: rgba(16, 185, 129, 0.1); padding: 1px 6px; border-radius: 10px;">READY</span>` : `<span style="font-size: 9px; font-weight: 700; color: var(--text-secondary);">MISSING</span>`}
                        </div>
                        
                        ${frontUrl ? `
                            <div style="position: relative; width: 100%; height: 130px; border-radius: 8px; overflow: hidden; background: rgba(0,0,0,0.03); border: 1px solid var(--border-color); cursor: pointer;"
                                 onclick="openIdLightbox('${frontUrl}', '${name} - Front ID Card')">
                                <img src="${frontUrl}" alt="Front ID" style="width: 100%; height: 100%; object-fit: contain; padding: 4px; transition: transform 0.2s;" onmouseover="this.style.transform='scale(1.05)'" onmouseout="this.style.transform='scale(1)'">
                                <div style="position: absolute; inset: 0; background: rgba(0,0,0,0.25); display: flex; align-items: center; justify-content: center; opacity: 0; transition: opacity 0.2s;" onmouseover="this.style.opacity='1'" onmouseout="this.style.opacity='0'">
                                    <i class="icon-zoom-in" style="color: white; font-size: 20px;"></i>
                                </div>
                            </div>
                            <div style="display: flex; gap: 6px; margin-top: 8px;">
                                <button onclick="openIdLightbox('${frontUrl}', '${name} - Front ID Card')" style="flex: 1; padding: 4px 6px; background: rgba(15, 50, 96, 0.08); border: 1px solid rgba(15, 50, 96, 0.15); border-radius: 6px; font-size: 10px; font-weight: 700; color: var(--primary-color); cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 3px;">
                                    <i class="icon-maximize-2" style="font-size: 10px;"></i> Zoom
                                </button>
                                <a href="${frontUrl}" target="_blank" style="padding: 4px 8px; background: transparent; border: 1px solid var(--border-color); border-radius: 6px; font-size: 10px; font-weight: 600; color: var(--text-secondary); text-decoration: none; display: inline-flex; align-items: center; gap: 3px;">
                                    <i class="icon-external-link" style="font-size: 10px;"></i>
                                </a>
                            </div>

                            <!-- Front ID Name AI Verification Badge -->
                            <div style="margin-top: 8px; padding: 6px 8px; border-radius: 6px; background: ${(s.frontNameMatches === true || (s.documents && s.documents.frontNameMatches === true)) ? 'rgba(16, 185, 129, 0.08)' : ((s.frontNameMatches === false || (s.documents && s.documents.frontNameMatches === false)) ? 'rgba(239, 68, 68, 0.08)' : 'rgba(15, 50, 96, 0.04)')}; border: 1px solid ${(s.frontNameMatches === true || (s.documents && s.documents.frontNameMatches === true)) ? 'rgba(16, 185, 129, 0.25)' : ((s.frontNameMatches === false || (s.documents && s.documents.frontNameMatches === false)) ? 'rgba(239, 68, 68, 0.25)' : 'var(--border-color)')}; display: flex; align-items: center; justify-content: space-between;">
                                <div>
                                    <div style="font-size: 9px; font-weight: 800; color: ${(s.frontNameMatches === true || (s.documents && s.documents.frontNameMatches === true)) ? '#10B981' : ((s.frontNameMatches === false || (s.documents && s.documents.frontNameMatches === false)) ? '#EF4444' : 'var(--primary-color)')};">
                                        <i class="${(s.frontNameMatches === true || (s.documents && s.documents.frontNameMatches === true)) ? 'icon-user-check' : ((s.frontNameMatches === false || (s.documents && s.documents.frontNameMatches === false)) ? 'icon-user-x' : 'icon-user')}" style="font-size: 10px;"></i>
                                        ${(s.frontNameMatches === true || (s.documents && s.documents.frontNameMatches === true)) ? 'NAME MATCHED' : ((s.frontNameMatches === false || (s.documents && s.documents.frontNameMatches === false)) ? 'NAME MISMATCH' : 'NAME VERIFY')}
                                    </div>
                                    <div style="font-size: 9px; color: var(--text-primary); font-weight: 600; max-width: 120px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${s.frontExtractedName || (s.documents && s.documents.frontExtractedName) || name}">
                                        ${s.frontExtractedName || (s.documents && s.documents.frontExtractedName) || name}
                                    </div>
                                </div>
                                <button onclick="triggerFrontIdNameScan('${frontUrl}', ${selectedIndex})" title="Run Front ID Name Verification Scan" style="padding: 3px 6px; background: white; border: 1px solid var(--border-color); border-radius: 4px; font-size: 9px; font-weight: 700; color: var(--primary-color); cursor: pointer;">
                                    AI Scan
                                </button>
                            </div>
                        ` : `
                            <div style="height: 130px; display: flex; flex-direction: column; align-items: center; justify-content: center; background: rgba(0,0,0,0.02); border-radius: 8px; border: 1px dashed var(--border-color); color: var(--text-secondary);">
                                <i class="icon-image-off" style="font-size: 20px; margin-bottom: 4px; opacity: 0.5;"></i>
                                <span style="font-size: 11px;">Not Uploaded</span>
                            </div>
                        `}
                    </div>

                    <!-- Back ID Card -->
                    <div style="border: 1px solid var(--border-color); border-radius: 12px; background: rgba(15, 50, 96, 0.02); padding: 10px; display: flex; flex-direction: column;">
                        <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px;">
                            <span style="font-size: 11px; font-weight: 800; color: var(--text-primary);">Back ID & Signature</span>
                            ${backUrl ? `<span style="font-size: 9px; font-weight: 700; color: #10B981; background: rgba(16, 185, 129, 0.1); padding: 1px 6px; border-radius: 10px;">READY</span>` : `<span style="font-size: 9px; font-weight: 700; color: var(--text-secondary);">MISSING</span>`}
                        </div>
                        
                        ${backUrl ? `
                            <div style="position: relative; width: 100%; height: 130px; border-radius: 8px; overflow: hidden; background: rgba(0,0,0,0.03); border: 1px solid var(--border-color); cursor: pointer;"
                                 onclick="openIdLightbox('${backUrl}', '${name} - Back ID Card & Signature')">
                                <img src="${backUrl}" alt="Back ID" style="width: 100%; height: 100%; object-fit: contain; padding: 4px; transition: transform 0.2s;" onmouseover="this.style.transform='scale(1.05)'" onmouseout="this.style.transform='scale(1)'">
                                <div style="position: absolute; inset: 0; background: rgba(0,0,0,0.25); display: flex; align-items: center; justify-content: center; opacity: 0; transition: opacity 0.2s;" onmouseover="this.style.opacity='1'" onmouseout="this.style.opacity='0'">
                                    <i class="icon-zoom-in" style="color: white; font-size: 20px;"></i>
                                </div>
                            </div>
                            <div style="display: flex; gap: 6px; margin-top: 8px;">
                                <button onclick="openIdLightbox('${backUrl}', '${name} - Back ID Card & Signature')" style="flex: 1; padding: 4px 6px; background: rgba(15, 50, 96, 0.08); border: 1px solid rgba(15, 50, 96, 0.15); border-radius: 6px; font-size: 10px; font-weight: 700; color: var(--primary-color); cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 3px;">
                                    <i class="icon-maximize-2" style="font-size: 10px;"></i> Zoom
                                </button>
                                <a href="${backUrl}" target="_blank" style="padding: 4px 8px; background: transparent; border: 1px solid var(--border-color); border-radius: 6px; font-size: 10px; font-weight: 600; color: var(--text-secondary); text-decoration: none; display: inline-flex; align-items: center; gap: 3px;">
                                    <i class="icon-external-link" style="font-size: 10px;"></i>
                                </a>
                            </div>

                            <!-- Document AI Validation Sticker Badge -->
                            <div style="margin-top: 8px; padding: 6px 8px; border-radius: 6px; background: ${(s.stickerValidated || (s.documents && s.documents.stickerValidated)) ? 'rgba(16, 185, 129, 0.08)' : ((s.stickerFlagged || (s.documents && s.documents.stickerValidated === false)) ? 'rgba(239, 68, 68, 0.08)' : 'rgba(15, 50, 96, 0.04)')}; border: 1px solid ${(s.stickerValidated || (s.documents && s.documents.stickerValidated)) ? 'rgba(16, 185, 129, 0.25)' : ((s.stickerFlagged || (s.documents && s.documents.stickerValidated === false)) ? 'rgba(239, 68, 68, 0.25)' : 'var(--border-color)')}; display: flex; align-items: center; justify-content: space-between;">
                                <div>
                                    <div style="font-size: 9px; font-weight: 800; color: ${(s.stickerValidated || (s.documents && s.documents.stickerValidated)) ? '#10B981' : ((s.stickerFlagged || (s.documents && s.documents.stickerValidated === false)) ? '#EF4444' : 'var(--primary-color)')};">
                                        <i class="${(s.stickerValidated || (s.documents && s.documents.stickerValidated)) ? 'icon-shield-check' : 'icon-award'}" style="font-size: 10px;"></i>
                                        ${(s.stickerValidated || (s.documents && s.documents.stickerValidated)) ? 'STICKER VALIDATED' : ((s.stickerFlagged || (s.documents && s.documents.stickerValidated === false)) ? 'STICKER MISMATCH' : 'STICKER SCAN')}
                                    </div>
                                    <div style="font-size: 9px; color: var(--text-primary); font-weight: 600;">
                                        ${s.academicYear || (s.documents && s.documents.academicYear) ? `AY ${s.academicYear || (s.documents && s.documents.academicYear)}` : 'AY 2026-2027'} • ${s.semester || (s.documents && s.documents.semester) || '1st Sem'}
                                    </div>
                                    <div style="font-size: 8.5px; color: ${(s.backBirthdateMatches === false || (s.documents && s.documents.backBirthdateMatches === false)) ? '#EF4444' : '#10B981'}; font-weight: 700; margin-top: 1px;">
                                        DOB: ${s.backBirthdate || (s.documents && s.documents.backBirthdate) || s.birthdate || s.dateOfBirth || 'Registered'} (${(s.backBirthdateMatches === false || (s.documents && s.documents.backBirthdateMatches === false)) ? 'MISMATCH' : 'MATCHED'})
                                    </div>
                                </div>
                                <button onclick="triggerDocumentAiScan('${backUrl}', ${selectedIndex})" title="Run Document OCR Scan" style="padding: 3px 6px; background: white; border: 1px solid var(--border-color); border-radius: 4px; font-size: 9px; font-weight: 700; color: var(--primary-color); cursor: pointer;">
                                    OCR Scan
                                </button>
                            </div>
                        ` : `
                            <div style="height: 130px; display: flex; flex-direction: column; align-items: center; justify-content: center; background: rgba(0,0,0,0.02); border-radius: 8px; border: 1px dashed var(--border-color); color: var(--text-secondary);">
                                <i class="icon-image-off" style="font-size: 20px; margin-bottom: 4px; opacity: 0.5;"></i>
                                <span style="font-size: 11px;">Not Uploaded</span>
                            </div>
                        `}
                    </div>
                </div>
            </div>
        `;
    }

    // Certificate of Registration (COR) Tile
    let corSectionHtml = '';
    if (corUrl) {
        const isCorVerified = corValidated === true || (corNameMatches === true && corYearMatches !== false && corSemesterMatches !== false);
        corSectionHtml = `
            <div style="margin-bottom: 16px; padding: 14px; border: 1.5px solid ${isCorVerified ? 'rgba(5, 150, 105, 0.4)' : 'rgba(5, 150, 105, 0.25)'}; border-radius: 12px; background: ${isCorVerified ? 'rgba(5, 150, 105, 0.04)' : 'rgba(5, 150, 105, 0.02)'};">
                <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; gap: 10px;">
                    <div style="display: flex; align-items: center; gap: 10px; min-width: 0;">
                        <div style="width: 40px; height: 40px; border-radius: 10px; background: rgba(5, 150, 105, 0.12); display: flex; align-items: center; justify-content: center; flex-shrink: 0;">
                            <i class="icon-file-check" style="color: #059669; font-size: 20px;"></i>
                        </div>
                        <div style="min-width: 0;">
                            <div style="font-size: 13px; font-weight: 800; color: var(--text-primary); display: flex; align-items: center; gap: 6px;">
                                Certificate of Registration (COR)
                                <span style="font-size: 9px; font-weight: 800; padding: 2px 6px; border-radius: 4px; background: rgba(5, 150, 105, 0.12); color: #059669;">PDF ONLY</span>
                            </div>
                            <div style="font-size: 11px; color: var(--text-secondary); margin-top: 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${corName}">
                                ${corName}
                            </div>
                        </div>
                    </div>
                    <div style="display: flex; align-items: center; gap: 6px; flex-shrink: 0;">
                        <a href="${corUrl}" target="_blank" style="padding: 7px 12px; background: #059669; color: white; border-radius: 8px; font-size: 11px; font-weight: 700; text-decoration: none; display: inline-flex; align-items: center; gap: 5px; box-shadow: 0 2px 6px rgba(5, 150, 105, 0.25);">
                            <i class="icon-eye" style="font-size: 12px;"></i> View COR
                        </a>
                        <a href="${corUrl}" download="${corName}" target="_blank" style="padding: 7px 10px; background: transparent; border: 1.5px solid rgba(5, 150, 105, 0.35); border-radius: 8px; font-size: 11px; font-weight: 700; color: #059669; text-decoration: none; display: inline-flex; align-items: center;" title="Download COR PDF">
                            <i class="icon-download" style="font-size: 12px;"></i>
                        </a>
                    </div>
                </div>

                <!-- AI / Term Match Verification Badges for COR -->
                <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 8px; padding-top: 10px; border-top: 1px dashed rgba(5, 150, 105, 0.25);">
                    <div style="padding: 6px 8px; border-radius: 6px; background: ${corNameMatches === true ? 'rgba(16, 185, 129, 0.08)' : (corNameMatches === false ? 'rgba(239, 68, 68, 0.08)' : 'rgba(5, 150, 105, 0.06)')}; border: 1px solid ${corNameMatches === true ? 'rgba(16, 185, 129, 0.25)' : (corNameMatches === false ? 'rgba(239, 68, 68, 0.25)' : 'rgba(5, 150, 105, 0.2)')};">
                        <div style="font-size: 8.5px; font-weight: 800; color: ${corNameMatches === true ? '#10B981' : (corNameMatches === false ? '#EF4444' : '#059669')}; display: flex; align-items: center; gap: 4px;">
                            <i class="${corNameMatches === true ? 'icon-check-circle' : (corNameMatches === false ? 'icon-alert-circle' : 'icon-user')}" style="font-size: 10px;"></i>
                            ${corNameMatches === true ? 'NAME MATCHED' : (corNameMatches === false ? 'NAME MISMATCH' : 'STUDENT NAME')}
                        </div>
                        <div style="font-size: 9.5px; font-weight: 700; color: var(--text-primary); margin-top: 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${corExtractedName || name}">
                            ${corExtractedName || name}
                        </div>
                    </div>

                    <div style="padding: 6px 8px; border-radius: 6px; background: ${corYearMatches === false ? 'rgba(239, 68, 68, 0.08)' : 'rgba(16, 185, 129, 0.08)'}; border: 1px solid ${corYearMatches === false ? 'rgba(239, 68, 68, 0.25)' : 'rgba(16, 185, 129, 0.25)'};">
                        <div style="font-size: 8.5px; font-weight: 800; color: ${corYearMatches === false ? '#EF4444' : '#10B981'}; display: flex; align-items: center; gap: 4px;">
                            <i class="${corYearMatches === false ? 'icon-alert-circle' : 'icon-calendar'}" style="font-size: 10px;"></i>
                            ${corYearMatches === false ? 'YEAR MISMATCH' : 'ACADEMIC YEAR'}
                        </div>
                        <div style="font-size: 9.5px; font-weight: 700; color: var(--text-primary); margin-top: 2px;">
                            ${corAcademicYear || 'A.Y. 2024-2025'}
                        </div>
                    </div>

                    <div style="padding: 6px 8px; border-radius: 6px; background: ${corSemesterMatches === false ? 'rgba(239, 68, 68, 0.08)' : 'rgba(16, 185, 129, 0.08)'}; border: 1px solid ${corSemesterMatches === false ? 'rgba(239, 68, 68, 0.25)' : 'rgba(16, 185, 129, 0.25)'};">
                        <div style="font-size: 8.5px; font-weight: 800; color: ${corSemesterMatches === false ? '#EF4444' : '#10B981'}; display: flex; align-items: center; gap: 4px;">
                            <i class="${corSemesterMatches === false ? 'icon-alert-circle' : 'icon-bookmark'}" style="font-size: 10px;"></i>
                            ${corSemesterMatches === false ? 'SEM MISMATCH' : 'SEMESTER'}
                        </div>
                        <div style="font-size: 9.5px; font-weight: 700; color: var(--text-primary); margin-top: 2px;">
                            ${corSemester || '1st Semester'}
                        </div>
                    </div>
                </div>
            </div>
        `;
    }

    // PDF Document Attachment Tile
    let pdfSectionHtml = '';
    if (pdfUrl) {
        pdfSectionHtml = `
            <div style="margin-bottom: 16px; padding: 12px 14px; border: 1px solid var(--border-color); border-radius: 12px; background: rgba(15, 50, 96, 0.02); display: flex; align-items: center; gap: 12px;">
                <div style="width: 40px; height: 40px; border-radius: 8px; background: rgba(239, 68, 68, 0.1); display: flex; align-items: center; justify-content: center; flex-shrink: 0;">
                    <i class="icon-file-text" style="color: #EF4444; font-size: 20px;"></i>
                </div>
                <div style="flex: 1; min-width: 0;">
                    <div style="font-size: 12px; font-weight: 800; color: var(--text-primary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" title="${pdfName}">${pdfName}</div>
                    <div style="font-size: 10px; color: var(--text-secondary); margin-top: 2px;">Official Compiled Requirement PDF</div>
                </div>
                <div style="display: flex; align-items: center; gap: 6px;">
                    <a href="${pdfUrl}" target="_blank" style="padding: 6px 12px; background: var(--primary-color); color: white; border-radius: 8px; font-size: 11px; font-weight: 700; text-decoration: none; display: inline-flex; align-items: center; gap: 4px;">
                        <i class="icon-eye" style="font-size: 12px;"></i> View PDF
                    </a>
                </div>
            </div>
        `;
    }

    if (!frontUrl && !backUrl && !pdfUrl && !corUrl) {
        idCardsSection = `
            <div style="margin-bottom: 16px; padding: 20px; border: 1px dashed var(--border-color); border-radius: 12px; text-align: center; background: rgba(0,0,0,0.01);">
                <i class="icon-folder-x" style="font-size: 28px; color: var(--text-secondary); margin-bottom: 6px; display: block;"></i>
                <div style="font-size: 12px; font-weight: 700; color: var(--text-secondary);">No ID or COR Documents Attached</div>
                <div style="font-size: 11px; color: var(--text-secondary); margin-top: 2px;">Student has not uploaded front/back ID images, requirement PDF, or COR files yet.</div>
            </div>
        `;
    }

    container.innerHTML = `
        <!-- Sticky Navigation Bar -->
        <div style="padding: 12px 18px; border-bottom: 1px solid var(--border-color); background: rgba(15, 50, 96, 0.03); display: flex; align-items: center; justify-content: space-between;">
            <div style="display: flex; align-items: center; gap: 6px;">
                <i class="icon-badge-check" style="font-size: 14px; color: var(--primary-color);"></i>
                <span style="font-size: 12px; font-weight: 800; color: var(--primary-color); text-transform: uppercase; letter-spacing: 0.5px;">Validation Station</span>
            </div>

            <!-- Previous / Next Navigator -->
            <div style="display: flex; align-items: center; gap: 8px;">
                <button class="btn" style="padding: 4px 8px; border-radius: 6px; background: var(--surface-color); border: 1px solid var(--border-color); font-size: 11px; font-weight: 700; color: var(--text-primary); cursor: pointer;" 
                        onclick="navigateIdQueue(-1)" ${selectedIndex === 0 ? 'disabled style="opacity:0.4; cursor:not-allowed;"' : ''}>
                    <i class="icon-chevron-left" style="font-size: 12px;"></i> Prev
                </button>
                <span style="font-size: 11px; font-weight: 800; color: var(--text-secondary);">${currentPos} / ${totalPos}</span>
                <button class="btn" style="padding: 4px 8px; border-radius: 6px; background: var(--surface-color); border: 1px solid var(--border-color); font-size: 11px; font-weight: 700; color: var(--text-primary); cursor: pointer;" 
                        onclick="navigateIdQueue(1)" ${selectedIndex === totalPos - 1 ? 'disabled style="opacity:0.4; cursor:not-allowed;"' : ''}>
                    Next <i class="icon-chevron-right" style="font-size: 12px;"></i>
                </button>
            </div>
        </div>

        <div style="padding: 20px; max-height: 720px; overflow-y: auto;">
            <!-- Student Header Dossier -->
            <div style="text-align: center; margin-bottom: 16px;">
                ${avatarHtml}
                <div style="margin-top: 10px; font-size: 17px; font-weight: 900; color: var(--text-primary); letter-spacing: -0.3px;">${name}</div>
                <div style="margin-top: 6px; display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap; justify-content: center;">
                    <span style="padding: 3px 10px; background: rgba(15, 50, 96, 0.08); border-radius: 20px; color: var(--primary-color); font-size: 11px; font-weight: 800;">
                        ID: ${studentId}
                    </span>
                    <span style="padding: 3px 10px; background: rgba(212, 175, 55, 0.15); border-radius: 20px; color: #B45309; font-size: 11px; font-weight: 800;">
                        ${course} - ${year}
                    </span>
                    ${(() => {
            const b = resolveStudentBatch(s);
            if (!b) return '';
            return `
                            <span style="padding: 3px 10px; background: rgba(30, 58, 138, 0.1); border-radius: 20px; color: #1E3A8A; font-size: 11px; font-weight: 800; display: inline-flex; align-items: center; gap: 4px;">
                                <i class="icon-layers" style="font-size: 11px;"></i> ${b}
                            </span>
                        `;
        })()}
                </div>
            </div>

            <hr style="border: none; border-top: 1px solid var(--border-color); margin: 16px 0;">

            <!-- Auto-Verified & Admin Confirmation Status Banner -->
            ${validationStatusBannerHtml}

            <!-- ID Photos Grid -->
            ${idCardsSection}

            <!-- Certificate of Registration (COR) Tile -->
            ${corSectionHtml}

            <!-- PDF Attachment Tile -->
            ${pdfSectionHtml}

            <!-- Download Student Requirements Action Card -->
            <div style="margin-bottom: 18px; padding: 14px; background: var(--surface-color); border: 1.5px solid var(--border-color); border-radius: 12px;">
                <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px;">
                    <div style="display: flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 800; color: var(--text-primary);">
                        <i class="icon-download" style="font-size: 15px; color: var(--primary-color);"></i>
                        <span>Download Student Documents</span>
                    </div>
                    <span style="font-size: 10px; font-weight: 700; color: var(--text-secondary);">Organized by Requirement</span>
                </div>
                <button id="btn-id-download-zip" class="btn" onclick="downloadSelectedIdStudentZip()"
                        style="width: 100%; background: linear-gradient(135deg, #0F3260, #1E3A8A); color: white; border: none; padding: 10px 14px; border-radius: 10px; font-size: 12px; font-weight: 700; display: inline-flex; align-items: center; justify-content: center; gap: 8px; cursor: pointer; box-shadow: 0 4px 12px rgba(15, 50, 96, 0.2); transition: all 0.2s;"
                        title="Select which of the 5 requirements to download in organized folders">
                    <i class="icon-file-archive" style="font-size: 15px; color: #FBC02D;"></i>
                    <span>Select &amp; Download Requirements (ZIP)</span>
                </button>
            </div>

            <!-- Quick Remarks Preset Chips -->
            <div style="margin-bottom: 8px; display: flex; align-items: center; justify-content: space-between;">
                <span style="font-size: 12px; font-weight: 800; color: var(--text-primary);">Admin Remarks & Feedback</span>
                <span style="font-size: 10px; color: var(--text-secondary); font-weight: 600;">Quick Presets:</span>
            </div>
            
            <div style="display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 10px;">
                <span class="id-preset-chip" onclick="applyIdPreset('ID and signatures verified and approved.')">✓ ID & Signatures Verified</span>
                <span class="id-preset-chip" onclick="applyIdPreset('COR (Certificate of Registration) verified and accepted.')">✓ COR Verified</span>
                <span class="id-preset-chip" onclick="applyIdPreset('Signature is missing or unclear on the Back ID image. Please re-upload.')">⚠ Signature Missing</span>
                <span class="id-preset-chip" onclick="applyIdPreset('Uploaded COR is illegible or does not match current academic term. Please re-upload.')">⚠ COR Resubmission</span>
                <span class="id-preset-chip" onclick="applyIdPreset('ID photo is blurred, obscured, or illegible. Please provide a clear scan.')">⚠ Blurred Photo</span>
                <span class="id-preset-chip" onclick="applyIdPreset('Submitted ID appears expired or invalid for this academic year.')">⚠ Expired / Invalid ID</span>
            </div>

            <textarea id="id-remarks" placeholder="Enter administrative notes or document resubmission instructions..." 
                      style="width: 100%; height: 75px; padding: 12px 14px; border: 1.5px solid var(--border-color); border-radius: 10px; background: var(--surface-color); color: var(--text-primary); font-family: inherit; font-size: 12px; font-weight: 500; resize: none; margin-bottom: 16px; outline: none; transition: border-color 0.2s;"
                      onfocus="this.style.borderColor='var(--primary-color)'" onblur="this.style.borderColor='var(--border-color)'">${currentRemarks}</textarea>

            <!-- Verification & Admin Confirmation Action Buttons -->
            <div style="display: flex; flex-direction: column; gap: 8px;">
                <!-- Admin Confirm Correct Information Button -->
                <button class="btn id-action-btn"
                        style="width: 100%; ${confirmMeta.confirmed && status === 'Verified'
                            ? 'background: rgba(16, 185, 129, 0.12); color: #059669; border: 1.5px solid #10B981;'
                            : 'background: linear-gradient(135deg, #10B981, #059669); color: white; border: none;'} padding: 11px; border-radius: 10px; font-size: 13px; font-weight: 800;"
                        onclick="confirmIdInformation()">
                    <i class="${confirmMeta.confirmed && status === 'Verified' ? 'icon-check-circle' : 'icon-shield-check'}" style="font-size: 16px;"></i>
                    ${confirmMeta.confirmed && status === 'Verified' ? 'Information Confirmed — Save Remarks' : 'Confirm Submitted Info is Correct'}
                </button>

                <!-- Mark Missing Button -->
                <button class="btn btn-outline id-action-btn" 
                        style="width: 100%; border: 1.5px solid #F97316; color: #EA580C; background: rgba(249, 115, 22, 0.05); padding: 10px; border-radius: 10px; font-size: 12px; font-weight: 800;" 
                        onclick="updateIdStatus('Missing')">
                    <i class="icon-alert-circle" style="font-size: 15px;"></i> Request Resubmission (Missing)
                </button>
            </div>
        </div>
    `;

    if (window.lucide) window.lucide.createIcons();
}

// ── Queue Navigation & Presets ──────────────────────────────────────
window.selectIdStudent = function (index) {
    selectedIndex = index;
    renderQueue();
    renderPanel();
};

window.navigateIdQueue = function (direction) {
    const nextIndex = selectedIndex + direction;
    if (nextIndex >= 0 && nextIndex < filteredIdStudents.length) {
        selectIdStudent(nextIndex);
    }
};

window.applyIdPreset = function (presetText) {
    const textarea = document.getElementById('id-remarks');
    if (textarea) {
        textarea.value = presetText;
        textarea.focus();
    }
};

// ── Lightbox Preview ────────────────────────────────────────────────
window.openIdLightbox = function (url, caption = '') {
    const modal = document.getElementById('id-lightbox-modal');
    const img = document.getElementById('id-lightbox-img');
    const cap = document.getElementById('id-lightbox-caption');
    if (modal && img) {
        img.src = url;
        if (cap) cap.textContent = caption || 'Student ID Card Preview';
        modal.style.display = 'flex';
    }
};

window.closeIdLightbox = function () {
    const modal = document.getElementById('id-lightbox-modal');
    if (modal) modal.style.display = 'none';
};

// ── Confirm ID & Document Information Correct (Admin Action) ────────
window.confirmIdInformation = async function () {
    return window.updateIdStatus('Verified', false, { confirmInfo: true });
};

// ── Update ID Validation Status / Confirm ID Info ───────────────────
window.updateIdStatus = async function (newStatus, isFinalRejection = false, options = {}) {
    if (isUpdating) return;
    const s = filteredIdStudents[selectedIndex];
    if (!s || !s.uid) return;

    const remarks = (document.getElementById('id-remarks')?.value || '').trim();
    const isConfirmAction = newStatus === 'Verified' && options.confirmInfo !== false;
    const nowIso = new Date().toISOString();
    const adminActor = window.currentAdmin?.displayRole || window.currentAdmin?.username || 'Super Admin';

    isUpdating = true;
    try {
        // 1. Update ID Validation Status & Admin Confirmation metadata (stored in documents JSON and top-level column)
        const currentDocs = s.documents || {};
        const updatedDocs = {
            ...currentDocs,
            idValidationStatus: newStatus,
            id_validation_status: newStatus,
            corValidationStatus: newStatus,
            cor_validation_status: newStatus,
            idAdminConfirmed: isConfirmAction ? true : false,
            id_admin_confirmed: isConfirmAction ? true : false,
            idConfirmedAt: isConfirmAction ? nowIso : null,
            id_confirmed_at: isConfirmAction ? nowIso : null,
            idConfirmedBy: isConfirmAction ? adminActor : null,
            id_confirmed_by: isConfirmAction ? adminActor : null
        };

        const currentSaRaw = s.saVerificationStatus || s.sa_verification_status || currentDocs.saVerificationStatus || currentDocs.sa_verification_status || 'Verified';
        const currentSaStatus = String(currentSaRaw).toLowerCase().trim() === 'missing'
            ? 'Missing'
            : (String(currentSaRaw).toLowerCase().trim() === 'rejected' ? 'Rejected' : 'Verified');

        let calculatedStatus = 'Verified';
        if (newStatus === 'Verified') {
            if (currentSaStatus === 'Missing') {
                calculatedStatus = 'Missing Documents';
            } else if (currentSaStatus === 'Rejected') {
                calculatedStatus = 'Rejected';
            } else {
                calculatedStatus = (String(s.status || '').toLowerCase() === 'approved') ? 'Approved' : 'Verified';
            }
        } else if (newStatus === 'Missing') {
            calculatedStatus = 'Missing Documents';
        } else if (newStatus === 'Rejected') {
            calculatedStatus = 'Rejected';
        }

        const needsResubmission = !isFinalRejection && (newStatus === 'Missing' || newStatus === 'Rejected');

        const updatePayload = {
            status: calculatedStatus,
            idValidationStatus: newStatus,
            id_validation_status: newStatus,
            corValidationStatus: newStatus,
            cor_validation_status: newStatus,
            documents: updatedDocs,
            adminRemarks: remarks,
            admin_remarks: remarks,
            requiresResubmission: needsResubmission,
            updatedAt: nowIso,
            updated_at: nowIso
        };

        let updateRes = await supabase.from('student_grantees').update(updatePayload).eq('uid', s.uid);
        if (updateRes.error) {
            console.warn('Initial update failed, trying fallback schema:', updateRes.error);
            const fallbackPayload = {
                status: calculatedStatus,
                admin_remarks: remarks,
                adminRemarks: remarks,
                requiresResubmission: needsResubmission,
                updated_at: nowIso
            };
            if (s.documents !== undefined) fallbackPayload.documents = updatedDocs;
            updateRes = await supabase.from('student_grantees').update(fallbackPayload).eq('uid', s.uid);
            if (updateRes.error) throw updateRes.error;
        }

        // 2. Audit Log
        try {
            await supabase.from('audit_logs').insert([{
                adminId: (await supabase.auth.getUser()).data.user?.id || 'unknown',
                adminName: adminActor,
                action: isConfirmAction
                    ? `Confirmed student ID & document information is correct`
                    : `Updated student ID Validation status: ${newStatus}`,
                targetUser: s.uid,
                timestamp: nowIso
            }]);
        } catch (auditErr) {
            console.warn('Could not write audit log:', auditErr);
        }

        // 3. In-App Notification
        let title = '';
        let message = '';
        let type = 'info';

        if (isConfirmAction) {
            title = 'ID & Document Information Confirmed';
            message = remarks
                ? `Your submitted Student ID, signature, and COR details have been confirmed correct by the administrator. Note: ${remarks}`
                : 'Your submitted Student ID, signature, and COR details have been confirmed correct by the administrator.';
            type = 'success';
        } else if (newStatus === 'Missing') {
            title = 'ID Validation Missing Documents';
            message = remarks
                ? `Your submitted ID Front & Back + Signature document requires revision. Feedback: ${remarks}`
                : 'Your submitted ID Front & Back + Signature document requires revision. Please re-upload a clear copy of your School ID with validation sticker.';
            type = 'warning';
        } else {
            title = 'ID Validation Rejected';
            message = remarks
                ? `Your ID Front & Back + Signature document has been rejected. Feedback: ${remarks}`
                : 'Your ID Front & Back + Signature document has been rejected.';
            type = 'error';
        }

        try {
            await supabase.from('notifications').insert([{
                studentId: s.uid,
                title: title,
                message: message,
                type: type,
                isRead: false,
                timestamp: nowIso
            }]);

            // Log activity notification for Super Admin
            if (window.SuperAdminNotificationService) {
                await window.SuperAdminNotificationService.notifyStatusChange({
                    title: isConfirmAction ? 'ID Validation: Confirmed Correct' : `ID Validation: ${newStatus}`,
                    message: isConfirmAction
                        ? `Confirmed submitted ID Validation & document information is correct for ${s.fullName || s.full_name || 'student'}.`
                        : `Marked ID Validation as ${newStatus} for ${s.fullName || s.full_name || 'student'}.`,
                    type: newStatus === 'Verified' ? 'success' : 'warning',
                    metadata: { studentId: s.studentId, studentNo: s.student_no, status: newStatus, confirmed: isConfirmAction }
                });
            }
        } catch (notifErr) {
            console.warn('Could not send notification:', notifErr);
        }

        // 4. Mirror directly to SMS via Semaphore with identical content
        try {
            const phone = s.mobile_number || s.contactNumber || s.phone_number;
            if (phone) {
                const eventType = newStatus === 'Verified' ? 'id_verified' : 'id_revision';
                await SmsNotificationService.sendStudentSms(s.uid, {
                    eventType,
                    title: title,
                    message: message,
                    phone,
                    feedback: remarks,
                    fullName: s.fullName || s.full_name,
                    studentNo: s.studentId || s.student_no,
                    course: s.course || s.program_name
                });
            }
        } catch (smsErr) {
            console.warn('ID SMS notification trigger note:', smsErr);
        }

        if (window.showToast) {
            window.showToast(
                isConfirmAction
                    ? `Confirmed ID & document information is correct for ${s.fullName || s.full_name || 'student'}.`
                    : `Updated ${s.fullName || s.full_name || 'student'} to ${newStatus}.`,
                'check-circle'
            );
        } else {
            alert(
                isConfirmAction
                    ? `Confirmed ID & document information is correct for ${s.fullName || s.full_name}.`
                    : `Student ${s.fullName || s.full_name} status updated to ${newStatus}.`
            );
        }

        await loadIdQueue();

    } catch (e) {
        console.error('Error updating status:', e);
        alert('Failed to update student verification: ' + (e.message || e));
    } finally {
        isUpdating = false;
    }
};

// ── Requirement-Organized ZIP Downloads (Checkbox Selector) ───────────
window.closeBulkDownloadModal = function () {
    const modal = document.getElementById('bulk-download-modal');
    if (modal) modal.style.display = 'none';
};

window.downloadSelectedIdStudentZip = async function () {
    const s = filteredIdStudents[selectedIndex];
    if (!s) {
        alert('Please select a student from the queue first.');
        return;
    }

    DocumentDownloadService.openRequirementDownloadModal({
        students: [s],
        title: 'Download Student Requirements (ZIP)',
        supabaseClient: supabase
    });
};

window.downloadAllIdDocuments = async function () {
    const query = (document.getElementById('id-search-input')?.value || '').toLowerCase().trim();
    const batchFilter = document.getElementById('id-filter-batch')?.value || 'All';
    const statusFilter = document.getElementById('id-filter-status')?.value || 'All';
    const docFilter = document.getElementById('id-filter-doc')?.value || 'All';
    const courseFilter = document.getElementById('id-filter-course')?.value || 'All';

    let basePool = allImportedStudents;

    // Fallback to querying student_grantees directly if local list hasn't loaded yet
    if (!Array.isArray(basePool) || basePool.length === 0) {
        try {
            let res = await supabase
                .from('student_grantees')
                .select('*')
                .order('created_at', { ascending: false });
            if (res.error) {
                res = await supabase.from('student_grantees').select('*').order('createdAt', { ascending: false });
            }
            if (res.error) {
                res = await supabase.from('student_grantees').select('*');
            }
            if (!res.error && Array.isArray(res.data)) {
                basePool = res.data;
            }
        } catch (err) {
            console.warn('Fallback student_grantees query failed during download:', err);
        }
    }

    // When a specific status or doc-type filter is active, use the visible queue;
    // otherwise allow downloading any of the 5 requirements across matching grantees.
    const eligibleStudents = (statusFilter !== 'All' || docFilter !== 'All')
        ? filteredIdStudents
        : (basePool.length > 0 ? basePool : filteredIdStudents).filter(s => {
            if (!DocumentDownloadService.hasAnyRequirementDocument(s)) return false;

            const name = (s.fullName || s.full_name || '').toLowerCase();
            const studentId = (s.studentId || s.student_no || s.id || '').toLowerCase();
            const course = (s.course || s.program_name || '').toUpperCase();

            const matchQuery = !query || name.includes(query) || studentId.includes(query) || course.toLowerCase().includes(query);

            let matchBatch = batchFilter === 'All';
            if (!matchBatch) {
                const studentBatch = resolveStudentBatch(s);
                const selectedBatch = batchFilter.trim();
                const sNorm = studentBatch.toLowerCase().replace(/^batch\s*/i, '');
                const selNorm = selectedBatch.toLowerCase().replace(/^batch\s*/i, '');
                matchBatch = studentBatch.toLowerCase() === selectedBatch.toLowerCase() || sNorm === selNorm;
            }

            const matchCourse = courseFilter === 'All' || course.includes(courseFilter.toUpperCase());
            return matchQuery && matchBatch && matchCourse;
        });

    DocumentDownloadService.openRequirementDownloadModal({
        students: eligibleStudents,
        title: 'Download Student Requirements (ZIP)',
        archiveFileName: `ScholarDoc_Student_Requirements_${new Date().toISOString().slice(0, 10)}.zip`,
        supabaseClient: supabase
    });
};

// Google Document AI Scanner for Front ID Name verification
window.triggerFrontIdNameScan = async function (imageUrl, studentIndex) {
    if (!imageUrl) return;
    const s = filteredIdStudents[studentIndex];
    if (!s) return;

    if (window.showToast) {
        window.showToast('Verifying student name on Front ID with Document AI...', 'refresh-cw');
    }

    try {
        const imgRes = await fetch(imageUrl);
        const blob = await imgRes.blob();
        const reader = new FileReader();

        reader.onloadend = async () => {
            const base64data = reader.result.split(',')[1];
            try {
                const apiRes = await fetch('/api/document-ai/scan-front-id', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        image: base64data,
                        expectedName: s.fullName || s.full_name || ''
                    })
                });

                const data = await apiRes.json();
                if (data && data.success) {
                    s.frontNameMatches = data.nameMatches;
                    s.frontExtractedName = data.detectedName;
                    if (!s.documents) s.documents = {};
                    s.documents.frontNameMatches = data.nameMatches;
                    s.documents.frontExtractedName = data.detectedName;

                    const statusMsg = data.nameMatches
                        ? `✓ Name Matched: ${data.detectedName || s.fullName}`
                        : `⚠️ Name Mismatch: ${data.detectedName || 'Unmatched'}`;

                    if (window.showToast) {
                        window.showToast(statusMsg, data.nameMatches ? 'user-check' : 'alert-triangle');
                    }
                    renderPanel();
                } else {
                    if (window.showToast) {
                        window.showToast(data.message || 'Could not verify name on front of ID.', 'alert-triangle');
                    }
                }
            } catch (err) {
                console.error('Front ID scan error:', err);
                if (window.showToast) window.showToast('Document AI service error: ' + err.message, 'alert-circle');
            }
        };
        reader.readAsDataURL(blob);
    } catch (e) {
        console.error('Image fetch error:', e);
        if (window.showToast) window.showToast('Error loading image for scan: ' + e.message, 'alert-circle');
    }
};

// Document OCR Scanner for Back ID validation sticker and birthdate
window.triggerDocumentAiScan = async function (imageUrl, studentIndex) {
    if (!imageUrl) return;
    const s = filteredIdStudents[studentIndex];
    if (!s) return;

    if (window.showToast) {
        window.showToast('Scanning sticker & birthdate with Document OCR...', 'refresh-cw');
    }

    try {
        const imgRes = await fetch(imageUrl);
        const blob = await imgRes.blob();
        const reader = new FileReader();

        reader.onloadend = async () => {
            const base64data = reader.result.split(',')[1];
            try {
                const expectedBdate = s.birthdate || s.dateOfBirth || (s.documents && s.documents.birthdate) || '';
                const activeTerm = await AcademicYearService.fetchSystemDefaultTerm().catch(() => AcademicYearService.getDefaultTerm());
                const apiRes = await fetch('/api/document-ai/scan-back-id', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        image: base64data,
                        expectedBirthdate: expectedBdate,
                        academicYear: activeTerm?.academicYear || undefined,
                        semester: activeTerm?.semester || undefined
                    })
                });

                const data = await apiRes.json();
                if (data && data.success) {
                    s.academicYear = data.academicYear || s.academicYear || activeTerm?.academicYear || '2026-2027';
                    s.semester = data.semester || s.semester || activeTerm?.semester || '1st Semester';
                    s.stickerValidated = data.isValid;
                    s.stickerFlagged = !data.isValid;
                    s.backBirthdate = data.birthdate;
                    s.backBirthdateMatches = data.birthdateMatches;
                    if (!s.documents) s.documents = {};
                    s.documents.academicYear = s.academicYear;
                    s.documents.semester = s.semester;
                    s.documents.stickerValidated = data.isValid;
                    s.documents.backBirthdate = data.birthdate;
                    s.documents.backBirthdateMatches = data.birthdateMatches;

                    const statusMsg = data.isValid
                        ? `✓ Verified: ${s.semester} AY ${s.academicYear}`
                        : `⚠️ ${data.message || 'Validation mismatch'}`;

                    if (window.showToast) {
                        window.showToast(statusMsg, data.isValid ? 'shield-check' : 'alert-triangle');
                    }
                    renderPanel();
                } else {
                    if (window.showToast) {
                        window.showToast(data.message || 'Could not detect sticker or birthdate.', 'alert-triangle');
                    }
                }
            } catch (err) {
                console.error('Scan error:', err);
                if (window.showToast) window.showToast('Document AI service error: ' + err.message, 'alert-circle');
            }
        };
        reader.readAsDataURL(blob);
    } catch (e) {
        console.error('Image fetch error:', e);
        if (window.showToast) window.showToast('Could not load image for scanning.', 'alert-circle');
    }
};

// Global Exposure for admin router
window.loadIdQueue = loadIdQueue;
window.filterIdQueue = filterIdQueue;

let idRealtimeChannel = null;
function setupRealtimeIdSubscription() {
    if (!supabase || typeof supabase.channel !== 'function') return;
    try {
        if (idRealtimeChannel) {
            supabase.removeChannel(idRealtimeChannel);
            idRealtimeChannel = null;
        }

        idRealtimeChannel = supabase.channel('public:id_validation_realtime')
            .on('postgres_changes', { event: '*', schema: 'public', table: 'student_grantees' }, (payload) => {
                console.log('[Realtime] students change event in id_validation:', payload.eventType);
                loadIdQueue();
            })
            .subscribe((status) => {
                if (status === 'SUBSCRIBED') {
                    console.log('[Realtime] id_validation subscribed to students table');
                }
            });
    } catch (e) {
        console.warn('Could not establish realtime channel in id_validation:', e);
    }
}

// Init
loadIdQueue();
setupRealtimeIdSubscription();


