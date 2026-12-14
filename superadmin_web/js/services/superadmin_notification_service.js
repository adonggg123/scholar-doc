// js/services/superadmin_notification_service.js

/**
 * SuperAdminNotificationService
 * Centralized service for logging, classifying, and managing activity-based
 * notifications in the Super Admin interface.
 * 
 * Activities are organized into three primary categories:
 * - Submissions: New grantee masterlists uploaded, student document submissions, school student uploads from Registrar.
 * - Record Updates: Masterlist imports, student profile updates, system settings, data synchronization.
 * - Status Changes: SA verifications, ID validations, scholarship approvals/rejections.
 */

const CATEGORIES = {
    SUBMISSION: 'submission',
    RECORD_UPDATE: 'record_update',
    STATUS_CHANGE: 'status_change',
    SYSTEM: 'system'
};

const CATEGORY_LABELS = {
    [CATEGORIES.SUBMISSION]: 'New Submission',
    [CATEGORIES.RECORD_UPDATE]: 'Record Update',
    [CATEGORIES.STATUS_CHANGE]: 'Status Change',
    [CATEGORIES.SYSTEM]: 'System Notice'
};

const UNIFIED_STUDENT_SUBMISSION_TITLE = 'New Submission: Student Requirement Uploaded';
const SUBMISSION_CONSOLIDATION_WINDOW_MS = 120 * 1000;

export class SuperAdminNotificationService {
    static CATEGORIES = CATEGORIES;
    static CATEGORY_LABELS = CATEGORY_LABELS;
    static UNIFIED_STUDENT_SUBMISSION_TITLE = UNIFIED_STUDENT_SUBMISSION_TITLE;
    static SUBMISSION_CONSOLIDATION_WINDOW_MS = SUBMISSION_CONSOLIDATION_WINDOW_MS;

    /**
     * Resolves the Supabase client safely.
     */
    static getSupabase() {
        if (window.supabaseClient) return window.supabaseClient;
        if (window.supabase && typeof window.supabase.createClient === 'function') {
            return window.supabase;
        }
        return null;
    }

    /**
     * Parse and classify any notification into an activity category.
     * @param {Object} notification 
     * @returns {'submission'|'record_update'|'status_change'|'system'}
     */
    static classifyCategory(notification) {
        if (!notification) return CATEGORIES.SYSTEM;

        const title = (notification.title || '').toLowerCase();
        const msg = (notification.message || '').toLowerCase();
        const combined = `${title} ${msg}`;

        // 1. Explicit prefix or bracket tag
        if (title.includes('new submission') || title.includes('[submission]') || title.includes('submission:')) {
            return CATEGORIES.SUBMISSION;
        }
        if (title.includes('record update') || title.includes('[update]') || title.includes('update:')) {
            return CATEGORIES.RECORD_UPDATE;
        }
        if (title.includes('status change') || title.includes('[status]') || title.includes('status:')) {
            return CATEGORIES.STATUS_CHANGE;
        }

        // 2. Keyword detection for Submissions
        if (
            combined.includes('submitted') ||
            combined.includes('submission') ||
            combined.includes('uploaded') ||
            combined.includes('upload') ||
            combined.includes('grantees masterlist') ||
            combined.includes('school student') ||
            combined.includes('school record') ||
            combined.includes('new document') ||
            combined.includes('student requirement') ||
            combined.includes('requirement uploaded') ||
            combined.includes('requirement submitted') ||
            combined.includes('certificate of registration') ||
            combined.includes('sa number submitted') ||
            combined.includes('id validation submitted')
        ) {
            return CATEGORIES.SUBMISSION;
        }

        // 3. Keyword detection for Status Changes
        if (
            combined.includes('status change') ||
            combined.includes('status:') ||
            combined.includes('resolved') ||
            combined.includes('grantee approved') ||
            combined.includes('application approved') ||
            combined.includes('application rejected') ||
            combined.includes('grantee rejected') ||
            combined.includes('sa verification:') ||
            combined.includes('id validation:') ||
            combined.includes('verified') ||
            combined.includes('revision required') ||
            combined.includes('rejected')
        ) {
            return CATEGORIES.STATUS_CHANGE;
        }

        // 4. Keyword detection for Record Updates
        if (
            combined.includes('updated') ||
            combined.includes('record update') ||
            combined.includes('masterlist imported') ||
            combined.includes('new grantees masterlist') ||
            combined.includes('synchronized') ||
            combined.includes('profile updated') ||
            combined.includes('settings updated') ||
            combined.includes('password changed') ||
            combined.includes('registered')
        ) {
            return CATEGORIES.RECORD_UPDATE;
        }

        return CATEGORIES.SYSTEM;
    }

