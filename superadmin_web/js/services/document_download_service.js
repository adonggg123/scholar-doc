// js/services/document_download_service.js

/**
 * DocumentDownloadService
 * Centralized Super Admin requirement document download service.
 *
 * Allows admins to choose any subset of the five scholarship requirements via
 * checkboxes and generates a ZIP archive organized as:
 *   <Requirement Folder>/
 *       <Student Grantee Subfolder>/
 *           <Uploaded Document File(s)>
 */

export const FIVE_REQUIREMENTS = [
    {
        id: 'student_id',
        label: 'Student ID (Front & Back)',
        folderName: 'Student ID (Front & Back)',
        description: 'Front and back Student ID card images',
        icon: 'icon-id-card',
        accent: '#2563EB'
    },
    {
        id: 'id_signature_pdf',
        label: 'Digital Signature & ID PDF',
        folderName: 'Digital Signature & ID PDF',
        description: 'Compiled Student ID & 3-specimen signature PDF (and signature file)',
        icon: 'icon-file-text',
        accent: '#7C3AED'
    },
    {
        id: 'cor',
        label: 'Certificate of Registration (COR)',
        folderName: 'Certificate of Registration (COR)',
        description: 'Official Certificate of Registration (COR) PDF',
        icon: 'icon-file-check',
        accent: '#059669'
    },
    {
        id: 'atm_card',
        label: 'ATM Card Proof',
        folderName: 'ATM Card Proof',
        description: 'Land Bank ATM card photo or PDF proof',
        icon: 'icon-credit-card',
        accent: '#0F3260'
    },
    {
        id: 'deposit_slip',
        label: 'Deposit Slip Proof',
        folderName: 'Deposit Slip Proof',
        description: 'Bank deposit slip or transaction receipt proof',
        icon: 'icon-receipt',
        accent: '#D97706'
    }
];

const MODAL_ID = 'scholardoc-req-download-modal';

/**
 * Sanitize a single path segment (folder or file name) so it is safe across
 * Windows, macOS, and Linux ZIP extractors.
 */
