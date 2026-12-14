// js/views/annex5_generator.js
import { BillingService } from '../services/billing_service.js';
import { VerificationService } from '../services/verification_service.js';
import { AnnexSyncService } from '../services/annex_sync_service.js';
import { AdminNotificationService } from '../services/admin_notification_service.js';
import { AcademicYearService } from '../services/academic_year_service.js';

const supabase = window.supabaseClient;

function splitFullName(raw) {
    if (!raw) return { firstName: '', middleName: '', lastName: '' };
    let str = String(raw).trim();
    if (!str) return { firstName: '', middleName: '', lastName: '' };

    const suffixes = new Set(['JR', 'JR.', 'SR', 'SR.', 'II', 'III', 'IV', 'V', 'VI']);
    const surnamePrefixes = new Set(['DE', 'DEL', 'DELA', 'DELOS', 'SAN', 'STA', 'STA.', 'SANTA', 'VAN', 'VON', 'AL']);

    if (str.includes(',')) {
        const commaParts = str.split(',');
        const lastPart = commaParts[0].trim();
        const rest = commaParts.slice(1).join(',').trim();
        const tokens = rest.split(/\s+/).filter(Boolean);
        
        let first = '';
        let middle = '';

        if (tokens.length === 0) {
            return { firstName: '', middleName: '', lastName: lastPart };
        } else if (tokens.length === 1) {
            first = tokens[0];
        } else {
            const lastToken = tokens[tokens.length - 1];
            if (suffixes.has(lastToken.toUpperCase())) {
                const suff = tokens.pop();
                if (tokens.length > 1) {
                    middle = tokens.pop();
                    first = tokens.join(' ');
                } else {
                    first = tokens.join(' ');
                }
                return { firstName: first, middleName: middle, lastName: `${lastPart} ${suff}` };
            } else {
                middle = tokens.pop();
                first = tokens.join(' ');
            }
        }
        return { firstName: first, middleName: middle, lastName: lastPart };
    }

    // Space-separated
    let tokens = str.split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return { firstName: '', middleName: '', lastName: '' };

    let suffix = '';
    if (tokens.length > 1 && suffixes.has(tokens[tokens.length - 1].toUpperCase())) {
        suffix = tokens.pop();
    }

    if (tokens.length === 1) {
        return { firstName: tokens[0], middleName: '', lastName: suffix ? suffix : '' };
    }
    if (tokens.length === 2) {
        const ln = suffix ? `${tokens[1]} ${suffix}` : tokens[1];
        return { firstName: tokens[0], middleName: '', lastName: ln };
    }

    let lastName = '';
    let middleName = '';
    let firstName = '';

    // Check if compound prefix like 'DE LA CRUZ' (3 tokens)
    if (tokens.length >= 4 && (tokens[tokens.length - 3].toUpperCase() === 'DE' && (tokens[tokens.length - 2].toUpperCase() === 'LA' || tokens[tokens.length - 2].toUpperCase() === 'LOS'))) {
        lastName = tokens.slice(tokens.length - 3).join(' ');
        tokens = tokens.slice(0, tokens.length - 3);
        if (tokens.length > 1) {
            middleName = tokens.pop();
            firstName = tokens.join(' ');
        } else {
            firstName = tokens[0] || '';
        }
    } else if (tokens.length >= 3 && surnamePrefixes.has(tokens[tokens.length - 2].toUpperCase())) {
        lastName = tokens.slice(tokens.length - 2).join(' ');
        tokens = tokens.slice(0, tokens.length - 2);
        if (tokens.length > 1) {
            middleName = tokens.pop();
            firstName = tokens.join(' ');
        } else {
            firstName = tokens[0] || '';
        }
    } else {
        lastName = tokens.pop();
        middleName = tokens.pop();
        firstName = tokens.join(' ');
    }

    if (suffix) {
        lastName = `${lastName} ${suffix}`.trim();
    }

    return { firstName, middleName, lastName };
}

function getCachedGranteeBatch(record) {
    try {
        const cache = JSON.parse(localStorage.getItem('scholardoc_grantee_batches') || '{}');
        if (record && record.id && cache[record.id]) return cache[record.id];
        const sNo = record?.studentId || record?.student_id || record?.student_no || record?.studentNo;
        if (sNo && cache[String(sNo).trim()]) return cache[String(sNo).trim()];
        const ln = (record?.lastName || record?.last_name || '').toLowerCase().trim();
        const fn = (record?.firstName || record?.first_name || '').toLowerCase().trim();
        const mn = (record?.middleName || record?.middle_name || '').toLowerCase().trim();
        const normKey = `${ln}|${fn}|${mn}`.replace(/[^a-z0-9|]/g, '');
        if (normKey && cache[normKey]) return cache[normKey];
        const rawName = (record?.name || `${ln}, ${fn} ${mn}`).trim().toLowerCase();
        if (rawName && cache[rawName]) return cache[rawName];
    } catch (_) {}
    return null;
}

function resolveGranteeBatch(record) {
    let rawB = record?.batch || record?.tes_batch || (record?.documents && record?.documents.batch) || getCachedGranteeBatch(record) || 'Batch 1.2';
    rawB = String(rawB).trim();
    if (rawB === '1' || rawB.toLowerCase() === 'batch 1') {
        return 'Batch 1.1';
    }
    if (!rawB.toLowerCase().startsWith('batch')) {
        return `Batch ${rawB}`;
    }
    return rawB;
}

// ── Shared Masterlist Metadata, Scholarship & Batch Normalization (Parity with Super Admin) ──
const MASTERLIST_META_REGISTRY_STUDENT_ID = 'admin_masterlist_meta_registry';
let registrarMasterlistMetaCache = {};
let allSuperAdminMasterlistRecords = [];

function normalizeMasterlistNameKey(lastName, firstName, middleName = '') {
    const clean = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    return `${clean(lastName)}|${clean(firstName)}|${clean(middleName)}`;
}

function normalizeScholarshipProgramName(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    const u = s.toUpperCase();
    if (u === 'TES' || u === 'CHED TES' || u === 'CHED-TES' || u.includes('TERTIARY EDUCATION SUBSIDY')) return 'CHED TES';
    if (u === 'TDP' || u.includes('TULONG DUNONG')) return 'TDP';
    if (u === 'STUFAP' || u.includes('STUFAP')) return 'STUFAP';
    return s;
}

function formatCleanBatchNumber(rawBatch) {
    let clean = String(rawBatch || '').replace(/^batch\s*/i, '').trim();
    if (!clean) return '1.2';
    if (clean === '1') return '1.1';
    return clean;
}

function formatBatchDisplayLabel(rawBatch) {
    return `Batch ${formatCleanBatchNumber(rawBatch)}`;
}

function isScholarshipProgramFilterMatch(itemProgram, filterProgram) {
    if (!filterProgram || filterProgram === 'All Programs' || filterProgram === 'All') return true;
    const normItem = normalizeScholarshipProgramName(itemProgram || 'CHED TES');
    const normFilter = normalizeScholarshipProgramName(filterProgram);
    if (!normItem) return false;
    return normItem === normFilter;
}

function isBatchFilterExactMatch(itemBatch, filterBatchVal) {
    if (!filterBatchVal || filterBatchVal === 'All Batches' || filterBatchVal === 'All') return true;
    return formatCleanBatchNumber(itemBatch).toLowerCase() === formatCleanBatchNumber(filterBatchVal).toLowerCase();
}

function getCachedGranteeScholarship(record) {
    try {
        const cache = JSON.parse(localStorage.getItem('scholardoc_grantee_scholarships') || '{}');
        if (record && record.id && cache[record.id]) return cache[record.id];
        const sNo = record?.studentId || record?.student_id || record?.student_no || record?.studentNo;
        if (sNo && cache[String(sNo).trim()]) return cache[String(sNo).trim()];
        const ln = (record?.lastName || record?.last_name || '').toLowerCase().trim();
        const fn = (record?.firstName || record?.first_name || '').toLowerCase().trim();
        const mn = (record?.middleName || record?.middle_name || '').toLowerCase().trim();
        const normKey = `${ln}|${fn}|${mn}`.replace(/[^a-z0-9|]/g, '');
        if (normKey && cache[normKey]) return cache[normKey];
        const rawName = (record?.name || `${ln}, ${fn} ${mn}`).trim().toLowerCase();
        if (rawName && cache[rawName]) return cache[rawName];
    } catch (_) { }
    return null;
}

async function loadRegistrarMasterlistMetaRegistry() {
    if (!supabase) return registrarMasterlistMetaCache || {};
    try {
        const { data, error } = await supabase
            .from('notifications')
            .select('id, title, message, timestamp')
            .eq('studentId', MASTERLIST_META_REGISTRY_STUDENT_ID)
            .eq('title', 'masterlist_meta_map')
            .order('timestamp', { ascending: false })
            .limit(1);

        if (!error && Array.isArray(data) && data.length > 0) {
            const parsed = JSON.parse(data[0].message || '{}');
            if (parsed && typeof parsed === 'object') {
                registrarMasterlistMetaCache = parsed.records || parsed;
                return registrarMasterlistMetaCache;
            }
        }
    } catch (e) {
        console.warn('Could not load masterlist metadata registry in Registrar:', e);
    }
    return registrarMasterlistMetaCache || {};
}

function getRegistrarMasterlistMetaForRecord(row, ln, fn, mn) {
    const map = registrarMasterlistMetaCache || {};
    if (row && row.id && map[String(row.id)]) return map[String(row.id)];
    const normKey = normalizeMasterlistNameKey(ln, fn, mn);
    if (normKey && map[`name:${normKey}`]) return map[`name:${normKey}`];
    return null;
}

function isHeaderRowInMasterlist(row) {
    const f = String(row?.first_name || '').toUpperCase().replace(/[^A-Z]/g, '');
    const l = String(row?.last_name || '').toUpperCase().replace(/[^A-Z]/g, '');
    const m = String(row?.middle_name || '').toUpperCase().replace(/[^A-Z]/g, '');
    return f === 'FIRSTNAME' || l === 'LASTNAME' || m.includes('MIDDLEINITIAL') || f === 'FIRST' || l === 'LAST';
}

async function fetchAndMapSuperAdminGranteesForActiveTerm() {
    if (!supabase) return [];

    const [masterRes, f2Res, f3Res, sgRes] = await Promise.all([
        supabase.from('new_grantees_masterlist').select('*').order('created_at', { ascending: false }).then(r => r).catch(() => ({ data: [], error: null })),
        supabase.from('annex_form_2').select('id, last_name, given_name, middle_initial, tes_batch, academic_year, semester').then(r => r).catch(() => ({ data: [] })),
        supabase.from('annex_form_3').select('id, last_name, given_name, middle_initial, academic_year, semester').then(r => r).catch(() => ({ data: [] })),
        supabase.from('student_grantees').select('id, full_name, fullName, student_no, studentId, documents, academic_year, academicYear, semester, scholarship_name').then(r => r).catch(() => ({ data: [] })),
        loadRegistrarMasterlistMetaRegistry()
    ]);

    if (masterRes.error || !Array.isArray(masterRes.data) || masterRes.data.length === 0) {
        allSuperAdminMasterlistRecords = [];
        return [];
    }

    const f2Lookup = new Map();
    (f2Res?.data || []).forEach(row => {
        const k = normalizeMasterlistNameKey(row.last_name, row.given_name, row.middle_initial);
        if (k) f2Lookup.set(k, row);
        const l = String(row.last_name || '').trim().toLowerCase();
        const f = String(row.given_name || '').trim().toLowerCase();
        if (l && f) f2Lookup.set(`${l}|${f}`, row);
    });

    const f3Lookup = new Map();
    (f3Res?.data || []).forEach(row => {
        const k = normalizeMasterlistNameKey(row.last_name, row.given_name, row.middle_initial);
        if (k) f3Lookup.set(k, row);
        const l = String(row.last_name || '').trim().toLowerCase();
        const f = String(row.given_name || '').trim().toLowerCase();
        if (l && f) f3Lookup.set(`${l}|${f}`, row);
    });

    const sgLookup = new Map();
    (sgRes?.data || []).forEach(sg => {
        const n = String(sg.full_name || sg.fullName || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
        if (n) sgLookup.set(n, sg);
        const sNo = String(sg.student_no || sg.studentId || '').trim();
        if (sNo) sgLookup.set(sNo, sg);
    });

    let localTermCache = {};
    try {
        localTermCache = JSON.parse(localStorage.getItem('scholardoc_grantee_terms') || '{}');
    } catch (_) { }

    const validData = masterRes.data.filter(row => !isHeaderRowInMasterlist(row));

    const mappedAll = validData.map(m => {
        let fn = m.first_name || '';
        let mn = m.middle_name || '';
        let ln = m.last_name || '';
        if (fn && (!ln || !ln.trim())) {
            const parsed = splitFullName(fn);
            fn = parsed.firstName;
            mn = parsed.middleName || mn;
            ln = parsed.lastName;
        } else if (!fn && m.name) {
            const parsed = splitFullName(m.name);
            fn = parsed.firstName;
            mn = parsed.middleName || mn;
            ln = parsed.lastName;
        }

        const normKey = normalizeMasterlistNameKey(ln, fn, mn);
        const nameKey = `${String(ln).trim().toLowerCase()}|${String(fn).trim().toLowerCase()}`;
        const rawNameKey = `${ln}, ${fn} ${mn}`.toLowerCase().replace(/[^a-z0-9]/g, '');
        const matchedF2 = f2Lookup.get(normKey) || f2Lookup.get(nameKey);
        const matchedF3 = f3Lookup.get(normKey) || f3Lookup.get(nameKey);
        const matchedSg = sgLookup.get(rawNameKey) || (m.student_id ? sgLookup.get(String(m.student_id).trim()) : null);
        const remoteMeta = getRegistrarMasterlistMetaForRecord(m, ln, fn, mn);

        const cachedTermKey = `${(ln || '').toLowerCase()}|${(fn || '').toLowerCase()}|${(mn || '').toLowerCase()}`.replace(/[^a-z0-9|]/g, '');
        const cachedRawName = `${ln}, ${fn} ${mn}`.toLowerCase().trim();
        const cachedTerm = (m.id && localTermCache[m.id]) || (cachedTermKey && localTermCache[cachedTermKey]) || (cachedRawName && localTermCache[cachedRawName]) || null;

        const ay = m.academic_year || m.academicYear ||
            (remoteMeta ? remoteMeta.academicYear : null) ||
            (matchedF2 ? matchedF2.academic_year : null) ||
            (matchedF3 ? matchedF3.academic_year : null) ||
            (matchedSg ? (matchedSg.academic_year || matchedSg.academicYear) : null) ||
            (cachedTerm ? cachedTerm.academicYear : null) ||
            (selectedAcademicYear && selectedAcademicYear !== 'All' ? selectedAcademicYear : '2026-2027');

        const sem = m.semester ||
            (remoteMeta ? remoteMeta.semester : null) ||
            (matchedF2 ? matchedF2.semester : null) ||
            (matchedF3 ? matchedF3.semester : null) ||
            (matchedSg ? matchedSg.semester : null) ||
            (cachedTerm ? cachedTerm.semester : null) ||
            '1st Semester';

        const dbBatch = (m.batch ? formatCleanBatchNumber(m.batch) : null) ||
            (remoteMeta?.batch ? formatCleanBatchNumber(remoteMeta.batch) : null) ||
            (matchedF2?.tes_batch ? formatCleanBatchNumber(matchedF2.tes_batch) : null) ||
            (matchedSg?.documents?.batch ? formatCleanBatchNumber(matchedSg.documents.batch) : null);

        const cachedBatch = getCachedGranteeBatch({ id: m.id, last_name: ln, first_name: fn, middle_name: mn, name: m.name, studentId: m.student_id });
        const cleanBatch = dbBatch || (cachedBatch ? formatCleanBatchNumber(cachedBatch) : null) || '1.2';

        const cachedSch = getCachedGranteeScholarship({ id: m.id, last_name: ln, first_name: fn, middle_name: mn, name: m.name, studentId: m.student_id });
        const scholarshipProgram =
            (m.scholarship_name && String(m.scholarship_name).trim()) ||
            (m.scholarship_type && String(m.scholarship_type).trim()) ||
            (remoteMeta?.scholarshipProgram && String(remoteMeta.scholarshipProgram).trim()) ||
            (matchedSg?.scholarship_name && String(matchedSg.scholarship_name).trim()) ||
            (matchedSg?.documents?.scholarshipName && String(matchedSg.documents.scholarshipName).trim()) ||
            (cachedSch && String(cachedSch).trim()) ||
            'CHED TES';

        return {
            id: m.id,
            name: m.name || `${ln}, ${fn} ${mn}`.trim(),
            last_name: ln,
            first_name: fn,
            middle_name: mn,
            lastName: ln,
            firstName: fn,
            middleName: mn,
            batch: cleanBatch,
            scholarshipProgram,
            scholarship_type: scholarshipProgram,
            student_id: m.student_id || '',
            course: '',
            year: '',
            academicYear: ay,
            semester: sem
        };
    });

    // Deduplicate per term (exact same rule as Super Admin masterlist_import.js)
    const uniqueRecords = [];
    const seenTermKeys = new Set();
    for (const rec of mappedAll) {
        const key = `${rec.academicYear}|${rec.semester}|${normalizeMasterlistNameKey(rec.last_name, rec.first_name, rec.middle_name)}`;
        if (!seenTermKeys.has(key)) {
            seenTermKeys.add(key);
            uniqueRecords.push(rec);
        }
    }

    allSuperAdminMasterlistRecords = uniqueRecords;

    return uniqueRecords.filter(g => {
        const matchAy = selectedAcademicYear === 'All' || isAcademicYearTermMatch(g.academicYear, selectedAcademicYear);
        const matchSem = selectedSemester === 'All' || isSemesterTermMatch(g.semester, selectedSemester);
        return matchAy && matchSem;
    });
}

// State
const initialRegistrarTerm = AcademicYearService.getDefaultTerm();
let selectedAcademicYear = initialRegistrarTerm.academicYear || '2026-2027';
let selectedSemester = initialRegistrarTerm.semester || '1st Semester';
let isPopulatingRegistrarTerms = false;

// DOM Elements for School Student Records Target Academic Period
let selectSchoolAy = null;
let customSchoolAyContainer = null;
let customSchoolAyInput = null;
let selectSchoolSem = null;
let customSchoolSemContainer = null;
let customSchoolSemInput = null;
let schoolTermSelectBox = null;
let schoolTermValidationHint = null;

// ── Target Term Helpers & Validation for School Student Records Upload ──
function getSelectedSchoolUploadTerm() {
    if (!selectSchoolAy) {
        selectSchoolAy = document.getElementById('select-school-ay');
        customSchoolAyContainer = document.getElementById('custom-school-ay-container');
        customSchoolAyInput = document.getElementById('custom-school-ay-input');
        selectSchoolSem = document.getElementById('select-school-sem');
        customSchoolSemContainer = document.getElementById('custom-school-sem-container');
        customSchoolSemInput = document.getElementById('custom-school-sem-input');
        schoolTermSelectBox = document.getElementById('school-term-selection-container');
        schoolTermValidationHint = document.getElementById('school-term-validation-hint');
    }

    if (!selectSchoolAy || !selectSchoolSem) {
        return { academicYear: selectedAcademicYear, semester: selectedSemester };
    }

    const ayVal = selectSchoolAy.value;
    let chosenAy = '';
    if (ayVal === 'custom') {
        chosenAy = customSchoolAyInput ? customSchoolAyInput.value.trim() : '';
    } else if (ayVal && ayVal !== 'All') {
        chosenAy = ayVal.trim();
    }

    const semVal = selectSchoolSem.value;
    let chosenSem = '';
    if (semVal === 'custom') {
        chosenSem = customSchoolSemInput ? customSchoolSemInput.value.trim() : '';
    } else if (semVal && semVal !== 'All') {
        chosenSem = semVal.trim();
    }

    if (!chosenAy || !chosenSem) {
        showSchoolTermError(!chosenAy ? 'ay' : 'sem');
        return null;
    }

    clearSchoolTermError();

    // Auto-register custom entries if any
    if (ayVal === 'custom' && chosenAy) {
        AcademicYearService.addCustomAcademicYear(chosenAy);
    }
    if (semVal === 'custom' && chosenSem) {
        AcademicYearService.addCustomSemester(chosenSem);
    }

    // Save chosen values as system defaults
    AcademicYearService.setDefaultTerm(chosenAy, chosenSem);

    selectedAcademicYear = chosenAy;
    selectedSemester = chosenSem;

    // Synchronize top filter dropdowns and active term label
    const topAy = document.getElementById('admin-filter-ay');
    if (topAy && topAy.value !== chosenAy) topAy.value = chosenAy;
    const topSem = document.getElementById('admin-filter-sem');
    if (topSem && topSem.value !== chosenSem) topSem.value = chosenSem;
    updateRegistrarActiveTermLabel();

    return { academicYear: chosenAy, semester: chosenSem };
}

function showSchoolTermError(missingField = 'ay') {
    if (!schoolTermSelectBox) schoolTermSelectBox = document.getElementById('school-term-selection-container');
    if (!schoolTermValidationHint) schoolTermValidationHint = document.getElementById('school-term-validation-hint');
    if (schoolTermSelectBox) schoolTermSelectBox.classList.add('error-state');
    if (schoolTermValidationHint) schoolTermValidationHint.classList.remove('hidden');

    if (missingField === 'ay') {
        if (selectSchoolAy && selectSchoolAy.value === 'custom' && customSchoolAyInput) {
            customSchoolAyInput.focus();
        } else if (selectSchoolAy) {
            selectSchoolAy.focus();
        }
    } else {
        if (selectSchoolSem && selectSchoolSem.value === 'custom' && customSchoolSemInput) {
            customSchoolSemInput.focus();
        } else if (selectSchoolSem) {
            selectSchoolSem.focus();
        }
    }

    if (typeof showToast === 'function') {
        showToast('Please select or enter an Academic Year and Semester before uploading school student records.', 'alert-triangle');
    }
}

function clearSchoolTermError() {
    if (!schoolTermSelectBox) schoolTermSelectBox = document.getElementById('school-term-selection-container');
    if (!schoolTermValidationHint) schoolTermValidationHint = document.getElementById('school-term-validation-hint');
    if (schoolTermSelectBox) schoolTermSelectBox.classList.remove('error-state');
    if (schoolTermValidationHint) schoolTermValidationHint.classList.add('hidden');
}

let rawSuperAdminGrantees = [];
let rawSchoolStudents = [];
let uploadedSchoolFile = null;

let selectedSchoolStudentIds = new Set();
let isSchoolTableExpanded = false;

let verifiedForm2List = [];
let verifiedForm3List = [];
let needsReviewList = [];

let activeResolutionItem = null;
let activeResolutionSource = null;
let activeResolutionItemKey = null;
let activeResolutionFromReviewQueue = false;
let dbRealtimeChannel = null;
let isImportingSchoolStudents = false;

// Helper: Paginated fetch for all school_students records without 1000 limit cap
async function fetchAllSchoolStudents() {
    let all = [];
    let page = 0;
    const pageSize = 1000;
    let hasMore = true;
    while (hasMore) {
        const from = page * pageSize;
        const to = from + pageSize - 1;
        try {
            const { data, error } = await supabase
                .from('school_students')
                .select('*')
                .order('student_no', { ascending: true })
                .range(from, to);
            if (error || !data || data.length === 0) {
                hasMore = false;
            } else {
                all = all.concat(data);
                if (data.length < pageSize) {
                    hasMore = false;
                } else {
                    page++;
                }
            }
        } catch (e) {
            console.warn('Error fetching paginated school_students:', e);
            hasMore = false;
        }
    }
    return all;
}

// Helper to map school_students records
function mapSchoolStudentRecord(s, studentProfileMap = new Map()) {
    const sNo = String(s.student_no || s.studentNo || s.studentId || s.student_id || '').trim();
    const sName = String(s.full_name || s.fullName || s.name || '').trim().toLowerCase();
    const matchedSt = studentProfileMap.get(sNo) || studentProfileMap.get(sName);
    const scholarship = s.scholarship_name || s.scholarship || (matchedSt ? (matchedSt.scholarship_name || matchedSt.scholarshipProgram || matchedSt.scholarshipName) : null) || 'TES';

    const rawDob = s.date_of_birth || s.dateOfBirth || s.birthdate || s.dob || s.birthday || '';
    const formattedDob = rawDob ? (parseAndFormatDate(rawDob) || rawDob) : '';
    let ageVal = s.age;
    if (!ageVal || ageVal === 'N/A' || isNaN(ageVal)) {
        ageVal = formattedDob ? calculateAge(formattedDob) : '';
    }

    const family = s.familyDetails || {};
    const fatherFullName = (s.father_full_name || s.fatherFullName || s.fatherName || family.fatherFullName || family.fatherName || '').trim();
    const fatherOccupation = (s.father_occupation || s.fatherOccupation || s.fatherEduStatus || family.fatherOccupation || family.fatherEduStatus || '').trim();
    const motherFullName = (s.mother_full_name || s.motherFullName || s.motherName || family.motherFullName || family.motherName || '').trim();
    const motherOccupation = (s.mother_occupation || s.motherOccupation || s.motherEduStatus || family.motherOccupation || family.motherEduStatus || '').trim();

    // Extract authentic student-submitted SA number ('N/A' by default until submitted by student)
    const resolvedSa = matchedSt ? AnnexSyncService.extractAuthenticSaNumber(matchedSt) : 'N/A';

    const resolvedFullName = s.full_name || s.fullName || s.name || (s.last_name || s.first_name ? [s.last_name, s.first_name, s.middle_name].filter(Boolean).join(', ') : '');
    const resolvedProgram = s.program_name || s.programName || s.course || s.program || '';
    const resolvedYear = s.year_level || s.yearLevel || s.year || '';
    const resolvedCivilStatus = (s.civil_status || s.civilStatus || family.civilStatus || '').trim() || 'Single';
    const resolvedReligion = (s.religion || family.religion || '').trim();
    const resolvedMobile = (s.mobile_number || s.mobileNumber || s.phone || s.contactNumber || '').trim();
    const resolvedEmail = (s.email_address || s.emailAddress || s.email || s.authEmail || '').trim();

    return {
        id: s.id,
        uid: s.student_no || s.studentNo || s.studentId || s.student_id || s.id || Math.random().toString(36).substring(2),
        studentNo: sNo,
        studentId: sNo,
        saNumber: resolvedSa,
        sa_number: resolvedSa,
        tes_application_number: resolvedSa,
        fullName: resolvedFullName,
        name: resolvedFullName,
        first_name: s.first_name || s.firstName || '',
        last_name: s.last_name || s.lastName || '',
        middle_name: s.middle_name || s.middleName || '',
        programName: resolvedProgram,
        course: resolvedProgram,
        yearLevel: resolvedYear,
        year: resolvedYear,
        dateOfBirth: formattedDob || rawDob,
        birthdate: formattedDob || rawDob,
        dob: formattedDob || rawDob,
        age: ageVal,
        gender: (s.gender || s.sex || '').trim(),
        civilStatus: resolvedCivilStatus,
        maritalStatus: resolvedCivilStatus,
        religion: resolvedReligion,
        mobileNumber: resolvedMobile,
        phone: resolvedMobile,
        contactNumber: resolvedMobile,
        emailAddress: resolvedEmail,
        email: resolvedEmail,
        authEmail: resolvedEmail,
        fatherFullName: fatherFullName,
        fatherName: fatherFullName,
        fatherOccupation: fatherOccupation,
        fatherEduStatus: fatherOccupation,
        motherFullName: motherFullName,
        motherName: motherFullName,
        motherOccupation: motherOccupation,
        motherEduStatus: motherOccupation,
        familyDetails: {
            fatherFullName: fatherFullName,
            fatherName: fatherFullName,
            fatherOccupation: fatherOccupation,
            fatherEduStatus: fatherOccupation,
            motherFullName: motherFullName,
            motherName: motherFullName,
            motherOccupation: motherOccupation,
            motherEduStatus: motherOccupation,
            religion: resolvedReligion,
            civilStatus: resolvedCivilStatus
        },
        scholarship: scholarship,
        scholarshipName: scholarship,
        status: (matchedSt && matchedSt.status) || s.status || 'Enrolled'
    };
}

// ── IndexedDB & Storage Helpers for School Student Records ──────────────
const SCHOOL_DB_NAME = 'ScholarDocSchoolDB';
const SCHOOL_DB_VERSION = 1;
const SCHOOL_STORE_NAME = 'school_term_records';

function openSchoolDB() {
    return new Promise((resolve) => {
        if (!window.indexedDB) {
            resolve(null);
            return;
        }
        try {
            const req = indexedDB.open(SCHOOL_DB_NAME, SCHOOL_DB_VERSION);
            req.onupgradeneeded = (e) => {
                const db = e.target.result;
                if (!db.objectStoreNames.contains(SCHOOL_STORE_NAME)) {
                    db.createObjectStore(SCHOOL_STORE_NAME, { keyPath: 'termKey' });
                }
            };
            req.onsuccess = (e) => resolve(e.target.result);
            req.onerror = () => resolve(null);
        } catch (_) {
            resolve(null);
        }
    });
}

async function idbSaveSchoolTermRecords(termKey, records) {
    if (!termKey || !records || records.length === 0) return false;
    try {
        const db = await openSchoolDB();
        if (!db) return false;
        return new Promise((resolve) => {
            const tx = db.transaction(SCHOOL_STORE_NAME, 'readwrite');
            const store = tx.objectStore(SCHOOL_STORE_NAME);
            store.put({ termKey, records, count: records.length, updatedAt: new Date().toISOString() });
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => resolve(false);
        });
    } catch (_) {
        return false;
    }
}

async function idbGetSchoolTermRecords(termKey) {
    if (!termKey) return null;
    try {
        const db = await openSchoolDB();
        if (!db) return null;
        return new Promise((resolve) => {
            const tx = db.transaction(SCHOOL_STORE_NAME, 'readonly');
            const store = tx.objectStore(SCHOOL_STORE_NAME);
            const req = store.get(termKey);
            req.onsuccess = () => resolve(req.result ? req.result.records : null);
            req.onerror = () => resolve(null);
        });
    } catch (_) {
        return null;
    }
}

async function idbDeleteSchoolTermRecords(termKey) {
    if (!termKey) return false;
    try {
        const db = await openSchoolDB();
        if (!db) return false;
        return new Promise((resolve) => {
            const tx = db.transaction(SCHOOL_STORE_NAME, 'readwrite');
            const store = tx.objectStore(SCHOOL_STORE_NAME);
            store.delete(termKey);
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => resolve(false);
        });
    } catch (_) {
        return false;
    }
}

async function idbClearAllSchoolTermRecords() {
    try {
        const db = await openSchoolDB();
        if (!db) return false;
        return new Promise((resolve) => {
            const tx = db.transaction(SCHOOL_STORE_NAME, 'readwrite');
            const store = tx.objectStore(SCHOOL_STORE_NAME);
            store.clear();
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => resolve(false);
        });
    } catch (_) {
        return false;
    }
}

const SCHOOL_TERM_REGISTRY_STUDENT_ID = 'admin_school_term_registry';
const SCHOOL_TERM_SYNC_CHANNEL_NAME = 'scholardoc_school_students_sync';
let schoolTermSyncChannel = null;
try {
    if (typeof BroadcastChannel !== 'undefined') {
        schoolTermSyncChannel = new BroadcastChannel(SCHOOL_TERM_SYNC_CHANNEL_NAME);
    }
} catch (_) { }

let _schoolTermMapRaw = null;
let _schoolTermMapCache = {};
let _schoolTermSetsCache = new Map();
let _schoolTermsRegistryRaw = null;
let _schoolTermsRegistryCache = {};
let _schoolStudentTermsRaw = null;
let _schoolStudentTermsCache = {};

function getSchoolTermStudentsMap() {
    try {
        const raw = localStorage.getItem('scholardoc_school_term_students') || '{}';
        if (raw !== _schoolTermMapRaw) {
            _schoolTermMapRaw = raw;
            _schoolTermMapCache = JSON.parse(raw) || {};
            _schoolTermSetsCache.clear();
        }
        return _schoolTermMapCache;
    } catch (_) {
        return _schoolTermMapCache || {};
    }
}

function getSchoolTermsRegistry() {
    try {
        const raw = localStorage.getItem('scholardoc_school_terms_registry') || '{}';
        if (raw !== _schoolTermsRegistryRaw) {
            _schoolTermsRegistryRaw = raw;
            _schoolTermsRegistryCache = JSON.parse(raw) || {};
        }
        return _schoolTermsRegistryCache;
    } catch (_) {
        return _schoolTermsRegistryCache || {};
    }
}

function getSchoolStudentTermsCache() {
    try {
        const raw = localStorage.getItem('scholardoc_school_student_terms') || '{}';
        if (raw !== _schoolStudentTermsRaw) {
            _schoolStudentTermsRaw = raw;
            _schoolStudentTermsCache = JSON.parse(raw) || {};
        }
        return _schoolStudentTermsCache;
    } catch (_) {
        return _schoolStudentTermsCache || {};
    }
}

function safeSetLocalStorageCritical(key, valueStr) {
    try {
        localStorage.setItem(key, valueStr);
        return true;
    } catch (_) {
        // Evict bulky localStorage snapshots (IndexedDB + Supabase retain them) and retry
        try {
            Object.keys(localStorage).forEach(k => {
                if (k.startsWith('scholardoc_school_records_')) {
                    try { localStorage.removeItem(k); } catch (__) { }
                }
            });
            localStorage.setItem(key, valueStr);
            return true;
        } catch (__) {
            return false;
        }
    }
}

function persistSchoolTermCaches(termMap, registry) {
    const cleanTermMap = termMap || {};
    const cleanRegistry = registry || {};

    const rebuiltStudentTermsCache = {};
    Object.entries(cleanTermMap).forEach(([tKey, sNos]) => {
        const parts = tKey.split('_');
        const tAy = parts[0];
        const tSem = parts.slice(1).join('_');
        if (!tAy || !tSem) return;
        (sNos || []).forEach(sNo => {
            const cleanNo = String(sNo || '').trim();
            if (!cleanNo) return;
            if (!rebuiltStudentTermsCache[cleanNo]) rebuiltStudentTermsCache[cleanNo] = [];
            if (!rebuiltStudentTermsCache[cleanNo].some(t => t.academicYear === tAy && t.semester === tSem)) {
                rebuiltStudentTermsCache[cleanNo].push({ academicYear: tAy, semester: tSem });
            }
        });
    });

    const termMapStr = JSON.stringify(cleanTermMap);
    const registryStr = JSON.stringify(cleanRegistry);
    const studentTermsStr = JSON.stringify(rebuiltStudentTermsCache);

    _schoolTermMapRaw = termMapStr;
    _schoolTermMapCache = cleanTermMap;
    _schoolTermSetsCache.clear();
    _schoolTermsRegistryRaw = registryStr;
    _schoolTermsRegistryCache = cleanRegistry;
    _schoolStudentTermsRaw = studentTermsStr;
    _schoolStudentTermsCache = rebuiltStudentTermsCache;

    safeSetLocalStorageCritical('scholardoc_school_term_students', termMapStr);
    safeSetLocalStorageCritical('scholardoc_school_terms_registry', registryStr);
    safeSetLocalStorageCritical('scholardoc_school_student_terms', studentTermsStr);
}

// Persist authoritative per-term school student membership to Supabase so both Registrar and Super Admin
// retain and filter records accurately per semester across sessions/browsers using the shared school_students table.
async function saveSchoolTermRegistryToSupabase(ay, sem, studentNos, updatedAtIso = null) {
    if (!supabase || !ay || !sem || !Array.isArray(studentNos) || studentNos.length === 0) return false;
    const cleanAy = String(ay).trim();
    const cleanSem = String(sem).trim();
    if (!cleanAy || !cleanSem || cleanAy === 'All' || cleanSem === 'All') return false;

    const termKey = `${cleanAy}_${cleanSem}`;
    const titleKey = `school_term_map:${termKey}`;
    const uniqueNos = Array.from(new Set(studentNos.map(n => String(n || '').trim()).filter(Boolean)));
    if (uniqueNos.length === 0) return false;

    const tsIso = updatedAtIso || new Date().toISOString();
    const payload = JSON.stringify({
        v: 1,
        academicYear: cleanAy,
        semester: cleanSem,
        termKey: termKey,
        studentNos: uniqueNos,
        count: uniqueNos.length,
        updatedAt: tsIso
    });

    try {
        // Remove previous mapping row ONLY for this exact termKey (never touch other semesters)
        try {
            await supabase
                .from('notifications')
                .delete()
                .eq('studentId', SCHOOL_TERM_REGISTRY_STUDENT_ID)
                .eq('title', titleKey);
        } catch (_) { }

        const { error } = await supabase.from('notifications').insert([{
            studentId: SCHOOL_TERM_REGISTRY_STUDENT_ID,
            title: titleKey,
            message: payload,
            type: 'system_activity',
            isRead: true,
            timestamp: tsIso
        }]);

        if (error) {
            console.warn('Could not persist school term registry to Supabase:', error);
            return false;
        }
        return true;
    } catch (e) {
        console.warn('Error persisting school term registry to Supabase:', e);
        return false;
    }
}

function broadcastSchoolStudentsSync(ay, sem, count) {
    try {
        if (schoolTermSyncChannel) {
            schoolTermSyncChannel.postMessage({
                type: 'SCHOOL_STUDENTS_SYNC',
                academicYear: ay,
                semester: sem,
                termKey: `${ay}_${sem}`,
                count: count || 0,
                timestamp: Date.now()
            });
        }
    } catch (_) { }
}

// Reconcile local term caches with authoritative Supabase state so each semester retains and displays
// only its own imported school student records across both Registrar and Super Admin.
async function autoHealSchoolStudentTerms(allDbStudents) {
    try {
        if (!allDbStudents || allDbStudents.length === 0) {
            localStorage.removeItem('scholardoc_school_term_students');
            localStorage.removeItem('scholardoc_school_terms_registry');
            localStorage.removeItem('scholardoc_school_student_terms');
            _schoolTermMapRaw = null;
            _schoolTermMapCache = {};
            _schoolTermSetsCache.clear();
            _schoolTermsRegistryRaw = null;
            _schoolTermsRegistryCache = {};
            _schoolStudentTermsRaw = null;
            _schoolStudentTermsCache = {};
            Object.keys(localStorage).forEach(k => {
                if (k.startsWith('scholardoc_school_records_')) {
                    try { localStorage.removeItem(k); } catch (_) { }
                }
            });
            await idbClearAllSchoolTermRecords();
            return;
        }

        const termMap = { ...getSchoolTermStudentsMap() };
        const registry = { ...getSchoolTermsRegistry() };

        const dbStudentNos = [];
        const dbStudentNoSet = new Set();
        let minCreatedMs = Infinity;
        allDbStudents.forEach(s => {
            const sNo = String(s.student_no || s.studentNo || s.studentId || '').trim();
            if (sNo && !dbStudentNoSet.has(sNo)) {
                dbStudentNoSet.add(sNo);
                dbStudentNos.push(sNo);
            }
            if (s.created_at) {
                const ms = new Date(s.created_at).getTime();
                if (!isNaN(ms) && ms < minCreatedMs) minCreatedMs = ms;
            }
        });
        const hasCreatedAt = isFinite(minCreatedMs);
        // 5-minute tolerance for clock skew & multi-batch upload duration
        const minCreatedCutoffMs = hasCreatedAt ? Math.max(0, minCreatedMs - 300000) : 0;

        // 1. Fetch authoritative shared per-term registry from Supabase
        const remoteRegistryTerms = {};
        let fetchedRemoteRegistryOk = false;
        try {
            const { data: regRows, error: regErr } = await supabase
                .from('notifications')
                .select('id, title, message, timestamp')
                .eq('studentId', SCHOOL_TERM_REGISTRY_STUDENT_ID)
                .order('timestamp', { ascending: false })
                .limit(100);

            if (!regErr && Array.isArray(regRows)) {
                fetchedRemoteRegistryOk = true;
                regRows.forEach(row => {
                    try {
                        const payload = JSON.parse(row.message || '{}');
                        const ay = String(payload.academicYear || '').trim();
                        const sem = String(payload.semester || '').trim();
                        const tKey = payload.termKey || (ay && sem ? `${ay}_${sem}` : '');
                        if (!tKey || !ay || !sem || remoteRegistryTerms[tKey]) return;

                        const tsIso = payload.updatedAt || row.timestamp || '';
                        const tsMs = tsIso ? new Date(tsIso).getTime() : Infinity;
                        if (hasCreatedAt && !isNaN(tsMs) && tsMs < minCreatedCutoffMs) return;

                        const rawNos = Array.isArray(payload.studentNos) ? payload.studentNos : [];
                        const validNos = Array.from(new Set(
                            rawNos.map(n => String(n || '').trim()).filter(n => n && dbStudentNoSet.has(n))
                        ));
                        if (validNos.length > 0) {
                            remoteRegistryTerms[tKey] = {
                                academicYear: ay,
                                semester: sem,
                                studentNos: validNos,
                                updatedAt: tsIso || new Date().toISOString()
                            };
                        }
                    } catch (_) { }
                });
            }
        } catch (_) { }

        // 2. Check direct academic_year & semester columns on school_students rows (if schema has them)
        const dbColumnTerms = {};
        allDbStudents.forEach(s => {
            const ay = String(s.academic_year || s.academicYear || '').trim();
            const sem = String(s.semester || '').trim();
            const sNo = String(s.student_no || s.studentNo || s.studentId || '').trim();
            if (ay && sem && ay !== 'All' && sem !== 'All' && sNo) {
                const tKey = `${ay}_${sem}`;
                if (!dbColumnTerms[tKey]) dbColumnTerms[tKey] = new Set();
                dbColumnTerms[tKey].add(sNo);
            }
        });

        // 3. Query import audit_logs & notifications for legacy/already-imported records
        const validLoggedEntries = [];
        const allLoggedEntries = [];
        const validLoggedTerms = new Set();

        const recordLogEntry = (text, tsRaw) => {
            const m = String(text || '').match(/\(([^•\|\)]+)\s*[•\|]\s*([^\)]+)\)/);
            if (!m) return;
            const ay = m[1].trim();
            const sem = m[2].trim();
            if (!ay || !sem || ay === 'All' || sem === 'All') return;
            const tKey = `${ay}_${sem}`;
            const tsMs = tsRaw ? new Date(tsRaw).getTime() : 0;
            const entry = { termKey: tKey, academicYear: ay, semester: sem, tsMs: isNaN(tsMs) ? 0 : tsMs, tsIso: tsRaw || '' };
            allLoggedEntries.push(entry);
            if (!hasCreatedAt || !tsRaw || isNaN(tsMs) || tsMs >= minCreatedCutoffMs) {
                validLoggedTerms.add(tKey);
                validLoggedEntries.push(entry);
            }
        };

        try {
            const { data: logs, error: logErr } = await supabase
                .from('audit_logs')
                .select('action, timestamp')
                .ilike('action', '%school_students database%')
                .order('timestamp', { ascending: false })
                .limit(50);
            if (!logErr && Array.isArray(logs)) {
                logs.forEach(l => recordLogEntry(l.action, l.timestamp));
            }
        } catch (_) { }

        try {
            const { data: notifs, error: notifErr } = await supabase
                .from('notifications')
                .select('title, message, timestamp')
                .ilike('message', '%student records (%')
                .order('timestamp', { ascending: false })
                .limit(50);
            if (!notifErr && Array.isArray(notifs)) {
                notifs.forEach(n => recordLogEntry(n.message, n.timestamp));
            }
        } catch (_) { }

        validLoggedEntries.sort((a, b) => b.tsMs - a.tsMs);
        allLoggedEntries.sort((a, b) => b.tsMs - a.tsMs);

        let needSave = false;
        const remoteKeys = Object.keys(remoteRegistryTerms);
        const dbColKeys = Object.keys(dbColumnTerms);

        let activeImportTermKey = null;
        try {
            const inProg = JSON.parse(localStorage.getItem('scholardoc_school_import_in_progress') || 'null');
            if (inProg && inProg.termKey && (Date.now() - Number(inProg.startedAt || 0)) < 180000) {
                activeImportTermKey = inProg.termKey;
            }
        } catch (_) { }

        // A. Apply authoritative remote per-term registry entries
        if (remoteKeys.length > 0) {
            remoteKeys.forEach(tKey => {
                const meta = remoteRegistryTerms[tKey];
                const prev = Array.isArray(termMap[tKey]) ? termMap[tKey] : [];
                if (prev.length !== meta.studentNos.length || prev[0] !== meta.studentNos[0] || prev[prev.length - 1] !== meta.studentNos[meta.studentNos.length - 1]) {
                    termMap[tKey] = meta.studentNos;
                    needSave = true;
                }
                if (!registry[tKey] || registry[tKey].count !== meta.studentNos.length) {
                    registry[tKey] = {
                        ...(registry[tKey] || {}),
                        academicYear: meta.academicYear,
                        semester: meta.semester,
                        count: meta.studentNos.length,
                        updatedAt: meta.updatedAt,
                        explicitlyUploadedAt: registry[tKey]?.explicitlyUploadedAt || meta.updatedAt
                    };
                    needSave = true;
                }
            });
        }

        // B. Merge direct DB column mappings (if present)
        if (dbColKeys.length > 0) {
            dbColKeys.forEach(tKey => {
                const parts = tKey.split('_');
                const tAy = parts[0];
                const tSem = parts.slice(1).join('_');
                const colNos = Array.from(dbColumnTerms[tKey]);
                const existing = new Set(Array.isArray(termMap[tKey]) ? termMap[tKey] : []);
                let changed = false;
                colNos.forEach(n => {
                    if (!existing.has(n)) {
                        existing.add(n);
                        changed = true;
                    }
                });
                if (changed || !termMap[tKey]) {
                    termMap[tKey] = Array.from(existing);
                    registry[tKey] = {
                        ...(registry[tKey] || {}),
                        academicYear: tAy,
                        semester: tSem,
                        count: termMap[tKey].length,
                        updatedAt: new Date().toISOString()
                    };
                    needSave = true;
                }
            });
        }

        // C. Intersect existing local entries with live DB student_nos so deleted students stay deleted
        Object.keys(termMap).forEach(tKey => {
            const arr = Array.isArray(termMap[tKey]) ? termMap[tKey] : [];
            const filteredArr = arr.filter(n => dbStudentNoSet.has(String(n || '').trim()));
            if (filteredArr.length !== arr.length) {
                if (filteredArr.length > 0) {
                    termMap[tKey] = filteredArr;
                    if (registry[tKey]) registry[tKey].count = filteredArr.length;
                } else {
                    delete termMap[tKey];
                    delete registry[tKey];
                }
                needSave = true;
            }
        });

        // Remove strictly obsolete local terms (only from BEFORE a full table wipe)
        const authoritativeTermKeys = new Set([
            ...remoteKeys,
            ...dbColKeys,
            ...validLoggedTerms
        ]);
        if (activeImportTermKey) authoritativeTermKeys.add(activeImportTermKey);

        if (fetchedRemoteRegistryOk && (remoteKeys.length > 0 || validLoggedEntries.length > 0)) {
            const allCandidateKeys = new Set([
                ...Object.keys(termMap),
                ...Object.keys(registry)
            ]);
            for (const tKey of allCandidateKeys) {
                if (authoritativeTermKeys.has(tKey)) continue;
                const regMeta = registry[tKey];
                const upMs = regMeta?.explicitlyUploadedAt ? new Date(regMeta.explicitlyUploadedAt).getTime() : 0;
                if (upMs && !isNaN(upMs) && (!hasCreatedAt || upMs >= minCreatedCutoffMs)) {
                    continue;
                }
                delete termMap[tKey];
                delete registry[tKey];
                try { localStorage.removeItem(`scholardoc_school_records_${tKey}`); } catch (_) { }
                await idbDeleteSchoolTermRecords(tKey);
                needSave = true;
            }
        }

        // D. Legacy recovery & backfill:
        //    If remote registry has no entries yet, backfill verified local terms OR heal from the most recent logged import
        const mappedTerms = Object.keys(termMap).filter(k => Array.isArray(termMap[k]) && termMap[k].length > 0);
        if (mappedTerms.length === 0 && dbStudentNos.length > 0) {
            const latestEntry = validLoggedEntries[0] || allLoggedEntries[0];
            if (latestEntry) {
                const tKey = latestEntry.termKey;
                const tsIso = latestEntry.tsIso || new Date().toISOString();
                termMap[tKey] = dbStudentNos;
                registry[tKey] = {
                    academicYear: latestEntry.academicYear,
                    semester: latestEntry.semester,
                    count: dbStudentNos.length,
                    updatedAt: tsIso,
                    explicitlyUploadedAt: tsIso
                };
                needSave = true;
                if (fetchedRemoteRegistryOk && !remoteRegistryTerms[tKey]) {
                    saveSchoolTermRegistryToSupabase(
                        latestEntry.academicYear,
                        latestEntry.semester,
                        dbStudentNos,
                        tsIso
                    ).catch(() => { });
                }
            }
        } else if (fetchedRemoteRegistryOk && remoteKeys.length === 0 && mappedTerms.length > 0) {
            // Backfill verified local terms to shared Supabase registry so Super Admin sees the exact same terms
            mappedTerms.forEach(tKey => {
                if (!validLoggedTerms.has(tKey) && !dbColumnTerms[tKey]) return;
                const parts = tKey.split('_');
                const tAy = parts[0];
                const tSem = parts.slice(1).join('_');
                const regMeta = registry[tKey];
                const tsIso = regMeta?.explicitlyUploadedAt || regMeta?.updatedAt || new Date().toISOString();
                saveSchoolTermRegistryToSupabase(tAy, tSem, termMap[tKey], tsIso).catch(() => { });
            });
        }

        if (needSave) {
            persistSchoolTermCaches(termMap, registry);
        }
    } catch (e) {
        console.warn('Error during autoHealSchoolStudentTerms:', e);
    }
}