    /**
     * Format a display title ensuring it contains the proper category tag.
     */
    static formatTitle(category, title) {
        const cleanTitle = (title || 'Activity Alert').replace(/^(\[[^\]]+\]|\w+ \w+:)\s*/i, '').trim();
        switch (category) {
            case CATEGORIES.SUBMISSION:
                return `New Submission: ${cleanTitle}`;
            case CATEGORIES.RECORD_UPDATE:
                return `Record Update: ${cleanTitle}`;
            case CATEGORIES.STATUS_CHANGE:
                return `Status Change: ${cleanTitle}`;
            default:
                return cleanTitle;
        }
    }

    /**
     * Dispatch and log an activity notification for the Super Admin.
     * @param {Object} options
     * @param {string} options.title - Notification headline
     * @param {string} options.message - Detailed explanation of the activity
     * @param {'submission'|'record_update'|'status_change'|'system'} [options.category]
     * @param {'info'|'success'|'warning'|'error'} [options.type='info']
     * @param {Object} [options.metadata] - Extra structured metadata
     * @param {boolean} [options.showLocalPopup=true] - Whether to immediately pop up in UI
     * @param {string} [options.studentId='superadmin'] - Target role/identifier
     */
    static async logActivity({
        title,
        message,
        category = CATEGORIES.RECORD_UPDATE,
        type = 'info',
        metadata = null,
        showLocalPopup = true,
        studentId = 'superadmin'
    }) {
        const fullTitle = this.formatTitle(category, title);
        const timestamp = new Date().toISOString();

        // 1. Persist to Supabase `notifications` table
        let insertedId = null;
        try {
            const sb = this.getSupabase();
            if (sb) {
                const { data, error } = await sb.from('notifications').insert([{
                    studentId: studentId,
                    title: fullTitle,
                    message: message,
                    type: type,
                    isRead: false,
                    timestamp: timestamp
                }]).select('id');

                if (!error && data && data.length > 0) {
                    insertedId = data[0].id;
                }
            }
        } catch (err) {
            console.warn('SuperAdminNotificationService: Error saving notification to Supabase:', err);
        }

        // 2. Dispatch local event for instant UI reaction in this tab
        const activityPayload = {
            id: insertedId || `local_${Date.now()}`,
            title: fullTitle,
            message: message,
            category: category,
            type: type,
            isRead: false,
            timestamp: timestamp,
            metadata: metadata
        };

        window.dispatchEvent(new CustomEvent('superadmin_activity_logged', { detail: activityPayload }));

        // 3. Immediately trigger desktop popup if requested and available
        if (showLocalPopup && typeof window.showDesktopPopupNotification === 'function') {
            window.showDesktopPopupNotification({
                id: activityPayload.id,
                title: fullTitle,
                message: message,
                type: type,
                category: category,
                role: 'Super Admin',
                timestamp: timestamp
            });
        }

        return activityPayload;
    }

    /**
     * Detect whether a notification represents a student requirement upload/submission
     * (either the unified format or a legacy per-requirement alert for any of the 5 requirements).
     */
    static isStudentRequirementSubmission(notification) {
        if (!notification || notification.announcementId) return false;

        const sid = String(notification.studentId || '').trim().toLowerCase();
        if (sid === 'admin') return false;

        const title = String(notification.title || '').trim().toLowerCase();
        const msg = String(notification.message || '').trim().toLowerCase();
        const combined = `${title} ${msg}`.trim();
        if (!combined) return false;

        // Exclude status changes, record updates, registrar actions, and system notices
        if (
            title.startsWith('status change:') ||
            title.startsWith('record update:') ||
            title.startsWith('[status]') ||
            title.startsWith('[update]')
        ) {
            return false;
        }
        if (title.includes('sa verification:') || title.includes('id validation:')) {
            return false;
        }
        if (msg.startsWith('admin ') || msg.startsWith('marked ') || msg.startsWith('registrar ')) {
            return false;
        }

        const excludedKeywords = [
            'masterlist',
            'new grantees',
            'school student',
            'school record',
            'enrollment data',
            'annex 5',
            'annex5',
            'annex form',
            'form 2',
            'form 3',
            'profile updated',
            'student registered',
            'announcement',
            'password',
            'settings',
            'academic term',
            'admin_active_academic_term'
        ];
        if (excludedKeywords.some(kw => combined.includes(kw))) {
            return false;
        }

        if (
            title.includes('approved') ||
            title.includes('rejected') ||
            title.includes('revision required') ||
            title.includes('flagged for')
        ) {
            return false;
        }
        if (/\bverified\b/.test(title) && !title.includes('ai-verified')) {
            return false;
        }

        const unifiedPatterns = [
            'student requirement',
            'requirement uploaded',
            'requirement submitted',
            'requirements uploaded',
            'requirements submitted',
            'requirement file',
            'scholarship requirement',
            'documentary requirement',
            'student documents submitted',
            'documents submitted',
            'document submission'
        ];
        if (unifiedPatterns.some(pat => combined.includes(pat))) {
            return true;
        }

        const hasUploadVerb =
            combined.includes('submitted') ||
            combined.includes('uploaded') ||
            combined.includes('upload');
        if (!hasUploadVerb) return false;

        const requirementKeywords = [
            'sa number',
            'id validation submitted',
            'id document',
            'student id',
            'certificate of registration',
            'cor pdf',
            'cor uploaded',
            '(cor)',
            'atm card',
            'atm proof',
            'deposit slip',
            'bank deposit',
            'digital signature',
            'specimen signature'
        ];
        return requirementKeywords.some(kw => combined.includes(kw));
    }

    /**
     * Extract normalized student identity and optional term from a submission message.
     */
    static extractStudentRequirementIdentity(message) {
        const cleanMsg = String(message || '').trim();
        let term = null;
        const termMatch = cleanMsg.match(/\bfor\s+((?:AY\s*)?\d{4}\s*[-–]\s*\d{4}(?:\s*[•|,\/-]\s*[^.]+?)?)(?:\s+verification)?\.?$/i);
        if (termMatch && termMatch[1]) {
            term = termMatch[1].trim();
        }

        let name = '';
        let studentNo = null;
        const studentMatch = cleanMsg.match(/^(?:student\s+)?(.+?)\s+(?:has\s+)?(?:submitted|uploaded)\b/i);
        if (studentMatch && studentMatch[1]) {
            const rawStudent = studentMatch[1].trim();
            const parenMatch = rawStudent.match(/^(.*?)\s*\(([^)]+)\)\s*$/);
            if (parenMatch) {
                name = (parenMatch[1] || '').trim();
                const candNo = (parenMatch[2] || '').trim();
                if (candNo && candNo.toLowerCase() !== 'unknown id') {
                    studentNo = candNo;
                }
            } else {
                name = rawStudent;
            }
        }

        const key = name.replace(/\s+/g, ' ').trim().toLowerCase();
        const display = name
            ? (studentNo ? `${name} (${studentNo})` : name)
            : '';

        return { key, display, studentNo, term };
    }

    /**
     * Build all deduplication keys (student number and normalized name) for a
     * student requirement submission notification.
     */
    static getStudentRequirementDedupKeys(notification) {
        const identity = this.extractStudentRequirementIdentity(notification?.message || '');
        const keys = [];
        if (identity.studentNo) keys.push(`no:${identity.studentNo.toLowerCase()}`);
        if (identity.key) keys.push(`name:${identity.key}`);
        if (keys.length === 0) {
            keys.push(`msg:${String(notification?.message || '').trim().toLowerCase()}`);
        }
        return keys;
    }

    /**
     * Primary deduplication key helper (backward-friendly shorthand).
     */
    static getStudentRequirementDedupKey(notification) {
        return this.getStudentRequirementDedupKeys(notification)[0];
    }

    /**
     * Normalize a student requirement submission notification into the single
     * unified Super Admin display format.
     */
    static normalizeStudentRequirementNotification(notification) {
        if (!notification || !this.isStudentRequirementSubmission(notification)) {
            return notification;
        }
        const identity = this.extractStudentRequirementIdentity(notification.message || '');
        const unifiedMessage = identity.display
            ? (identity.term
                ? `${identity.display} uploaded scholarship requirements for ${identity.term}.`
                : `${identity.display} uploaded scholarship requirements for verification.`)
            : (notification.message || 'A student uploaded scholarship requirements for verification.');

        return {
            ...notification,
            title: UNIFIED_STUDENT_SUBMISSION_TITLE,
            message: unifiedMessage,
            category: CATEGORIES.SUBMISSION
        };
    }

    /**
     * Consolidate legacy/burst per-requirement notifications for the same student
     * within the consolidation window into a single unified Super Admin notification.
     * Input is expected newest-first.
     */
    static consolidateNotifications(notifications = []) {
        if (!Array.isArray(notifications) || notifications.length === 0) return [];

        const result = [];
        const groups = [];

        for (const notif of notifications) {
            if (!this.isStudentRequirementSubmission(notif)) {
                result.push(notif);
                continue;
            }

            const identity = this.extractStudentRequirementIdentity(notif.message || '');
            const tsMs = notif.timestamp ? new Date(notif.timestamp).getTime() : NaN;

            let matchedGroup = null;
            for (const g of groups) {
                const sameStudentNo = Boolean(
                    identity.studentNo && g.identity.studentNo &&
                    identity.studentNo.toLowerCase() === g.identity.studentNo.toLowerCase()
                );
                const sameName = Boolean(
                    identity.key && g.identity.key &&
                    identity.key === g.identity.key
                );
                const sameFallbackMsg = Boolean(
                    !identity.key && !g.identity.key &&
                    String(notif.message || '').trim() === String(g.primary.message || '').trim()
                );

                if (!sameStudentNo && !sameName && !sameFallbackMsg) continue;

                if (Number.isFinite(tsMs) && Number.isFinite(g.anchorTsMs)) {
                    if (Math.abs(g.anchorTsMs - tsMs) > SUBMISSION_CONSOLIDATION_WINDOW_MS) {
                        continue;
                    }
                }

                matchedGroup = g;
                break;
            }

            if (matchedGroup) {
                if (notif.id && !matchedGroup.groupedIds.includes(notif.id)) {
                    matchedGroup.groupedIds.push(notif.id);
                }
                if (!notif.isRead) {
                    matchedGroup.isRead = false;
                }
                if (!matchedGroup.identity.studentNo && identity.studentNo) {
                    matchedGroup.identity.studentNo = identity.studentNo;
                    if (matchedGroup.identity.display && !matchedGroup.identity.display.includes('(')) {
                        matchedGroup.identity.display = `${matchedGroup.identity.display} (${identity.studentNo})`;
                    }
                }
                if (!matchedGroup.identity.term && identity.term) {
                    matchedGroup.identity.term = identity.term;
                }
                // Re-render unified message if richer identity metadata was discovered
                const updatedMsg = matchedGroup.identity.display
                    ? (matchedGroup.identity.term
                        ? `${matchedGroup.identity.display} uploaded scholarship requirements for ${matchedGroup.identity.term}.`
                        : `${matchedGroup.identity.display} uploaded scholarship requirements for verification.`)
                    : matchedGroup.entry.message;
                matchedGroup.entry.message = updatedMsg;
                matchedGroup.entry.isRead = matchedGroup.isRead;
                matchedGroup.entry.groupedIds = [...matchedGroup.groupedIds];
            } else {
                const normalized = this.normalizeStudentRequirementNotification(notif);
                const groupedIds = notif.id ? [notif.id] : [];
                const entry = {
                    ...normalized,
                    groupedIds
                };
                const groupObj = {
                    primary: notif,
                    entry,
                    identity: { ...identity },
                    anchorTsMs: tsMs,
                    isRead: Boolean(notif.isRead),
                    groupedIds
                };
                groups.push(groupObj);
                result.push(entry);
            }
        }

        return result;
    }

    /**
     * Helper to log a Submission activity.
     */
    static async notifySubmission({ title, message, type = 'success', metadata = null }) {
        return this.logActivity({
            title,
            message,
            category: CATEGORIES.SUBMISSION,
            type,
            metadata
        });
    }

    /**
     * Helper to log a Record Update activity.
     */
    static async notifyRecordUpdate({ title, message, type = 'info', metadata = null }) {
        return this.logActivity({
            title,
            message,
            category: CATEGORIES.RECORD_UPDATE,
            type,
            metadata
        });
    }

    /**
     * Helper to log a Status Change activity.
     */
    static async notifyStatusChange({ title, message, type = 'success', metadata = null }) {
        return this.logActivity({
            title,
            message,
            category: CATEGORIES.STATUS_CHANGE,
            type,
            metadata
        });
    }
}

// Attach to window for global access across vanilla scripts if in browser
if (typeof window !== 'undefined') {
    window.SuperAdminNotificationService = SuperAdminNotificationService;
}