export function sanitizePathSegment(raw, fallback = 'Unnamed') {
    const cleaned = String(raw ?? '')
        .replace(/[\\/:*?"<>|\x00-\x1F]+/g, ' ')
        .replace(/\s+/g, ' ')
        .replace(/^[\s.]+|[\s.]+$/g, '')
        .slice(0, 120)
        .trim();
    return cleaned || fallback;
}

/**
 * Format the per-student subfolder name inside each requirement folder.
 * Uses the student grantee's full name (plus Student ID when available to
 * guarantee uniqueness across students).
 */
export function formatStudentGranteeFolderName(student) {
    if (!student) return 'Unknown Student';

    let rawName = student.fullName || student.full_name || '';
    if (!rawName && (student.lastName || student.last_name || student.firstName || student.first_name)) {
        const last = (student.lastName || student.last_name || '').trim();
        const first = (student.firstName || student.first_name || '').trim();
        rawName = last && first ? `${last}, ${first}` : (last || first);
    }
    const cleanName = sanitizePathSegment(rawName, 'Unknown Student');

    const rawId = String(student.studentId || student.student_no || '').trim();
    const isValidId = rawId !== '' &&
        rawId.toLowerCase() !== 'n/a' &&
        rawId.toLowerCase() !== 'null' &&
        rawId.toLowerCase() !== 'undefined' &&
        rawId.toLowerCase() !== 'unknown id';

    if (isValidId) {
        const cleanId = sanitizePathSegment(rawId, '');
        if (cleanId) {
            return sanitizePathSegment(`${cleanName} (${cleanId})`, cleanName);
        }
    }

    return cleanName;
}

function pickUrl(candidates = []) {
    for (const c of candidates) {
        if (typeof c === 'string') {
            const s = c.trim();
            if (s && s.toLowerCase() !== 'null' && s.toLowerCase() !== 'undefined') {
                return s;
            }
        }
    }
    return '';
}

function pickName(candidates = [], fallback = '') {
    for (const c of candidates) {
        if (typeof c === 'string') {
            const s = c.trim();
            if (s && s.toLowerCase() !== 'null' && s.toLowerCase() !== 'undefined') {
                return s;
            }
        }
    }
    return fallback;
}

/**
 * Extract the uploaded file descriptor(s) for a specific requirement ID
 * on a student grantee record.
 */
export function extractStudentRequirementFiles(student, requirementId) {
    if (!student) return [];
    const docs = (student.documents && typeof student.documents === 'object') ? student.documents : {};
    const files = [];

    switch (requirementId) {
        case 'student_id': {
            const frontUrl = pickUrl([student.idFrontUrl, student.id_front_url, docs.idFrontUrl, docs.id_front_url]);
            if (frontUrl) {
                files.push({
                    url: frontUrl,
                    baseName: 'Student_ID_Front',
                    originalName: pickName([docs.idFrontFileName, docs.id_front_file_name], ''),
                    defaultExt: 'jpg'
                });
            }
            const backUrl = pickUrl([student.idBackUrl, student.id_back_url, docs.idBackUrl, docs.id_back_url]);
            if (backUrl) {
                files.push({
                    url: backUrl,
                    baseName: 'Student_ID_Back',
                    originalName: pickName([docs.idBackFileName, docs.id_back_file_name], ''),
                    defaultExt: 'jpg'
                });
            }
            break;
        }

        case 'id_signature_pdf': {
            const pdfUrl = pickUrl([
                student.submissionPdfUrl,
                student.submission_pdf_url,
                docs.submissionPdfUrl,
                docs.submission_pdf_url
            ]);
            if (pdfUrl) {
                files.push({
                    url: pdfUrl,
                    baseName: 'ID_and_Signature_Packet',
                    originalName: pickName([
                        student.submissionPdfName,
                        student.submission_pdf_name,
                        docs.submissionPdfName,
                        docs.submission_pdf_name
                    ], 'ID_and_Signature_Packet.pdf'),
                    defaultExt: 'pdf',
                    preferOriginalName: true
                });
            }
            const sigUrl = pickUrl([student.signatureUrl, student.signature_url, docs.signatureUrl, docs.signature_url]);
            if (sigUrl) {
                files.push({
                    url: sigUrl,
                    baseName: 'Digital_Signature',
                    originalName: pickName([docs.signatureFileName, docs.signature_file_name], 'Digital_Signature.png'),
                    defaultExt: 'png'
                });
            }
            break;
        }

        case 'cor': {
            const corUrl = pickUrl([student.corUrl, student.cor_url, docs.corUrl, docs.cor_url]);
            if (corUrl) {
                files.push({
                    url: corUrl,
                    baseName: 'Certificate_of_Registration',
                    originalName: pickName([
                        student.corFileName,
                        student.cor_file_name,
                        docs.corFileName,
                        docs.cor_file_name
                    ], 'Certificate_of_Registration.pdf'),
                    defaultExt: 'pdf',
                    preferOriginalName: true
                });
            }
            break;
        }

        case 'atm_card': {
            const atmUrl = pickUrl([
                student.atmCardUrl,
                student.atm_card_url,
                docs.atmCardUrl,
                docs.atm_card_url,
                docs.atmProofUrl,
                docs.atm_proof_url
            ]);
            if (atmUrl) {
                files.push({
                    url: atmUrl,
                    baseName: 'ATM_Card_Proof',
                    originalName: pickName([
                        student.atmCardFileName,
                        student.atm_card_file_name,
                        docs.atmCardFileName,
                        docs.atm_card_file_name
                    ], ''),
                    defaultExt: 'jpg'
                });
            }
            break;
        }

        case 'deposit_slip': {
            const depUrl = pickUrl([
                student.depositSlipUrl,
                student.deposit_slip_url,
                docs.depositSlipUrl,
                docs.deposit_slip_url
            ]);
            if (depUrl) {
                files.push({
                    url: depUrl,
                    baseName: 'Deposit_Slip_Proof',
                    originalName: pickName([
                        student.depositSlipFileName,
                        student.deposit_slip_file_name,
                        docs.depositSlipFileName,
                        docs.deposit_slip_file_name
                    ], ''),
                    defaultExt: 'jpg'
                });
            }
            break;
        }

        default:
            break;
    }

    return files;
}

/**
 * Determine whether a student has uploaded at least one file across any of
 * the five scholarship requirements.
 */
export function hasAnyRequirementDocument(student, requirementIds = null) {
    const ids = Array.isArray(requirementIds) && requirementIds.length > 0
        ? requirementIds
        : FIVE_REQUIREMENTS.map(r => r.id);
    return ids.some(id => extractStudentRequirementFiles(student, id).length > 0);
}

/**
 * Compute per-requirement availability counts across a list of students.
 */
export function computeRequirementAvailability(students = []) {
    const counts = {};
    for (const req of FIVE_REQUIREMENTS) {
        let studentCount = 0;
        let fileCount = 0;
        for (const s of students) {
            const files = extractStudentRequirementFiles(s, req.id);
            if (files.length > 0) {
                studentCount++;
                fileCount += files.length;
            }
        }
        counts[req.id] = { studentCount, fileCount };
    }
    return counts;
}

/**
 * Infer a clean file extension from original filename, URL, or MIME type.
 */
export function resolveFileExtension(fileDesc, blob = null) {
    const validExts = new Set(['pdf', 'jpg', 'jpeg', 'png', 'webp', 'gif']);

    const checkExt = (str) => {
        if (!str) return '';
        const noQuery = String(str).split('?')[0].split('#')[0];
        const m = noQuery.match(/\.([a-z0-9]{2,5})$/i);
        if (m && validExts.has(m[1].toLowerCase())) {
            return m[1].toLowerCase() === 'jpeg' ? 'jpg' : m[1].toLowerCase();
        }
        return '';
    };

    const fromOrig = checkExt(fileDesc?.originalName);
    if (fromOrig) return fromOrig;

    const fromUrl = checkExt(fileDesc?.url);
    if (fromUrl) return fromUrl;

    const mime = String(blob?.type || '').toLowerCase();
    if (mime.includes('pdf')) return 'pdf';
    if (mime.includes('png')) return 'png';
    if (mime.includes('webp')) return 'webp';
    if (mime.includes('gif')) return 'gif';
    if (mime.includes('jpeg') || mime.includes('jpg')) return 'jpg';

    return fileDesc?.defaultExt || 'jpg';
}

/**
 * Build a clean filename for a file inside the student grantee's subfolder.
 */
export function resolveArchiveFileName(fileDesc, blob = null) {
    const ext = resolveFileExtension(fileDesc, blob);

    if (fileDesc?.preferOriginalName && fileDesc?.originalName) {
        const cleanOrig = sanitizePathSegment(fileDesc.originalName, '');
        if (cleanOrig) {
            if (cleanOrig.toLowerCase().endsWith(`.${ext}`)) {
                return cleanOrig;
            }
            return `${cleanOrig}.${ext}`;
        }
    }

    const base = sanitizePathSegment(fileDesc?.baseName || 'Document', 'Document');
    return `${base}.${ext}`;
}

async function defaultFetchBlob(url) {
    try {
        const resp = await fetch(url, { mode: 'cors' });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        return await resp.blob();
    } catch (_) {
        const resp = await fetch(url);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        return await resp.blob();
    }
}

/**
 * Core ZIP archive builder.
 * Organizes files strictly as:
 *   <Requirement Folder>/<Student Grantee Subfolder>/<Uploaded File>
 */
export async function buildRequirementZipArchive({
    JSZip,
    students = [],
    selectedRequirementIds = [],
    fetchBlob = defaultFetchBlob,
    onProgress = null
}) {
    if (!JSZip) {
        throw new Error('ZIP utility (JSZip) is not loaded.');
    }

    const selectedReqs = FIVE_REQUIREMENTS.filter(r => selectedRequirementIds.includes(r.id));
    if (selectedReqs.length === 0) {
        throw new Error('Please select at least one requirement to download.');
    }

    // Build flat download task list preserving requirement -> student -> files order
    const tasks = [];
    for (const req of selectedReqs) {
        const usedFolderNames = new Map();
        for (const student of students) {
            const files = extractStudentRequirementFiles(student, req.id);
            if (files.length === 0) continue;

            const baseFolder = formatStudentGranteeFolderName(student);
            const seenCount = usedFolderNames.get(baseFolder.toLowerCase()) || 0;
            usedFolderNames.set(baseFolder.toLowerCase(), seenCount + 1);
            const studentFolderName = seenCount === 0 ? baseFolder : `${baseFolder}_${seenCount + 1}`;

            tasks.push({
                req,
                student,
                studentFolderName,
                files
            });
        }
    }

    const totalFileCount = tasks.reduce((sum, t) => sum + t.files.length, 0);
    if (totalFileCount === 0) {
        return {
            zip: null,
            selectedRequirements: selectedReqs,
            requirementFoldersCreated: 0,
            studentFoldersCreated: 0,
            filesAdded: 0,
            filesFailed: 0
        };
    }

    const zip = new JSZip();
    const createdReqFolders = new Map(); // reqId -> JSZip folder
    let filesProcessed = 0;
    let filesAdded = 0;
    let filesFailed = 0;
    let studentFoldersCreated = 0;

    if (onProgress) {
        onProgress(8, `Preparing ${totalFileCount} file(s) across ${selectedReqs.length} requirement(s)...`, 'Step 1/3 • Fetching Documents');
    }

    const BATCH_SIZE = 4;
    for (let i = 0; i < tasks.length; i += BATCH_SIZE) {
        const batch = tasks.slice(i, i + BATCH_SIZE);
        await Promise.all(batch.map(async (task) => {
            const fetchedFiles = [];
            for (const fileDesc of task.files) {
                try {
                    const blob = await fetchBlob(fileDesc.url);
                    fetchedFiles.push({ fileDesc, blob });
                } catch (err) {
                    filesFailed++;
                    console.warn(`[DocumentDownloadService] Failed to fetch ${task.req.label} for ${task.studentFolderName}:`, err);
                } finally {
                    filesProcessed++;
                    if (onProgress) {
                        const pct = 8 + Math.round((filesProcessed / totalFileCount) * 67);
                        onProgress(
                            pct,
                            `Downloading file ${filesProcessed} of ${totalFileCount} (${task.req.label})...`,
                            `Step 1/3 • Downloading (${filesProcessed}/${totalFileCount})`
                        );
                    }
                }
            }

            if (fetchedFiles.length > 0) {
                let reqFolder = createdReqFolders.get(task.req.id);
                if (!reqFolder) {
                    reqFolder = zip.folder(sanitizePathSegment(task.req.folderName, task.req.id));
                    createdReqFolders.set(task.req.id, reqFolder);
                }
                const studentFolder = reqFolder.folder(task.studentFolderName);
                studentFoldersCreated++;

                const usedFileNames = new Set();
                for (const { fileDesc, blob } of fetchedFiles) {
                    let fileName = resolveArchiveFileName(fileDesc, blob);
                    if (usedFileNames.has(fileName.toLowerCase())) {
                        const dotIdx = fileName.lastIndexOf('.');
                        const stem = dotIdx > 0 ? fileName.slice(0, dotIdx) : fileName;
                        const ext = dotIdx > 0 ? fileName.slice(dotIdx) : '';
                        let suffix = 2;
                        while (usedFileNames.has(`${stem}_${suffix}${ext}`.toLowerCase())) suffix++;
                        fileName = `${stem}_${suffix}${ext}`;
                    }
                    usedFileNames.add(fileName.toLowerCase());
                    studentFolder.file(fileName, blob);
                    filesAdded++;
                }
            }
        }));
    }

    return {
        zip,
        selectedRequirements: selectedReqs,
        requirementFoldersCreated: createdReqFolders.size,
        studentFoldersCreated,
        filesAdded,
        filesFailed
    };
}

function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function ensureDownloadModalElement() {
    let modal = document.getElementById(MODAL_ID);
    if (modal) return modal;

    modal = document.createElement('div');
    modal.id = MODAL_ID;
    modal.style.cssText = 'display:none;position:fixed;inset:0;width:100vw;height:100vh;background:rgba(10,25,49,0.75);backdrop-filter:blur(8px);z-index:100050;align-items:center;justify-content:center;padding:20px;';
    document.body.appendChild(modal);
    return modal;
}

/**
 * Open the interactive Requirement Selection & Download modal.
 *
 * @param {Object} options
 * @param {Array<Object>} options.students - Student grantee objects to include
 * @param {string} [options.title] - Modal header title
 * @param {string} [options.subtitle] - Contextual subtitle (e.g., queue scope or single student name)
 * @param {string} [options.archiveFileName] - Output ZIP filename
 * @param {Array<string>} [options.defaultSelectedIds] - Pre-checked requirement IDs (defaults to all 5)
 * @param {Object} [options.supabaseClient] - Optional DB client for audit logging
 */
export function openRequirementDownloadModal({
    students = [],
    title = 'Download Student Requirements (ZIP)',
    subtitle = '',
    archiveFileName = null,
    defaultSelectedIds = null,
    supabaseClient = null
} = {}) {
    const JSZip = window.JSZip;
    const saveAs = window.saveAs || window.FileSaver?.saveAs;
    if (!JSZip || !saveAs) {
        alert('ZIP export utility (JSZip / FileSaver) is not loaded. Please refresh the page and try again.');
        return;
    }

    const eligibleStudents = Array.isArray(students) ? students : [];
    const availability = computeRequirementAvailability(eligibleStudents);
    const totalAvailableFiles = Object.values(availability).reduce((sum, c) => sum + c.fileCount, 0);

    if (eligibleStudents.length === 0 || totalAvailableFiles === 0) {
        const emptyMsg = 'No uploaded requirement documents found for the current selection.';
        if (window.showToast) window.showToast(emptyMsg, 'alert-circle');
        else alert(emptyMsg);
        return;
    }

    const preselected = new Set(
        Array.isArray(defaultSelectedIds) && defaultSelectedIds.length > 0
            ? defaultSelectedIds
            : FIVE_REQUIREMENTS.map(r => r.id)
    );

    const modal = ensureDownloadModalElement();
    const isSingle = eligibleStudents.length === 1;
    const scopeSubtitle = subtitle || (
        isSingle
            ? `Student Grantee: ${formatStudentGranteeFolderName(eligibleStudents[0])}`
            : `${eligibleStudents.length} student grantee(s) • ${totalAvailableFiles} uploaded file(s) available`
    );

    const rowsHtml = FIVE_REQUIREMENTS.map((req) => {
        const info = availability[req.id] || { studentCount: 0, fileCount: 0 };
        const hasFiles = info.fileCount > 0;
        const checked = preselected.has(req.id) ? 'checked' : '';
        const countLabel = hasFiles
            ? (isSingle
                ? `${info.fileCount} file${info.fileCount === 1 ? '' : 's'}`
                : `${info.studentCount} grantee${info.studentCount === 1 ? '' : 's'} • ${info.fileCount} file${info.fileCount === 1 ? '' : 's'}`)
            : 'No uploads yet';

        return `
            <label class="req-dl-option" data-req-id="${req.id}"
                   style="display:flex;align-items:center;gap:12px;padding:11px 13px;border-radius:12px;border:1.5px solid var(--border-color);background:var(--surface-color, #fff);cursor:pointer;transition:all 0.15s ease;${hasFiles ? '' : 'opacity:0.65;'}">
                <input type="checkbox" class="req-dl-checkbox" value="${req.id}" ${checked}
                       style="width:17px;height:17px;accent-color:#0F3260;cursor:pointer;flex-shrink:0;">
                <div style="width:34px;height:34px;border-radius:9px;background:${req.accent}18;color:${req.accent};display:flex;align-items:center;justify-content:center;flex-shrink:0;">
                    <i class="${req.icon}" style="font-size:16px;"></i>
                </div>
                <div style="flex:1;min-width:0;">
                    <div style="font-size:13px;font-weight:800;color:var(--text-primary);line-height:1.25;">${escapeHtml(req.label)}</div>
                    <div style="font-size:11px;color:var(--text-secondary);margin-top:2px;">${escapeHtml(req.description)}</div>
                </div>
                <span style="padding:3px 9px;border-radius:20px;font-size:10.5px;font-weight:700;white-space:nowrap;flex-shrink:0;${hasFiles
                    ? 'background:rgba(16,185,129,0.12);color:#059669;border:1px solid rgba(16,185,129,0.25);'
                    : 'background:rgba(100,116,139,0.1);color:var(--text-secondary);border:1px solid var(--border-color);'}">
                    ${escapeHtml(countLabel)}
                </span>
            </label>
        `;
    }).join('');

    modal.innerHTML = `
        <div style="background:var(--surface-color, #fff);width:100%;max-width:540px;border-radius:20px;padding:24px 26px;box-shadow:0 25px 55px rgba(0,0,0,0.35);border:1px solid var(--border-color);max-height:90vh;overflow-y:auto;">
            <!-- Header -->
            <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin-bottom:16px;">
                <div style="display:flex;align-items:center;gap:12px;">
                    <div style="width:42px;height:42px;border-radius:12px;background:linear-gradient(135deg, #0F3260, #1E3A8A);display:flex;align-items:center;justify-content:center;flex-shrink:0;">
                        <i class="icon-folder-down" style="font-size:20px;color:#FBC02D;"></i>
                    </div>
                    <div>
                        <h3 id="req-dl-modal-title" style="margin:0;font-size:17px;font-weight:900;color:var(--text-primary);letter-spacing:-0.3px;">${escapeHtml(title)}</h3>
                        <p style="margin:3px 0 0 0;font-size:12px;color:var(--text-secondary);">${escapeHtml(scopeSubtitle)}</p>
                    </div>
                </div>
                <button type="button" id="req-dl-close-x" title="Close"
                        style="background:transparent;border:none;color:var(--text-secondary);font-size:18px;cursor:pointer;padding:4px 6px;border-radius:8px;line-height:1;">✕</button>
            </div>

            <!-- STEP 1: Requirement Selection Pane -->
            <div id="req-dl-select-pane">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px;padding:8px 12px;border-radius:10px;background:rgba(15,50,96,0.04);border:1px solid var(--border-color);">
                    <label style="display:inline-flex;align-items:center;gap:8px;font-size:12px;font-weight:800;color:var(--text-primary);cursor:pointer;user-select:none;">
                        <input type="checkbox" id="req-dl-select-all" style="width:16px;height:16px;accent-color:#0F3260;cursor:pointer;">
                        <span>Select All 5 Requirements</span>
                    </label>
                    <span id="req-dl-selected-summary" style="font-size:11px;font-weight:700;color:var(--primary-color);">0 selected</span>
                </div>

                <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:14px;">
                    ${rowsHtml}
                </div>

                <div style="padding:10px 12px;border-radius:10px;background:rgba(37,99,235,0.06);border:1px solid rgba(37,99,235,0.2);font-size:11.5px;color:var(--text-secondary);line-height:1.45;margin-bottom:18px;">
                    <strong style="color:var(--text-primary);">ZIP Folder Organization:</strong>
                    Files are organized into separate top-level folders named after each selected requirement, with individual subfolders inside named after each student grantee.
                </div>

                <div style="display:flex;align-items:center;justify-content:flex-end;gap:10px;">
                    <button type="button" id="req-dl-cancel-btn" class="btn"
                            style="padding:9px 18px;border-radius:10px;border:1px solid var(--border-color);background:var(--surface-color);color:var(--text-primary);font-size:12.5px;font-weight:700;cursor:pointer;">
                        Cancel
                    </button>
                    <button type="button" id="req-dl-start-btn" class="btn"
                            style="padding:10px 20px;border-radius:10px;border:none;background:linear-gradient(135deg, #0F3260, #1E3A8A);color:white;font-size:12.5px;font-weight:800;display:inline-flex;align-items:center;gap:7px;cursor:pointer;box-shadow:0 4px 12px rgba(15,50,96,0.25);">
                        <i class="icon-download" style="font-size:14px;color:#FBC02D;"></i>
                        <span id="req-dl-start-label">Download Selected (ZIP)</span>
                    </button>
                </div>
            </div>

            <!-- STEP 2: Progress Pane -->
            <div id="req-dl-progress-pane" style="display:none;text-align:center;padding:12px 4px 4px;">
                <div style="width:58px;height:58px;border-radius:50%;background:linear-gradient(135deg, rgba(15,50,96,0.1), rgba(212,175,55,0.2));display:inline-flex;align-items:center;justify-content:center;margin-bottom:14px;border:1.5px solid rgba(212,175,55,0.4);">
                    <i id="req-dl-progress-icon" class="icon-file-archive" style="font-size:26px;color:var(--primary-color, #0F3260);"></i>
                </div>
                <h4 id="req-dl-progress-heading" style="margin:0 0 6px 0;font-size:16px;font-weight:900;color:var(--text-primary);">Compiling ZIP Archive...</h4>
                <p id="req-dl-progress-subtitle" style="margin:0 0 18px 0;font-size:12.5px;color:var(--text-secondary);line-height:1.5;">Collecting selected requirement files...</p>

                <div style="width:100%;background:rgba(0,0,0,0.08);height:10px;border-radius:20px;overflow:hidden;margin-bottom:8px;">
                    <div id="req-dl-progress-bar" style="width:0%;height:100%;background:linear-gradient(90deg, #0F3260, #2563EB, #D4AF37);border-radius:20px;transition:width 0.25s ease;"></div>
                </div>
                <div style="display:flex;align-items:center;justify-content:space-between;font-size:11.5px;font-weight:700;color:var(--text-secondary);margin-bottom:18px;">
                    <span id="req-dl-progress-stage">Initializing...</span>
                    <span id="req-dl-progress-pct" style="color:var(--primary-color);font-weight:900;">0%</span>
                </div>

                <div id="req-dl-progress-actions" style="display:none;justify-content:center;gap:10px;">
                    <button type="button" id="req-dl-done-btn" class="btn"
                            style="background:var(--primary-color, #0F3260);color:white;border:none;padding:9px 26px;border-radius:10px;font-size:13px;font-weight:700;cursor:pointer;">
                        Close
                    </button>
                </div>
            </div>
        </div>
    `;

    let isRunning = false;
    const closeModal = () => {
        if (isRunning) return;
        modal.style.display = 'none';
    };

    const checkboxes = Array.from(modal.querySelectorAll('.req-dl-checkbox'));
    const selectAllCb = modal.querySelector('#req-dl-select-all');
    const summaryEl = modal.querySelector('#req-dl-selected-summary');
    const startBtn = modal.querySelector('#req-dl-start-btn');
    const startLabel = modal.querySelector('#req-dl-start-label');

    function syncSelectionUi() {
        const selectedIds = checkboxes.filter(cb => cb.checked).map(cb => cb.value);
        const selectedFileCount = selectedIds.reduce((sum, id) => sum + (availability[id]?.fileCount || 0), 0);

        if (selectAllCb) {
            selectAllCb.checked = selectedIds.length === checkboxes.length;
            selectAllCb.indeterminate = selectedIds.length > 0 && selectedIds.length < checkboxes.length;
        }
        if (summaryEl) {
            summaryEl.textContent = `${selectedIds.length} of ${FIVE_REQUIREMENTS.length} selected • ${selectedFileCount} file${selectedFileCount === 1 ? '' : 's'}`;
        }
        if (startBtn) {
            startBtn.disabled = selectedIds.length === 0 || selectedFileCount === 0;
            startBtn.style.opacity = startBtn.disabled ? '0.55' : '1';
            startBtn.style.cursor = startBtn.disabled ? 'not-allowed' : 'pointer';
        }
        if (startLabel) {
            if (selectedIds.length === 0) {
                startLabel.textContent = 'Select at least 1 Requirement';
            } else if (selectedFileCount === 0) {
                startLabel.textContent = 'No Uploaded Files for Selection';
            } else {
                startLabel.textContent = `Download ${selectedIds.length} Requirement${selectedIds.length === 1 ? '' : 's'} (ZIP)`;
            }
        }
    }

    checkboxes.forEach(cb => cb.addEventListener('change', syncSelectionUi));
    if (selectAllCb) {
        selectAllCb.addEventListener('change', () => {
            checkboxes.forEach(cb => { cb.checked = selectAllCb.checked; });
            syncSelectionUi();
        });
    }

    modal.querySelector('#req-dl-close-x')?.addEventListener('click', closeModal);
    modal.querySelector('#req-dl-cancel-btn')?.addEventListener('click', closeModal);
    modal.querySelector('#req-dl-done-btn')?.addEventListener('click', () => {
        isRunning = false;
        modal.style.display = 'none';
    });
    modal.onclick = (e) => {
        if (e.target === modal) closeModal();
    };

    const updateProgress = (pct, subtitleText, stageText, heading = null) => {
        const bar = modal.querySelector('#req-dl-progress-bar');
        const pctEl = modal.querySelector('#req-dl-progress-pct');
        const subEl = modal.querySelector('#req-dl-progress-subtitle');
        const stEl = modal.querySelector('#req-dl-progress-stage');
        const headEl = modal.querySelector('#req-dl-progress-heading');
        const actions = modal.querySelector('#req-dl-progress-actions');

        const safePct = Math.min(100, Math.max(0, Math.round(pct)));
        if (bar) bar.style.width = `${safePct}%`;
        if (pctEl) pctEl.textContent = `${safePct}%`;
        if (subEl && subtitleText) subEl.textContent = subtitleText;
        if (stEl && stageText) stEl.textContent = stageText;
        if (headEl && heading) headEl.textContent = heading;
        if (actions) actions.style.display = safePct >= 100 ? 'flex' : 'none';
    };

    startBtn?.addEventListener('click', async () => {
        const selectedIds = checkboxes.filter(cb => cb.checked).map(cb => cb.value);
        if (selectedIds.length === 0) return;

        isRunning = true;
        const selectPane = modal.querySelector('#req-dl-select-pane');
        const progressPane = modal.querySelector('#req-dl-progress-pane');
        const closeX = modal.querySelector('#req-dl-close-x');
        if (selectPane) selectPane.style.display = 'none';
        if (progressPane) progressPane.style.display = 'block';
        if (closeX) closeX.style.display = 'none';

        try {
            updateProgress(5, 'Organizing folders by selected requirement and student grantee...', 'Step 1/3 • Preparing', 'Compiling ZIP Archive...');

            const res = await buildRequirementZipArchive({
                JSZip,
                students: eligibleStudents,
                selectedRequirementIds: selectedIds,
                onProgress: (pct, msg, stage) => updateProgress(pct, msg, stage)
            });

            if (!res.zip || res.filesAdded === 0) {
                isRunning = false;
                if (closeX) closeX.style.display = 'block';
                updateProgress(100, 'No downloadable files could be retrieved for the selected requirements.', 'Completed', 'No Files Retrieved');
                if (window.showToast) window.showToast('No files could be retrieved for the selected requirements.', 'alert-circle');
                return;
            }

            updateProgress(78, 'Compressing organized requirement folders into ZIP...', 'Step 2/3 • Compressing ZIP', 'Finalizing Archive...');
            const zipBlob = await res.zip.generateAsync({ type: 'blob' }, (meta) => {
                const compPct = 78 + Math.round((meta.percent / 100) * 18);
                updateProgress(compPct, `Compressing archive (${Math.round(meta.percent)}%)...`, `Step 2/3 • Compressing (${Math.round(meta.percent)}%)`);
            });

            updateProgress(98, 'Saving ZIP archive to your device...', 'Step 3/3 • Saving File', 'Saving Archive...');
            const dateStamp = new Date().toISOString().slice(0, 10);
            const finalZipName = archiveFileName || (
                isSingle
                    ? `${sanitizePathSegment(formatStudentGranteeFolderName(eligibleStudents[0]), 'Student')}_Requirements_${dateStamp}.zip`
                    : `ScholarDoc_Student_Requirements_${dateStamp}.zip`
            );
            saveAs(zipBlob, finalZipName);

            const reqLabels = res.selectedRequirements.map(r => r.label).join(', ');
            const finalSummary = res.filesFailed > 0
                ? `Downloaded ${res.filesAdded} file(s) across ${res.requirementFoldersCreated} requirement folder(s) (${res.filesFailed} unreachable).`
                : `Downloaded ${res.filesAdded} file(s) organized into ${res.requirementFoldersCreated} requirement folder(s) and ${res.studentFoldersCreated} student subfolder(s).`;

            isRunning = false;
            if (closeX) closeX.style.display = 'block';
            updateProgress(100, finalSummary, 'Completed', 'Download Ready!');

            if (window.showToast) {
                window.showToast(`Downloaded ${res.filesAdded} file(s) in organized requirement folders.`, 'check-circle');
            }

            const sb = supabaseClient || window.supabaseClient;
            if (sb) {
                try {
                    const userRes = await sb.auth.getUser().catch(() => ({ data: { user: null } }));
                    await sb.from('audit_logs').insert([{
                        adminId: userRes?.data?.user?.id || 'unknown',
                        adminName: window.currentAdmin?.displayRole || window.currentAdmin?.username || 'Super Admin',
                        action: `Downloaded requirements ZIP (${reqLabels}) — ${res.filesAdded} file(s)`,
                        timestamp: new Date().toISOString()
                    }]);
                } catch (_) {}
            }
        } catch (err) {
            console.error('[DocumentDownloadService] Archive error:', err);
            isRunning = false;
            if (closeX) closeX.style.display = 'block';
            updateProgress(100, `Download error: ${err.message || err}`, 'Failed', 'Download Failed');
            if (window.showToast) window.showToast('Document download failed.', 'alert-circle');
        }
    });

    syncSelectionUi();
    modal.style.display = 'flex';
    if (window.lucide) {
        try { window.lucide.createIcons(); } catch (_) {}
    }
}

export const DocumentDownloadService = {
    FIVE_REQUIREMENTS,
    sanitizePathSegment,
    formatStudentGranteeFolderName,
    extractStudentRequirementFiles,
    hasAnyRequirementDocument,
    computeRequirementAvailability,
    resolveFileExtension,
    resolveArchiveFileName,
    buildRequirementZipArchive,
    openRequirementDownloadModal
};

if (typeof window !== 'undefined') {
    window.DocumentDownloadService = DocumentDownloadService;
}