// Helper to save school student term assignments in persistent storage without overwriting other terms
function saveSchoolStudentTerms(records, ay, sem) {
    if (!records || records.length === 0 || !ay || !sem) return;
    try {
        const cleanAy = String(ay).trim();
        const cleanSem = String(sem).trim();
        const termKey = `${cleanAy}_${cleanSem}`;
        const nowIso = new Date().toISOString();

        // 1. Update term-students mapping & registry without overwriting other terms
        const termStudentsMap = { ...getSchoolTermStudentsMap() };
        const studentNos = records.map(r => String(r.studentNo || r.studentId || r.student_no || '').trim()).filter(Boolean);
        const uniqueStudentNos = Array.from(new Set(studentNos));
        termStudentsMap[termKey] = uniqueStudentNos;

        const registry = { ...getSchoolTermsRegistry() };
        registry[termKey] = {
            academicYear: cleanAy,
            semester: cleanSem,
            count: uniqueStudentNos.length || records.length,
            updatedAt: nowIso,
            explicitlyUploadedAt: nowIso
        };

        // 2. Persist term map, registry & student multi-term cache safely
        persistSchoolTermCaches(termStudentsMap, registry);

        // 3. Save parsed records snapshot in IndexedDB (primary) and localStorage (best-effort)
        idbSaveSchoolTermRecords(termKey, records);
        try {
            localStorage.setItem(`scholardoc_school_records_${termKey}`, JSON.stringify(records));
        } catch (_) { }
    } catch (e) {
        console.warn('Error saving school student terms cache:', e);
    }
}

// Helpers to strictly check term matching across formats
function isSemesterTermMatch(itemSem, targetSem) {
    if (!targetSem || targetSem === 'All') return true;
    const is = String(itemSem || '').toLowerCase().trim();
    const ts = String(targetSem || '').toLowerCase().trim();
    if (!is) return false;
    if (ts.includes('1st')) return is.includes('1st') && !is.includes('2nd') && !is.includes('summer');
    if (ts.includes('2nd')) return is.includes('2nd') && !is.includes('1st') && !is.includes('summer');
    if (ts.includes('summer')) return is.includes('summer') && !is.includes('1st') && !is.includes('2nd');
    return is === ts || is.includes(ts) || ts.includes(is);
}

function isAcademicYearTermMatch(itemAy, targetAy) {
    if (!targetAy || targetAy === 'All') return true;
    const ia = String(itemAy || '').toLowerCase().trim();
    const ta = String(targetAy || '').toLowerCase().trim();
    if (!ia) return false;
    const yearMatchT = ta.match(/\d{4}-\d{4}/);
    const filterYear = yearMatchT ? yearMatchT[0] : ta;
    return ia.includes(filterYear);
}

function getMatchedTermStudentSet(targetAy, targetSem) {
    const termStudentsMap = getSchoolTermStudentsMap();
    const allKeys = Object.keys(termStudentsMap).filter(k => Array.isArray(termStudentsMap[k]) && termStudentsMap[k].length > 0);
    if (allKeys.length === 0) {
        return { hasAnyTerms: false, hasMatchedTerm: false, studentSet: null };
    }

    const cacheKey = `${targetAy || 'All'}||${targetSem || 'All'}`;
    if (_schoolTermSetsCache.has(cacheKey)) {
        return _schoolTermSetsCache.get(cacheKey);
    }

    const matchedNos = new Set();
    let hasMatchedTerm = false;
    allKeys.forEach(k => {
        const parts = k.split('_');
        const kAy = parts[0] || '';
        const kSem = parts.slice(1).join('_') || '';
        if (isAcademicYearTermMatch(kAy, targetAy) && isSemesterTermMatch(kSem, targetSem)) {
            hasMatchedTerm = true;
            termStudentsMap[k].forEach(n => {
                const clean = String(n || '').trim();
                if (clean) matchedNos.add(clean);
            });
        }
    });

    const result = { hasAnyTerms: true, hasMatchedTerm, studentSet: hasMatchedTerm ? matchedNos : null };
    _schoolTermSetsCache.set(cacheKey, result);
    return result;
}

// Determines whether a student belongs to a specific academic year and semester
function isSchoolStudentInTerm(s, targetAy, targetSem, studentProfileMap = new Map()) {
    if (!s) return false;
    if ((!targetAy || targetAy === 'All') && (!targetSem || targetSem === 'All')) {
        return true;
    }

    const sNo = String(s.student_no || s.studentNo || s.studentId || '').trim();
    const sName = String(s.full_name || s.fullName || s.name || '').toLowerCase().trim();
    const sId = s.id ? String(s.id).trim() : null;

    // 1. Authoritative per-term student membership lookup (handles single & multi-semester imports)
    try {
        const lookup = getMatchedTermStudentSet(targetAy, targetSem);
        if (lookup.hasMatchedTerm && lookup.studentSet) {
            if (sNo && lookup.studentSet.has(sNo)) return true;
            if (sName && lookup.studentSet.has(sName)) return true;
            if (sId && lookup.studentSet.has(sId)) return true;
            return false;
        }
        // If authoritative terms exist in the registry, but NONE match the selected term,
        // only allow if the school_students row itself explicitly carries matching DB term columns.
        if (lookup.hasAnyTerms) {
            const objAy = s.academic_year || s.academicYear;
            const objSem = s.semester;
            if (objAy && objSem) {
                return isAcademicYearTermMatch(objAy, targetAy) && isSemesterTermMatch(objSem, targetSem);
            }
            return false;
        }
    } catch (_) { }

    // 2. Multi-term list check in scholardoc_school_student_terms
    try {
        const cache = getSchoolStudentTermsCache();
        const entry = (sNo && cache[sNo]) || (sId && cache[sId]) || (sName && cache[sName]);
        if (Array.isArray(entry) && entry.length > 0) {
            return entry.some(t => isAcademicYearTermMatch(t.academicYear, targetAy) && isSemesterTermMatch(t.semester, targetSem));
        } else if (entry && (entry.academicYear || entry.semester)) {
            return isAcademicYearTermMatch(entry.academicYear, targetAy) && isSemesterTermMatch(entry.semester, targetSem);
        }
    } catch (_) { }

    // 3. Database column checks on the record itself
    const objAy = s.academic_year || s.academicYear;
    const objSem = s.semester;
    if (objAy || objSem) {
        return isAcademicYearTermMatch(objAy, targetAy) && isSemesterTermMatch(objSem, targetSem);
    }

    // 4. Matched profile in student_grantees (only when no school term registry exists)
    const matchedSt = studentProfileMap.get(sNo) || studentProfileMap.get(sName);
    if (matchedSt) {
        const ay = matchedSt.academic_year || matchedSt.academicYear;
        const sem = matchedSt.semester;
        if (ay || sem) {
            return isAcademicYearTermMatch(ay, targetAy) && isSemesterTermMatch(sem, targetSem);
        }
    }

    // Strict isolation: if any specific AY or Semester is selected and nothing matched, return false
    if ((targetAy && targetAy !== 'All') || (targetSem && targetSem !== 'All')) {
        return false;
    }

    return true;
}

function getSchoolStudentTerm(s, studentProfileMap = new Map(), targetAy = selectedAcademicYear, targetSem = selectedSemester) {
    if (targetAy && targetSem && targetAy !== 'All' && targetSem !== 'All') {
        if (isSchoolStudentInTerm(s, targetAy, targetSem, studentProfileMap)) {
            return { academicYear: targetAy, semester: targetSem };
        }
    }

    const sNo = String(s.student_no || s.studentNo || s.studentId || '').trim();
    const sName = String(s.full_name || s.fullName || '').toLowerCase().trim();
    const sId = s.id ? String(s.id).trim() : null;

    let ay = s.academic_year || s.academicYear;
    let sem = s.semester;
    if (ay && sem) return { academicYear: ay, semester: sem };

    try {
        const cache = JSON.parse(localStorage.getItem('scholardoc_school_student_terms') || '{}');
        const entry = (sNo && cache[sNo]) || (sId && cache[sId]) || (sName && cache[sName]);
        if (Array.isArray(entry) && entry.length > 0) {
            const activeMatch = entry.find(t => (!targetAy || targetAy === 'All' || t.academicYear === targetAy) && (!targetSem || targetSem === 'All' || t.semester === targetSem));
            if (activeMatch) return activeMatch;
            return entry[0];
        } else if (entry && entry.academicYear && entry.semester) {
            return { academicYear: entry.academicYear, semester: entry.semester };
        }
    } catch (_) { }

    const matchedSt = studentProfileMap.get(sNo) || studentProfileMap.get(sName);
    if (matchedSt) {
        ay = matchedSt.academic_year || matchedSt.academicYear;
        sem = matchedSt.semester;
        if (ay && sem) return { academicYear: ay, semester: sem };
    }

    return {
        academicYear: targetAy && targetAy !== 'All' ? targetAy : '2026-2027',
        semester: targetSem && targetSem !== 'All' ? targetSem : '1st Semester'
    };
}

// ── 1. Load Data from Supabase ───────────────────────────────────────
function updateSuperAdminSyncStatus() {
    const syncEl = document.getElementById('superadmin-sync-status');
    if (!syncEl) return;
    if ((allSuperAdminMasterlistRecords || []).length > 0) {
        syncEl.innerHTML = `<i class="icon-check-circle-2" style="font-size: 13px;"></i> Synced (<span id="superadmin-grantee-count">${rawSuperAdminGrantees.length}</span> Grantees)`;
    } else {
        syncEl.innerHTML = `<i class="icon-info" style="font-size: 13px;"></i> Database table empty (<span id="superadmin-grantee-count">0</span> Grantees)`;
    }
}

async function loadInitialData() {
    try {
        // 1. Fetch Super Admin Grantee Masterlist (strictly from new_grantees_masterlist + shared metadata registry for 100% parity with Super Admin)
        rawSuperAdminGrantees = await fetchAndMapSuperAdminGranteesForActiveTerm();
        updateSuperAdminSyncStatus();

        // 2. Fetch Default School Student Records (strictly from school_students)
        const schoolDbData = await fetchAllSchoolStudents();
        let errSchool = null;

        // Reconcile local term students map with authoritative Supabase state
        await autoHealSchoolStudentTerms(schoolDbData);

        // Optional profile enrichment from student_grantees table
        let { data: studentsDbData } = await supabase
            .from('student_grantees')
            .select('*');

        const studentProfileMap = new Map();
        (studentsDbData || []).forEach(st => {
            const sNo = String(st.student_no || st.studentId || '').trim();
            const sName = String(st.full_name || st.fullName || '').trim().toLowerCase();
            if (sNo) studentProfileMap.set(sNo, st);
            if (sName) studentProfileMap.set(sName, st);
            if (st.uid) studentProfileMap.set(String(st.uid).trim(), st);
            if (st.id) studentProfileMap.set(String(st.id).trim(), st);
        });

        if (!errSchool && schoolDbData && schoolDbData.length > 0) {
            // Only load a term snapshot if this academic year & semester has uploaded school student records
            const termKey = `${selectedAcademicYear}_${selectedSemester}`;
            const termStudentsMap = getSchoolTermStudentsMap();
            const hasUploadedTermRecords = selectedAcademicYear !== 'All' &&
                selectedSemester !== 'All' &&
                Array.isArray(termStudentsMap[termKey]) &&
                termStudentsMap[termKey].length > 0;
            let termSnapshot = null;
            if (hasUploadedTermRecords) {
                try {
                    const rawSnap = localStorage.getItem(`scholardoc_school_records_${termKey}`);
                    if (rawSnap) termSnapshot = JSON.parse(rawSnap);
                } catch (_) { }
                if (!termSnapshot) {
                    termSnapshot = await idbGetSchoolTermRecords(termKey);
                }
            }

            if (termSnapshot && Array.isArray(termSnapshot) && termSnapshot.length > 0) {
                // Validate termSnapshot: If records have missing studentNo AND missing fullName, discard corrupted snapshot
                const corruptCount = termSnapshot.filter(s => {
                    const no = String(s.studentNo || s.student_no || s.studentId || '').trim();
                    const name = String(s.fullName || s.full_name || s.name || '').trim();
                    return !no && !name;
                }).length;

                if (corruptCount > 0) {
                    console.warn(`[SchoolStudents] Discarding corrupted local snapshot (${corruptCount} corrupt items) for ${termKey}`);
                    try { localStorage.removeItem(`scholardoc_school_records_${termKey}`); } catch (_) { }
                    termSnapshot = null;
                }
            }

            if (termSnapshot && Array.isArray(termSnapshot) && termSnapshot.length > 0) {
                // Also build lookup for schoolDbData to merge any Supabase records with local snapshot
                const dbMap = new Map();
                (schoolDbData || []).forEach(dbSt => {
                    const dbNo = String(dbSt.student_no || dbSt.studentNo || dbSt.studentId || '').trim();
                    if (dbNo) dbMap.set(dbNo, dbSt);
                    const dbName = String(dbSt.full_name || dbSt.fullName || '').trim().toLowerCase();
                    if (dbName) dbMap.set(dbName, dbSt);
                });

                const allowedNosSet = new Set((termStudentsMap[termKey] || []).map(n => String(n || '').trim()).filter(Boolean));
                const reconciledSnap = termSnapshot.filter(s => {
                    const sNo = String(s.studentNo || s.student_no || s.studentId || '').trim();
                    const sName = String(s.fullName || s.full_name || s.name || '').trim().toLowerCase();
                    const fromDb = dbMap.get(sNo) || dbMap.get(sName);
                    if (!fromDb) return false;
                    if (allowedNosSet.size > 0 && sNo && !allowedNosSet.has(sNo)) return false;
                    return true;
                });

                if (reconciledSnap.length > 0 && reconciledSnap.length >= allowedNosSet.size) {
                    rawSchoolStudents = reconciledSnap.map(s => {
                        const sNo = String(s.studentNo || s.student_no || s.studentId || '').trim();
                        const sName = String(s.fullName || s.full_name || s.name || '').trim().toLowerCase();
                        const fromDb = dbMap.get(sNo) || dbMap.get(sName);
                        // Authoritative database fields must NEVER be overwritten by empty or missing snapshot fields
                        let merged = s;
                        if (fromDb) {
                            merged = { ...s };
                            Object.keys(fromDb).forEach(k => {
                                if (fromDb[k] !== undefined && fromDb[k] !== null && fromDb[k] !== '') {
                                    merged[k] = fromDb[k];
                                }
                            });
                        }
                        const mapped = mapSchoolStudentRecord(merged, studentProfileMap);
                        mapped.academicYear = selectedAcademicYear;
                        mapped.semester = selectedSemester;
                        return mapped;
                    });
                } else {
                    termSnapshot = null;
                }
            }

            if (!termSnapshot || !Array.isArray(termSnapshot) || termSnapshot.length === 0) {
                // Filter school students using multi-term membership
                const filteredSchool = schoolDbData.filter(s => {
                    return isSchoolStudentInTerm(s, selectedAcademicYear, selectedSemester, studentProfileMap);
                });

                rawSchoolStudents = filteredSchool.map(s => {
                    const mapped = mapSchoolStudentRecord(s, studentProfileMap);
                    mapped.academicYear = selectedAcademicYear !== 'All' ? selectedAcademicYear : (s.academic_year || '2026-2027');
                    mapped.semester = selectedSemester !== 'All' ? selectedSemester : (s.semester || '1st Semester');
                    return mapped;
                });
            }
        } else {
            // When table is empty or deleted in Supabase, show strictly empty list
            rawSchoolStudents = [];
        }

        // 3. Automatic Restore from Supabase Database for Form 2 & Form 3 for active term
        lastSavedDbSignature = null;
        try {
            const dbSync = await AnnexSyncService.loadFromSupabase({
                academicYear: selectedAcademicYear,
                semester: selectedSemester,
                fallbackToLatest: false
            });
            if (dbSync && dbSync.fromDb) {
                if ((!dbSync.form2List || dbSync.form2List.length === 0) && (!dbSync.form3List || dbSync.form3List.length === 0)) {
                    // Database tables annex_form_2 and annex_form_3 are empty for this term (not yet saved by Registrar)
                    const localDraft = getRegistrarDraftState(selectedAcademicYear, selectedSemester);
                    if (localDraft && ((localDraft.form2List && localDraft.form2List.length > 0) || (localDraft.form3List && localDraft.form3List.length > 0) || (localDraft.needsReviewList && localDraft.needsReviewList.length > 0))) {
                        verifiedForm2List = (localDraft.form2List || []).filter(item => {
                            const ay = item.academic_year || item.grantee?.academic_year || item.matchedStudent?.academic_year;
                            const sem = item.semester || item.grantee?.semester || item.matchedStudent?.semester;
                            return (!ay || isAcademicYearTermMatch(ay, selectedAcademicYear)) && (!sem || isSemesterTermMatch(sem, selectedSemester));
                        });
                        verifiedForm3List = (localDraft.form3List || []).filter(item => {
                            const ay = item.academic_year || item.grantee?.academic_year || item.matchedStudent?.academic_year;
                            const sem = item.semester || item.grantee?.semester || item.matchedStudent?.semester;
                            return (!ay || isAcademicYearTermMatch(ay, selectedAcademicYear)) && (!sem || isSemesterTermMatch(sem, selectedSemester));
                        });
                        needsReviewList = localDraft.needsReviewList || [];
                    } else {
                        verifiedForm2List = [];
                        verifiedForm3List = [];
                        needsReviewList = [];
                    }
                } else {
                    verifiedForm2List = (dbSync.form2List || []).filter(item => {
                        const ay = item.academic_year || item.grantee?.academic_year || item.matchedStudent?.academic_year;
                        const sem = item.semester || item.grantee?.semester || item.matchedStudent?.semester;
                        return isAcademicYearTermMatch(ay, selectedAcademicYear) && isSemesterTermMatch(sem, selectedSemester);
                    });
                    verifiedForm3List = (dbSync.form3List || []).filter(item => {
                        const ay = item.academic_year || item.grantee?.academic_year || item.matchedStudent?.academic_year;
                        const sem = item.semester || item.grantee?.semester || item.matchedStudent?.semester;
                        return isAcademicYearTermMatch(ay, selectedAcademicYear) && isSemesterTermMatch(sem, selectedSemester);
                    });
                    needsReviewList = [];
                    lastSavedDbSignature = computeAnnexStateSignature(verifiedForm2List, verifiedForm3List, []);
                    saveRegistrarDraftState({
                        form2List: verifiedForm2List,
                        form3List: verifiedForm3List,
                        needsReviewList: [],
                        academicYear: selectedAcademicYear,
                        semester: selectedSemester,
                        markUnsaved: false
                    });
                }
            } else {
                verifiedForm2List = [];
                verifiedForm3List = [];
                needsReviewList = [];
            }
        } catch (dbErr) {
            console.warn('Auto-restore check error:', dbErr);
        }

        updateSourceCounts();
        populateSuperAdminBatchFilter();
        filterSuperAdminGrantees();
        renderSchoolStudentsTable(rawSchoolStudents);
        runCrossVerification();

        // Setup real-time listeners so Supabase deletions reflect immediately
        setupDatabaseRealtimeListeners();

    } catch (e) {
        console.error('Error loading initial verification data:', e);
        showToast('Error loading records: ' + e.message, 'alert-triangle');
    }
}

// ── Registrar Local Draft Storage (Isolated from Super Admin until explicit Save) ──
const REGISTRAR_DRAFT_STORAGE_PREFIX = 'scholardoc_registrar_annex5_draft';
let lastSavedDbSignature = null;

function getRegistrarDraftKey(ay = selectedAcademicYear, sem = selectedSemester) {
    if (ay && sem && ay !== 'All' && sem !== 'All') {
        return `${REGISTRAR_DRAFT_STORAGE_PREFIX}_${ay}_${sem}`;
    }
    return REGISTRAR_DRAFT_STORAGE_PREFIX;
}

function computeAnnexStateSignature(f2List = [], f3List = [], revList = []) {
    const f2Keys = (f2List || []).map(it => AnnexSyncService.getUniqueKey(it)).sort().join('|');
    const f3Keys = (f3List || []).map(it => `${AnnexSyncService.getUniqueKey(it)}:${it?.specialStatusReason || ''}:${it?.remarks || ''}`).sort().join('|');
    return `${f2Keys}::${f3Keys}::${(revList || []).length}`;
}

function getRegistrarDraftState(ay = selectedAcademicYear, sem = selectedSemester) {
    try {
        const raw = localStorage.getItem(getRegistrarDraftKey(ay, sem));
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || !Array.isArray(parsed.form2List)) return null;
        return parsed;
    } catch (_) {
        return null;
    }
}

function updateSaveStatusBadge(mode, timestamp = null) {
    const saveBadge = document.getElementById('annex-save-status-badge');
    if (!saveBadge) return;
    if (mode === 'unsaved') {
        saveBadge.innerHTML = '<i class="icon-alert-circle" style="font-size: 13px;"></i> Unsaved changes';
        saveBadge.style.background = 'rgba(245,158,11,0.12)';
        saveBadge.style.color = '#d97706';
        saveBadge.style.display = 'inline-flex';
    } else if (mode === 'saved') {
        const timeStr = timestamp ? ` (${new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})` : '';
        saveBadge.innerHTML = `<i class="icon-check-circle" style="font-size: 13px;"></i> Saved${timeStr}`;
        saveBadge.style.background = 'rgba(16,185,129,0.1)';
        saveBadge.style.color = '#059669';
        saveBadge.style.display = 'inline-flex';
    } else {
        saveBadge.style.display = 'none';
    }
}

function saveRegistrarDraftState({
    form2List = verifiedForm2List,
    form3List = verifiedForm3List,
    needsReviewList: revList = needsReviewList,
    academicYear = selectedAcademicYear,
    semester = selectedSemester,
    markUnsaved = true
} = {}) {
    const deduped = AnnexSyncService.deduplicateLists(form2List || [], form3List || [], revList || []);
    try {
        localStorage.setItem(getRegistrarDraftKey(academicYear, semester), JSON.stringify({
            timestamp: Date.now(),
            academicYear,
            semester,
            form2List: deduped.form2List,
            form3List: deduped.form3List,
            needsReviewList: deduped.needsReviewList
        }));
    } catch (_) { }

    if (markUnsaved) {
        if (deduped.form2List.length > 0 || deduped.form3List.length > 0 || deduped.needsReviewList.length > 0) {
            updateSaveStatusBadge('unsaved');
        }
    }
    return deduped;
}

function clearRegistrarDraftState(ay = selectedAcademicYear, sem = selectedSemester) {
    try {
        localStorage.removeItem(getRegistrarDraftKey(ay, sem));
    } catch (_) { }
}

const REGISTRAR_DELETED_STORAGE_PREFIX = 'scholardoc_registrar_annex5_deleted';

function getRegistrarDeletedKey(ay = selectedAcademicYear, sem = selectedSemester) {
    if (ay && sem && ay !== 'All' && sem !== 'All') {
        return `${REGISTRAR_DELETED_STORAGE_PREFIX}_${ay}_${sem}`;
    }
    return REGISTRAR_DELETED_STORAGE_PREFIX;
}

function getRegistrarDeletedItems(ay = selectedAcademicYear, sem = selectedSemester) {
    try {
        const raw = localStorage.getItem(getRegistrarDeletedKey(ay, sem));
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
        return [];
    }
}

function recordRegistrarDeletedItems(items = [], ay = selectedAcademicYear, sem = selectedSemester) {
    if (!Array.isArray(items) || items.length === 0) return;
    const existing = getRegistrarDeletedItems(ay, sem);
    const next = [...existing];
    items.forEach(item => {
        if (!item) return;
        const key = AnnexSyncService.getUniqueKey(item);
        const g = item.grantee || {};
        const s = item.matchedStudent || {};
        const stub = {
            key,
            grantee: {
                student_id: g.student_id || g.studentId || s.studentId || s.student_no || '',
                name: g.name || s.fullName || '',
                last_name: g.last_name || g.lastName || s.lastName || '',
                first_name: g.first_name || g.firstName || s.firstName || ''
            },
            matchedStudent: {
                studentId: s.studentId || s.student_no || g.student_id || '',
                fullName: s.fullName || g.name || '',
                lastName: s.lastName || g.last_name || '',
                firstName: s.firstName || g.first_name || ''
            }
        };
        const alreadyRecorded = next.some(ex => (key && ex.key === key) || AnnexSyncService.isSameStudent(ex, stub));
        if (!alreadyRecorded) next.push(stub);
    });
    try {
        localStorage.setItem(getRegistrarDeletedKey(ay, sem), JSON.stringify(next));
    } catch (_) { }
}

function clearRegistrarDeletedItems(ay = selectedAcademicYear, sem = selectedSemester) {
    try {
        localStorage.removeItem(getRegistrarDeletedKey(ay, sem));
    } catch (_) { }
}

function isItemDeletedInTerm(item, deletedItems) {
    if (!item || !Array.isArray(deletedItems) || deletedItems.length === 0) return false;
    const key = AnnexSyncService.getUniqueKey(item);
    return deletedItems.some(del => (key && del.key === key) || AnnexSyncService.isSameStudent(del, item));
}

// ── Database Realtime Listener Setup ────────────────────────────────
let suppressAnnexRealtimeUntil = 0;
let adminAnnexRealtimeTimer = null;

function scheduleAdminAnnexRealtimeRefresh() {
    if (adminAnnexRealtimeTimer) clearTimeout(adminAnnexRealtimeTimer);
    adminAnnexRealtimeTimer = setTimeout(async () => {
        if (AnnexSyncService.isSavingToDb || Date.now() < suppressAnnexRealtimeUntil) return;
        const dbSync = await AnnexSyncService.loadFromSupabase({
            academicYear: selectedAcademicYear,
            semester: selectedSemester,
            fallbackToLatest: false
        });
        if (dbSync && dbSync.fromDb) {
            if (dbSync.form2List.length === 0 && dbSync.form3List.length === 0) {
                lastSavedDbSignature = null;
                clearRegistrarDraftState(selectedAcademicYear, selectedSemester);
                verifiedForm2List = [];
                verifiedForm3List = [];
                needsReviewList = [];
                updateSaveStatusBadge('hidden');
                updateKPIMetrics();
                renderForm2Table(verifiedForm2List);
                renderForm3Table(verifiedForm3List);
                renderReviewQueue(needsReviewList);
            } else {
                verifiedForm2List = dbSync.form2List || [];
                verifiedForm3List = dbSync.form3List || [];
                lastSavedDbSignature = computeAnnexStateSignature(verifiedForm2List, verifiedForm3List, needsReviewList);
                saveRegistrarDraftState({
                    form2List: verifiedForm2List,
                    form3List: verifiedForm3List,
                    needsReviewList: needsReviewList,
                    academicYear: selectedAcademicYear,
                    semester: selectedSemester,
                    markUnsaved: false
                });
                updateSaveStatusBadge('saved');
                updateKPIMetrics();
                renderForm2Table(verifiedForm2List);
                renderForm3Table(verifiedForm3List);
                renderReviewQueue(needsReviewList);
            }
        }
    }, 600);
}

function setupDatabaseRealtimeListeners() {
    if (!supabase || typeof supabase.channel !== 'function') return;

    if (window.__adminAnnex5RealtimeChannel) {
        try { supabase.removeChannel(window.__adminAnnex5RealtimeChannel); } catch (_) {}
        window.__adminAnnex5RealtimeChannel = null;
    }
    if (dbRealtimeChannel) {
        try { supabase.removeChannel(dbRealtimeChannel); } catch (_) {}
        dbRealtimeChannel = null;
    }
    if (typeof supabase.getChannels === 'function') {
        const existing = supabase.getChannels();
        existing.forEach(ch => {
            if (ch.topic && ch.topic.includes('admin-annex5-realtime-sync')) {
                try { supabase.removeChannel(ch); } catch (_) {}
            }
        });
    }

    const uniqueChannelName = `admin-annex5-realtime-sync-${Date.now()}`;
    dbRealtimeChannel = supabase.channel(uniqueChannelName);
    window.__adminAnnex5RealtimeChannel = dbRealtimeChannel;

    let schoolRealtimeDebounceTimer = null;
    const refreshSchoolStudentsFromRealtime = () => {
        if (isImportingSchoolStudents) return;
        if (schoolRealtimeDebounceTimer) clearTimeout(schoolRealtimeDebounceTimer);
        schoolRealtimeDebounceTimer = setTimeout(async () => {
            if (isImportingSchoolStudents) return;
            const data = await fetchAllSchoolStudents();
            await autoHealSchoolStudentTerms(data);
            const filteredSchool = (data || []).filter(s => {
                return isSchoolStudentInTerm(s, selectedAcademicYear, selectedSemester);
            });
            rawSchoolStudents = filteredSchool.map(s => {
                const mapped = mapSchoolStudentRecord(s);
                mapped.academicYear = selectedAcademicYear !== 'All' ? selectedAcademicYear : (s.academic_year || '2026-2027');
                mapped.semester = selectedSemester !== 'All' ? selectedSemester : (s.semester || '1st Semester');
                return mapped;
            });
            updateSourceCounts();
            renderSchoolStudentsTable(rawSchoolStudents);
            runCrossVerification();
        }, 600);
    };

    dbRealtimeChannel
        // 1. Listen for school_students changes (debounced to prevent burst reloads during batch imports)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'school_students' }, (payload) => {
            if (isImportingSchoolStudents) return;
            console.log('[Realtime] school_students change event:', payload.eventType);
            refreshSchoolStudentsFromRealtime();
        })
        // 1b. Listen for shared school term registry updates
        .on('postgres_changes', { event: '*', schema: 'public', table: 'notifications', filter: `studentId=eq.${SCHOOL_TERM_REGISTRY_STUDENT_ID}` }, () => {
            if (isImportingSchoolStudents) return;
            refreshSchoolStudentsFromRealtime();
        })
        // 2. Listen for new_grantees_masterlist & shared masterlist metadata registry changes (term-isolated parity with Super Admin)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'new_grantees_masterlist' }, async (payload) => {
            console.log('[Realtime] new_grantees_masterlist change event:', payload.eventType);
            rawSuperAdminGrantees = await fetchAndMapSuperAdminGranteesForActiveTerm();
            updateSuperAdminSyncStatus();
            updateSourceCounts();
            populateSuperAdminBatchFilter();
            filterSuperAdminGrantees();
            runCrossVerification();
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'notifications', filter: `studentId=eq.${MASTERLIST_META_REGISTRY_STUDENT_ID}` }, async () => {
            console.log('[Realtime] masterlist metadata registry updated in Registrar');
            rawSuperAdminGrantees = await fetchAndMapSuperAdminGranteesForActiveTerm();
            updateSuperAdminSyncStatus();
            updateSourceCounts();
            populateSuperAdminBatchFilter();
            filterSuperAdminGrantees();
            runCrossVerification();
        })
        // 3 & 4. Listen for annex_form_2 & annex_form_3 changes (debounced & strictly term-isolated)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'annex_form_2' }, (payload) => {
            console.log('[Realtime] annex_form_2 change event:', payload.eventType);
            if (AnnexSyncService.isSavingToDb || Date.now() < suppressAnnexRealtimeUntil) return;
            scheduleAdminAnnexRealtimeRefresh();
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'annex_form_3' }, (payload) => {
            console.log('[Realtime] annex_form_3 change event:', payload.eventType);
            if (AnnexSyncService.isSavingToDb || Date.now() < suppressAnnexRealtimeUntil) return;
            scheduleAdminAnnexRealtimeRefresh();
        })
        // 5. Listen for students table changes
        .on('postgres_changes', { event: '*', schema: 'public', table: 'students' }, async (payload) => {
            console.log('[Realtime] students change event:', payload.eventType);
            // Refresh counts and verification if student record was removed
            if (payload.eventType === 'DELETE') {
                const deletedUid = payload.old?.uid || payload.old?.id;
                const deletedNo = payload.old?.student_no || payload.old?.studentId;
                if (deletedUid || deletedNo) {
                    rawSchoolStudents = rawSchoolStudents.filter(s => s.id !== deletedUid && s.studentNo !== deletedNo);
                    renderSchoolStudentsTable(rawSchoolStudents);
                    updateSourceCounts();
                }
            }
        })
        .subscribe();
}

// ── 2. Update Source Counts & Status ────────────────────────────────
function updateSourceCounts() {
    const elGranteeCount = document.getElementById('superadmin-grantee-count');
    const elSchoolCount = document.getElementById('school-students-count');
    const elStatusText = document.getElementById('comparison-status-text');

    if (elGranteeCount) elGranteeCount.textContent = rawSuperAdminGrantees.length;
    if (elSchoolCount) elSchoolCount.textContent = rawSchoolStudents.length;

    if (elStatusText) {
        elStatusText.textContent = `Ready to cross-reference ${rawSuperAdminGrantees.length} Super Admin Grantees against ${rawSchoolStudents.length} School Student records.`;
    }
}

// ── Render Super Admin Grantees Table (Exact 6-Column Parity with Super Admin) ──
function openGranteeDetailsFromMasterlist(g) {
    if (!g) return;
    const f2Item = verifiedForm2List.find(x => AnnexSyncService.isSameStudent(x, g));
    if (f2Item) {
        openStudentDetailsModal(f2Item, 'form2', verifiedForm2List.indexOf(f2Item));
        return;
    }
    const f3Item = verifiedForm3List.find(x => AnnexSyncService.isSameStudent(x, g));
    if (f3Item) {
        openStudentDetailsModal(f3Item, 'form3', verifiedForm3List.indexOf(f3Item));
        return;
    }
    const revItem = needsReviewList.find(x => AnnexSyncService.isSameStudent(x, g));
    if (revItem) {
        openStudentDetailsModal(revItem, 'review', needsReviewList.indexOf(revItem));
        return;
    }
    openStudentDetailsModal({ grantee: g, classification: 'MATCHED_FORM2', isEnrolled: true }, 'form2', -1);
}

async function deleteRegistrarGranteeFromMasterlist(g) {
    if (!g) return;
    const displayName = `${g.last_name || g.lastName || ''}, ${g.first_name || g.firstName || ''} ${g.middle_name || g.middleName || ''}`.trim().replace(/^,\s*/, '') || g.name || 'this grantee';
    if (!confirm(`Are you sure you want to delete "${displayName}" from the New Grantees Masterlist?`)) {
        return;
    }

    try {
        if (g.id && supabase) {
            const { error } = await supabase.from('new_grantees_masterlist').delete().eq('id', g.id);
            if (error) throw error;
        }
        allSuperAdminMasterlistRecords = allSuperAdminMasterlistRecords.filter(x => (g.id ? x.id !== g.id : x !== g));
        rawSuperAdminGrantees = rawSuperAdminGrantees.filter(x => (g.id ? x.id !== g.id : x !== g));

        updateSuperAdminSyncStatus();
        updateSourceCounts();
        populateSuperAdminBatchFilter();
        filterSuperAdminGrantees();
        runCrossVerification();
        showToast(`Deleted ${displayName} from New Grantees Masterlist.`, 'check-circle');
    } catch (err) {
        console.error('Error deleting grantee from masterlist:', err);
        showToast('Failed to delete grantee: ' + (err.message || err), 'alert-triangle');
    }
}

function getFilteredAndSortedSuperAdminGrantees() {
    const q = (document.getElementById('search-superadmin-grantees')?.value || '').toLowerCase().trim();
    const schSel = document.getElementById('filter-superadmin-scholarship')?.value || 'All Programs';
    const batchSel = document.getElementById('filter-superadmin-batch')?.value || 'All Batches';
    const sortSel = document.getElementById('sort-superadmin-grantees')?.value || 'default';
    const tokens = q ? q.split(/\s+/).filter(Boolean) : [];

    return (rawSuperAdminGrantees || [])
        .filter(g => {
            const sch = g.scholarshipProgram || g.scholarship_type || 'CHED TES';
            const cleanBatch = formatCleanBatchNumber(g.batch || resolveGranteeBatch(g));
            if (!isScholarshipProgramFilterMatch(sch, schSel)) return false;
            if (!isBatchFilterExactMatch(cleanBatch, batchSel)) return false;

            if (tokens.length > 0) {
                const haystack = [
                    g.first_name || g.firstName,
                    g.middle_name || g.middleName,
                    g.last_name || g.lastName,
                    g.name,
                    g.student_id || g.studentId,
                    g.course,
                    sch,
                    cleanBatch,
                    `batch ${cleanBatch}`,
                    g.academicYear || g.academic_year,
                    g.semester
                ].filter(Boolean).join(' ').toLowerCase();
                if (!tokens.every(tok => haystack.includes(tok))) return false;
            }
            return true;
        })
        .sort((a, b) => {
            const lastA = String(a.last_name || a.lastName || '').toLowerCase();
            const lastB = String(b.last_name || b.lastName || '').toLowerCase();
            const firstA = String(a.first_name || a.firstName || '').toLowerCase();
            const firstB = String(b.first_name || b.firstName || '').toLowerCase();
            const batchA = formatCleanBatchNumber(a.batch || resolveGranteeBatch(a));
            const batchB = formatCleanBatchNumber(b.batch || resolveGranteeBatch(b));

            if (sortSel === 'name-asc') {
                if (lastA !== lastB) return lastA.localeCompare(lastB);
                return firstA.localeCompare(firstB);
            }
            if (sortSel === 'name-desc') {
                if (lastA !== lastB) return lastB.localeCompare(lastA);
                return firstB.localeCompare(firstA);
            }
            if (sortSel === 'batch-asc') {
                if (batchA !== batchB) return batchA.localeCompare(batchB, undefined, { numeric: true, sensitivity: 'base' });
                if (lastA !== lastB) return lastA.localeCompare(lastB);
                return firstA.localeCompare(firstB);
            }
            if (sortSel === 'term-desc') {
                const ayA = String(a.academicYear || a.academic_year || '');
                const ayB = String(b.academicYear || b.academic_year || '');
                if (ayA !== ayB) return ayB.localeCompare(ayA, undefined, { numeric: true });
                const semRank = (s) => {
                    const low = String(s || '').toLowerCase();
                    if (low.includes('summer') || low.includes('midyear')) return 3;
                    if (low.includes('2nd')) return 2;
                    if (low.includes('1st')) return 1;
                    return 0;
                };
                const rDiff = semRank(b.semester) - semRank(a.semester);
                if (rDiff !== 0) return rDiff;
                if (lastA !== lastB) return lastA.localeCompare(lastB);
                return firstA.localeCompare(firstB);
            }

            // Default: Normalized Scholarship Program -> Batch (numeric) -> Last Name -> First Name (matching Super Admin)
            const schA = normalizeScholarshipProgramName(a.scholarshipProgram || a.scholarship_type || 'CHED TES').toLowerCase();
            const schB = normalizeScholarshipProgramName(b.scholarshipProgram || b.scholarship_type || 'CHED TES').toLowerCase();
            if (schA !== schB) return schA.localeCompare(schB);
            if (batchA !== batchB) return batchA.localeCompare(batchB, undefined, { numeric: true, sensitivity: 'base' });
            if (lastA !== lastB) return lastA.localeCompare(lastB);
            return firstA.localeCompare(firstB);
        });
}

function updateRegistrarGranteesFilterUI(visibleCount, termTotalCount) {
    const q = (document.getElementById('search-superadmin-grantees')?.value || '').trim();
    const schSel = document.getElementById('filter-superadmin-scholarship')?.value || 'All Programs';
    const batchSel = document.getElementById('filter-superadmin-batch')?.value || 'All Batches';
    const sortSel = document.getElementById('sort-superadmin-grantees')?.value || 'default';

    const indicatorEl = document.getElementById('registrar-grantees-filter-text');
    if (indicatorEl) {
        const schText = schSel !== 'All Programs' ? schSel : 'All Programs';
        const batchText = batchSel !== 'All Batches' ? formatBatchDisplayLabel(batchSel) : 'All Batches';
        const ayText = (!selectedAcademicYear || selectedAcademicYear === 'All') ? 'All School Years' : selectedAcademicYear;
        const semText = (!selectedSemester || selectedSemester === 'All') ? 'All Semesters' : selectedSemester;
        const qSuffix = q ? ` \u2022 "${q}"` : '';
        indicatorEl.textContent = `Filtered by: ${schText} \u2022 ${batchText} \u2022 ${ayText} \u2022 ${semText}${qSuffix}`;
    }

    const countPill = document.getElementById('sa-grantees-count-pill');
    if (countPill) {
        if (termTotalCount === 0) {
            countPill.textContent = '0 grantees';
        } else if (visibleCount !== termTotalCount) {
            countPill.textContent = `Showing ${visibleCount} of ${termTotalCount}`;
        } else {
            countPill.textContent = `${visibleCount} grantee${visibleCount === 1 ? '' : 's'}`;
        }
    }

    const btnClear = document.getElementById('btn-clear-sa-grantees-search');
    if (btnClear) btnClear.style.display = q ? 'inline-flex' : 'none';

    const btnReset = document.getElementById('btn-reset-sa-grantees-filters');
    const hasSubFilters = schSel !== 'All Programs' || batchSel !== 'All Batches' || Boolean(q) || sortSel !== 'default';
    if (btnReset) btnReset.style.display = hasSubFilters ? 'inline-flex' : 'none';
}

function renderSuperAdminGranteesTable(items) {
    const tbody = document.getElementById('tbody-superadmin-grantees');
    const displayItems = Array.isArray(items) ? items : getFilteredAndSortedSuperAdminGrantees();
    updateRegistrarGranteesFilterUI(displayItems.length, (rawSuperAdminGrantees || []).length);
    if (!tbody) return;

    if (displayItems.length === 0) {
        const schSel = document.getElementById('filter-superadmin-scholarship')?.value || 'All Programs';
        const batchSel = document.getElementById('filter-superadmin-batch')?.value || 'All Batches';
        const q = (document.getElementById('search-superadmin-grantees')?.value || '').trim();
        const hasSubFilters = schSel !== 'All Programs' || batchSel !== 'All Batches' || Boolean(q);
        const termLabel = (selectedAcademicYear !== 'All' ? `A.Y. ${selectedAcademicYear}` : 'All School Years') +
            (selectedSemester !== 'All' ? ` (${selectedSemester})` : '');
        const emptyTitle = hasSubFilters
            ? 'No grantees match the selected filters'
            : `No grantees found for ${termLabel}`;
        const emptyHint = hasSubFilters
            ? 'Click Reset Filters or switch Scholarship Program / Batch filters above to view all grantees.'
            : 'Grantees imported in the Super Admin Masterlist Import for this term will automatically appear here.';
        tbody.innerHTML = `
            <tr>
                <td colspan="6" style="text-align: center; padding: 42px 20px; color: var(--text-secondary);">
                    <div style="display: flex; flex-direction: column; align-items: center; gap: 8px;">
                        <i class="icon-filter" style="font-size: 32px; color: #cbd5e1;"></i>
                        <span style="font-size: 13px; font-weight: 700; color: var(--text-primary);">${emptyTitle}</span>
                        <span style="font-size: 11.5px; color: var(--text-secondary); max-width: 340px; line-height: 1.45;">${emptyHint}</span>
                    </div>
                </td>
            </tr>`;
        return;
    }

    const showTermTag = selectedAcademicYear === 'All' || selectedSemester === 'All';

    tbody.innerHTML = displayItems.map((g, idx) => {
        let firstName = g.first_name || g.firstName || '';
        let middleName = g.middle_name || g.middleName || '';
        let lastName = g.last_name || g.lastName || '';
        if (firstName && (!lastName || !lastName.trim())) {
            const parsed = splitFullName(firstName);
            firstName = parsed.firstName;
            middleName = parsed.middleName || middleName;
            lastName = parsed.lastName;
        } else if (!firstName && g.name) {
            const parsed = splitFullName(g.name);
            firstName = parsed.firstName;
            middleName = parsed.middleName || middleName;
            lastName = parsed.lastName;
        }
        const displayProgram = String(g.scholarshipProgram || g.scholarship_type || 'CHED TES').trim();
        const displayBatch = formatCleanBatchNumber(g.batch || resolveGranteeBatch(g));
        const recAy = g.academicYear || g.academic_year || '';
        const recSem = g.semester || '';
        const termMetaTag = showTermTag && (recAy || recSem)
            ? `<div style="font-size: 10px; font-weight: 600; color: var(--text-secondary); margin-top: 3px; white-space: nowrap;">${[recAy, recSem].filter(Boolean).join(' \u2022 ')}</div>`
            : '';

        return `
            <tr class="annex-clickable-row" data-index="${idx}" style="border-bottom: 1px solid var(--border-color); vertical-align: middle;" title="Click to view student details and categorization">
                <td style="padding: 8px 12px; font-weight: 600; font-size: 13px; color: var(--text-primary);">${firstName}</td>
                <td style="padding: 8px 12px; font-size: 13px; color: var(--text-primary);">${middleName}</td>
                <td style="padding: 8px 12px; font-weight: 600; font-size: 13px; color: var(--text-primary);">${lastName}</td>
                <td style="padding: 8px 12px; white-space: nowrap;">
                    <span class="badge-scholarship-pill" title="Assigned Scholarship Program">
                        <i class="icon-award" style="font-size: 11px;"></i>
                        ${displayProgram}
                    </span>
                </td>
                <td style="padding: 8px 12px; white-space: nowrap;">
                    <span class="badge-batch-pill" title="Assigned Batch">
                        <i class="icon-layers" style="font-size: 11px;"></i>
                        ${displayBatch}
                    </span>
                    ${termMetaTag}
                </td>
                <td style="padding: 8px 12px; text-align: center; white-space: nowrap;">
                    <div style="display: inline-flex; align-items: center; gap: 6px; justify-content: center;">
                        <button type="button" class="btn-registrar-grantee-view" data-index="${idx}" title="View student details & categorization"
                            style="padding: 5px 10px; border-radius: 8px; border: 1px solid #cbd5e1; background: rgba(241, 245, 249, 0.8); color: #475569; font-size: 11px; font-weight: 700; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; transition: all 0.2s ease;">
                            <i class="icon-eye" style="font-size: 11px;"></i> View
                        </button>
                        <button type="button" class="btn-registrar-grantee-delete" data-index="${idx}" title="Delete record from masterlist"
                            style="padding: 5px 10px; border-radius: 8px; border: 1px solid #cbd5e1; background: rgba(241, 245, 249, 0.8); color: #64748b; font-size: 11px; font-weight: 700; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; transition: all 0.2s ease;">
                            <i class="icon-trash-2" style="font-size: 11px;"></i> Delete
                        </button>
                    </div>
                </td>
            </tr>
        `;
    }).join('');

    tbody.querySelectorAll('.btn-registrar-grantee-view').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const idx = parseInt(e.currentTarget.getAttribute('data-index'), 10);
            openGranteeDetailsFromMasterlist(displayItems[idx]);
        });
    });

    tbody.querySelectorAll('.btn-registrar-grantee-delete').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const idx = parseInt(e.currentTarget.getAttribute('data-index'), 10);
            deleteRegistrarGranteeFromMasterlist(displayItems[idx]);
        });
    });

    tbody.querySelectorAll('.annex-clickable-row').forEach(row => {
        row.addEventListener('click', (e) => {
            if (e.target.closest('button')) return;
            const idx = parseInt(row.getAttribute('data-index'), 10);
            openGranteeDetailsFromMasterlist(displayItems[idx]);
        });
    });
}

// ── Scholarship Program & Batch Filter Population & Filtering (Source 2) ──
function populateSuperAdminBatchFilter() {
    const selSch = document.getElementById('filter-superadmin-scholarship');
    const selBatch = document.getElementById('filter-superadmin-batch');
    const termRecords = rawSuperAdminGrantees || [];

    // 1. Populate Scholarship Program dropdown with live counts
    if (selSch) {
        const currentSch = selSch.value || 'All Programs';
        const programCounts = new Map([
            ['CHED TES', { label: 'CHED TES', count: 0 }],
            ['TDP', { label: 'TDP', count: 0 }],
            ['STUFAP', { label: 'STUFAP', count: 0 }]
        ]);

        termRecords.forEach(g => {
            const rawProg = String(g.scholarshipProgram || g.scholarship_type || 'CHED TES').trim();
            const norm = normalizeScholarshipProgramName(rawProg) || 'CHED TES';
            if (!programCounts.has(norm)) {
                programCounts.set(norm, { label: norm === 'CHED TES' ? 'CHED TES' : rawProg, count: 0 });
            }
            programCounts.get(norm).count++;
        });

        selSch.innerHTML = `<option value="All Programs">All Programs${termRecords.length > 0 ? ` (${termRecords.length})` : ''}</option>`;
        let matchedSch = currentSch === 'All Programs';
        Array.from(programCounts.values()).forEach(({ label, count }) => {
            const opt = document.createElement('option');
            opt.value = label;
            opt.textContent = count > 0 ? `${label} (${count})` : label;
            if (currentSch !== 'All Programs' && isScholarshipProgramFilterMatch(label, currentSch)) {
                opt.selected = true;
                matchedSch = true;
            }
            selSch.appendChild(opt);
        });
        if (!matchedSch) selSch.value = 'All Programs';
    }

    // 2. Populate Batch dropdown scoped to active Scholarship Program with live counts
    if (selBatch) {
        const activeSch = selSch ? (selSch.value || 'All Programs') : 'All Programs';
        const currentBatch = selBatch.value || 'All Batches';
        const scopedRecords = termRecords.filter(g => isScholarshipProgramFilterMatch(g.scholarshipProgram || g.scholarship_type || 'CHED TES', activeSch));

        const batchCounts = new Map();
        ['1.1', '1.2', '1.3', '1.4', '1.5', '2.1', '2.2', '2.3', '3.1', '3.2'].forEach(b => batchCounts.set(b, 0));

        scopedRecords.forEach(g => {
            const clean = formatCleanBatchNumber(g.batch || resolveGranteeBatch(g));
            batchCounts.set(clean, (batchCounts.get(clean) || 0) + 1);
        });

        const sortedBatches = Array.from(batchCounts.keys()).sort((a, b) =>
            a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
        );

        selBatch.innerHTML = `<option value="All Batches">All Batches${scopedRecords.length > 0 ? ` (${scopedRecords.length})` : ''}</option>`;
        let matchedBatch = currentBatch === 'All Batches';
        sortedBatches.forEach(b => {
            const count = batchCounts.get(b) || 0;
            const opt = document.createElement('option');
            opt.value = b;
            opt.textContent = count > 0 ? `Batch ${b} (${count})` : `Batch ${b}`;
            if (currentBatch !== 'All Batches' && isBatchFilterExactMatch(b, currentBatch)) {
                opt.selected = true;
                matchedBatch = true;
            }
            selBatch.appendChild(opt);
        });
        if (!matchedBatch) selBatch.value = 'All Batches';
    }
}

function filterSuperAdminGrantees() {
    const filtered = getFilteredAndSortedSuperAdminGrantees();
    renderSuperAdminGranteesTable(filtered);
}

// Search, Program, Batch, Sort & Reset listeners for Super Admin Grantees Table
const searchSAGrantees = document.getElementById('search-superadmin-grantees');
if (searchSAGrantees) {
    searchSAGrantees.addEventListener('input', filterSuperAdminGrantees);
}

const btnClearSAGranteesSearch = document.getElementById('btn-clear-sa-grantees-search');
if (btnClearSAGranteesSearch) {
    btnClearSAGranteesSearch.addEventListener('click', () => {
        if (searchSAGrantees) {
            searchSAGrantees.value = '';
            searchSAGrantees.focus();
        }
        filterSuperAdminGrantees();
    });
}

const filterSAScholarship = document.getElementById('filter-superadmin-scholarship');
if (filterSAScholarship) {
    filterSAScholarship.addEventListener('change', () => {
        populateSuperAdminBatchFilter();
        filterSuperAdminGrantees();
    });
}

const filterSABatch = document.getElementById('filter-superadmin-batch');
if (filterSABatch) {
    filterSABatch.addEventListener('change', filterSuperAdminGrantees);
}

const sortSAGrantees = document.getElementById('sort-superadmin-grantees');
if (sortSAGrantees) {
    sortSAGrantees.addEventListener('change', filterSuperAdminGrantees);
}

const btnResetSAGranteesFilters = document.getElementById('btn-reset-sa-grantees-filters');
if (btnResetSAGranteesFilters) {
    btnResetSAGranteesFilters.addEventListener('click', () => {
        if (searchSAGrantees) searchSAGrantees.value = '';
        if (filterSAScholarship) filterSAScholarship.value = 'All Programs';
        if (filterSABatch) filterSABatch.value = 'All Batches';
        if (sortSAGrantees) sortSAGrantees.value = 'default';
        populateSuperAdminBatchFilter();
        filterSuperAdminGrantees();
    });
}

// Helper: Parse and format any Date representation into standard YYYY-MM-DD
function parseAndFormatDate(raw) {
    if (raw === null || raw === undefined || raw === '') return '';

    // 1. If it's a JavaScript Date object (use local date components to avoid UTC offset shifts)
    if (raw instanceof Date && !isNaN(raw.getTime())) {
        const y = raw.getFullYear();
        const m = String(raw.getMonth() + 1).padStart(2, '0');
        const d = String(raw.getDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
    }

    // 2. If it's an Excel numeric serial date (e.g. 39363 or '39363')
    const num = Number(raw);
    if (!isNaN(num) && num > 1000 && num < 75000) {
        if (typeof XLSX !== 'undefined' && XLSX.SSF && XLSX.SSF.parse_date_code) {
            const dateObj = XLSX.SSF.parse_date_code(num);
            if (dateObj && dateObj.y) {
                const y = dateObj.y;
                const m = String(dateObj.m).padStart(2, '0');
                const d = String(dateObj.d).padStart(2, '0');
                return `${y}-${m}-${d}`;
            }
        }
        // Accurate integer formula without timezone drift
        const totalDays = Math.round(num);
        const adjustedDays = totalDays > 60 ? totalDays - 1 : totalDays;
        const epochDays = adjustedDays - 1;
        const dt = new Date(Date.UTC(1900, 0, 1 + epochDays));
        if (!isNaN(dt.getTime())) {
            const y = dt.getUTCFullYear();
            const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
            const d = String(dt.getUTCDate()).padStart(2, '0');
            return `${y}-${m}-${d}`;
        }
    }

    const s = String(raw).trim();
    if (!s || s.toLowerCase() === 'n/a') return '';

    // 3. If ISO: YYYY-MM-DD or YYYY/MM/DD
    const isoMatch = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
    if (isoMatch) {
        const y = isoMatch[1];
        const m = String(parseInt(isoMatch[2], 10)).padStart(2, '0');
        const d = String(parseInt(isoMatch[3], 10)).padStart(2, '0');
        return `${y}-${m}-${d}`;
    }

    // 4. MM/DD/YYYY or DD/MM/YYYY or MM/DD/YY (including corrupted years like 0003, 0007, 0004)
    const slashMatch = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
    if (slashMatch) {
        let p1 = parseInt(slashMatch[1], 10);
        let p2 = parseInt(slashMatch[2], 10);
        let rawY = parseInt(slashMatch[3], 10);

        let y = rawY;
        if (y < 100) {
            y = (y <= 30 ? 2000 : 1900) + y;
        }

        let m, d;
        if (p1 > 12 && p2 <= 12) {
            // DD/MM/YYYY
            d = String(p1).padStart(2, '0');
            m = String(p2).padStart(2, '0');
        } else {
            // MM/DD/YYYY (standard in Philippine school enrollment records)
            m = String(p1).padStart(2, '0');
            d = String(p2).padStart(2, '0');
        }
        return `${y}-${m}-${d}`;
    }

    // 5. Textual dates with month names (e.g. "October 8, 2007", "8-Oct-2007", "Oct 8 2007")
    const monthMap = {
        jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
        jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
        january: 1, february: 2, march: 3, april: 4, june: 6,
        july: 7, august: 8, september: 9, october: 10, november: 11, december: 12
    };

    const textMatch = s.toLowerCase().match(/([a-z]+)[,\s\-]+(\d{1,2})[,\s\-]+(\d{2,4})/) ||
        s.toLowerCase().match(/(\d{1,2})[,\s\-]+([a-z]+)[,\s\-]+(\d{2,4})/);
    if (textMatch) {
        let monthStr = isNaN(textMatch[1]) ? textMatch[1] : textMatch[2];
        let dayNum = isNaN(textMatch[1]) ? parseInt(textMatch[2], 10) : parseInt(textMatch[1], 10);
        let yearNum = parseInt(textMatch[3], 10);
        if (yearNum < 100) yearNum = (yearNum <= 30 ? 2000 : 1900) + yearNum;
        const prefix = monthStr.substring(0, 3);
        if (monthMap[prefix]) {
            const m = String(monthMap[prefix]).padStart(2, '0');
            const d = String(dayNum).padStart(2, '0');
            return `${yearNum}-${m}-${d}`;
        }
    }

    return s;
}

// Helper: Calculate Age from Date of Birth string or Excel date
function calculateAge(birthdateStr) {
    if (!birthdateStr || birthdateStr === 'N/A') return 'N/A';
    const cleanDate = parseAndFormatDate(birthdateStr);
    if (!cleanDate) return 'N/A';
    const parts = cleanDate.split('-');
    if (parts.length === 3) {
        const y = parseInt(parts[0], 10);
        const m = parseInt(parts[1], 10) - 1;
        const d = parseInt(parts[2], 10);
        const birth = new Date(y, m, d);
        const today = new Date();
        let age = today.getFullYear() - birth.getFullYear();
        const monthDiff = today.getMonth() - birth.getMonth();
        if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < birth.getDate())) {
            age--;
        }
        return (age >= 0 && age < 125) ? String(age) : 'N/A';
    }
    return 'N/A';
}

// ── Render School Student Records Table (Source 2) ──────────────
function renderSchoolStudentsTable(students) {
    const tbody = document.getElementById('tbody-school-students');
    if (!tbody) return;

    if (!students || students.length === 0) {
        const termDesc = (selectedAcademicYear && selectedSemester && selectedAcademicYear !== 'All' && selectedSemester !== 'All')
            ? ` for A.Y. ${selectedAcademicYear} (${selectedSemester})`
            : '';
        tbody.innerHTML = `<tr><td colspan="16" style="text-align: center; padding: 32px; color: var(--text-secondary);">No school student records found${termDesc}.</td></tr>`;
        return;
    }

    tbody.innerHTML = students.map((s) => {
        const family = s.familyDetails || {};
        const uid = s.uid || s.studentNo || s.studentId || s.student_no || s.student_id || s.id || Math.random().toString(36).substring(2);
        const isChecked = selectedSchoolStudentIds.has(uid) ? 'checked' : '';

        // 1. Student No.
        const studentNo = s.studentNo || s.studentId || s.student_no || s.student_id || 'N/A';

        // 2. Full Name
        let fullName = s.fullName || s.full_name || s.name || '';
        if (!fullName) {
            if (s.last_name || s.first_name) {
                fullName = [s.last_name, s.first_name, s.middle_name].filter(Boolean).join(', ');
            } else {
                fullName = 'N/A';
            }
        }

        // Scholarship Name (Enriched from DB)
        const scholarship = s.scholarship || s.scholarshipName || s.scholarship_name || 'TES';

        // 3. Program Name
        const programName = s.programName || s.program_name || s.program || s.course || 'N/A';

        // 4. Year Level
        const yearLevel = s.yearLevel || s.year_level || s.year || 'N/A';

        // 5. Date of Birth
        const rawDob = s.dateOfBirth || s.date_of_birth || s.birthdate || s.birthday || s.dob || '';
        const dob = rawDob ? (parseAndFormatDate(rawDob) || rawDob) : 'N/A';

        // 6. Age
        let age = s.age;
        if (!age || age === 'N/A' || isNaN(age)) {
            age = calculateAge(dob !== 'N/A' ? dob : rawDob);
        }

        // 7. Gender
        const gender = (s.gender || s.sex || '').trim() || 'N/A';

        // 8. Civil Status
        const civilStatus = (s.civilStatus || s.civil_status || s.maritalStatus || family.civilStatus || '').trim() || 'Single';

        // 9. Religion
        const religion = (s.religion || family.religion || '').trim() || 'N/A';

        // 10. Mobile Number
        const mobileNumber = (s.mobileNumber || s.mobile_number || s.contactNumber || s.phone || '').trim() || 'N/A';

        // 11. Email Address
        const emailAddress = (s.emailAddress || s.email_address || s.email || s.authEmail || '').trim() || 'N/A';

        // 12. Father's Full Name
        const fatherFullName = (s.fatherFullName || s.father_full_name || s.fatherName || family.fatherFullName || family.fatherName || '').trim() || 'N/A';

        // 13. Father's Occupation
        const fatherOccupation = (s.fatherOccupation || s.father_occupation || s.fatherEduStatus || family.fatherOccupation || family.fatherEduStatus || '').trim() || 'N/A';

        // 14. Mother's Full Name
        const motherFullName = (s.motherFullName || s.mother_full_name || s.motherName || family.motherFullName || family.motherName || '').trim() || 'N/A';

        // 15. Mother's Occupation
        const motherOccupation = (s.motherOccupation || s.mother_occupation || s.motherEduStatus || family.motherOccupation || family.motherEduStatus || '').trim() || 'N/A';

        return `
            <tr style="border-bottom: 1px solid var(--border-color); vertical-align: middle;">
                <td style="padding: 10px 14px; text-align: center;">
                    <input type="checkbox" class="school-row-checkbox" data-uid="${uid}" ${isChecked} style="width: 15px; height: 15px; accent-color: var(--primary-color); cursor: pointer;">
                </td>
                <td style="padding: 10px 14px; font-size: 12px; color: var(--text-secondary); font-family: monospace; white-space: nowrap;">${studentNo}</td>
                <td style="padding: 10px 14px; font-weight: 600; font-size: 12px; white-space: nowrap; color: var(--text-primary);">${fullName}</td>
                <td style="padding: 10px 14px; font-size: 12px; white-space: nowrap;">${programName}</td>
                <td style="padding: 10px 14px; font-size: 12px; white-space: nowrap; text-align: center;">${yearLevel}</td>
                <td style="padding: 10px 14px; font-size: 12px; white-space: nowrap;">${dob}</td>
                <td style="padding: 10px 14px; font-size: 12px; white-space: nowrap; text-align: center;">${age}</td>
                <td style="padding: 10px 14px; font-size: 12px; white-space: nowrap;">${gender}</td>
                <td style="padding: 10px 14px; font-size: 12px; white-space: nowrap;">${civilStatus}</td>
                <td style="padding: 10px 14px; font-size: 12px; white-space: nowrap;">${religion}</td>
                <td style="padding: 10px 14px; font-size: 12px; white-space: nowrap;">${mobileNumber}</td>
                <td style="padding: 10px 14px; font-size: 12px; white-space: nowrap; color: var(--text-secondary);">${emailAddress}</td>
                <td style="padding: 10px 14px; font-size: 12px; white-space: nowrap;">${fatherFullName}</td>
                <td style="padding: 10px 14px; font-size: 12px; white-space: nowrap;">${fatherOccupation}</td>
                <td style="padding: 10px 14px; font-size: 12px; white-space: nowrap;">${motherFullName}</td>
                <td style="padding: 10px 14px; font-size: 12px; white-space: nowrap;">${motherOccupation}</td>
            </tr>
        `;
    }).join('');

    // Bind row checkboxes
    tbody.querySelectorAll('.school-row-checkbox').forEach(cb => {
        cb.addEventListener('change', (e) => {
            const uid = e.target.dataset.uid;
            if (e.target.checked) selectedSchoolStudentIds.add(uid);
            else selectedSchoolStudentIds.delete(uid);
        });
    });
}

// Search filter for School Students Table
const searchSchoolStudents = document.getElementById('search-school-students');
if (searchSchoolStudents) {
    searchSchoolStudents.addEventListener('input', (e) => {
        const q = e.target.value.toLowerCase().trim();
        if (!q) {
            renderSchoolStudentsTable(rawSchoolStudents);
            return;
        }
        const filtered = rawSchoolStudents.filter(s => {
            const family = s.familyDetails || {};
            const studentNo = (s.studentNo || s.studentId || s.student_no || s.student_id || '').toLowerCase();
            const name = (s.fullName || s.full_name || s.name || `${s.last_name || ''} ${s.first_name || ''}`).toLowerCase();
            const schol = (s.scholarship || s.scholarshipName || s.scholarship_name || '').toLowerCase();
            const prog = (s.programName || s.program_name || s.program || s.course || '').toLowerCase();
            const email = (s.emailAddress || s.email_address || s.email || s.authEmail || '').toLowerCase();
            const father = (s.fatherFullName || s.father_full_name || s.fatherName || family.fatherFullName || family.fatherName || '').toLowerCase();
            const mother = (s.motherFullName || s.mother_full_name || s.motherName || family.motherFullName || family.motherName || '').toLowerCase();
            const religion = (s.religion || family.religion || '').toLowerCase();
            const dob = (s.dateOfBirth || s.date_of_birth || s.birthdate || '').toLowerCase();
            return studentNo.includes(q) || name.includes(q) || schol.includes(q) || prog.includes(q) || email.includes(q) || father.includes(q) || mother.includes(q) || religion.includes(q) || dob.includes(q);
        });
        renderSchoolStudentsTable(filtered);
    });
}

// Select-all checkbox for School Students Table
const selectAllSchool = document.getElementById('school-select-all');
if (selectAllSchool) {
    selectAllSchool.addEventListener('change', (e) => {
        const isChecked = e.target.checked;
        document.querySelectorAll('.school-row-checkbox').forEach(cb => {
            cb.checked = isChecked;
            const uid = cb.dataset.uid;
            if (isChecked && uid) selectedSchoolStudentIds.add(uid);
            else if (uid) selectedSchoolStudentIds.delete(uid);
        });
    });
}

// Toggle Expand / Full Width for School Students Card
const btnToggleExpand = document.getElementById('btn-toggle-school-expand');
const cardSchool = document.getElementById('card-source-school');
const wrapSchoolStudents = document.getElementById('wrap-school-students');
const iconExpand = document.getElementById('icon-school-expand');
const textExpand = document.getElementById('text-school-expand');

if (btnToggleExpand && cardSchool) {
    btnToggleExpand.addEventListener('click', () => {
        isSchoolTableExpanded = !isSchoolTableExpanded;
        if (isSchoolTableExpanded) {
            cardSchool.style.gridColumn = '1 / -1';
            if (wrapSchoolStudents) wrapSchoolStudents.style.maxHeight = '480px';
            if (iconExpand) iconExpand.className = 'icon-minimize-2';
            if (textExpand) textExpand.textContent = 'Collapse';
        } else {
            cardSchool.style.gridColumn = 'auto';
            if (wrapSchoolStudents) wrapSchoolStudents.style.maxHeight = '240px';
            if (iconExpand) iconExpand.className = 'icon-maximize-2';
            if (textExpand) textExpand.textContent = 'Expand';
        }
    });
}

// Download School Student Records Excel Template
const btnDownloadTemplate = document.getElementById('btn-download-school-template');
if (btnDownloadTemplate) {
    btnDownloadTemplate.addEventListener('click', () => {
        downloadSchoolStudentTemplate();
    });
}

function downloadSchoolStudentTemplate() {
    const headers = [
        'Student No.',
        'Full Name',
        'Scholarship',
        'Program Name',
        'Year Level',
        'Date of Birth',
        'Age',
        'Gender',
        'Civil Status',
        'Religion',
        'Mobile Number',
        'Email Address',
        'Father’s Full Name',
        'Father’s Occupation',
        'Mother’s Full Name',
        'Mother’s Occupation'
    ];

    const sampleData = [
        [
            '2024-00101',
            'DELA CRUZ, JUAN PEDRO M.',
            'TES',
            'Bachelor of Science in Information Technology',
            '1st Year',
            '2004-05-15',
            '20',
            'Male',
            'Single',
            'Roman Catholic',
            '09123456789',
            'juan.delacruz@school.edu.ph',
            'Pedro Dela Cruz',
            'Farmer',
            'Maria Dela Cruz',
            'Housewife'
        ],
        [
            '2024-00102',
            'SANTOS, MARIA CLARA S.',
            'TES',
            'Bachelor of Science in Computer Science',
            '2nd Year',
            '2003-08-22',
            '21',
            'Female',
            'Single',
            'Christian',
            '09987654321',
            'maria.santos@school.edu.ph',
            'Roberto Santos',
            'Government Employee',
            'Elena Santos',
            'Public School Teacher'
        ]
    ];

    const wsData = [headers, ...sampleData];
    const ws = XLSX.utils.aoa_to_sheet(wsData);

    ws['!cols'] = [
        { wch: 15 }, // Student No.
        { wch: 28 }, // Full Name
        { wch: 15 }, // Scholarship
        { wch: 35 }, // Program Name
        { wch: 12 }, // Year Level
        { wch: 15 }, // Date of Birth
        { wch: 8 },  // Age
        { wch: 10 }, // Gender
        { wch: 14 }, // Civil Status
        { wch: 18 }, // Religion
        { wch: 16 }, // Mobile Number
        { wch: 28 }, // Email Address
        { wch: 24 }, // Father's Full Name
        { wch: 22 }, // Father's Occupation
        { wch: 24 }, // Mother's Full Name
        { wch: 22 }  // Mother's Occupation
    ];

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'School Student Records');
    XLSX.writeFile(wb, 'School_Student_Records_Template.xlsx');
    if (typeof showToast === 'function') {
        showToast('School Student Records template downloaded!', 'download');
    }
}

// ── 3. School File Upload & Parsing Logic ────────────────────────────
const dropZone = document.getElementById('school-file-dropzone');
const fileInput = document.getElementById('school-file-input');
const uploadPrompt = document.getElementById('school-upload-prompt');
const fileInfo = document.getElementById('school-file-info');
const fileNameDisplay = document.getElementById('school-file-name');
const fileSizeDisplay = document.getElementById('school-file-size');
const btnClearFile = document.getElementById('btn-clear-school-file');

if (dropZone && fileInput) {
    dropZone.addEventListener('click', (e) => {
        if (e.target !== btnClearFile && !btnClearFile?.contains(e.target)) {
            const term = getSelectedSchoolUploadTerm();
            if (!term) return;
            fileInput.click();
        }
    });

    dropZone.addEventListener('dragover', (e) => {
        e.preventDefault();
        dropZone.style.borderColor = '#1E88E5';
        dropZone.style.background = 'rgba(30,136,229,0.06)';
    });

    dropZone.addEventListener('dragleave', (e) => {
        e.preventDefault();
        dropZone.style.borderColor = 'rgba(30,136,229,0.3)';
        dropZone.style.background = 'rgba(30,136,229,0.02)';
    });

    dropZone.addEventListener('drop', (e) => {
        e.preventDefault();
        dropZone.style.borderColor = 'rgba(30,136,229,0.3)';
        dropZone.style.background = 'rgba(30,136,229,0.02)';

        const term = getSelectedSchoolUploadTerm();
        if (!term) return;

        if (e.dataTransfer.files.length > 0) {
            handleSchoolFile(e.dataTransfer.files[0], term);
        }
    });

    fileInput.addEventListener('change', (e) => {
        const term = getSelectedSchoolUploadTerm();
        if (!term) {
            fileInput.value = '';
            return;
        }

        if (e.target.files.length > 0) {
            handleSchoolFile(e.target.files[0], term);
        }
    });
}

if (btnClearFile) {
    btnClearFile.addEventListener('click', async (e) => {
        e.stopPropagation();
        uploadedSchoolFile = null;
        if (fileInput) fileInput.value = '';
        if (uploadPrompt) uploadPrompt.style.display = 'flex';
        if (fileInfo) fileInfo.style.display = 'none';

        // Revert to database students (strictly from school_students) with pagination
        let dbStudents = await fetchAllSchoolStudents();

        let { data: fallbackStudents } = await supabase
            .from('student_grantees')
            .select('*');

        const studentProfileMap = new Map();
        (fallbackStudents || []).forEach(st => {
            const sNo = String(st.student_no || st.studentId || '').trim();
            const sName = String(st.full_name || st.fullName || '').trim().toLowerCase();
            if (sNo) studentProfileMap.set(sNo, st);
            if (sName) studentProfileMap.set(sName, st);
            if (st.uid) studentProfileMap.set(String(st.uid).trim(), st);
            if (st.id) studentProfileMap.set(String(st.id).trim(), st);
        });

        if (dbStudents && dbStudents.length > 0) {
            await autoHealSchoolStudentTerms(dbStudents);
            const filteredSchool = dbStudents.filter(s => {
                return isSchoolStudentInTerm(s, selectedAcademicYear, selectedSemester, studentProfileMap);
            });
            rawSchoolStudents = filteredSchool.map(s => {
                const mapped = mapSchoolStudentRecord(s, studentProfileMap);
                mapped.academicYear = selectedAcademicYear !== 'All' ? selectedAcademicYear : (s.academic_year || '2026-2027');
                mapped.semester = selectedSemester !== 'All' ? selectedSemester : (s.semester || '1st Semester');
                return mapped;
            });
        } else {
            // When table is empty or deleted in Supabase, show strictly empty list
            rawSchoolStudents = [];
        }

        updateSourceCounts();
        renderSchoolStudentsTable(rawSchoolStudents);
        runCrossVerification();
        showToast('Reverted to default school database records.', 'info');
    });
}

async function handleSchoolFile(file, explicitTerm) {
    const chosenTerm = explicitTerm || getSelectedSchoolUploadTerm();
    if (!chosenTerm) {
        if (fileInput) fileInput.value = '';
        return;
    }

    const ext = file.name.split('.').pop().toLowerCase();
    if (ext !== 'xlsx' && ext !== 'xls' && ext !== 'csv') {
        alert('Unsupported file format. Please upload an Excel (.xlsx, .xls) or CSV (.csv) file.');
        showToast('Please upload an Excel (.xlsx, .xls) or CSV (.csv) file.', 'alert-triangle');
        if (fileInput) fileInput.value = '';
        return;
    }

    uploadedSchoolFile = file;
    if (fileNameDisplay) fileNameDisplay.textContent = file.name;
    if (fileSizeDisplay) fileSizeDisplay.textContent = `${(file.size / 1024).toFixed(1)} KB`;

    if (uploadPrompt) uploadPrompt.style.display = 'none';
    if (fileInfo) fileInfo.style.display = 'flex';

    const importTermKey = `${chosenTerm.academicYear}_${chosenTerm.semester}`;
    isImportingSchoolStudents = true;
    try {
        try {
            localStorage.setItem('scholardoc_school_import_in_progress', JSON.stringify({
                termKey: importTermKey,
                startedAt: Date.now()
            }));
        } catch (_) { }

        const parsedStudents = await parseSchoolExcelOrCsv(file);

        if (parsedStudents.length > 0) {
            selectedAcademicYear = chosenTerm.academicYear;
            selectedSemester = chosenTerm.semester;

            // If school_students table in Supabase is currently empty (e.g. cleared before this fresh upload),
            // clear obsolete term mappings from prior deleted data so old semesters do not reappear.
            try {
                const { count: existingRowCount, error: cntErr } = await supabase
                    .from('school_students')
                    .select('student_no', { count: 'exact', head: true });
                if (!cntErr && existingRowCount === 0) {
                    try {
                        await supabase
                            .from('notifications')
                            .delete()
                            .eq('studentId', SCHOOL_TERM_REGISTRY_STUDENT_ID);
                    } catch (_) { }
                    localStorage.removeItem('scholardoc_school_term_students');
                    localStorage.removeItem('scholardoc_school_terms_registry');
                    localStorage.removeItem('scholardoc_school_student_terms');
                    _schoolTermMapRaw = null;
                    _schoolTermMapCache = {};
                    _schoolTermSetsCache.clear();
                    _schoolTermsRegistryRaw = null;
                    _schoolTermsRegistryCache = {};
                    _schoolStudentTermsRaw = null;
                    _schoolStudentTermsCache = {};
                    Object.keys(localStorage).forEach(k => {
                        if (k.startsWith('scholardoc_school_records_')) {
                            try { localStorage.removeItem(k); } catch (_) { }
                        }
                    });
                    await idbClearAllSchoolTermRecords();
                }
            } catch (_) { }

            // Save term association in persistent cache
            saveSchoolStudentTerms(parsedStudents, chosenTerm.academicYear, chosenTerm.semester);

            rawSchoolStudents = parsedStudents.map(s => ({
                ...s,
                academicYear: chosenTerm.academicYear,
                semester: chosenTerm.semester
            }));
            updateSourceCounts();
            renderSchoolStudentsTable(rawSchoolStudents);
            runCrossVerification();

            // Prepare records for database table 'school_students' with deduplication by student_no
            const seenStudentNos = new Set();
            const dbRecords = [];
            parsedStudents.forEach(s => {
                const sNo = String(s.studentNo || s.studentId || '').trim();
                const fName = s.fullName || `${s.last_name || ''} ${s.first_name || ''}`.trim() || 'Unknown';
                if (!sNo || seenStudentNos.has(sNo) || !fName || fName === 'Unknown') return;
                seenStudentNos.add(sNo);

                const ageNum = parseInt(s.age, 10);
                let dob = s.dateOfBirth || s.birthdate || null;
                if (dob) {
                    const match = String(dob).trim().match(/^\d{4}-\d{2}-\d{2}$/);
                    dob = match ? match[0] : null;
                }

                dbRecords.push({
                    student_no: sNo,
                    full_name: fName,
                    program_name: s.programName || s.course || null,
                    year_level: s.yearLevel || s.year || null,
                    date_of_birth: dob,
                    age: !isNaN(ageNum) ? ageNum : null,
                    gender: s.gender || null,
                    civil_status: s.civilStatus || 'Single',
                    religion: s.religion || null,
                    mobile_number: s.mobileNumber || s.phone || null,
                    email_address: s.emailAddress || s.email || null,
                    father_full_name: s.fatherFullName || null,
                    father_occupation: s.fatherOccupation || null,
                    mother_full_name: s.motherFullName || null,
                    mother_occupation: s.motherOccupation || null,
                    academic_year: chosenTerm.academicYear || selectedAcademicYear || '2026-2027',
                    semester: chosenTerm.semester || selectedSemester || '1st Semester',
                    updated_at: new Date().toISOString()
                });
            });

            const importedStudentNos = dbRecords.map(r => r.student_no);
            // Keep local term mapping aligned strictly with deduplicated student_nos stored in school_students
            if (importedStudentNos.length > 0) {
                const updatedMap = { ...getSchoolTermStudentsMap() };
                updatedMap[importTermKey] = importedStudentNos;
                const updatedReg = { ...getSchoolTermsRegistry() };
                const nowIso = new Date().toISOString();
                updatedReg[importTermKey] = {
                    academicYear: chosenTerm.academicYear,
                    semester: chosenTerm.semester,
                    count: importedStudentNos.length,
                    updatedAt: nowIso,
                    explicitlyUploadedAt: nowIso
                };
                persistSchoolTermCaches(updatedMap, updatedReg);
            }

            try {
                // Persist per-term student membership to shared Supabase registry BEFORE batch upserts
                // so Super Admin immediately sees the authoritative term assignment if Realtime fires mid-upload
                if (importedStudentNos.length > 0) {
                    await saveSchoolTermRegistryToSupabase(
                        chosenTerm.academicYear,
                        chosenTerm.semester,
                        importedStudentNos
                    );
                }

                // Upsert in batches of 100
                const batchSize = 100;
                let storedCount = 0;
                for (let i = 0; i < dbRecords.length; i += batchSize) {
                    const batch = dbRecords.slice(i, i + batchSize);
                    let { error: upsertErr } = await supabase
                        .from('school_students')
                        .upsert(batch, { onConflict: 'student_no' });

                    if (upsertErr) {
                        if (upsertErr.code === '42703' || (upsertErr.message && upsertErr.message.includes('column'))) {
                            // academic_year or semester column not yet in Supabase table schema - fallback without them
                            const safeBatch = batch.map(({ academic_year, semester, ...rest }) => rest);
                            const safeRes = await supabase.from('school_students').upsert(safeBatch, { onConflict: 'student_no' });
                            if (safeRes.error) {
                                await supabase.from('school_students').insert(safeBatch);
                            }
                        } else {
                            console.warn('Upsert on school_students failed, attempting fallback insert:', upsertErr);
                            const { error: insertErr } = await supabase
                                .from('school_students')
                                .insert(batch);
                            if (insertErr) {
                                if (insertErr.code === '42703' || (insertErr.message && insertErr.message.includes('column'))) {
                                    const safeBatch = batch.map(({ academic_year, semester, ...rest }) => rest);
                                    await supabase.from('school_students').insert(safeBatch);
                                } else {
                                    console.error('Insert error to school_students:', insertErr);
                                    throw insertErr;
                                }
                            }
                        }
                    }
                    storedCount += batch.length;
                }

                // Sync matching student_grantees with the selected academic year & semester only if not already assigned
                try {
                    const { data: sgList } = await supabase.from('student_grantees').select('id, student_no, full_name, last_name, academic_year, semester');
                    if (sgList && sgList.length > 0) {
                        const sgUpdates = [];
                        rawSchoolStudents.forEach(st => {
                            const stNo = String(st.studentNo || '').trim();
                            const stName = String(st.fullName || '').toLowerCase().trim();
                            const match = sgList.find(sg => {
                                if (stNo && String(sg.student_no || '').trim() === stNo) return true;
                                if (stName && String(sg.full_name || '').toLowerCase().trim() === stName) return true;
                                return false;
                            });
                            if (match && (!match.academic_year || !match.semester)) {
                                sgUpdates.push(supabase.from('student_grantees').update({
                                    academic_year: chosenTerm.academicYear,
                                    academicYear: chosenTerm.academicYear,
                                    semester: chosenTerm.semester,
                                    updated_at: new Date().toISOString()
                                }).eq('id', match.id));
                            }
                        });
                        if (sgUpdates.length > 0) {
                            await Promise.all(sgUpdates);
                        }
                    }
                } catch (_) { }

                // Fetch fresh complete records from school_students to guarantee exact count & state
                const freshDbStudents = await fetchAllSchoolStudents();
                if (freshDbStudents && freshDbStudents.length > 0) {
                    // Anchor the shared Supabase term registry timestamp >= latest server created_at/updated_at
                    // to eliminate any client/server clock skew issues
                    let anchorMs = Date.now();
                    freshDbStudents.forEach(s => {
                        const cMs = s.created_at ? new Date(s.created_at).getTime() : 0;
                        const uMs = s.updated_at ? new Date(s.updated_at).getTime() : 0;
                        if (!isNaN(cMs) && cMs > anchorMs) anchorMs = cMs;
                        if (!isNaN(uMs) && uMs > anchorMs) anchorMs = uMs;
                    });
                    const anchorIso = new Date(anchorMs + 1000).toISOString();
                    if (importedStudentNos.length > 0) {
                        await saveSchoolTermRegistryToSupabase(
                            chosenTerm.academicYear,
                            chosenTerm.semester,
                            importedStudentNos,
                            anchorIso
                        );
                    }

                    let { data: sgData } = await supabase.from('student_grantees').select('*');
                    const studentProfileMap = new Map();
                    (sgData || []).forEach(st => {
                        const sNo = String(st.student_no || st.studentId || '').trim();
                        const sName = String(st.full_name || st.fullName || '').trim().toLowerCase();
                        if (sNo) studentProfileMap.set(sNo, st);
                        if (sName) studentProfileMap.set(sName, st);
                        if (st.uid) studentProfileMap.set(String(st.uid).trim(), st);
                        if (st.id) studentProfileMap.set(String(st.id).trim(), st);
                    });
                    const filteredSchool = freshDbStudents.filter(s => {
                        return isSchoolStudentInTerm(s, chosenTerm.academicYear, chosenTerm.semester, studentProfileMap);
                    });
                    rawSchoolStudents = filteredSchool.map(s => {
                        const mapped = mapSchoolStudentRecord(s, studentProfileMap);
                        mapped.academicYear = chosenTerm.academicYear;
                        mapped.semester = chosenTerm.semester;
                        return mapped;
                    });
                    updateSourceCounts();
                    renderSchoolStudentsTable(rawSchoolStudents);
                    runCrossVerification();
                }

                // Log in audit_logs
                try {
                    await supabase.from('audit_logs').insert([{
                        userName: window.currentAdmin?.username || 'Admin',
                        role: window.currentAdmin?.role || 'Admin',
                        action: `Imported and stored ${storedCount} school student records (${chosenTerm.academicYear} • ${chosenTerm.semester}) from ${file.name} into school_students database`,
                        studentId: 'BATCH_IMPORT'
                    }]);
                } catch (e) {
                    console.warn('Could not write audit log:', e);
                }

                // Log activity notification for Admin (Registrar)
                try {
                    await AdminNotificationService.notifyRecordUpdate({
                        title: 'School Enrollment List Uploaded',
                        message: `Uploaded "${file.name}" with ${storedCount} student records (${chosenTerm.academicYear} • ${chosenTerm.semester}) for Annex 5 cross-matching.`,
                        type: 'success',
                        metadata: { filename: file.name, count: storedCount, academicYear: chosenTerm.academicYear, semester: chosenTerm.semester }
                    });
                } catch (_) { }

                // Notify Super Admin of newly uploaded school student records
                try {
                    await supabase.from('notifications').insert([{
                        studentId: 'superadmin',
                        title: 'New Submission: School Student Records Uploaded',
                        message: `Registrar uploaded "${file.name}" containing ${storedCount} school student records (${chosenTerm.academicYear} • ${chosenTerm.semester}) for scholarship validation.`,
                        type: 'info',
                        isRead: false,
                        timestamp: new Date().toISOString()
                    }]);
                } catch (_) { }

                // Notify open Super Admin / Registrar tabs immediately via BroadcastChannel
                broadcastSchoolStudentsSync(chosenTerm.academicYear, chosenTerm.semester, storedCount);

                showToast(`Loaded and stored ${storedCount} school student records for ${chosenTerm.academicYear} • ${chosenTerm.semester}!`, 'check-circle');
            } catch (dbErr) {
                console.error('Database store error:', dbErr);
                showToast(`Parsed ${parsedStudents.length} records. (Database: ${dbErr.message || 'Check school_students table'})`, 'alert-triangle');
            }
        } else {
            alert('Could not extract student records from the file. Make sure it has student names and IDs.');
        }
    } catch (err) {
        console.error('File parsing error:', err);
        alert('Error parsing school student file: ' + err.message);
    } finally {
        isImportingSchoolStudents = false;
        try { localStorage.removeItem('scholardoc_school_import_in_progress'); } catch (_) { }
    }
}

// Helper: Parse School Students from Excel or CSV
async function parseSchoolExcelOrCsv(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = (e) => {
            try {
                const data = new Uint8Array(e.target.result);
                // Read workbook without cellDates: true to preserve exact serial dates without timezone distortion
                const workbook = XLSX.read(data, { type: 'array' });
                const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
                const rows = XLSX.utils.sheet_to_json(firstSheet, { header: 1, defval: '' });

                const students = [];
                let headerRowIndex = -1;
                const colMap = {};

                // 1. Detect Header Row
                for (let r = 0; r < Math.min(10, rows.length); r++) {
                    const row = rows[r];
                    if (!row || row.length === 0) continue;
                    const normalizedRow = row.map(c => String(c || '').toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/[\.\,\_\-]/g, ' ').replace(/\s+/g, ' ').trim());

                    const hasId = normalizedRow.some(c => c.includes('student no') || c.includes('student id') || c.includes('id number') || c.includes('control no') || c === 'id');
                    const hasName = normalizedRow.some(c => c.includes('full name') || c.includes('student name') || (c.includes('name') && !c.includes('father') && !c.includes('mother')));
                    const hasTemplate = normalizedRow.some(c => c.includes('father') || c.includes('mother') || c.includes('date of birth') || c.includes('program'));

                    if (hasId || hasName || hasTemplate) {
                        headerRowIndex = r;
                        normalizedRow.forEach((col, idx) => {
                            if (!col) return;

                            // 1. Father fields FIRST (before generic 'full name', 'name', or 'status')
                            if (col.includes('father') || col.includes('tatay') || col.includes('ama')) {
                                if (col.includes('occ') || col.includes('work') || col.includes('job') || col.includes('profess') || col.includes('edu') || col.includes('status')) {
                                    colMap.fatherOccupation = idx;
                                } else {
                                    colMap.fatherFullName = idx;
                                }
                            }
                            // 2. Mother fields FIRST (before generic 'full name', 'name', or 'status')
                            else if (col.includes('mother') || col.includes('nanay') || col.includes('ina')) {
                                if (col.includes('occ') || col.includes('work') || col.includes('job') || col.includes('profess') || col.includes('edu') || col.includes('status')) {
                                    colMap.motherOccupation = idx;
                                } else {
                                    colMap.motherFullName = idx;
                                }
                            }
                            // 3. Student Identification
                            else if (col === 'no' || col === 'no.' || col === '#' || col.includes('student no') || col.includes('stud no') || col.includes('student id') || col.includes('student number') || col.includes('id number') || col.includes('id no') || col.includes('control no') || col === 'id' || col === 'student_no' || col === 'student_id') {
                                colMap.studentNo = idx;
                            }
                            // 4. Student Name (strictly non-parent)
                            else if (col.includes('full name') || col.includes('student name') || col.includes('name of student') || col === 'name' || col === 'student' || col === 'student_name') {
                                colMap.fullName = idx;
                            }
                            else if (col.includes('last name') || col.includes('lastname') || col.includes('surname') || col === 'lname') {
                                colMap.lastName = idx;
                            }
                            else if (col.includes('first name') || col.includes('firstname') || col.includes('given name') || col === 'fname') {
                                colMap.firstName = idx;
                            }
                            else if (col.includes('middle name') || col.includes('middlename') || col.includes('middle initial') || col.includes('m i') || col === 'mi' || col === 'mname') {
                                colMap.middleName = idx;
                            }
                            // 5. Academic Program
                            else if (col.includes('program') || col.includes('course') || col.includes('degree') || col.includes('curriculum')) {
                                colMap.programName = idx;
                            }
                            // 6. Year Level
                            else if (col.includes('year level') || col.includes('year') || col.includes('level') || col === 'yr' || col.includes('yr level') || col.startsWith('yr')) {
                                colMap.yearLevel = idx;
                            }
                            // 7. Date of Birth
                            else if (col.includes('date of birth') || col.includes('birth date') || col.includes('birthdate') || col.includes('dob') || col.includes('birthday') || col === 'bday') {
                                colMap.dateOfBirth = idx;
                            }
                            // 8. Age
                            else if (col === 'age' || col.startsWith('age ') || col.endsWith(' age') || col.includes('years old')) {
                                colMap.age = idx;
                            }
                            // 9. Gender / Sex
                            else if (col.includes('gender') || col.includes('sex')) {
                                colMap.gender = idx;
                            }
                            // 10. Civil Status
                            else if (col.includes('civil status') || col.includes('marital status') || col === 'civil_status' || col === 'marital_status' || col.includes('civil')) {
                                colMap.civilStatus = idx;
                            }
                            // 11. Religion
                            else if (col.includes('religion') || col.includes('faith') || col.includes('sect')) {
                                colMap.religion = idx;
                            }
                            // 12. Mobile / Contact
                            else if (col.includes('mobile') || col.includes('contact') || col.includes('phone') || col.includes('cellphone') || col.includes('tel')) {
                                colMap.mobileNumber = idx;
                            }
                            // 13. Email Address
                            else if (col.includes('email') || col.includes('e mail') || col.includes('mail')) {
                                colMap.emailAddress = idx;
                            }
                            // 14. Status
                            else if (col.includes('status') || col.includes('enrollment') || col.includes('remarks')) {
                                colMap.status = idx;
                            }
                            // 15. Scholarship Program / Type
                            else if (col.includes('scholarship') || col.includes('grant') || col === 'scholar' || col === 'scholarship_name') {
                                colMap.scholarship = idx;
                            }
                        });
                        break;
                    }
                }

                // If no header found, but first row has 15 columns matching standard template layout
                if (headerRowIndex === -1 && rows.length > 0 && rows[0].length >= 14) {
                    colMap.studentNo = 0;
                    colMap.fullName = 1;
                    colMap.programName = 2;
                    colMap.yearLevel = 3;
                    colMap.dateOfBirth = 4;
                    colMap.age = 5;
                    colMap.gender = 6;
                    colMap.civilStatus = 7;
                    colMap.religion = 8;
                    colMap.mobileNumber = 9;
                    colMap.emailAddress = 10;
                    colMap.fatherFullName = 11;
                    colMap.fatherOccupation = 12;
                    colMap.motherFullName = 13;
                    colMap.motherOccupation = 14;
                }

                // 2. Parse data rows
                const startRow = headerRowIndex !== -1 ? headerRowIndex + 1 : 0;
                for (let r = startRow; r < rows.length; r++) {
                    const row = rows[r];
                    if (!row || row.length === 0) continue;

                    const rowStr = row.join(' ').toLowerCase();
                    if (rowStr.includes('control no') || rowStr.includes('student no') || (rowStr.includes('last name') && rowStr.includes('first name')) || (rowStr.includes('student no') && rowStr.includes('full name'))) {
                        continue; // Skip any repeated header
                    }

                    if (colMap.studentNo !== undefined || colMap.fullName !== undefined || colMap.lastName !== undefined) {
                        // Header mapped extraction
                        let studentNo = colMap.studentNo !== undefined ? String(row[colMap.studentNo] || '').trim() : '';
                        let fullName = colMap.fullName !== undefined ? String(row[colMap.fullName] || '').trim() : '';
                        let lastName = colMap.lastName !== undefined ? String(row[colMap.lastName] || '').trim() : '';
                        let firstName = colMap.firstName !== undefined ? String(row[colMap.firstName] || '').trim() : '';
                        let mi = colMap.middleName !== undefined ? String(row[colMap.middleName] || '').trim() : '';
                        let programName = colMap.programName !== undefined ? String(row[colMap.programName] || 'BSIT').trim() : 'BSIT';
                        let yearLevel = colMap.yearLevel !== undefined ? String(row[colMap.yearLevel] || '1').trim() : '1';

                        // Date of Birth & Age
                        const rawDob = colMap.dateOfBirth !== undefined ? row[colMap.dateOfBirth] : '';
                        const formattedDob = parseAndFormatDate(rawDob);
                        let ageVal = colMap.age !== undefined ? String(row[colMap.age] || '').trim() : '';
                        if (!ageVal || isNaN(ageVal)) {
                            ageVal = formattedDob ? calculateAge(formattedDob) : '';
                        }

                        let gender = colMap.gender !== undefined ? String(row[colMap.gender] || '').trim() : '';
                        let civilStatus = colMap.civilStatus !== undefined ? String(row[colMap.civilStatus] || 'Single').trim() : 'Single';
                        let religion = colMap.religion !== undefined ? String(row[colMap.religion] || '').trim() : '';
                        let mobileNumber = colMap.mobileNumber !== undefined ? String(row[colMap.mobileNumber] || '').trim() : '';
                        let emailAddress = colMap.emailAddress !== undefined ? String(row[colMap.emailAddress] || '').trim() : '';

                        // Parents information (trim to avoid whitespace-only values)
                        let fatherFullName = colMap.fatherFullName !== undefined ? String(row[colMap.fatherFullName] || '').trim() : '';
                        let fatherOccupation = colMap.fatherOccupation !== undefined ? String(row[colMap.fatherOccupation] || '').trim() : '';
                        let motherFullName = colMap.motherFullName !== undefined ? String(row[colMap.motherFullName] || '').trim() : '';
                        let motherOccupation = colMap.motherOccupation !== undefined ? String(row[colMap.motherOccupation] || '').trim() : '';
                        let status = colMap.status !== undefined ? String(row[colMap.status] || 'Enrolled').trim() : 'Enrolled';
                        let scholarship = colMap.scholarship !== undefined ? String(row[colMap.scholarship] || '').trim() : '';

                        if (!fullName && (lastName || firstName)) {
                            fullName = [lastName, firstName, mi].filter(Boolean).join(', ');
                        }

                        if (!fullName && !studentNo) continue;

                        students.push({
                            studentNo: studentNo,
                            studentId: studentNo,
                            fullName: fullName || `${lastName} ${firstName}`.trim(),
                            first_name: firstName,
                            last_name: lastName,
                            middle_name: mi,
                            scholarship: scholarship || 'TES',
                            scholarshipName: scholarship || 'TES',
                            programName: programName,
                            course: programName,
                            yearLevel: yearLevel,
                            year: yearLevel,
                            dateOfBirth: formattedDob,
                            birthdate: formattedDob,
                            dob: formattedDob,
                            age: ageVal,
                            gender: gender,
                            civilStatus: civilStatus,
                            maritalStatus: civilStatus,
                            religion: religion,
                            mobileNumber: mobileNumber,
                            contactNumber: mobileNumber,
                            phone: mobileNumber,
                            emailAddress: emailAddress,
                            email: emailAddress,
                            authEmail: emailAddress,
                            fatherFullName: fatherFullName,
                            fatherName: fatherFullName,
                            fatherOccupation: fatherOccupation,
                            fatherEduStatus: fatherOccupation,
                            motherFullName: motherFullName,
                            motherName: motherFullName,
                            motherOccupation: motherOccupation,
                            motherEduStatus: motherOccupation,
                            familyDetails: {
                                fatherFullName: fatherFullName,
                                fatherName: fatherFullName,
                                fatherOccupation: fatherOccupation,
                                fatherEduStatus: fatherOccupation,
                                motherFullName: motherFullName,
                                motherName: motherFullName,
                                motherOccupation: motherOccupation,
                                motherEduStatus: motherOccupation,
                                religion: religion,
                                civilStatus: civilStatus
                            },
                            status: status,
                            enrollmentStatus: status
                        });
                    } else {
                        // Heuristic Fallback Extraction
                        const cleanCells = row.map(c => String(c || '').trim()).filter(c => c.length > 0);
                        if (cleanCells.length === 0) continue;

                        let studentNo = '';
                        let fullName = '';
                        let programName = 'BSIT';
                        let yearLevel = '1';
                        let rawDob = '';
                        let ageVal = '';
                        let gender = '';
                        let civilStatus = 'Single';
                        let religion = '';
                        let mobileNumber = '';
                        let emailAddress = '';
                        let fatherFullName = '';
                        let fatherOccupation = '';
                        let motherFullName = '';
                        let motherOccupation = '';
                        let status = 'Enrolled';

                        cleanCells.forEach(cell => {
                            if (/^\d{6,15}$/.test(cell) || /^\d{4}-\d{4,6}$/.test(cell)) {
                                studentNo = cell;
                            } else if (cell.includes('@') && cell.includes('.')) {
                                emailAddress = cell;
                            } else if (cell.toLowerCase() === 'male' || cell.toLowerCase() === 'female') {
                                gender = cell.charAt(0).toUpperCase() + cell.slice(1).toLowerCase();
                            } else if (/^(single|married|widowed|separated)$/i.test(cell)) {
                                civilStatus = cell.charAt(0).toUpperCase() + cell.slice(1).toLowerCase();
                            } else if (/^(09|\+639)\d{9}$/.test(cell.replace(/[-\s]/g, ''))) {
                                mobileNumber = cell;
                            } else if (/^\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}$/.test(cell) || /^\d{4}[\/\-]\d{1,2}[\/\-]\d{1,2}$/.test(cell) || (Number(cell) > 1000 && Number(cell) < 75000)) {
                                rawDob = cell;
                            } else if (/^\d{1,2}$/.test(cell) && parseInt(cell) >= 15 && parseInt(cell) <= 80 && !ageVal) {
                                ageVal = cell;
                            } else if (cell.toLowerCase().includes('enrolled') || cell.toLowerCase().includes('active') || cell.toLowerCase().includes('drop') || cell.toLowerCase().includes('loa') || cell.toLowerCase().includes('graduat') || cell.toLowerCase().includes('waiv')) {
                                status = cell;
                            } else if (cell.toUpperCase().startsWith('BS') || cell.toLowerCase().includes('bachelor') || cell.toLowerCase().includes('tech')) {
                                programName = cell;
                            } else if (/^[1-5]$/.test(cell) || cell.toLowerCase().includes('year')) {
                                yearLevel = cell.replace(/[^0-9]/g, '') || '1';
                            } else if (cell.includes(' ') && cell.length > 4 && !fullName) {
                                fullName = cell;
                            }
                        });

                        if (!fullName && cleanCells.length >= 2) {
                            fullName = cleanCells.slice(0, 2).join(' ');
                        }

                        const formattedDob = parseAndFormatDate(rawDob);
                        const calculatedAge = ageVal || (formattedDob ? calculateAge(formattedDob) : '');

                        if (fullName || studentNo) {
                            students.push({
                                studentNo: studentNo,
                                studentId: studentNo,
                                fullName: fullName || 'N/A',
                                scholarship: 'TES',
                                scholarshipName: 'TES',
                                programName: programName,
                                course: programName,
                                yearLevel: yearLevel,
                                year: yearLevel,
                                dateOfBirth: formattedDob,
                                birthdate: formattedDob,
                                dob: formattedDob,
                                age: calculatedAge,
                                gender: gender,
                                civilStatus: civilStatus,
                                maritalStatus: civilStatus,
                                religion: religion,
                                mobileNumber: mobileNumber,
                                contactNumber: mobileNumber,
                                phone: mobileNumber,
                                emailAddress: emailAddress,
                                email: emailAddress,
                                authEmail: emailAddress,
                                fatherFullName: fatherFullName,
                                fatherName: fatherFullName,
                                fatherOccupation: fatherOccupation,
                                fatherEduStatus: fatherOccupation,
                                motherFullName: motherFullName,
                                motherName: motherFullName,
                                motherOccupation: motherOccupation,
                                motherEduStatus: motherOccupation,
                                familyDetails: {
                                    fatherFullName: fatherFullName,
                                    fatherName: fatherFullName,
                                    fatherOccupation: fatherOccupation,
                                    fatherEduStatus: fatherOccupation,
                                    motherFullName: motherFullName,
                                    motherName: motherFullName,
                                    motherOccupation: motherOccupation,
                                    motherEduStatus: motherOccupation,
                                    religion: religion,
                                    civilStatus: civilStatus
                                },
                                status: status,
                                enrollmentStatus: status
                            });
                        }
                    }
                }
                resolve(students);
            } catch (err) {
                reject(err);
            }
        };
        reader.onerror = reject;
        reader.readAsArrayBuffer(file);
    });
}

// Helper: Parse School Students from PDF
async function parseSchoolPdf(file) {
    if (!window.pdfjsLib) window.pdfjsLib = window['pdfjs-dist/build/pdf'];
    const arrayBuffer = await file.arrayBuffer();
    const pdf = await window.pdfjsLib.getDocument({ data: new Uint8Array(arrayBuffer) }).promise;
    let fullText = '';
    for (let i = 1; i <= pdf.numPages; i++) {
        const page = await pdf.getPage(i);
        const textContent = await page.getTextContent();
        fullText += textContent.items.map(item => item.str).join(' ') + '\n';
    }
    return parseTextLinesToStudents(fullText);
}

// Helper: Parse School Students from DOCX
async function parseSchoolDocx(file) {
    const arrayBuffer = await file.arrayBuffer();
    const result = await window.mammoth.extractRawText({ arrayBuffer });
    return parseTextLinesToStudents(result.value || '');
}

function parseTextLinesToStudents(text) {
    const lines = text.split('\n').map(l => l.trim()).filter(l => l.length > 2);
    const students = [];
    lines.forEach(line => {
        const clean = line.replace(/^[\d\.\-\)\s]+/, '').trim();
        if (clean.length > 4 && !clean.toLowerCase().includes('student name')) {
            const parts = clean.split(/[,\t]+/).map(p => p.trim());
            const fullName = parts.join(' ');
            students.push({
                fullName,
                studentId: '',
                course: 'BSIT',
                year: '1',
                status: 'Enrolled'
            });
        }
    });
    return students;
}

// ── 4. Cross-Verification Engine Execution ──────────────────────────
function runCrossVerification(forceFresh = false) {
    // Clear per-term deleted exclusions only on explicit manual re-verification; otherwise respect deleted records
    if (forceFresh) {
        clearRegistrarDeletedItems(selectedAcademicYear, selectedSemester);
    }
    const deletedInTerm = forceFresh ? [] : getRegistrarDeletedItems(selectedAcademicYear, selectedSemester);
    const filterNotDeleted = (list) => (Array.isArray(list) ? list : []).filter(it => !isItemDeletedInTerm(it, deletedInTerm));

    // Preserve duplicate student records automatically moved to Annex 5 – Form 3 by Super Admin
    const existingDuplicateForm3 = filterNotDeleted(
        (verifiedForm3List || []).filter(item => AnnexSyncService.isExplicitDuplicateForm3Entry(item))
    );

    // If either table is empty or deleted from Supabase, clear local verification results (preserving DB-saved duplicate Form 3 entries)
    if (!rawSuperAdminGrantees || rawSuperAdminGrantees.length === 0 || !rawSchoolStudents || rawSchoolStudents.length === 0) {
        verifiedForm2List = [];
        verifiedForm3List = existingDuplicateForm3;
        needsReviewList = [];
        if (verifiedForm3List.length === 0) {
            clearRegistrarDraftState(selectedAcademicYear, selectedSemester);
            updateSaveStatusBadge('hidden');
        }
        updateKPIMetrics();
        renderForm2Table(verifiedForm2List);
        renderForm3Table(verifiedForm3List);
        renderReviewQueue(needsReviewList);
        return;
    }

    const result = VerificationService.runBatchVerification(rawSuperAdminGrantees, rawSchoolStudents);

    const filteredResultF2 = filterNotDeleted(result.form2List);
    const filteredResultF3 = filterNotDeleted(result.form3List);
    const filteredResultRev = filterNotDeleted(result.needsReviewList);

    // Check if we have previously verified/resolved data in Registrar's local draft or loaded DB state (bypassed if forceFresh)
    const savedSync = forceFresh ? null : getRegistrarDraftState(selectedAcademicYear, selectedSemester);
    if (savedSync && (savedSync.form2List.length > 0 || savedSync.form3List.length > 0)) {
        const resolvedForm2Map = new Map(savedSync.form2List.map(item => [AnnexSyncService.getUniqueKey(item), item]));
        const resolvedForm3Map = new Map(savedSync.form3List.map(item => [AnnexSyncService.getUniqueKey(item), item]));

        const combinedForm2 = [];
        const combinedForm3 = [];
        const remainingReview = [];
        const processedKeys = new Set();

        const allItems = [...filteredResultF2, ...filteredResultF3, ...filteredResultRev];
        for (const item of allItems) {
            const key = AnnexSyncService.getUniqueKey(item);
            if (processedKeys.has(key)) continue;

            const savedF2 = resolvedForm2Map.get(key) || savedSync.form2List.find(s => AnnexSyncService.isSameStudent(s, item));
            const savedF3 = resolvedForm3Map.get(key) || savedSync.form3List.find(s => AnnexSyncService.isSameStudent(s, item));

            if (savedF2) {
                const gL = (item.grantee?.last_name || item.grantee?.lastName || '').trim().toLowerCase();
                const sL = (savedF2.matchedStudent?.lastName || savedF2.matchedStudent?.last_name || '').trim().toLowerCase();
                const isValid = !sL || !gL || gL === sL || gL.includes(sL) || sL.includes(gL) || (VerificationService.levenshteinSimilarity && VerificationService.levenshteinSimilarity(gL, sL) >= 0.75);
                if (isValid) {
                    processedKeys.add(key);
                    processedKeys.add(AnnexSyncService.getUniqueKey(savedF2));
                    combinedForm2.push({ ...item, ...savedF2, classification: 'MATCHED_FORM2', isEnrolled: true });
                } else {
                    processedKeys.add(key);
                    if (item.classification === 'MATCHED_FORM2') combinedForm2.push(item);
                    else if (item.classification === 'INACTIVE_FORM3') combinedForm3.push(item);
                    else remainingReview.push(item);
                }
            } else if (savedF3) {
                processedKeys.add(key);
                processedKeys.add(AnnexSyncService.getUniqueKey(savedF3));
                combinedForm3.push({ ...item, ...savedF3, classification: 'INACTIVE_FORM3', isEnrolled: false });
            } else if (item.classification === 'MATCHED_FORM2') {
                processedKeys.add(key);
                combinedForm2.push(item);
            } else if (item.classification === 'INACTIVE_FORM3') {
                processedKeys.add(key);
                combinedForm3.push(item);
            } else {
                processedKeys.add(key);
                remainingReview.push(item);
            }
        }

        for (const savedItem of savedSync.form2List || []) {
            const key = AnnexSyncService.getUniqueKey(savedItem);
            const alreadyInF2 = combinedForm2.some(c => AnnexSyncService.isSameStudent(c, savedItem));
            const stillExists = rawSuperAdminGrantees.some(g => AnnexSyncService.isSameStudent(savedItem, g));
            if (!alreadyInF2 && stillExists) {
                processedKeys.add(key);
                combinedForm2.push(savedItem);
            }
        }
        for (const savedItem of [...(savedSync.form3List || []), ...existingDuplicateForm3]) {
            const key = AnnexSyncService.getUniqueKey(savedItem);
            const alreadyInF3 = combinedForm3.some(c => AnnexSyncService.isSameStudent(c, savedItem));
            const stillExists = rawSuperAdminGrantees.some(g => AnnexSyncService.isSameStudent(savedItem, g));
            const isExplicitDup = AnnexSyncService.isExplicitDuplicateForm3Entry(savedItem);
            if (!alreadyInF3 && (stillExists || isExplicitDup)) {
                processedKeys.add(key);
                combinedForm3.push(savedItem);
            }
        }

        const deduped = AnnexSyncService.deduplicateLists(
            filterNotDeleted(combinedForm2),
            filterNotDeleted(combinedForm3),
            filterNotDeleted(remainingReview)
        );
        verifiedForm2List = deduped.form2List;
        verifiedForm3List = deduped.form3List;
        needsReviewList = deduped.needsReviewList;
    } else {
        const mergedForm3 = [...filteredResultF3];
        for (const dupItem of existingDuplicateForm3) {
            if (!mergedForm3.some(c => AnnexSyncService.isSameStudent(c, dupItem))) {
                mergedForm3.push(dupItem);
            }
        }
        const deduped = AnnexSyncService.deduplicateLists(filteredResultF2, mergedForm3, filteredResultRev);
        verifiedForm2List = deduped.form2List;
        verifiedForm3List = deduped.form3List;
        needsReviewList = deduped.needsReviewList;
    }

    // Keep working verification state strictly in Registrar's local draft until Registrar explicitly clicks Save
    const currentSig = computeAnnexStateSignature(verifiedForm2List, verifiedForm3List, needsReviewList);
    const matchesSavedDb = Boolean(lastSavedDbSignature && currentSig === lastSavedDbSignature);
    saveRegistrarDraftState({
        form2List: verifiedForm2List,
        form3List: verifiedForm3List,
        needsReviewList: needsReviewList,
        academicYear: selectedAcademicYear,
        semester: selectedSemester,
        markUnsaved: !matchesSavedDb
    });
    if (matchesSavedDb) {
        updateSaveStatusBadge('saved');
    }

    updateKPIMetrics();
    renderForm2Table(verifiedForm2List);
    renderForm3Table(verifiedForm3List);
    renderReviewQueue(needsReviewList);
}

// ── 5. KPI Metrics Updater ──────────────────────────────────────────
function updateKPIMetrics() {
    const total = rawSuperAdminGrantees.length;
    const f2Count = verifiedForm2List.length;
    const f3Count = verifiedForm3List.length;
    const revCount = needsReviewList.length;
    const f2TotalAmount = f2Count * 10000;

    const elTotal = document.getElementById('stat-kpi-total');
    const elF2 = document.getElementById('stat-kpi-form2');
    const elF3 = document.getElementById('stat-kpi-form3');
    const elRev = document.getElementById('stat-kpi-review');

    if (elTotal) elTotal.textContent = total;
    if (elF2) elF2.textContent = f2Count;
    if (elF3) elF3.textContent = f3Count;
    if (elRev) elRev.textContent = revCount;

    const badgeF2 = document.getElementById('badge-form2-count');
    const badgeF3 = document.getElementById('badge-form3-count');
    const badgeRev = document.getElementById('badge-review-count');

    if (badgeF2) badgeF2.textContent = f2Count;
    if (badgeF3) badgeF3.textContent = f3Count;
    if (badgeRev) badgeRev.textContent = revCount;

    const statF2Count = document.getElementById('stat-form2-count');
    const statF2Amt = document.getElementById('stat-form2-amount');
    const statF3Count = document.getElementById('stat-form3-count');

    if (statF2Count) statF2Count.textContent = `${f2Count} Enrolled Grantees`;
    if (statF2Amt) statF2Amt.textContent = `\u20B1${f2TotalAmount.toLocaleString('en-US', { minimumFractionDigits: 2 })} Total Billing`;
    if (statF3Count) statF3Count.textContent = `${f3Count} Not Included Grantees`;
}

// ── Form 2 & Form 3 Selection State & Control Helpers ───────────────
const selectedForm2Keys = new Set();
const selectedForm3Keys = new Set();

function escapeHtmlAttr(val) {
    return String(val || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function updateFormSelectionControls(formType) {
    const isForm2 = formType === 'form2';
    const selectedSet = isForm2 ? selectedForm2Keys : selectedForm3Keys;
    const masterList = isForm2 ? verifiedForm2List : verifiedForm3List;
    const rowSelector = isForm2 ? '.form2-row-checkbox' : '.form3-row-checkbox';
    const selectAllEl = document.getElementById(isForm2 ? 'form2-select-all' : 'form3-select-all');
    const deleteBtn = document.getElementById(isForm2 ? 'btn-delete-selected-form2' : 'btn-delete-selected-form3');
    const deleteLabel = document.getElementById(isForm2 ? 'label-delete-selected-form2' : 'label-delete-selected-form3');

    // Prune any selected keys that are no longer present in the master list
    const validKeys = new Set((masterList || []).map(it => AnnexSyncService.getUniqueKey(it)));
    Array.from(selectedSet).forEach(k => {
        if (!validKeys.has(k)) selectedSet.delete(k);
    });

    const visibleCheckboxes = Array.from(document.querySelectorAll(rowSelector));
    const checkedVisibleCount = visibleCheckboxes.filter(cb => cb.checked).length;

    if (selectAllEl) {
        selectAllEl.checked = visibleCheckboxes.length > 0 && checkedVisibleCount === visibleCheckboxes.length;
        selectAllEl.indeterminate = checkedVisibleCount > 0 && checkedVisibleCount < visibleCheckboxes.length;
        selectAllEl.disabled = visibleCheckboxes.length === 0;
    }

    const totalSelected = selectedSet.size;
    if (deleteLabel) {
        deleteLabel.textContent = totalSelected > 0 ? `Delete Selected (${totalSelected})` : 'Delete Selected';
    }
    if (deleteBtn) {
        if (totalSelected > 0) {
            deleteBtn.disabled = false;
            deleteBtn.style.opacity = '1';
            deleteBtn.style.cursor = 'pointer';
            deleteBtn.style.background = 'linear-gradient(135deg, #ef4444, #dc2626)';
            deleteBtn.style.color = '#ffffff';
            deleteBtn.style.border = 'none';
            deleteBtn.style.boxShadow = '0 2px 8px rgba(239,68,68,0.28)';
        } else {
            deleteBtn.disabled = true;
            deleteBtn.style.opacity = '0.55';
            deleteBtn.style.cursor = 'not-allowed';
            deleteBtn.style.background = 'rgba(239,68,68,0.1)';
            deleteBtn.style.color = '#dc2626';
            deleteBtn.style.border = '1px solid rgba(239,68,68,0.28)';
            deleteBtn.style.boxShadow = 'none';
        }
    }
}

// ── 6. Render Form 2 Table (Enrolled / Eligible Grantees) ───────────
function renderForm2Table(items) {
    const tbody = document.getElementById('tbody-form2');
    if (!tbody) return;

    if (items.length === 0) {
        tbody.innerHTML = `<tr><td colspan="17" style="text-align: center; padding: 36px; color: var(--text-secondary);">No verified enrolled grantees for Form 2.</td></tr>`;
        updateFormSelectionControls('form2');
        return;
    }

    tbody.innerHTML = items.map((item, idx) => {
        const ctrl = String(idx + 1).padStart(5, '0');
        const grantee = item.grantee || {};
        const student = item.matchedStudent || {};
        const rawNameStr = student.fullName || student.full_name || student.name || grantee.name || grantee.fullName || '';
        let name = VerificationService.normalizeName(rawNameStr);
        if (!name.lastName && !name.firstName) {
            const l = (grantee.last_name || grantee.lastName || student.last_name || student.lastName || '').trim();
            const f = (grantee.first_name || grantee.firstName || student.first_name || student.firstName || '').trim();
            const m = (grantee.middle_name || grantee.middleName || student.middle_name || student.middleName || '').trim();
            name = { lastName: l || 'N/A', firstName: f || 'N/A', mi: m ? m.charAt(0).toUpperCase() : '' };
        }
        const sa = AnnexSyncService.extractAuthenticSaNumber(student, grantee);
        const bdate = student.birthdate || student.birthday || '01/01/2000';
        const year = String(student.year || student.scholarYearLevel || student.year_level || grantee.year || grantee.year_level || '1').replace(/[^0-9]/g, '') || '1';
        const email = student.email || student.authEmail || 'N/A';
        const phone = student.contactNumber || student.phone || 'N/A';
        const studentId = student.studentId || student.student_no || student.studentNo || grantee.student_id || grantee.studentNo || 'N/A';
        const degree = student.program_name || student.programName || student.course || grantee.course || grantee.program_name || 'BSIT';
        const itemKey = AnnexSyncService.getUniqueKey(item);
        const safeKey = escapeHtmlAttr(itemKey);
        const isChecked = selectedForm2Keys.has(itemKey) ? 'checked' : '';

        return `
            <tr class="annex-clickable-row" data-index="${idx}" data-key="${safeKey}" style="cursor: pointer;" title="Click to view student details and categorization">
                <td class="annex-checkbox-cell" style="text-align: center; width: 42px;">
                    <input type="checkbox" class="form2-row-checkbox" data-key="${safeKey}" ${isChecked}
                        style="width: 15px; height: 15px; accent-color: var(--primary-color); cursor: pointer;">
                </td>
                <td style="font-weight: 700; color: var(--primary-color);">${ctrl}</td>
                <td><span style="font-weight: 600;">${studentId}</span></td>
                <td><span style="padding: 2px 8px; border-radius: 6px; background: rgba(15,50,96,0.06); font-family: monospace; font-size: 11px;">N/A</span></td>
                <td>${name.lastName}</td>
                <td>${name.firstName}</td>
                <td>${name.mi}</td>
                <td>${(student.gender || 'M').toUpperCase().startsWith('F') ? 'F' : 'M'}</td>
                <td>${bdate}</td>
                <td>${degree}</td>
                <td style="text-align: center;">${year}</td>
                <td><span style="font-size: 11px; color: var(--text-secondary);">${email}</span></td>
                <td><span style="font-size: 11px;">${phone}</span></td>
                <td style="text-align: center;"><span class="badge-batch-pill">${String(grantee.batch || grantee.tes_batch || resolveGranteeBatch(grantee) || '1.2').replace(/^batch\s*/i, '').trim()}</span></td>
                <td style="font-weight: 600; color: #2E7D32;">\u20B110,000.00</td>
                <td style="text-align: center; color: var(--text-secondary);">\u20B10.00</td>
                <td style="font-weight: 700; color: #2E7D32;">\u20B110,000.00</td>
            </tr>
        `;
    }).join('');

    tbody.querySelectorAll('.annex-checkbox-cell').forEach(cell => {
        cell.addEventListener('click', (e) => e.stopPropagation());
    });
    tbody.querySelectorAll('.form2-row-checkbox').forEach(cb => {
        cb.addEventListener('click', (e) => e.stopPropagation());
        cb.addEventListener('change', (e) => {
            const key = e.currentTarget.getAttribute('data-key');
            if (e.currentTarget.checked && key) selectedForm2Keys.add(key);
            else if (key) selectedForm2Keys.delete(key);
            updateFormSelectionControls('form2');
        });
    });

    tbody.querySelectorAll('.annex-clickable-row').forEach(row => {
        row.addEventListener('click', (e) => {
            if (e.target.closest('.annex-checkbox-cell') || e.target.type === 'checkbox') return;
            const idx = parseInt(row.getAttribute('data-index'), 10);
            const clickedItem = items[idx];
            if (clickedItem) {
                openStudentDetailsModal(clickedItem, 'form2', idx);
            }
        });
    });

    updateFormSelectionControls('form2');
}

// ── 7. Render Form 3 Table (Not Included / Special Status) ──────────
function renderForm3Table(items) {
    const tbody = document.getElementById('tbody-form3');
    if (!tbody) return;

    if (items.length === 0) {
        tbody.innerHTML = `<tr><td colspan="13" style="text-align: center; padding: 36px; color: var(--text-secondary);">No Form 3 special status records.</td></tr>`;
        updateFormSelectionControls('form3');
        return;
    }

    tbody.innerHTML = items.map((item, idx) => {
        const ctrl = String(idx + 1).padStart(5, '0');
        const grantee = item.grantee || {};
        const student = item.matchedStudent || {};
        const rawNameStr = student.fullName || student.full_name || student.name || grantee.name || grantee.fullName || '';
        let name = VerificationService.normalizeName(rawNameStr);
        if (!name.lastName && !name.firstName) {
            const l = (grantee.last_name || grantee.lastName || student.last_name || student.lastName || '').trim();
            const f = (grantee.first_name || grantee.firstName || student.first_name || student.firstName || '').trim();
            const m = (grantee.middle_name || grantee.middleName || student.middle_name || student.middleName || '').trim();
            name = { lastName: l || 'N/A', firstName: f || 'N/A', mi: m ? m.charAt(0).toUpperCase() : '' };
        }
        const sa = AnnexSyncService.extractAuthenticSaNumber(student, grantee);
        const cleanForm3Val = (v) => {
            const s = String(v ?? '').trim();
            return (!s || s.toUpperCase() === 'N/A' || s === '--') ? '' : s;
        };
        const bdate = cleanForm3Val(student.birthdate || student.dateOfBirth || student.birthday || grantee.birthdate || grantee.birthday) || 'N/A';
        const rawYear = cleanForm3Val(student.year || student.scholarYearLevel || student.year_level || student.yearLevel || grantee.year || grantee.year_level);
        const year = rawYear ? (rawYear.replace(/[^0-9]/g, '') || rawYear) : 'N/A';
        const studentId = student.studentId || student.student_no || student.studentNo || grantee.student_id || grantee.studentNo || 'N/A';
        const degree = cleanForm3Val(student.program_name || student.programName || student.course || student.degree_program || grantee.course || grantee.program_name || grantee.program) || 'N/A';
        const reason = item.specialStatusReason || 'Not enrolled';
        const remarks = item.remarks || (reason === 'On Leave of Absence (LOA)' ? 'On approved Leave of Absence' : `Categorized: ${reason}`);
        const itemKey = AnnexSyncService.getUniqueKey(item);
        const safeKey = escapeHtmlAttr(itemKey);
        const isChecked = selectedForm3Keys.has(itemKey) ? 'checked' : '';

        let badgeStyle = 'background: rgba(255,152,0,0.12); color: #E65100;';
        if (reason === 'Dropped' || reason === 'Waived' || /duplicate|conflict|already|exist/i.test(reason)) badgeStyle = 'background: rgba(244,67,54,0.12); color: #D32F2F;';
        if (reason === 'Graduated') badgeStyle = 'background: rgba(76,175,80,0.12); color: #2E7D32;';

        return `
            <tr class="annex-clickable-row" data-index="${idx}" data-key="${safeKey}" style="cursor: pointer;" title="Click to view student details and categorization">
                <td class="annex-checkbox-cell" style="text-align: center; width: 42px;">
                    <input type="checkbox" class="form3-row-checkbox" data-key="${safeKey}" ${isChecked}
                        style="width: 15px; height: 15px; accent-color: #FF8F00; cursor: pointer;">
                </td>
                <td style="font-weight: 700; color: #E65100;">${ctrl}</td>
                <td><span style="font-weight: 600;">${studentId}</span></td>
                <td><span style="padding: 2px 8px; border-radius: 6px; background: rgba(255,143,0,0.08); font-family: monospace; font-size: 11px;">${sa}</span></td>
                <td>${name.lastName}</td>
                <td>${name.firstName}</td>
                <td>${name.mi}</td>
                <td>${(student.gender || 'M').toUpperCase().startsWith('F') ? 'F' : 'M'}</td>
                <td>${bdate}</td>
                <td>${degree}</td>
                <td style="text-align: center;">${year}</td>
                <td>
                    <span style="padding: 4px 10px; border-radius: 12px; font-size: 11px; font-weight: 700; ${badgeStyle}">
                        ${reason}
                    </span>
                </td>
                <td style="color: var(--text-secondary); font-size: 11px;">${remarks}</td>
            </tr>
        `;
    }).join('');

    tbody.querySelectorAll('.annex-checkbox-cell').forEach(cell => {
        cell.addEventListener('click', (e) => e.stopPropagation());
    });
    tbody.querySelectorAll('.form3-row-checkbox').forEach(cb => {
        cb.addEventListener('click', (e) => e.stopPropagation());
        cb.addEventListener('change', (e) => {
            const key = e.currentTarget.getAttribute('data-key');
            if (e.currentTarget.checked && key) selectedForm3Keys.add(key);
            else if (key) selectedForm3Keys.delete(key);
            updateFormSelectionControls('form3');
        });
    });

    tbody.querySelectorAll('.annex-clickable-row').forEach(row => {
        row.addEventListener('click', (e) => {
            if (e.target.closest('.annex-checkbox-cell') || e.target.type === 'checkbox') return;
            const idx = parseInt(row.getAttribute('data-index'), 10);
            const clickedItem = items[idx];
            if (clickedItem) {
                openStudentDetailsModal(clickedItem, 'form3', idx);
            }
        });
    });

    updateFormSelectionControls('form3');
}

// ── 8. Render Needs Review Queue ────────────────────────────────────
function renderReviewQueue(items) {
    const container = document.getElementById('review-items-container');
    if (!container) return;

    if (items.length === 0) {
        container.innerHTML = `
            <div style="text-align: center; padding: 48px; background: rgba(16,185,129,0.04); border: 1.5px dashed rgba(16,185,129,0.3); border-radius: 16px;">
                <i class="icon-check-circle-2" style="font-size: 36px; color: #10b981; margin-bottom: 8px;"></i>
                <h4 style="margin: 0 0 4px; font-size: 16px; font-weight: 700; color: #065f46;">All Records Categorized & Verified</h4>
                <p style="margin: 0; font-size: 13px; color: #047857;">All Super Admin scholarship grantees have been successfully verified into Form 2 or Form 3.</p>
            </div>
        `;
        return;
    }

    container.innerHTML = items.map((item, idx) => {
        const grantee = item.grantee;
        const student = item.matchedStudent;
        const confidence = item.confidence;
        const discrepancies = item.discrepancies || [];

        const gLast = (grantee.last_name || grantee.lastName || '').trim();
        const gFirst = (grantee.first_name || grantee.firstName || '').trim();
        const gMiddle = (grantee.middle_name || grantee.middleName || '').trim();
        let granteeName = (grantee.name || grantee.fullName || '').replace(/^,\s*|,\s*$/g, '').trim();
        if (!granteeName || granteeName === ',') {
            if (gLast && gFirst) {
                granteeName = `${gLast}, ${gFirst}${gMiddle ? ' ' + gMiddle : ''}`;
            } else if (gFirst || gLast) {
                granteeName = `${gFirst} ${gLast}`.trim();
            } else {
                granteeName = 'Grantee';
            }
        }

        let studentName = 'No Matching Record in School File';
        if (student) {
            const sLast = (student.last_name || student.lastName || '').trim();
            const sFirst = (student.first_name || student.firstName || '').trim();
            const sMiddle = (student.middle_name || student.middleName || student.middle_initial || '').trim();
            studentName = (student.fullName || student.full_name || student.name || '').replace(/^,\s*|,\s*$/g, '').trim();
            if (!studentName || studentName === ',') {
                if (sLast && sFirst) {
                    studentName = `${sLast}, ${sFirst}${sMiddle ? ' ' + sMiddle : ''}`;
                } else if (sFirst || sLast) {
                    studentName = `${sFirst} ${sLast}`.trim();
                } else {
                    studentName = 'Enrolled Student';
                }
            }
        }

        const granteeId = grantee.student_id || grantee.studentId || grantee.student_no || grantee.studentNo || 'Unassigned';
        const granteeProg = grantee.course || grantee.program || grantee.program_name || 'N/A';
        const studentProg = student ? (student.program_name || student.course || student.program || 'N/A') : 'N/A';

        return `
            <div class="card" style="padding: 18px 22px; border-left: 4px solid #E53935; box-shadow: 0 2px 8px rgba(0,0,0,0.04); display: flex; flex-direction: column; gap: 12px;">
                <div style="display: flex; justify-content: space-between; align-items: flex-start; flex-wrap: wrap; gap: 12px;">
                    <div style="display: flex; align-items: center; gap: 12px;">
                        <span style="font-weight: 800; font-size: 12px; padding: 3px 8px; border-radius: 6px; background: rgba(229,57,53,0.1); color: #E53935;">
                            #${idx + 1}
                        </span>
                        <div>
                            <h4 style="margin: 0; font-size: 15px; font-weight: 700; color: var(--text-primary);">${granteeName}</h4>
                            <p style="margin: 2px 0 0; font-size: 12px; color: var(--text-secondary);">
                                ID: <strong>${granteeId}</strong> • Program: <strong>${granteeProg}</strong> • Batch: <strong>${resolveGranteeBatch(grantee)}</strong>
                            </p>
                        </div>
                    </div>

                    <div style="display: flex; align-items: center; gap: 10px;">
                        <span style="font-size: 12px; font-weight: 700; padding: 4px 10px; border-radius: 12px; background: rgba(229,57,53,0.1); color: #D32F2F;">
                            ${confidence > 0 ? `Match Confidence: ${confidence}%` : '<i class="icon-x-circle" style="font-size: 12px; margin-right: 4px;"></i> Unmatched Record (0%)'}
                        </span>
                    </div>
                </div>

                <!-- Comparison Row -->
                <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 16px; background: rgba(0,0,0,0.02); padding: 12px 16px; border-radius: 10px; font-size: 12px;">
                    <div>
                        <span style="color: var(--text-secondary); font-weight: 600; display: block; margin-bottom: 2px;">Super Admin Grantee List:</span>
                        <div>Name: <strong>${granteeName}</strong></div>
                        <div>Program: <strong>${granteeProg}</strong></div>
                    </div>
                    <div>
                        <span style="color: var(--text-secondary); font-weight: 600; display: block; margin-bottom: 2px;">School Student Masterlist:</span>
                        <div style="${!student ? 'color: #b91c1c; font-style: italic;' : ''}">Name: <strong>${studentName}</strong></div>
                        <div>Status: <span style="font-weight: 700; color: ${item.isEnrolled ? '#2E7D32' : '#E65100'};">${student?.status || student?.enrollmentStatus || 'Not in School File'}</span></div>
                    </div>
                </div>

                <!-- Discrepancy Chips -->
                <div style="display: flex; gap: 8px; flex-wrap: wrap;">
                    ${discrepancies.map(d => `
                        <span style="padding: 3px 10px; border-radius: 8px; background: rgba(229,57,53,0.08); color: #C62828; font-size: 11px; font-weight: 600; display: inline-flex; align-items: center; gap: 4px;">
                            <i class="icon-alert-circle" style="font-size: 12px;"></i> ${d}
                        </span>
                    `).join('')}
                </div>

                <!-- Action Toolbar -->
                <div style="display: flex; justify-content: flex-end; gap: 10px; margin-top: 4px;">
                    <button class="btn-review-approve" data-review-index="${idx}" style="background: linear-gradient(135deg, #10b981, #059669); color: white; border: none; padding: 8px 14px; border-radius: 8px; font-size: 12px; font-weight: 700; cursor: pointer; display: flex; align-items: center; gap: 6px;">
                        <i class="icon-check"></i> Approve to Form 2 (Enrolled)
                    </button>
                    <button class="btn-review-categorize" data-review-index="${idx}" style="background: linear-gradient(135deg, #FF8F00, #F57C00); color: white; border: none; padding: 8px 14px; border-radius: 8px; font-size: 12px; font-weight: 700; cursor: pointer; display: flex; align-items: center; gap: 6px;">
                        <i class="icon-tag"></i> Categorize to Form 3
                    </button>
                </div>
            </div>
        `;
    }).join('');

    document.querySelectorAll('.btn-review-approve').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const idx = parseInt(e.currentTarget.getAttribute('data-review-index'));
            resolveReviewItem(idx, 'form2');
        });
    });

    document.querySelectorAll('.btn-review-categorize').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const idx = parseInt(e.currentTarget.getAttribute('data-review-index'));
            openResolutionModal(idx);
        });
    });

    if (window.lucide) {
        window.lucide.createIcons();
    }
}

// ── 9. Review Resolution Actions ────────────────────────────────────
function normalizeBirthdateForDateInput(rawDate) {
    const s = String(rawDate || '').trim();
    if (!s) return '';
    const upper = s.toUpperCase();
    if (upper === 'N/A' || upper === 'NA' || upper === '--' || upper === '-' || upper === 'NULL' || upper === 'UNDEFINED') {
        return '';
    }
    const isoMatch = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (isoMatch) {
        return `${isoMatch[1]}-${isoMatch[2].padStart(2, '0')}-${isoMatch[3].padStart(2, '0')}`;
    }
    const slashYmd = s.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/);
    if (slashYmd) {
        return `${slashYmd[1]}-${slashYmd[2].padStart(2, '0')}-${slashYmd[3].padStart(2, '0')}`;
    }
    const slashMdy = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (slashMdy) {
        return `${slashMdy[3]}-${slashMdy[1].padStart(2, '0')}-${slashMdy[2].padStart(2, '0')}`;
    }
    const parsed = new Date(s);
    if (!Number.isNaN(parsed.getTime())) {
        const y = parsed.getFullYear();
        const m = String(parsed.getMonth() + 1).padStart(2, '0');
        const d = String(parsed.getDate()).padStart(2, '0');
        if (y >= 1900 && y <= 2100) return `${y}-${m}-${d}`;
    }
    return '';
}

function normalizeSexForReviewInput(rawSex) {
    const s = String(rawSex || '').trim();
    if (!s) return '';
    const upper = s.toUpperCase();
    if (upper === 'N/A' || upper === 'NA' || upper === '--' || upper === '-') return '';
    if (upper.startsWith('F')) return 'Female';
    if (upper.startsWith('M')) return 'Male';
    return '';
}

function normalizeYearLevelForReviewInput(rawYear) {
    const s = String(rawYear || '').trim();
    if (!s) return '';
    const match = s.match(/[1-5]/);
    return match ? match[0] : '';
}

function formatYearLevelDisplayLabel(yearVal) {
    const clean = String(yearVal || '').replace(/[^0-9]/g, '');
    if (!clean) return 'N/A';
    if (clean === '1') return '1st Year';
    if (clean === '2') return '2nd Year';
    if (clean === '3') return '3rd Year';
    if (clean === '4') return '4th Year';
    return `${clean}th Year`;
}

function applyReviewStudentUpdates(item, studentUpdates) {
    if (!item || !studentUpdates || typeof studentUpdates !== 'object') return;
    const sex = String(studentUpdates.sex || '').trim();
    const birthdate = String(studentUpdates.birthdate || '').trim();
    const course = String(studentUpdates.course || '').trim();
    const yearRaw = String(studentUpdates.yearLevel || '').trim();
    const cleanYear = yearRaw ? (yearRaw.replace(/[^0-9]/g, '') || yearRaw) : '';

    if (!item.matchedStudent) {
        item.matchedStudent = {
            fullName: item.grantee?.name || '',
            studentId: item.grantee?.student_id || '',
            birthdate: '',
            course: item.grantee?.course || '',
            program_name: item.grantee?.course || '',
            year: item.grantee?.year || ''
        };
    }

    if (sex) {
        const shortSex = sex.toUpperCase().startsWith('F') ? 'F' : 'M';
        item.matchedStudent.gender = sex;
        item.matchedStudent.sex = shortSex;
        item.matchedStudent.sex_at_birth = shortSex;
        if (item.grantee) {
            item.grantee.gender = sex;
            item.grantee.sex = shortSex;
        }
    }

    item.matchedStudent.birthdate = birthdate;
    item.matchedStudent.birthday = birthdate;
    item.matchedStudent.dateOfBirth = birthdate;
    if (item.grantee) {
        item.grantee.birthdate = birthdate;
        item.grantee.birthday = birthdate;
    }

    item.matchedStudent.course = course;
    item.matchedStudent.program_name = course;
    item.matchedStudent.programName = course;
    item.matchedStudent.degree_program = course;
    if (item.grantee) {
        item.grantee.course = course;
        item.grantee.program = course;
        item.grantee.program_name = course;
    }

    item.matchedStudent.year = cleanYear;
    item.matchedStudent.year_level = cleanYear;
    item.matchedStudent.yearLevel = cleanYear;
    item.matchedStudent.scholarYearLevel = cleanYear;
    if (item.grantee) {
        item.grantee.year = cleanYear;
        item.grantee.year_level = cleanYear;
    }
}

function resolveReviewItem(reviewIndex, targetForm, specialReason = 'Not enrolled', remarks = '', studentUpdates = null) {
    const item = needsReviewList[reviewIndex];
    if (!item) return;

    needsReviewList.splice(reviewIndex, 1);

    if (targetForm === 'form2') {
        item.classification = 'MATCHED_FORM2';
        item.isEnrolled = true;
        if (!item.matchedStudent) {
            item.matchedStudent = {
                fullName: item.grantee?.name || '',
                studentId: item.grantee?.student_id || '',
                course: item.grantee?.course || 'BSIT',
                year: item.grantee?.year || '1',
                status: 'Enrolled'
            };
        } else {
            item.matchedStudent.status = 'Enrolled';
        }
        applyReviewStudentUpdates(item, studentUpdates);
        verifiedForm2List.push(item);
        showToast(`Approved ${item.grantee?.name || 'Grantee'} to Form 2 (Enrolled)`, 'check-circle');
    } else {
        item.classification = 'INACTIVE_FORM3';
        item.isEnrolled = false;
        item.specialStatusReason = specialReason;
        item.remarks = remarks || `Categorized: ${specialReason}`;
        if (!item.matchedStudent) {
            item.matchedStudent = {
                fullName: item.grantee?.name || '',
                studentId: item.grantee?.student_id || '',
                birthdate: '',
                course: item.grantee?.course || '',
                program_name: item.grantee?.course || '',
                year: item.grantee?.year || '',
                status: specialReason
            };
        } else {
            item.matchedStudent.status = specialReason;
        }
        applyReviewStudentUpdates(item, studentUpdates);
        verifiedForm3List.push(item);
        showToast(`Categorized ${item.grantee?.name || 'Grantee'} to Form 3 (${specialReason})`, 'tag');
    }

    // Save locally in Registrar's draft only — do not sync to Supabase or Super Admin until Registrar clicks Save
    const synced = saveRegistrarDraftState({
        form2List: verifiedForm2List,
        form3List: verifiedForm3List,
        needsReviewList: needsReviewList,
        academicYear: selectedAcademicYear,
        semester: selectedSemester,
        markUnsaved: true
    });
    if (synced) {
        verifiedForm2List = synced.form2List;
        verifiedForm3List = synced.form3List;
        needsReviewList = synced.needsReviewList;
    }

    // Audit log entry for resolution
    try {
        const granteeName = item.grantee?.name || `${item.grantee?.last_name || ''}, ${item.grantee?.first_name || ''}`.trim();
        supabase.from('audit_logs').insert([{
            userName: window.currentAdmin?.username || 'Admin',
            role: window.currentAdmin?.role || 'Admin',
            action: `Review Queue: Categorized ${granteeName} to ${targetForm === 'form2' ? 'Form 2 (Enrolled)' : `Form 3 (${specialReason})`}`,
            studentId: item.grantee?.student_id || item.matchedStudent?.studentId || 'N/A'
        }]).then(() => { }).catch(err => console.warn('Could not record audit log:', err));

        // Dispatch activity notification
        AdminNotificationService.notifyRecordUpdate({
            title: 'Review Queue Item Resolved',
            message: `Grantee "${granteeName}" resolved to Annex ${targetForm === 'form2' ? 'Form 2 (Enrolled)' : `Form 3 (${specialReason})`}.`,
            type: targetForm === 'form2' ? 'success' : 'warning',
            metadata: { student: granteeName, form: targetForm, reason: specialReason }
        }).catch(() => { });
    } catch (e) {
        console.warn('Audit log error:', e);
    }

    updateKPIMetrics();
    renderForm2Table(verifiedForm2List);
    renderForm3Table(verifiedForm3List);
    renderReviewQueue(needsReviewList);
}

// ── 10. Resolution & Student Details Modal Handlers ──────────────────
const resModal = document.getElementById('resolution-modal');
const btnCloseRes = document.getElementById('btn-close-resolution');
const btnCancelRes = document.getElementById('btn-cancel-resolution');
const btnConfirmRes = document.getElementById('btn-confirm-resolution');
const btnClassifyForm3 = document.getElementById('btn-classify-form3');
const btnActionForm2 = document.getElementById('btn-action-form2');
const modalTargetLabel = document.getElementById('modal-target-label');
const modalResolutionTitle = document.getElementById('modal-resolution-title');
const modalGranteeName = document.getElementById('modal-grantee-name');
const modalStatusBadge = document.getElementById('modal-status-badge');
const modalStudentId = document.getElementById('modal-student-id');
const modalSaNumber = document.getElementById('modal-sa-number');
const modalProgram = document.getElementById('modal-program');
const modalYearLevel = document.getElementById('modal-year-level');
const modalGender = document.getElementById('modal-gender');
const modalBirthdate = document.getElementById('modal-birthdate');
const modalBatch = document.getElementById('modal-batch');
const modalEmail = document.getElementById('modal-email');
const modalPhone = document.getElementById('modal-phone');
const modalTargetForm = document.getElementById('modal-target-form');
const modalForm3ReasonGroup = document.getElementById('modal-form3-reason-group');
const modalForm3Reason = document.getElementById('modal-form3-reason');
const modalRemarks = document.getElementById('modal-remarks');
const modalReviewStudentFieldsSection = document.getElementById('modal-review-student-fields-section');
const modalReviewInputSex = document.getElementById('modal-review-input-sex');
const modalReviewInputBirthdate = document.getElementById('modal-review-input-birthdate');
const modalReviewInputCourse = document.getElementById('modal-review-input-course');
const modalReviewInputYear = document.getElementById('modal-review-input-year');
const modalReviewCourseSuggestions = document.getElementById('modal-review-course-suggestions');

function populateReviewCourseSuggestions() {
    if (!modalReviewCourseSuggestions) return;
    const defaults = [
        'Bachelor of Science in Information Technology',
        'Bachelor of Science in Food Processing Technology',
        'Bachelor of Technology and Livelihood Education',
        'Bachelor of Technical-Vocational Teacher Education',
        'Bachelor of Science in Computer Science',
        'Bachelor of Science in Electrical Engineering',
        'Bachelor of Science in Civil Engineering',
        'Bachelor of Science in Mechanical Engineering',
        'Bachelor of Science in Business Administration',
        'Bachelor of Science in Hospitality Management',
        'Bachelor of Science in Tourism Management',
        'BSIT',
        'BFPT',
        'BTLED',
        'BTVTED'
    ];
    const seen = new Set();
    const list = [];
    const addUnique = (val) => {
        const clean = String(val || '').trim();
        if (!clean || clean.toUpperCase() === 'N/A' || clean === '--') return;
        const key = clean.toLowerCase();
        if (!seen.has(key)) {
            seen.add(key);
            list.push(clean);
        }
    };
    (rawSchoolStudents || []).forEach(st => {
        addUnique(st.program_name || st.programName || st.course);
    });
    defaults.forEach(addUnique);
    modalReviewCourseSuggestions.innerHTML = list
        .map(c => `<option value="${escapeHtmlAttr(c)}"></option>`)
        .join('');
}

function getReviewStudentUpdatesFromModal() {
    if (!activeResolutionFromReviewQueue) return null;
    return {
        sex: (modalReviewInputSex?.value || '').trim(),
        birthdate: (modalReviewInputBirthdate?.value || '').trim(),
        course: (modalReviewInputCourse?.value || '').trim(),
        yearLevel: (modalReviewInputYear?.value || '').trim()
    };
}

// Keep top Student Details Summary in sync when Registrar edits Review Queue inputs
if (modalReviewInputSex) {
    modalReviewInputSex.addEventListener('change', () => {
        if (activeResolutionFromReviewQueue && modalGender) {
            modalGender.textContent = modalReviewInputSex.value || 'N/A';
        }
    });
}
if (modalReviewInputBirthdate) {
    modalReviewInputBirthdate.addEventListener('change', () => {
        if (activeResolutionFromReviewQueue && modalBirthdate) {
            modalBirthdate.textContent = modalReviewInputBirthdate.value || 'N/A';
        }
    });
}
if (modalReviewInputCourse) {
    modalReviewInputCourse.addEventListener('input', () => {
        if (activeResolutionFromReviewQueue && modalProgram) {
            modalProgram.textContent = modalReviewInputCourse.value.trim() || 'N/A';
        }
    });
}
if (modalReviewInputYear) {
    modalReviewInputYear.addEventListener('change', () => {
        if (activeResolutionFromReviewQueue && modalYearLevel) {
            modalYearLevel.textContent = modalReviewInputYear.value ? formatYearLevelDisplayLabel(modalReviewInputYear.value) : 'N/A';
        }
    });
}

function getItemDisplayName(item) {
    if (!item) return 'Grantee';
    const g = item.grantee || {};
    const s = item.matchedStudent || {};
    const raw = s.fullName || s.full_name || s.name || g.name || g.fullName || '';
    if (raw && !raw.startsWith(',') && !raw.endsWith(',')) return raw;
    const l = (g.last_name || g.lastName || s.last_name || s.lastName || '').trim();
    const f = (g.first_name || g.firstName || s.first_name || s.firstName || '').trim();
    const m = (g.middle_name || g.middleName || s.middle_name || s.middleName || '').trim();
    if (l && f) return `${l}, ${f}${m ? ' ' + m.charAt(0).toUpperCase() + '.' : ''}`;
    return l || f || 'Grantee';
}

function refreshFormTables() {
    const inputF2 = document.getElementById('search-form2');
    const q2 = inputF2 ? inputF2.value.toLowerCase().trim() : '';
    const f2List = q2 ? verifiedForm2List.filter(it => {
        const n = (it.matchedStudent?.fullName || it.grantee?.name || '').toLowerCase();
        const id = (it.matchedStudent?.studentId || it.grantee?.student_id || '').toLowerCase();
        const sa = (it.matchedStudent?.saNumber || it.grantee?.saNumber || '').toLowerCase();
        return n.includes(q2) || id.includes(q2) || sa.includes(q2);
    }) : verifiedForm2List;
    renderForm2Table(f2List);

    const inputF3 = document.getElementById('search-form3');
    const q3 = inputF3 ? inputF3.value.toLowerCase().trim() : '';
    const f3List = q3 ? verifiedForm3List.filter(it => {
        const n = (it.matchedStudent?.fullName || it.grantee?.name || '').toLowerCase();
        const id = (it.matchedStudent?.studentId || it.grantee?.student_id || '').toLowerCase();
        const sa = (it.matchedStudent?.saNumber || it.grantee?.saNumber || '').toLowerCase();
        return n.includes(q3) || id.includes(q3) || sa.includes(q3);
    }) : verifiedForm3List;
    renderForm3Table(f3List);
}

function executeClassifyUnderForm3() {
    const reason = modalForm3Reason ? modalForm3Reason.value : 'Not enrolled';
    const remarks = modalRemarks ? modalRemarks.value.trim() : '';

    if (activeResolutionSource === 'review') {
        const revIdx = needsReviewList.findIndex(x => AnnexSyncService.isSameStudent(x, activeResolutionItem) || AnnexSyncService.getUniqueKey(x) === activeResolutionItemKey);
        const studentUpdates = getReviewStudentUpdatesFromModal();
        resolveReviewItem(revIdx !== -1 ? revIdx : 0, 'form3', reason, remarks, studentUpdates);
        closeResolutionModal();
        return;
    }

    const itemKey = activeResolutionItemKey;
    let item = null;

    // Check if item is in Form 2
    const f2Idx = verifiedForm2List.findIndex(x => AnnexSyncService.getUniqueKey(x) === itemKey || (activeResolutionItem && AnnexSyncService.isSameStudent(x, activeResolutionItem)));
    if (f2Idx !== -1) {
        item = verifiedForm2List[f2Idx];
        verifiedForm2List.splice(f2Idx, 1);
    } else {
        const f3Idx = verifiedForm3List.findIndex(x => AnnexSyncService.getUniqueKey(x) === itemKey || (activeResolutionItem && AnnexSyncService.isSameStudent(x, activeResolutionItem)));
        if (f3Idx !== -1) {
            item = verifiedForm3List[f3Idx];
        } else if (activeResolutionItem) {
            item = { ...activeResolutionItem };
        }
    }

    if (item) {
        item.classification = 'INACTIVE_FORM3';
        item.isEnrolled = false;
        item.specialStatusReason = reason;
        item.remarks = remarks || `Categorized: ${reason}`;
        if (item.matchedStudent) {
            item.matchedStudent.status = reason;
        }

        const existingF3 = verifiedForm3List.findIndex(x => AnnexSyncService.getUniqueKey(x) === itemKey || AnnexSyncService.isSameStudent(x, item));
        if (existingF3 !== -1) {
            verifiedForm3List[existingF3] = item;
        } else {
            verifiedForm3List.push(item);
        }

        // Keep locally in Registrar's draft only — do not sync to Supabase or Super Admin until Registrar clicks Save
        saveRegistrarDraftState({
            form2List: verifiedForm2List,
            form3List: verifiedForm3List,
            needsReviewList: needsReviewList,
            academicYear: selectedAcademicYear,
            semester: selectedSemester,
            markUnsaved: true
        });

        const displayName = getItemDisplayName(item);
        try {
            supabase.from('audit_logs').insert([{
                userName: window.currentAdmin?.username || 'Admin',
                role: window.currentAdmin?.role || 'Admin',
                action: `Classified student ${displayName} under Form 3 (${reason})`,
                studentId: item.grantee?.student_id || item.matchedStudent?.studentId || 'N/A'
            }]).then(() => { }).catch(e => console.warn(e));

            AdminNotificationService.notifyRecordUpdate({
                title: 'Student Classified under Form 3',
                message: `${displayName} has been classified under Form 3 (Status Reason: ${reason}).`,
                type: 'warning',
                metadata: { student: displayName, form: 'form3', reason }
            }).catch(() => { });
        } catch (e) {
            console.warn(e);
        }

        updateKPIMetrics();
        refreshFormTables();
        showToast(`Classified ${displayName} under Form 3 (${reason})`, 'tag');
    }

    closeResolutionModal();
}

function executeReclassifyToForm2() {
    const remarks = modalRemarks ? modalRemarks.value.trim() : '';

    if (activeResolutionSource === 'review') {
        const revIdx = needsReviewList.findIndex(x => AnnexSyncService.isSameStudent(x, activeResolutionItem) || AnnexSyncService.getUniqueKey(x) === activeResolutionItemKey);
        const studentUpdates = getReviewStudentUpdatesFromModal();
        resolveReviewItem(revIdx !== -1 ? revIdx : 0, 'form2', 'Enrolled', remarks, studentUpdates);
        closeResolutionModal();
        return;
    }

    const itemKey = activeResolutionItemKey;
    let item = null;

    const f3Idx = verifiedForm3List.findIndex(x => AnnexSyncService.getUniqueKey(x) === itemKey || (activeResolutionItem && AnnexSyncService.isSameStudent(x, activeResolutionItem)));
    if (f3Idx !== -1) {
        item = verifiedForm3List[f3Idx];
        verifiedForm3List.splice(f3Idx, 1);
    } else {
        const f2Idx = verifiedForm2List.findIndex(x => AnnexSyncService.getUniqueKey(x) === itemKey || (activeResolutionItem && AnnexSyncService.isSameStudent(x, activeResolutionItem)));
        if (f2Idx !== -1) item = verifiedForm2List[f2Idx];
        else if (activeResolutionItem) item = { ...activeResolutionItem };
    }

    if (item) {
        item.classification = 'MATCHED_FORM2';
        item.isEnrolled = true;
        delete item.specialStatusReason;
        item.remarks = remarks;
        if (item.matchedStudent) {
            item.matchedStudent.status = 'Enrolled';
        }

        const existingF2 = verifiedForm2List.findIndex(x => AnnexSyncService.getUniqueKey(x) === itemKey || AnnexSyncService.isSameStudent(x, item));
        if (existingF2 !== -1) {
            verifiedForm2List[existingF2] = item;
        } else {
            verifiedForm2List.push(item);
        }

        // Keep locally in Registrar's draft only — do not sync to Supabase or Super Admin until Registrar clicks Save
        saveRegistrarDraftState({
            form2List: verifiedForm2List,
            form3List: verifiedForm3List,
            needsReviewList: needsReviewList,
            academicYear: selectedAcademicYear,
            semester: selectedSemester,
            markUnsaved: true
        });

        const displayName = getItemDisplayName(item);
        try {
            supabase.from('audit_logs').insert([{
                userName: window.currentAdmin?.username || 'Admin',
                role: window.currentAdmin?.role || 'Admin',
                action: `Reclassified student ${displayName} to Form 2 (Enrolled)`,
                studentId: item.grantee?.student_id || item.matchedStudent?.studentId || 'N/A'
            }]).then(() => { }).catch(e => console.warn(e));

            AdminNotificationService.notifyRecordUpdate({
                title: 'Student Reclassified to Form 2',
                message: `${displayName} has been approved to Annex Form 2 (Enrolled).`,
                type: 'success',
                metadata: { student: displayName, form: 'form2' }
            }).catch(() => { });
        } catch (e) {
            console.warn(e);
        }

        updateKPIMetrics();
        refreshFormTables();
        showToast(`Approved ${displayName} to Form 2 (Enrolled)`, 'check-circle');
    }

    closeResolutionModal();
}

function openStudentDetailsModal(item, source = 'form2', index = -1, options = {}) {
    if (!item) return;
    activeResolutionSource = source;
    activeResolutionItem = item;
    activeResolutionItemKey = AnnexSyncService.getUniqueKey(item);
    activeResolutionFromReviewQueue = Boolean(source === 'review' && options && options.fromReviewQueue === true);

    const grantee = item.grantee || {};
    const student = item.matchedStudent || {};

    // 1. Modal Header Title
    if (modalResolutionTitle) {
        modalResolutionTitle.textContent = source === 'review'
            ? 'Manual Grantee Categorization'
            : 'Student Details & Categorization';
    }

    // 2. Full Name
    const rawNameStr = student.fullName || student.full_name || student.name || grantee.name || grantee.fullName || '';
    let nameObj = VerificationService.normalizeName(rawNameStr);
    if (!nameObj.lastName && !nameObj.firstName) {
        const l = (grantee.last_name || grantee.lastName || student.last_name || student.lastName || '').trim();
        const f = (grantee.first_name || grantee.firstName || student.first_name || student.firstName || '').trim();
        const m = (grantee.middle_name || grantee.middleName || student.middle_name || student.middleName || '').trim();
        nameObj = { lastName: l || 'N/A', firstName: f || 'N/A', mi: m ? m.charAt(0).toUpperCase() : '' };
    }
    const displayName = (nameObj.lastName && nameObj.firstName && nameObj.lastName !== 'N/A')
        ? `${nameObj.lastName}, ${nameObj.firstName}${nameObj.mi ? ' ' + nameObj.mi + '.' : ''}`
        : (rawNameStr || 'Student Grantee');

    if (modalGranteeName) modalGranteeName.textContent = displayName;

    // 3. Student ID
    const studentId = student.studentId || student.student_no || student.studentNo || grantee.student_id || grantee.studentNo || grantee.studentId || 'N/A';
    if (modalStudentId) modalStudentId.textContent = studentId;

    // 4. TES SA Number
    const sa = AnnexSyncService.extractAuthenticSaNumber(student, grantee);
    if (modalSaNumber) modalSaNumber.textContent = sa;

    // 5. Degree Program
    const rawDegreeModal = String(student.program_name || student.programName || student.course || student.degree_program || grantee.course || grantee.program_name || grantee.program || '').trim();
    const degree = (source === 'form3' || source === 'review')
        ? ((rawDegreeModal && rawDegreeModal.toUpperCase() !== 'N/A' && rawDegreeModal !== '--') ? rawDegreeModal : 'N/A')
        : (rawDegreeModal || 'BSIT');
    if (modalProgram) modalProgram.textContent = degree;

    // 6. Year Level
    const rawYearModal = String(student.year || student.scholarYearLevel || student.year_level || student.yearLevel || grantee.year || grantee.year_level || '').replace(/[^0-9]/g, '');
    const yearFormatted = (source === 'form3' || source === 'review')
        ? (rawYearModal ? formatYearLevelDisplayLabel(rawYearModal) : 'N/A')
        : formatYearLevelDisplayLabel(rawYearModal || '1');
    if (modalYearLevel) modalYearLevel.textContent = yearFormatted;

    // 7. Sex / Gender
    const rawGender = student.gender || student.sex || grantee.gender || grantee.sex || 'M';
    const genderFormatted = rawGender.toUpperCase().startsWith('F') ? 'Female' : 'Male';
    if (modalGender) modalGender.textContent = genderFormatted;

    // 8. Birthdate
    const rawBdateModal = String(student.birthdate || student.dateOfBirth || student.birthday || grantee.birthdate || grantee.birthday || '').trim();
    const bdate = (source === 'form3' || source === 'review')
        ? ((rawBdateModal && rawBdateModal.toUpperCase() !== 'N/A' && rawBdateModal !== '--') ? rawBdateModal : 'N/A')
        : (rawBdateModal || 'N/A');
    if (modalBirthdate) modalBirthdate.textContent = bdate;

    // 9. Batch
    const batch = resolveGranteeBatch(grantee);
    if (modalBatch) modalBatch.textContent = batch || 'Batch 1.2';

    // 10. Email & Phone
    const email = student.email || student.authEmail || grantee.email || 'N/A';
    if (modalEmail) modalEmail.textContent = email;
    const phone = student.contactNumber || student.phone || grantee.phone || grantee.mobile || 'N/A';
    if (modalPhone) modalPhone.textContent = phone;

    // 11. Status Badge
    if (modalStatusBadge) {
        if (source === 'form2') {
            modalStatusBadge.textContent = 'Form 2 – Enrolled (\u20B110,000.00)';
            modalStatusBadge.style.background = 'rgba(16, 185, 129, 0.12)';
            modalStatusBadge.style.color = '#059669';
        } else if (source === 'form3') {
            const r = item.specialStatusReason || 'Not enrolled';
            modalStatusBadge.textContent = `Form 3 – ${r}`;
            modalStatusBadge.style.background = 'rgba(255, 152, 0, 0.12)';
            modalStatusBadge.style.color = '#E65100';
        } else {
            modalStatusBadge.textContent = 'Pending Review Queue';
            modalStatusBadge.style.background = 'rgba(229, 57, 53, 0.12)';
            modalStatusBadge.style.color = '#D32F2F';
        }
    }

    // 11b. Needs Review Queue ONLY: Show & pre-fill editable Sex, Birthdate, Course, Year Level inputs
    if (modalReviewStudentFieldsSection) {
        if (activeResolutionFromReviewQueue) {
            modalReviewStudentFieldsSection.style.display = 'flex';
            populateReviewCourseSuggestions();

            const rawSexInput = student.gender || student.sex || student.sex_at_birth || grantee.gender || grantee.sex || '';
            const prefilledSex = normalizeSexForReviewInput(rawSexInput);
            if (modalReviewInputSex) modalReviewInputSex.value = prefilledSex;
            if (modalGender && !prefilledSex) modalGender.textContent = 'N/A';

            const rawBdateInput = student.birthdate || student.dateOfBirth || student.birthday || grantee.birthdate || grantee.birthday || '';
            const prefilledBdate = normalizeBirthdateForDateInput(rawBdateInput);
            if (modalReviewInputBirthdate) modalReviewInputBirthdate.value = prefilledBdate;

            const rawCourseInput = String(student.program_name || student.programName || student.course || student.degree_program || grantee.course || grantee.program_name || grantee.program || '').trim();
            const cleanCourseInput = (rawCourseInput.toUpperCase() === 'N/A' || rawCourseInput === '--') ? '' : rawCourseInput;
            if (modalReviewInputCourse) modalReviewInputCourse.value = cleanCourseInput;
            if (modalProgram && !cleanCourseInput) modalProgram.textContent = 'N/A';

            const rawYearInput = student.year || student.scholarYearLevel || student.year_level || student.yearLevel || grantee.year || grantee.year_level || '';
            const prefilledYear = normalizeYearLevelForReviewInput(rawYearInput);
            if (modalReviewInputYear) modalReviewInputYear.value = prefilledYear;
        } else {
            modalReviewStudentFieldsSection.style.display = 'none';
        }
    }

    // 12. Controls initial values & Actions visibility
    const targetFormValue = source === 'form2' ? 'form2' : 'form3';
    if (modalTargetForm) modalTargetForm.value = targetFormValue;

    if (modalTargetLabel) {
        if (targetFormValue === 'form2') {
            modalTargetLabel.textContent = 'Form 2 (Enrolled)';
            modalTargetLabel.style.color = '#10b981';
        } else {
            modalTargetLabel.textContent = 'Form 3 (Not Included)';
            modalTargetLabel.style.color = '#E65100';
        }
    }

    if (modalForm3Reason) {
        const desiredReason = item.specialStatusReason || 'Not enrolled';
        const hasOption = Array.from(modalForm3Reason.options).some(opt => opt.value === desiredReason);
        if (!hasOption && desiredReason) {
            const dynOpt = document.createElement('option');
            dynOpt.value = desiredReason;
            dynOpt.textContent = desiredReason;
            modalForm3Reason.appendChild(dynOpt);
        }
        modalForm3Reason.value = desiredReason;
    }
    if (modalRemarks) {
        modalRemarks.value = item.remarks || '';
    }

    // Configure action buttons according to source
    if (source === 'form2') {
        if (btnClassifyForm3) btnClassifyForm3.style.display = 'inline-flex';
        if (btnActionForm2) btnActionForm2.style.display = 'none';
        if (btnConfirmRes) btnConfirmRes.textContent = 'Save Changes';
    } else if (source === 'form3') {
        if (btnClassifyForm3) btnClassifyForm3.style.display = 'none';
        if (btnActionForm2) btnActionForm2.style.display = 'inline-flex';
        if (btnConfirmRes) btnConfirmRes.textContent = 'Update Form 3';
    } else {
        if (btnClassifyForm3) btnClassifyForm3.style.display = 'inline-flex';
        if (btnActionForm2) btnActionForm2.style.display = 'inline-flex';
        if (btnConfirmRes) btnConfirmRes.textContent = 'Save & Categorize';
    }

    if (resModal) resModal.style.display = 'flex';
}

function openResolutionModal(reviewIndex) {
    const item = needsReviewList[reviewIndex];
    if (!item) return;
    openStudentDetailsModal(item, 'review', reviewIndex, { fromReviewQueue: true });
}

function closeResolutionModal() {
    activeResolutionItem = null;
    activeResolutionSource = null;
    activeResolutionItemKey = null;
    activeResolutionFromReviewQueue = false;
    if (modalReviewStudentFieldsSection) modalReviewStudentFieldsSection.style.display = 'none';
    if (resModal) resModal.style.display = 'none';
}

if (btnCloseRes) btnCloseRes.addEventListener('click', closeResolutionModal);
if (btnCancelRes) btnCancelRes.addEventListener('click', closeResolutionModal);
if (resModal) {
    resModal.addEventListener('click', (e) => {
        if (e.target === resModal) closeResolutionModal();
    });
}

if (modalTargetForm) {
    modalTargetForm.addEventListener('change', (e) => {
        const val = e.target.value;
        if (modalTargetLabel) {
            modalTargetLabel.textContent = val === 'form2' ? 'Form 2 (Enrolled)' : 'Form 3 (Not Included)';
            modalTargetLabel.style.color = val === 'form2' ? '#10b981' : '#E65100';
        }
        if (val === 'form3') {
            if (btnClassifyForm3) btnClassifyForm3.style.display = 'inline-flex';
            if (btnActionForm2) btnActionForm2.style.display = 'none';
        } else {
            if (btnClassifyForm3) btnClassifyForm3.style.display = 'none';
            if (btnActionForm2) btnActionForm2.style.display = 'inline-flex';
        }
    });
}

// Action: Classify student under Form 3
if (btnClassifyForm3) {
    btnClassifyForm3.addEventListener('click', () => {
        executeClassifyUnderForm3();
    });
}

// Action: Reclassify student to Form 2 (Enrolled)
if (btnActionForm2) {
    btnActionForm2.addEventListener('click', () => {
        executeReclassifyToForm2();
    });
}

// Action: Confirm / Save Changes
if (btnConfirmRes) {
    btnConfirmRes.addEventListener('click', () => {
        const targetForm = modalTargetForm ? modalTargetForm.value : 'form2';
        if (targetForm === 'form3') {
            executeClassifyUnderForm3();
        } else if (activeResolutionSource === 'form3' || activeResolutionSource === 'review') {
            executeReclassifyToForm2();
        } else {
            // Stay in Form 2, update remarks
            const itemKey = activeResolutionItemKey;
            const idx = verifiedForm2List.findIndex(x => AnnexSyncService.getUniqueKey(x) === itemKey || (activeResolutionItem && AnnexSyncService.isSameStudent(x, activeResolutionItem)));
            if (idx !== -1) {
                const item = verifiedForm2List[idx];
                item.remarks = modalRemarks ? modalRemarks.value.trim() : '';
                saveRegistrarDraftState({
                    form2List: verifiedForm2List,
                    form3List: verifiedForm3List,
                    needsReviewList: needsReviewList,
                    academicYear: selectedAcademicYear,
                    semester: selectedSemester,
                    markUnsaved: true
                });
                refreshFormTables();
                showToast(`Updated details for ${getItemDisplayName(item)}`, 'check-circle');
            }
            closeResolutionModal();
        }
    });
}

// Auto Resolve All to Form 3
const btnAutoResolveAll = document.getElementById('btn-auto-resolve-all');
if (btnAutoResolveAll) {
    btnAutoResolveAll.addEventListener('click', () => {
        if (needsReviewList.length === 0) {
            showToast('Review queue is already empty.', 'info');
            return;
        }
        const count = needsReviewList.length;
        while (needsReviewList.length > 0) {
            const item = needsReviewList.shift();
            item.classification = 'INACTIVE_FORM3';
            item.isEnrolled = false;
            item.specialStatusReason = 'Not enrolled';
            item.remarks = 'Batch categorized to Form 3 by Admin';
            if (!item.matchedStudent) {
                item.matchedStudent = {
                    fullName: item.grantee?.name || '',
                    studentId: item.grantee?.student_id || '',
                    birthdate: '',
                    course: item.grantee?.course || '',
                    program_name: item.grantee?.course || '',
                    year: item.grantee?.year || '',
                    status: 'Not enrolled'
                };
            } else {
                item.matchedStudent.status = 'Not enrolled';
            }
            verifiedForm3List.push(item);
        }

        const synced = saveRegistrarDraftState({
            form2List: verifiedForm2List,
            form3List: verifiedForm3List,
            needsReviewList: needsReviewList,
            academicYear: selectedAcademicYear,
            semester: selectedSemester,
            markUnsaved: true
        });
        if (synced) {
            verifiedForm2List = synced.form2List;
            verifiedForm3List = synced.form3List;
            needsReviewList = synced.needsReviewList;
        }

        try {
            supabase.from('audit_logs').insert([{
                userName: window.currentAdmin?.username || 'Admin',
                role: window.currentAdmin?.role || 'Admin',
                action: `Review Queue: Batch categorized ${count} grantees to Form 3 (Not enrolled)`,
                studentId: 'BATCH_RESOLVE'
            }]).then(() => { }).catch(e => console.warn(e));

            // Log activity notification for Admin
            AdminNotificationService.notifyRecordUpdate({
                title: 'Bulk Review Items Auto-Resolved',
                message: `Auto-resolved ${count} review queue grantees to Annex Form 3 (Reason: Not Enrolled).`,
                type: 'warning',
                metadata: { count, form: 'Form 3' }
            }).catch(() => { });
        } catch (_) { }

        updateKPIMetrics();
        renderForm2Table(verifiedForm2List);
        renderForm3Table(verifiedForm3List);
        renderReviewQueue(needsReviewList);
        showToast(`Auto-categorized ${count} records to Form 3`, 'check-circle');
    });
}

// ── Save & Sync Completed Annex 5 Transaction to Super Admin ─────────
let isSavingAnnexTransaction = false;

async function saveAnnexTransaction() {
    if (isSavingAnnexTransaction) return;

    const targetAy = selectedAcademicYear;
    const targetSem = selectedSemester;
    if (!targetAy || targetAy === 'All' || !targetSem || targetSem === 'All') {
        showToast('Please select a specific Academic Year and Semester before saving.', 'alert-triangle');
        return;
    }

    // Require completing the Needs Review Queue before committing and syncing the transaction to Super Admin
    if (Array.isArray(needsReviewList) && needsReviewList.length > 0) {
        if (typeof activateTab === 'function' && tabBtnRev && tabPaneRev) {
            activateTab(tabBtnRev, tabPaneRev);
        }
        showToast(
            `Please categorize all ${needsReviewList.length} pending item(s) in the Needs Review Queue to complete the transaction before saving.`,
            'alert-triangle'
        );
        return;
    }

    const btnSave = document.getElementById('btn-save-annex-transaction');

    isSavingAnnexTransaction = true;
    suppressAnnexRealtimeUntil = Date.now() + 5000;

    if (btnSave) {
        btnSave.disabled = true;
        btnSave.style.opacity = '0.75';
        btnSave.innerHTML = '<i class="icon-loader" style="font-size: 15px; animation: spin 1s linear infinite;"></i> Saving...';
    }

    try {
        const tagWithActiveTerm = (list) => (Array.isArray(list) ? list : []).map(item => {
            if (!item) return item;
            const tagged = {
                ...item,
                academic_year: targetAy,
                semester: targetSem
            };
            if (tagged.grantee) {
                tagged.grantee = { ...tagged.grantee, academic_year: targetAy, semester: targetSem };
            }
            if (tagged.matchedStudent) {
                tagged.matchedStudent = { ...tagged.matchedStudent, academic_year: targetAy, semester: targetSem };
            }
            return tagged;
        });

        const deduped = AnnexSyncService.deduplicateLists(
            tagWithActiveTerm(verifiedForm2List),
            tagWithActiveTerm(verifiedForm3List),
            needsReviewList
        );
        verifiedForm2List = deduped.form2List || [];
        verifiedForm3List = deduped.form3List || [];
        needsReviewList = deduped.needsReviewList || [];

        // 1. Commit verified Form 2 & Form 3 lists directly to Supabase (including emptied lists)
        const dbRes = await AnnexSyncService.saveToSupabase({
            form2List: verifiedForm2List,
            form3List: verifiedForm3List,
            academicYear: targetAy,
            semester: targetSem,
            allowEmptyForm2: true,
            allowEmptyForm3: true
        });
        suppressAnnexRealtimeUntil = Date.now() + 3000;

        if (!dbRes || !dbRes.success) {
            throw new Error(dbRes?.error || 'Failed to persist Annex 5 records to Supabase.');
        }

        // Update Registrar local saved snapshot & draft state
        lastSavedDbSignature = computeAnnexStateSignature(verifiedForm2List, verifiedForm3List, []);
        saveRegistrarDraftState({
            form2List: verifiedForm2List,
            form3List: verifiedForm3List,
            needsReviewList: [],
            academicYear: targetAy,
            semester: targetSem,
            markUnsaved: false
        });

        // 2. Broadcast committed transaction to Super Admin (localStorage, BroadcastChannel, CustomEvent)
        const actorName = window.currentAdmin?.username || 'Registrar';
        const savedPayload = AnnexSyncService.saveVerifiedData({
            form2List: verifiedForm2List,
            form3List: verifiedForm3List,
            needsReviewList: [],
            updatedBy: `${actorName} (Saved)`,
            syncToDb: false,
            academicYear: targetAy,
            semester: targetSem
        });
        if (savedPayload) {
            verifiedForm2List = savedPayload.form2List || [];
            verifiedForm3List = savedPayload.form3List || [];
            needsReviewList = savedPayload.needsReviewList || [];
        }

        const f2Count = verifiedForm2List.length;
        const f3Count = verifiedForm3List.length;
        const revCount = needsReviewList.length;
        const termSummary = `${targetAy} • ${targetSem}`;

        // 3. Log audit trail & notify Super Admin (also triggers cross-browser Realtime sync in Super Admin)
        try {
            await supabase.from('audit_logs').insert([{
                userName: actorName,
                role: window.currentAdmin?.role || 'Registrar',
                action: `Saved and synced Annex 5 transaction (${termSummary}): ${f2Count} Form 2, ${f3Count} Form 3${revCount > 0 ? `, ${revCount} pending review` : ''}`,
                studentId: 'ANNEX5_SAVE_SYNC'
            }]);
        } catch (auditErr) {
            console.warn('Could not write Annex 5 save audit log:', auditErr);
        }

        try {
            await AdminNotificationService.notifyRecordUpdate({
                title: 'Annex 5 Verification Saved',
                message: `Saved ${f2Count} Form 2 and ${f3Count} Form 3 record(s) for ${termSummary} and synchronized with Super Admin.`,
                type: 'success',
                metadata: { academicYear: targetAy, semester: targetSem, form2Count: f2Count, form3Count: f3Count, reviewCount: revCount }
            });
        } catch (_) { }

        try {
            await supabase.from('notifications').insert([{
                studentId: 'superadmin',
                title: 'Annex 5 Verification Saved by Registrar',
                message: `Registrar saved Annex 5 verification for ${termSummary}: ${f2Count} Form 2 enrolled grantee(s) and ${f3Count} Form 3 record(s).`,
                type: 'success',
                isRead: false,
                timestamp: new Date().toISOString()
            }]);
        } catch (notifErr) {
            console.warn('Could not notify Super Admin of Annex 5 save:', notifErr);
        }

        // 4. Refresh UI & update Saved status indicator
        updateKPIMetrics();
        renderForm2Table(verifiedForm2List);
        renderForm3Table(verifiedForm3List);
        renderReviewQueue(needsReviewList);

        updateSaveStatusBadge('saved', Date.now());
        showToast(`Saved ${f2Count} Form 2 and ${f3Count} Form 3 record(s) and synced to Super Admin!`, 'check-circle');
    } catch (err) {
        console.error('Error saving Annex 5 transaction:', err);
        showToast('Failed to save changes: ' + (err.message || err), 'alert-triangle');
    } finally {
        isSavingAnnexTransaction = false;
        if (btnSave) {
            btnSave.disabled = false;
            btnSave.style.opacity = '1';
            btnSave.innerHTML = '<i class="icon-check-circle" style="font-size: 15px;"></i> Save';
        }
    }
}

const btnSaveAnnexTransaction = document.getElementById('btn-save-annex-transaction');
if (btnSaveAnnexTransaction) {
    btnSaveAnnexTransaction.addEventListener('click', saveAnnexTransaction);
}
window.saveAnnexTransaction = saveAnnexTransaction;

// ── 11. Tab Switching Navigation ────────────────────────────────────
const tabBtnRev = document.getElementById('tab-btn-review');
const tabBtn2 = document.getElementById('tab-btn-form2');
const tabBtn3 = document.getElementById('tab-btn-form3');

const tabPaneRev = document.getElementById('tab-pane-review');
const tabPane2 = document.getElementById('tab-pane-form2');
const tabPane3 = document.getElementById('tab-pane-form3');

function activateTab(activeBtn, activePane) {
    [tabBtnRev, tabBtn2, tabBtn3].forEach(b => b && b.classList.remove('active'));
    [tabPaneRev, tabPane2, tabPane3].forEach(p => p && (p.style.display = 'none'));

    if (activeBtn) activeBtn.classList.add('active');
    if (activePane) activePane.style.display = 'block';
}

if (tabBtnRev) tabBtnRev.addEventListener('click', () => activateTab(tabBtnRev, tabPaneRev));
if (tabBtn2) tabBtn2.addEventListener('click', () => activateTab(tabBtn2, tabPane2));
if (tabBtn3) tabBtn3.addEventListener('click', () => activateTab(tabBtn3, tabPane3));

window.activateAnnexTab = activateTab;

// Check if tab or section requested via notification navigation
if (window.requestedAnnexTab) {
    const rTab = window.requestedAnnexTab;
    window.requestedAnnexTab = null;
    if (rTab === 'form2' && tabBtn2 && tabPane2) activateTab(tabBtn2, tabPane2);
    else if (rTab === 'form3' && tabBtn3 && tabPane3) activateTab(tabBtn3, tabPane3);
    else if (rTab === 'review' && tabBtnRev && tabPaneRev) activateTab(tabBtnRev, tabPaneRev);
}

if (window.requestedAnnexSection) {
    const sec = window.requestedAnnexSection;
    window.requestedAnnexSection = null;
    const cardEl = sec === 'school' ? document.getElementById('card-source-school') : document.getElementById('card-source-superadmin');
    if (cardEl) {
        setTimeout(() => {
            cardEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
            cardEl.style.outline = '3px solid #1E88E5';
            cardEl.style.outlineOffset = '2px';
            setTimeout(() => {
                cardEl.style.transition = 'outline 0.8s ease';
                cardEl.style.outline = '3px solid transparent';
            }, 1500);
        }, 200);
    }
}

// ── 12. Search Filter Listeners ─────────────────────────────────────
const searchF2 = document.getElementById('search-form2');
if (searchF2) {
    searchF2.addEventListener('input', (e) => {
        const q = e.target.value.toLowerCase().trim();
        const filtered = verifiedForm2List.filter(item => {
            const name = (item.matchedStudent?.fullName || item.grantee.name || '').toLowerCase();
            const id = (item.matchedStudent?.studentId || item.grantee.student_id || '').toLowerCase();
            const sa = (item.matchedStudent?.saNumber || item.grantee.saNumber || '').toLowerCase();
            return !q || name.includes(q) || id.includes(q) || sa.includes(q);
        });
        renderForm2Table(filtered);
    });
}

const searchF3 = document.getElementById('search-form3');
if (searchF3) {
    searchF3.addEventListener('input', (e) => {
        const q = e.target.value.toLowerCase().trim();
        const filtered = verifiedForm3List.filter(item => {
            const name = (item.matchedStudent?.fullName || item.grantee.name || '').toLowerCase();
            const id = (item.matchedStudent?.studentId || item.grantee.student_id || '').toLowerCase();
            const reason = (item.specialStatusReason || '').toLowerCase();
            return !q || name.includes(q) || id.includes(q) || reason.includes(q);
        });
        renderForm3Table(filtered);
    });
}

// ── Delete Selected Records from Annex Form 2 / Form 3 (Supabase + Cross-Interface Sync) ──
let isDeletingAnnexRecords = false;

async function deleteSelectedAnnexRecords(formType) {
    if (isDeletingAnnexRecords) return;

    const isForm2 = formType === 'form2';
    const formLabel = isForm2 ? 'Form 2' : 'Form 3';
    const tableName = isForm2 ? 'annex_form_2' : 'annex_form_3';
    const selectedSet = isForm2 ? selectedForm2Keys : selectedForm3Keys;
    const sourceList = isForm2 ? verifiedForm2List : verifiedForm3List;

    if (selectedSet.size === 0) {
        showToast(`Please select at least one Annex ${formLabel} record to delete.`, 'info');
        return;
    }

    const itemsToDelete = sourceList.filter(item => selectedSet.has(AnnexSyncService.getUniqueKey(item)));
    if (itemsToDelete.length === 0) {
        selectedSet.clear();
        updateFormSelectionControls(formType);
        return;
    }

    const count = itemsToDelete.length;
    const confirmed = confirm(
        `Are you sure you want to delete ${count} selected record${count > 1 ? 's' : ''} from Annex ${formLabel}?\n\nThis will permanently remove ${count > 1 ? 'them' : 'it'} from Supabase and update both the Registrar and Super Admin interfaces.`
    );
    if (!confirmed) return;

    const deleteBtn = document.getElementById(isForm2 ? 'btn-delete-selected-form2' : 'btn-delete-selected-form3');
    isDeletingAnnexRecords = true;
    suppressAnnexRealtimeUntil = Date.now() + 5000;

    if (deleteBtn) {
        deleteBtn.disabled = true;
        deleteBtn.style.opacity = '0.75';
        deleteBtn.innerHTML = '<i class="icon-loader" style="font-size: 14px; animation: spin 1s linear infinite;"></i> Deleting...';
    }

    try {
        let deletedFromSupabaseCount = 0;

        // 1. Delete matching rows directly from Supabase (by primary key id or student/term match)
        if (supabase) {
            let query = supabase
                .from(tableName)
                .select('id, student_number, last_name, given_name, middle_initial, academic_year, semester');
            if (selectedAcademicYear && selectedAcademicYear !== 'All') {
                query = query.eq('academic_year', selectedAcademicYear);
            }
            if (selectedSemester && selectedSemester !== 'All') {
                query = query.eq('semester', selectedSemester);
            }

            const { data: dbRows, error: fetchErr } = await query;
            if (fetchErr) throw fetchErr;

            const dbIdsToDelete = [];
            const seenDbIds = new Set();

            for (const row of (dbRows || [])) {
                if (!row || !row.id || seenDbIds.has(row.id)) continue;
                const rowAsItem = {
                    academic_year: row.academic_year,
                    semester: row.semester,
                    grantee: {
                        id: row.id,
                        student_id: row.student_number,
                        name: `${row.last_name || ''}, ${row.given_name || ''} ${row.middle_initial || ''}`.trim(),
                        last_name: row.last_name,
                        first_name: row.given_name,
                        middle_name: row.middle_initial
                    },
                    matchedStudent: {
                        studentId: row.student_number,
                        fullName: `${row.last_name || ''}, ${row.given_name || ''} ${row.middle_initial || ''}`.trim(),
                        lastName: row.last_name,
                        firstName: row.given_name,
                        mi: row.middle_initial
                    }
                };

                const isMatch = itemsToDelete.some(target => {
                    const targetId = target.grantee?.id || target.id;
                    if (targetId && targetId === row.id) return true;
                    const tAy = target.academic_year || target.grantee?.academic_year || target.matchedStudent?.academic_year;
                    const tSem = target.semester || target.grantee?.semester || target.matchedStudent?.semester;
                    if (selectedAcademicYear === 'All' && tAy && row.academic_year && !isAcademicYearTermMatch(row.academic_year, tAy)) return false;
                    if (selectedSemester === 'All' && tSem && row.semester && !isSemesterTermMatch(row.semester, tSem)) return false;
                    return AnnexSyncService.isSameStudent(rowAsItem, target);
                });

                if (isMatch) {
                    seenDbIds.add(row.id);
                    dbIdsToDelete.push(row.id);
                }
            }

            if (dbIdsToDelete.length > 0) {
                const { error: delErr } = await supabase.from(tableName).delete().in('id', dbIdsToDelete);
                if (delErr) throw delErr;
                deletedFromSupabaseCount = dbIdsToDelete.length;
            }
        }

        suppressAnnexRealtimeUntil = Date.now() + 3000;

        // 2. Remove deleted records from Registrar memory, selection set, and record per-term exclusion
        const deletedKeySet = new Set(itemsToDelete.map(it => AnnexSyncService.getUniqueKey(it)));
        if (isForm2) {
            verifiedForm2List = verifiedForm2List.filter(it => !deletedKeySet.has(AnnexSyncService.getUniqueKey(it)));
        } else {
            verifiedForm3List = verifiedForm3List.filter(it => !deletedKeySet.has(AnnexSyncService.getUniqueKey(it)));
        }
        selectedSet.clear();
        recordRegistrarDeletedItems(itemsToDelete, selectedAcademicYear, selectedSemester);

        // 3. Synchronize with Super Admin whenever saved Supabase rows were deleted (never leak unsaved drafts)
        const actorName = window.currentAdmin?.username || 'Registrar';
        const termSummary = `${selectedAcademicYear} • ${selectedSemester}`;

        if (deletedFromSupabaseCount > 0) {
            const dbAfter = await AnnexSyncService.loadFromSupabase({
                academicYear: selectedAcademicYear,
                semester: selectedSemester,
                fallbackToLatest: false
            });
            const committedF2 = (dbAfter && dbAfter.fromDb) ? (dbAfter.form2List || []) : verifiedForm2List;
            const committedF3 = (dbAfter && dbAfter.fromDb) ? (dbAfter.form3List || []) : verifiedForm3List;

            const committedSig = computeAnnexStateSignature(committedF2, committedF3, []);
            lastSavedDbSignature = (committedF2.length > 0 || committedF3.length > 0) ? committedSig : null;

            const currentSig = computeAnnexStateSignature(verifiedForm2List, verifiedForm3List, needsReviewList);
            const matchesDb = Boolean(currentSig === committedSig);
            saveRegistrarDraftState({
                form2List: verifiedForm2List,
                form3List: verifiedForm3List,
                needsReviewList: needsReviewList,
                academicYear: selectedAcademicYear,
                semester: selectedSemester,
                markUnsaved: !matchesDb
            });
            if (matchesDb) {
                updateSaveStatusBadge((committedF2.length > 0 || committedF3.length > 0) ? 'saved' : 'hidden', Date.now());
            }

            // Broadcast updated DB state to same-browser Super Admin tabs immediately
            AnnexSyncService.saveVerifiedData({
                form2List: committedF2,
                form3List: committedF3,
                needsReviewList: [],
                updatedBy: `${actorName} (Saved)`,
                syncToDb: false,
                academicYear: selectedAcademicYear,
                semester: selectedSemester
            });

            // Write audit trail & notify Super Admin (triggers cross-browser Realtime reload)
            try {
                await supabase.from('audit_logs').insert([{
                    userName: actorName,
                    role: window.currentAdmin?.role || 'Registrar',
                    action: `Deleted ${count} selected record(s) from Annex ${formLabel} (${termSummary})`,
                    studentId: 'ANNEX5_DELETE_SELECTED'
                }]);
            } catch (auditErr) {
                console.warn('Could not write delete audit log:', auditErr);
            }

            try {
                await AdminNotificationService.notifyRecordUpdate({
                    title: `Annex ${formLabel} Records Deleted`,
                    message: `Deleted ${count} selected record(s) from Annex ${formLabel} (${termSummary}) and synced with Super Admin.`,
                    type: 'warning',
                    metadata: { form: formLabel, deletedCount: count, academicYear: selectedAcademicYear, semester: selectedSemester }
                });
            } catch (_) { }

            try {
                await supabase.from('notifications').insert([{
                    studentId: 'superadmin',
                    title: 'Annex 5 Verification Saved — Records Deleted',
                    message: `Registrar deleted ${count} record(s) from Annex ${formLabel} for ${termSummary}.`,
                    type: 'warning',
                    isRead: false,
                    timestamp: new Date().toISOString()
                }]);
            } catch (notifErr) {
                console.warn('Could not notify Super Admin of Annex deletion:', notifErr);
            }
        } else {
            // Unsaved draft records only: update Registrar local draft without pushing unsaved items to Super Admin
            saveRegistrarDraftState({
                form2List: verifiedForm2List,
                form3List: verifiedForm3List,
                needsReviewList: needsReviewList,
                academicYear: selectedAcademicYear,
                semester: selectedSemester,
                markUnsaved: (verifiedForm2List.length > 0 || verifiedForm3List.length > 0 || needsReviewList.length > 0)
            });
            if (verifiedForm2List.length === 0 && verifiedForm3List.length === 0 && needsReviewList.length === 0) {
                updateSaveStatusBadge('hidden');
            }
        }

        // 4. Refresh Registrar KPIs & tables
        updateKPIMetrics();
        refreshFormTables();

        const syncSuffix = deletedFromSupabaseCount > 0 ? ' and synced with Super Admin' : '';
        showToast(`Deleted ${count} record${count > 1 ? 's' : ''} from Annex ${formLabel}${syncSuffix}.`, 'check-circle');
    } catch (err) {
        console.error(`Error deleting selected Annex ${formLabel} records:`, err);
        showToast(`Failed to delete selected ${formLabel} records: ${err.message || err}`, 'alert-triangle');
    } finally {
        isDeletingAnnexRecords = false;
        if (deleteBtn) {
            deleteBtn.innerHTML = `<i class="icon-trash-2" style="font-size: 14px;"></i> <span id="label-delete-selected-${formType}">Delete Selected</span>`;
        }
        updateFormSelectionControls(formType);
    }
}

const form2SelectAllCb = document.getElementById('form2-select-all');
if (form2SelectAllCb) {
    form2SelectAllCb.addEventListener('change', (e) => {
        const isChecked = e.target.checked;
        document.querySelectorAll('.form2-row-checkbox').forEach(cb => {
            cb.checked = isChecked;
            const key = cb.getAttribute('data-key');
            if (isChecked && key) selectedForm2Keys.add(key);
            else if (key) selectedForm2Keys.delete(key);
        });
        updateFormSelectionControls('form2');
    });
}

const form3SelectAllCb = document.getElementById('form3-select-all');
if (form3SelectAllCb) {
    form3SelectAllCb.addEventListener('change', (e) => {
        const isChecked = e.target.checked;
        document.querySelectorAll('.form3-row-checkbox').forEach(cb => {
            cb.checked = isChecked;
            const key = cb.getAttribute('data-key');
            if (isChecked && key) selectedForm3Keys.add(key);
            else if (key) selectedForm3Keys.delete(key);
        });
        updateFormSelectionControls('form3');
    });
}

const btnDeleteSelectedForm2 = document.getElementById('btn-delete-selected-form2');
if (btnDeleteSelectedForm2) {
    btnDeleteSelectedForm2.addEventListener('click', () => deleteSelectedAnnexRecords('form2'));
}

const btnDeleteSelectedForm3 = document.getElementById('btn-delete-selected-form3');
if (btnDeleteSelectedForm3) {
    btnDeleteSelectedForm3.addEventListener('click', () => deleteSelectedAnnexRecords('form3'));
}

window.deleteSelectedAnnexRecords = deleteSelectedAnnexRecords;

// Form 2 Clear Action
const btnClearForm2 = document.getElementById('btn-clear-form2-data');
if (btnClearForm2) {
    btnClearForm2.addEventListener('click', async () => {
        if (verifiedForm2List.length === 0) {
            showToast('Form 2 table is already empty.', 'info');
            return;
        }
        if (confirm('Are you sure you want to remove all records from the Annex Form 2 table? This will clear local cache and delete records from Supabase.')) {
            verifiedForm2List = [];
            AnnexSyncService.saveVerifiedData({
                form2List: verifiedForm2List,
                form3List: verifiedForm3List,
                needsReviewList: needsReviewList,
                updatedBy: 'Admin',
                syncToDb: false,
                academicYear: selectedAcademicYear,
                semester: selectedSemester
            });
            if (window.supabaseClient) {
                try {
                    await window.supabaseClient.from('annex_form_2').delete().match({ academic_year: selectedAcademicYear, semester: selectedSemester });
                } catch (err) {
                    console.warn('Error deleting annex_form_2 from database:', err);
                }
            }
            updateKPIMetrics();
            renderForm2Table(verifiedForm2List);
            showToast('Annex Form 2 table data removed.', 'check-circle');

            AdminNotificationService.notifyRecordUpdate({
                title: 'Annex Form 2 Cleared',
                message: 'Registrar Admin cleared all records from the Annex Form 2 table.',
                type: 'warning',
                metadata: { form: 'Form 2' }
            }).catch(() => { });
        }
    });
}

// Form 3 Clear Action
const btnClearForm3 = document.getElementById('btn-clear-form3-data');
if (btnClearForm3) {
    btnClearForm3.addEventListener('click', async () => {
        if (verifiedForm3List.length === 0) {
            showToast('Form 3 table is already empty.', 'info');
            return;
        }
        if (confirm('Are you sure you want to remove all records from the Annex Form 3 table? This will clear local cache and delete records from Supabase.')) {
            verifiedForm3List = [];
            AnnexSyncService.saveVerifiedData({
                form2List: verifiedForm2List,
                form3List: verifiedForm3List,
                needsReviewList: needsReviewList,
                updatedBy: 'Admin',
                syncToDb: false,
                academicYear: selectedAcademicYear,
                semester: selectedSemester
            });
            if (window.supabaseClient) {
                try {
                    await window.supabaseClient.from('annex_form_3').delete().match({ academic_year: selectedAcademicYear, semester: selectedSemester });
                } catch (err) {
                    console.warn('Error deleting annex_form_3 from database:', err);
                }
            }
            updateKPIMetrics();
            renderForm3Table(verifiedForm3List);
            showToast('Annex Form 3 table data removed.', 'check-circle');

            AdminNotificationService.notifyRecordUpdate({
                title: 'Annex Form 3 Cleared',
                message: 'Registrar Admin cleared all records from the Annex Form 3 table.',
                type: 'warning',
                metadata: { form: 'Form 3' }
            }).catch(() => { });
        }
    });
}

// Manual Supabase DB Refresh Action
const refreshAdminFromDb = async () => {
    try {
        const dbSync = await AnnexSyncService.loadFromSupabase({
            academicYear: selectedAcademicYear,
            semester: selectedSemester,
            fallbackToLatest: false
        });
        if (dbSync && dbSync.fromDb) {
            verifiedForm2List = dbSync.form2List || [];
            verifiedForm3List = dbSync.form3List || [];
            needsReviewList = [];
            lastSavedDbSignature = (verifiedForm2List.length > 0 || verifiedForm3List.length > 0)
                ? computeAnnexStateSignature(verifiedForm2List, verifiedForm3List, [])
                : null;
            saveRegistrarDraftState({
                form2List: verifiedForm2List,
                form3List: verifiedForm3List,
                needsReviewList: [],
                academicYear: selectedAcademicYear,
                semester: selectedSemester,
                markUnsaved: false
            });
            updateSaveStatusBadge(lastSavedDbSignature ? 'saved' : 'hidden');
            updateKPIMetrics();
            renderForm2Table(verifiedForm2List);
            renderForm3Table(verifiedForm3List);
            showToast(`Database synced: ${verifiedForm2List.length} Form 2, ${verifiedForm3List.length} Form 3 records.`, 'check-circle');
        }
    } catch (err) {
        console.error('Error refreshing from database:', err);
        showToast('Failed to sync from database: ' + (err.message || err), 'error');
    }
};

const btnRefreshF2 = document.getElementById('btn-refresh-form2-db');
if (btnRefreshF2) btnRefreshF2.addEventListener('click', refreshAdminFromDb);
const btnRefreshF3 = document.getElementById('btn-refresh-form3-db');
if (btnRefreshF3) btnRefreshF3.addEventListener('click', refreshAdminFromDb);

// Helper: Universal Blob download with FileSaver / Anchor tag fallback
function downloadBlob(blob, filename) {
    if (typeof window.saveAs === 'function') {
        window.saveAs(blob, filename);
        return;
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    }, 200);
}

// ── 13. Auto-Fill Excel Exports ─────────────────────────────────────
async function exportForm2Excel() {
    const btn = document.getElementById('btn-export-form2-top');
    try {
        if (btn) btn.innerHTML = '<i class="icon-loader" style="animation: spin 1s linear infinite;"></i> Generating...';

        const resp = await fetch('/assets/Annex 5-TES New Form 2.xlsx');
        if (!resp.ok) throw new Error('Could not load Annex 5 Form 2 template');
        const blob = await resp.blob();

        const studentsToFill = verifiedForm2List.map(item => {
            const grantee = item.grantee || {};
            const matched = item.matchedStudent || {};
            return {
                ...grantee,
                ...matched,
                studentId: matched.studentId || matched.student_id || grantee.student_id || grantee.studentId || '',
                saNumber: 'N/A',
                fullName: matched.fullName || grantee.name || `${grantee.last_name || ''}, ${grantee.first_name || ''} ${grantee.middle_name || ''}`.trim(),
                lastName: grantee.last_name || grantee.lastName || matched.lastName || matched.last_name || '',
                firstName: grantee.first_name || grantee.firstName || matched.firstName || matched.first_name || '',
                middleName: grantee.middle_name || grantee.middleName || matched.middleName || matched.middle_name || '',
                batch: resolveGranteeBatch(grantee || matched),
                gender: matched.gender || grantee.gender || 'M',
                birthdate: matched.birthdate || matched.birthday || grantee.birthdate || grantee.birthday || '',
                course: matched.course || grantee.course || grantee.program || '',
                year: matched.year || grantee.year || '1',
                email: matched.email || matched.authEmail || grantee.email || '',
                contactNumber: matched.contactNumber || matched.phone || grantee.contactNumber || grantee.phone || ''
            };
        });
        const result = await BillingService.fillAnnex5Form2(blob, studentsToFill, {
            academicYear: selectedAcademicYear,
            semester: selectedSemester
        });
        downloadBlob(result.blob, `AutoFilled_Annex_5_TES_Form_2_${Date.now()}.xlsx`);
        showToast('Annex 5 Form 2 Excel generated successfully!', 'check-circle');

        // Log activity notification for Admin
        AdminNotificationService.notifyRecordUpdate({
            title: 'Annex 5 Form 2 Generated',
            message: `Generated and exported official CHED Annex 5 Form 2 (Enrolled Grantees) with ${studentsToFill.length} students.`,
            type: 'success',
            metadata: { form: 'Form 2', count: studentsToFill.length }
        }).catch(() => { });
    } catch (err) {
        console.error('Form 2 generation error:', err);
        alert('Failed to generate Form 2: ' + err.message);
    } finally {
        if (btn) btn.innerHTML = '<i class="icon-file-spreadsheet" style="font-size: 15px;"></i> Auto-Fill Form 2 (.xlsx)';
    }
}

async function exportForm3Excel() {
    const btn = document.getElementById('btn-export-form3-top');
    try {
        if (btn) btn.innerHTML = '<i class="icon-loader" style="animation: spin 1s linear infinite;"></i> Generating...';

        const resp = await fetch('/assets/Annex 5-TES New Form 3.xlsx');
        if (!resp.ok) throw new Error('Could not load Annex 5 Form 3 template');
        const blob = await resp.blob();

        const studentsToFill = verifiedForm3List.map(item => {
            const grantee = item.grantee || {};
            const matched = item.matchedStudent || {};
            const specialReason = item.specialStatusReason || matched.status || 'Not enrolled';
            return {
                ...grantee,
                ...matched,
                studentId: matched.studentId || matched.student_id || grantee.student_id || grantee.studentId || '',
                saNumber: 'N/A',
                fullName: matched.fullName || grantee.name || `${grantee.last_name || ''}, ${grantee.first_name || ''} ${grantee.middle_name || ''}`.trim(),
                lastName: grantee.last_name || grantee.lastName || matched.lastName || matched.last_name || '',
                firstName: grantee.first_name || grantee.firstName || matched.firstName || matched.first_name || '',
                middleName: grantee.middle_name || grantee.middleName || matched.middleName || matched.middle_name || '',
                batch: resolveGranteeBatch(grantee || matched),
                gender: matched.gender || grantee.gender || 'M',
                birthdate: matched.birthdate || matched.dateOfBirth || matched.birthday || grantee.birthdate || grantee.birthday || '',
                course: matched.program_name || matched.programName || matched.course || grantee.course || grantee.program || '',
                year: matched.year || matched.year_level || grantee.year || grantee.year_level || '',
                status: specialReason,
                remarks: item.remarks || (specialReason === 'On Leave of Absence (LOA)' ? 'On approved Leave of Absence' : `Categorized: ${specialReason}`)
            };
        });

        const result = await BillingService.fillAnnex5Form3(blob, studentsToFill, {
            academicYear: selectedAcademicYear,
            semester: selectedSemester
        });
        downloadBlob(result.blob, `AutoFilled_Annex_5_TES_Form_3_${Date.now()}.xlsx`);
        showToast('Annex 5 Form 3 Excel generated successfully!', 'check-circle');

        // Log activity notification for Admin
        AdminNotificationService.notifyRecordUpdate({
            title: 'Annex 5 Form 3 Generated',
            message: `Generated and exported official CHED Annex 5 Form 3 (Exceptions / Not Enrolled) with ${studentsToFill.length} students.`,
            type: 'warning',
            metadata: { form: 'Form 3', count: studentsToFill.length }
        }).catch(() => { });
    } catch (err) {
        console.error('Form 3 generation error:', err);
        alert('Failed to generate Form 3: ' + err.message);
    } finally {
        if (btn) btn.innerHTML = '<i class="icon-file-text" style="font-size: 15px;"></i> Auto-Fill Form 3 (.xlsx)';
    }
}

const btnF2Top = document.getElementById('btn-export-form2-top');
if (btnF2Top) btnF2Top.addEventListener('click', exportForm2Excel);

const btnF3Top = document.getElementById('btn-export-form3-top');
if (btnF3Top) btnF3Top.addEventListener('click', exportForm3Excel);

// ── 14. Run Automated Cross-Verification Button ──────────────────────
const btnRunMatch = document.getElementById('btn-run-smart-match');
if (btnRunMatch) {
    btnRunMatch.addEventListener('click', () => {
        btnRunMatch.innerHTML = '<i class="icon-loader" style="animation: spin 1s linear infinite;"></i> Comparing Lists...';
        btnRunMatch.disabled = true;

        setTimeout(() => {
            runCrossVerification(true);
            btnRunMatch.innerHTML = '<i class="icon-refresh-cw" style="font-size: 16px;"></i> Run Automated Cross-Verification';
            btnRunMatch.disabled = false;
            showToast('Cross-Verification completed! Forms updated.', 'check-circle');

            AdminNotificationService.notifyRecordUpdate({
                title: 'Cross-Verification Completed',
                message: `Cross-matched ${rawSuperAdminGrantees.length} grantees: ${verifiedForm2List.length} verified for Form 2, ${verifiedForm3List.length} in Form 3, and ${needsReviewList.length} in review queue.`,
                type: 'info',
                metadata: { total: rawSuperAdminGrantees.length, form2: verifiedForm2List.length, form3: verifiedForm3List.length, review: needsReviewList.length }
            }).catch(() => { });
        }, 500);
    });
}

function showToast(message, icon = 'check-circle') {
    if (window.showToast) {
        window.showToast(message, icon);
    } else {
        console.log(message);
    }
}

// Live sync subscription
if (typeof window.__adminAnnexOnSyncUnsub === 'function') {
    try { window.__adminAnnexOnSyncUnsub(); } catch (_) { }
    window.__adminAnnexOnSyncUnsub = null;
}
window.__adminAnnexOnSyncUnsub = AnnexSyncService.onSync((synced) => {
    if (!synced) return;
    if (isDeletingAnnexRecords || isSavingAnnexTransaction) return;
    // Strictly ignore sync broadcasts for other academic periods to preserve term isolation
    if (synced.academicYear && selectedAcademicYear && selectedAcademicYear !== 'All' && !isAcademicYearTermMatch(synced.academicYear, selectedAcademicYear)) return;
    if (synced.semester && selectedSemester && selectedSemester !== 'All' && !isSemesterTermMatch(synced.semester, selectedSemester)) return;

    if (Array.isArray(synced.form2List) && Array.isArray(synced.form3List)) {
        verifiedForm2List = synced.form2List;
        verifiedForm3List = synced.form3List;
        needsReviewList = synced.needsReviewList || [];
        updateKPIMetrics();
        renderForm2Table(verifiedForm2List);
        renderForm3Table(verifiedForm3List);
        renderReviewQueue(needsReviewList);
    }
});

// ── School Term & Custom Academic Year Filter Setup (Registrar) ──────
async function populateRegistrarTerms() {
    if (isPopulatingRegistrarTerms) return;
    isPopulatingRegistrarTerms = true;
    try {
        const [years, semesters] = await Promise.all([
            AcademicYearService.getAcademicYears(),
            AcademicYearService.getSemesters()
        ]);

        const selectAY = document.getElementById('admin-filter-ay');
        const selectSem = document.getElementById('admin-filter-sem');

        if (selectAY) {
            let ayHtml = years.map(y => `<option value="${y}" ${y === selectedAcademicYear ? 'selected' : ''}>${y}</option>`).join('');
            ayHtml += `<option value="All" ${selectedAcademicYear === 'All' ? 'selected' : ''}>All School Years</option>`;
            ayHtml += `<option value="custom">+ Custom A.Y....</option>`;
            selectAY.innerHTML = ayHtml;
            selectAY.value = selectedAcademicYear;
        }

        if (selectSem) {
            let semHtml = semesters.map(s => `<option value="${s}" ${s === selectedSemester ? 'selected' : ''}>${s}</option>`).join('');
            semHtml += `<option value="All" ${selectedSemester === 'All' ? 'selected' : ''}>All Semesters</option>`;
            semHtml += `<option value="custom">+ Custom Semester...</option>`;
            selectSem.innerHTML = semHtml;
            selectSem.value = selectedSemester;
        }

        // Populate Source 1 School Student Records upload term selectors
        if (!selectSchoolAy) selectSchoolAy = document.getElementById('select-school-ay');
        if (!selectSchoolSem) selectSchoolSem = document.getElementById('select-school-sem');

        if (selectSchoolAy) {
            let sAyHtml = `<option value="" disabled ${!selectedAcademicYear ? 'selected' : ''}>-- Select Academic Year * --</option>`;
            sAyHtml += years.map(y => `<option value="${y}" ${y === selectedAcademicYear ? 'selected' : ''}>${y}</option>`).join('');
            sAyHtml += `<option value="custom">+ Enter Custom A.Y....</option>`;
            selectSchoolAy.innerHTML = sAyHtml;
            if (selectedAcademicYear && selectedAcademicYear !== 'All') {
                selectSchoolAy.value = selectedAcademicYear;
            }
        }

        if (selectSchoolSem) {
            let sSemHtml = `<option value="" disabled ${!selectedSemester ? 'selected' : ''}>-- Select Semester * --</option>`;
            sSemHtml += semesters.map(s => `<option value="${s}" ${s === selectedSemester ? 'selected' : ''}>${s}</option>`).join('');
            sSemHtml += `<option value="custom">+ Enter Custom Semester...</option>`;
            selectSchoolSem.innerHTML = sSemHtml;
            if (selectedSemester && selectedSemester !== 'All') {
                selectSchoolSem.value = selectedSemester;
            }
        }

        updateRegistrarActiveTermLabel();
    } catch (e) {
        console.warn('Error populating registrar terms:', e);
    } finally {
        isPopulatingRegistrarTerms = false;
    }
}

function updateRegistrarActiveTermLabel() {
    const lbl = document.getElementById('admin-active-term-label');
    if (lbl) {
        lbl.textContent = `${selectedAcademicYear} • ${selectedSemester}`;
    }
}

function openRegistrarCustomTermModal(defaultFocus = 'ay') {
    const modal = document.getElementById('admin-custom-term-modal');
    if (!modal) return;
    const inpAy = document.getElementById('admin-input-custom-ay');
    const inpSem = document.getElementById('admin-input-custom-sem');
    if (inpAy) inpAy.value = '';
    if (inpSem) inpSem.value = '';
    modal.classList.remove('hidden');
    modal.style.display = 'flex';
    setTimeout(() => {
        if (defaultFocus === 'sem' && inpSem) inpSem.focus();
        else if (inpAy) inpAy.focus();
    }, 50);
}

function closeRegistrarCustomTermModal() {
    const modal = document.getElementById('admin-custom-term-modal');
    if (modal) {
        modal.classList.add('hidden');
        modal.style.display = 'none';
    }
}

async function handleRegistrarTermChange(newAy, newSem) {
    if (newAy === 'custom') {
        openRegistrarCustomTermModal('ay');
        const selectAY = document.getElementById('admin-filter-ay');
        if (selectAY) selectAY.value = selectedAcademicYear;
        return;
    }
    if (newSem === 'custom') {
        openRegistrarCustomTermModal('sem');
        const selectSem = document.getElementById('admin-filter-sem');
        if (selectSem) selectSem.value = selectedSemester;
        return;
    }

    if (newAy !== undefined) selectedAcademicYear = newAy;
    if (newSem !== undefined) selectedSemester = newSem;

    const selectAY = document.getElementById('admin-filter-ay');
    if (selectAY && selectAY.value !== selectedAcademicYear) selectAY.value = selectedAcademicYear;
    const selectSem = document.getElementById('admin-filter-sem');
    if (selectSem && selectSem.value !== selectedSemester) selectSem.value = selectedSemester;

    if (!selectSchoolAy) selectSchoolAy = document.getElementById('select-school-ay');
    if (!selectSchoolSem) selectSchoolSem = document.getElementById('select-school-sem');

    if (selectSchoolAy && selectSchoolAy.value !== selectedAcademicYear && selectedAcademicYear !== 'All') {
        selectSchoolAy.value = selectedAcademicYear;
    }
    if (selectSchoolSem && selectSchoolSem.value !== selectedSemester && selectedSemester !== 'All') {
        selectSchoolSem.value = selectedSemester;
    }

    // Save as system default term
    if (selectedAcademicYear && selectedAcademicYear !== 'All' && selectedSemester && selectedSemester !== 'All') {
        AcademicYearService.setDefaultTerm(selectedAcademicYear, selectedSemester);
    }

    // Reset file upload dropzone UI for the selected term
    uploadedSchoolFile = null;
    const fileInput = document.getElementById('school-file-input');
    const uploadPrompt = document.getElementById('school-upload-prompt');
    const fileInfo = document.getElementById('school-file-info');
    if (fileInput) fileInput.value = '';
    if (uploadPrompt) uploadPrompt.style.display = 'flex';
    if (fileInfo) fileInfo.style.display = 'none';

    selectedForm2Keys.clear();
    selectedForm3Keys.clear();
    updateFormSelectionControls('form2');
    updateFormSelectionControls('form3');

    const saveBadge = document.getElementById('annex-save-status-badge');
    if (saveBadge) saveBadge.style.display = 'none';

    updateRegistrarActiveTermLabel();
    await loadInitialData();
}

function setupRegistrarTermListeners() {
    const selectAY = document.getElementById('admin-filter-ay');
    const selectSem = document.getElementById('admin-filter-sem');
    const btnCustom = document.getElementById('admin-btn-custom-term');
    const btnRefresh = document.getElementById('admin-btn-refresh-term');
    const btnCloseModal = document.getElementById('admin-btn-close-custom-term');
    const btnCancelModal = document.getElementById('admin-btn-cancel-custom-term');
    const btnSaveModal = document.getElementById('admin-btn-save-custom-term');
    const iconRefresh = document.getElementById('admin-icon-refresh-term');

    if (selectAY) {
        selectAY.addEventListener('change', (e) => handleRegistrarTermChange(e.target.value, undefined));
    }
    if (selectSem) {
        selectSem.addEventListener('change', (e) => handleRegistrarTermChange(undefined, e.target.value));
    }
    if (btnCustom) {
        btnCustom.addEventListener('click', () => openRegistrarCustomTermModal('ay'));
    }
    if (btnCloseModal) {
        btnCloseModal.addEventListener('click', closeRegistrarCustomTermModal);
    }
    if (btnCancelModal) {
        btnCancelModal.addEventListener('click', closeRegistrarCustomTermModal);
    }
    if (btnRefresh) {
        btnRefresh.addEventListener('click', async () => {
            if (iconRefresh) iconRefresh.style.animation = 'spin 0.8s linear infinite';
            try {
                if (selectedAcademicYear && selectedAcademicYear !== 'All' && selectedSemester && selectedSemester !== 'All') {
                    AcademicYearService.setDefaultTerm(selectedAcademicYear, selectedSemester, { forceBroadcast: true });
                }
                await loadInitialData();
                showToast(`Synchronized database for ${selectedAcademicYear} (${selectedSemester})`, 'check-circle');
            } finally {
                if (iconRefresh) {
                    setTimeout(() => { iconRefresh.style.animation = ''; }, 300);
                }
            }
        });
    }

    // Source 1 Upload Term Listeners
    selectSchoolAy = document.getElementById('select-school-ay');
    customSchoolAyContainer = document.getElementById('custom-school-ay-container');
    customSchoolAyInput = document.getElementById('custom-school-ay-input');
    selectSchoolSem = document.getElementById('select-school-sem');
    customSchoolSemContainer = document.getElementById('custom-school-sem-container');
    customSchoolSemInput = document.getElementById('custom-school-sem-input');

    if (selectSchoolAy) {
        selectSchoolAy.addEventListener('change', () => {
            const val = selectSchoolAy.value;
            if (val === 'custom') {
                if (customSchoolAyContainer) {
                    customSchoolAyContainer.classList.remove('hidden');
                    customSchoolAyContainer.style.display = 'block';
                }
                if (customSchoolAyInput) customSchoolAyInput.focus();
            } else {
                if (customSchoolAyContainer) {
                    customSchoolAyContainer.classList.add('hidden');
                    customSchoolAyContainer.style.display = 'none';
                }
                if (val) {
                    handleRegistrarTermChange(val, undefined);
                }
            }
            clearSchoolTermError();
        });

        if (selectSchoolAy.value === 'custom' && customSchoolAyContainer) {
            customSchoolAyContainer.classList.remove('hidden');
            customSchoolAyContainer.style.display = 'block';
        }
    }

    if (customSchoolAyInput) {
        customSchoolAyInput.addEventListener('input', () => {
            clearSchoolTermError();
        });
        const commitCustomAy = () => {
            const val = customSchoolAyInput.value.trim();
            if (val) {
                AcademicYearService.addCustomAcademicYear(val);
                if (selectSchoolAy) {
                    let hasOpt = Array.from(selectSchoolAy.options).some(o => o.value === val);
                    if (!hasOpt) {
                        const opt = document.createElement('option');
                        opt.value = val;
                        opt.textContent = val;
                        const customOpt = selectSchoolAy.querySelector('option[value="custom"]');
                        selectSchoolAy.insertBefore(opt, customOpt || null);
                    }
                }
                handleRegistrarTermChange(val, undefined);
            }
        };
        customSchoolAyInput.addEventListener('blur', commitCustomAy);
        customSchoolAyInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                commitCustomAy();
                if (selectSchoolSem && selectSchoolSem.value === 'custom' && customSchoolSemInput) {
                    customSchoolSemInput.focus();
                }
            }
        });
    }

    if (selectSchoolSem) {
        selectSchoolSem.addEventListener('change', () => {
            const val = selectSchoolSem.value;
            if (val === 'custom') {
                if (customSchoolSemContainer) {
                    customSchoolSemContainer.classList.remove('hidden');
                    customSchoolSemContainer.style.display = 'block';
                }
                if (customSchoolSemInput) customSchoolSemInput.focus();
            } else {
                if (customSchoolSemContainer) {
                    customSchoolSemContainer.classList.add('hidden');
                    customSchoolSemContainer.style.display = 'none';
                }
                if (val) {
                    handleRegistrarTermChange(undefined, val);
                }
            }
            clearSchoolTermError();
        });

        if (selectSchoolSem.value === 'custom' && customSchoolSemContainer) {
            customSchoolSemContainer.classList.remove('hidden');
            customSchoolSemContainer.style.display = 'block';
        }
    }

    if (customSchoolSemInput) {
        customSchoolSemInput.addEventListener('input', () => {
            clearSchoolTermError();
        });
        const commitCustomSem = () => {
            const val = customSchoolSemInput.value.trim();
            if (val) {
                AcademicYearService.addCustomSemester(val);
                if (selectSchoolSem) {
                    let hasOpt = Array.from(selectSchoolSem.options).some(o => o.value === val);
                    if (!hasOpt) {
                        const opt = document.createElement('option');
                        opt.value = val;
                        opt.textContent = val;
                        const customOpt = selectSchoolSem.querySelector('option[value="custom"]');
                        selectSchoolSem.insertBefore(opt, customOpt || null);
                    }
                }
                handleRegistrarTermChange(undefined, val);
            }
        };
        customSchoolSemInput.addEventListener('blur', commitCustomSem);
        customSchoolSemInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                commitCustomSem();
            }
        });
    }

    const modalCustomTerm = document.getElementById('admin-custom-term-modal');
    if (modalCustomTerm) {
        modalCustomTerm.addEventListener('click', (e) => {
            if (e.target === modalCustomTerm) closeRegistrarCustomTermModal();
        });
    }

    const inpAy = document.getElementById('admin-input-custom-ay');
    const inpSem = document.getElementById('admin-input-custom-sem');
    [inpAy, inpSem].forEach(inp => {
        if (inp) {
            inp.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    if (btnSaveModal) btnSaveModal.click();
                } else if (e.key === 'Escape') {
                    closeRegistrarCustomTermModal();
                }
            });
        }
    });

    if (btnSaveModal) {
        btnSaveModal.addEventListener('click', async () => {
            const inpAyEl = document.getElementById('admin-input-custom-ay');
            const inpSemEl = document.getElementById('admin-input-custom-sem');
            const ayVal = (inpAyEl ? inpAyEl.value : '').trim();
            const semVal = (inpSemEl ? inpSemEl.value : '').trim();

            if (!ayVal && !semVal) {
                alert('Please enter a valid Academic Year (e.g. 2026-2027) or Semester.');
                return;
            }

            let addedAy = null;
            let addedSem = null;

            if (ayVal) {
                addedAy = await AcademicYearService.addCustomAcademicYear(ayVal);
                selectedAcademicYear = addedAy;
            }
            if (semVal) {
                addedSem = await AcademicYearService.addCustomSemester(semVal);
                selectedSemester = addedSem;
            }

            closeRegistrarCustomTermModal();
            await populateRegistrarTerms();

            const selAy = document.getElementById('admin-filter-ay');
            if (selAy && selectedAcademicYear) selAy.value = selectedAcademicYear;
            const selSem = document.getElementById('admin-filter-sem');
            if (selSem && selectedSemester) selSem.value = selectedSemester;

            if (selectedAcademicYear && selectedSemester) {
                AcademicYearService.setDefaultTerm(selectedAcademicYear, selectedSemester);
            }

            updateRegistrarActiveTermLabel();
            showToast(`Custom term saved: ${selectedAcademicYear} • ${selectedSemester}`, 'check-circle');
            await loadInitialData();
        });
    }

    // Subscribe to cross-interface updates
    AcademicYearService.onTermsUpdated(async () => {
        await populateRegistrarTerms();
    });

    AcademicYearService.onDefaultTermUpdated(async (newTerm) => {
        if (newTerm?.academicYear === selectedAcademicYear && newTerm?.semester === selectedSemester) {
            return;
        }
        if (newTerm?.academicYear) selectedAcademicYear = newTerm.academicYear;
        if (newTerm?.semester) selectedSemester = newTerm.semester;
        await populateRegistrarTerms();
        updateRegistrarActiveTermLabel();
        await loadInitialData();
    });
}

// Initial Setup & Load
setupRegistrarTermListeners();
AcademicYearService.fetchSystemDefaultTerm().then((syncedTerm) => {
    if (syncedTerm?.academicYear && syncedTerm.academicYear !== 'All') {
        selectedAcademicYear = syncedTerm.academicYear;
    }
    if (syncedTerm?.semester && syncedTerm.semester !== 'All') {
        selectedSemester = syncedTerm.semester;
    }
    return populateRegistrarTerms();
}).then(() => {
    loadInitialData();
});
