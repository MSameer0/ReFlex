// ff-observer.js — SPA watcher + debounced DOM trigger + persistent guard

(function() {
    'use strict';

    function isCloudflareChallenge() {
        try {
            const path = location.pathname.toLowerCase();
            if (path.startsWith('/cdn-cgi/')) return true;
            if (document.querySelector('.m-login, .m-page, #m_header, #m_aside_left')) return false;
            if (document.querySelector('#challenge-running, #challenge-form, #cf-please-wait, #cf-wrapper, script[src*="/cdn-cgi/challenge-platform/"], script[src*="challenges.cloudflare.com/turnstile"]')) {
                return true;
            }
            if (/^just a moment/i.test(document.title) && document.querySelector('meta[http-equiv="refresh"], .cf-turnstile')) {
                return true;
            }
            if (/^attention required!?\s*\|\s*cloudflare/i.test(document.title)) {
                return true;
            }
        } catch (e) {}
        return false;
    }
    window.ffIsCloudflareChallenge = isCloudflareChallenge;

    let lastUrl      = location.href;
    let lastRunKey   = null;
    let debounceTimer = null;
    let guardObserver = null;   // watches for #ff-root being removed
    let scanObserver  = null;   // watches for tables to appear (debounced)
    let failSafeTimer = null;   // fallback to remove veil if tables never appear
    let slowCacheTimer = null;  // offers cached Marks snapshot if FLEX responds slowly
    let overhaulSettleUntil = 0; // prevents MV3 cold-start guardObserver duplicate runs
    let syncSidebarTimers = [];

    function isMarksRoute(url) {
        const r = extractRoute(url || location.href);
        return r === 'student/marks' || r === 'student/studentmarks' || (r.includes('marks') && !r.includes('plo'));
    }
    function isTranscriptRoute(url) {
        const r = extractRoute(url || location.href);
        return r === 'student/transcript' || r === 'transcript' || (r.includes('transcript') && !r.includes('plo'));
    }
    function isAttendanceRoute(url) {
        const r = extractRoute(url || location.href);
        return r === 'student/attendance' || r === 'student/studentattendance' || (r.includes('attendance') && !r.includes('plo'));
    }

    function isUiEnabled() {
        try { return localStorage.getItem('ff_ui_enabled') !== 'false'; }
        catch (e) { return true; }
    }

    function clearSyncSidebarTimers() {
        syncSidebarTimers.forEach(id => clearTimeout(id));
        syncSidebarTimers = [];
    }

// ── Debounced DOM watcher ─────────────────────────────────────────────────
/**
 * Strategy: don't fire the moment the first table appears.
 * Instead, wait until DOM mutations have STOPPED for DEBOUNCE_MS.
 * This ensures the Angular SPA has finished its full render cycle
 * before we inject our UI.
 */
const DEBOUNCE_MS = 600;

function startScanWatcher() {
    if (scanObserver) scanObserver.disconnect();
    clearTimeout(failSafeTimer);
    clearTimeout(slowCacheTimer);

    // If Marks takes >2.2s to render, offer cached snapshot pill (if available)
    if (isMarksRoute(location.href.toLowerCase())) {
        slowCacheTimer = setTimeout(() => {
            slowCacheTimer = null;
            if (!document.getElementById('ff-root') && isUiEnabled()) {
                window.ffOfferCachedMarksFallback && window.ffOfferCachedMarksFallback();
            }
        }, 2200);
    }

    // Fail-safe: if tables don't appear within 5 seconds, assume there are none and lift the veil.
    failSafeTimer = setTimeout(() => {
        if (scanObserver) { scanObserver.disconnect(); scanObserver = null; }
        document.documentElement.classList.remove('ff-veil-native');
    }, 5000);

    const selfUiIds = new Set(['ff-update-note', 'ff-topbar-controls', 'ff-login-theme-toggle', 'ff-letter-modal-backdrop', 'ff-letter-fly-clone', 'ff-autologin-status', 'ff-remember-hint', 'ff-ee-server-down', 'ff-slow-cache-pill']);
    const isReFlexSelfMutation = (mutations) => {
        for (const m of mutations) {
            if (m.target && m.target.nodeType === 1 && m.target.closest('#ff-update-note, #ff-topbar-controls, #ff-login-theme-toggle, #ff-letter-modal-backdrop, #ff-letter-fly-clone, #ff-autologin-status, #ff-remember-hint, #ff-ee-server-down, #ff-slow-cache-pill, .ff-ee-game-shell, .ff-ee-empty-trigger')) {
                continue;
            }
            const totalNodes = (m.addedNodes ? m.addedNodes.length : 0) + (m.removedNodes ? m.removedNodes.length : 0);
            if (totalNodes === 0) return false;
            for (const n of m.addedNodes) {
                if (n.nodeType !== 1 || !selfUiIds.has(n.id)) return false;
            }
            for (const n of m.removedNodes) {
                if (n.nodeType !== 1 || !selfUiIds.has(n.id)) return false;
            }
        }
        return true;
    };

    scanObserver = new MutationObserver((mutations) => {
        if (isReFlexSelfMutation(mutations)) return;
        // Reset the debounce timer on every mutation
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
            // DOM has settled — check if tables are present
            const url = location.href.toLowerCase();
            if (!isMarksRoute(url) && !isTranscriptRoute(url) && !isAttendanceRoute(url)) return;
            if (isMarksRoute(url) || isTranscriptRoute(url)) {
                if (document.getElementById('ff-root')) return; // already injected
            }

            const ready = checkTablesReady(url);
            if (ready) {
                scanObserver.disconnect(); // stop scanning — we have what we need
                triggerOverhaul(url);
            }
        }, DEBOUNCE_MS);
    });

    if (document.body) {
        scanObserver.observe(document.body, { childList: true, subtree: true });
    } else {
        document.addEventListener("DOMContentLoaded", () => {
            if (scanObserver) scanObserver.observe(document.body, { childList: true, subtree: true });
        });
    }
}

function checkTablesReady(url) {
    if (isMarksRoute(url)) {
        const hasEmptyAlert = document.querySelector('.m-alert--outline.alert-danger');
        if (hasEmptyAlert && hasEmptyAlert.textContent.includes('No Record Found')) return true;
    }
    if (isAttendanceRoute(url)) {
        const hasEmptyAlert = document.querySelector('.m-alert--outline.alert-danger');
        if (hasEmptyAlert && hasEmptyAlert.textContent.includes('No Record Found')) return true;
    }
    const tables = document.querySelectorAll('table');
    if (tables.length === 0) return false;

    // Use textContent (not innerText) — works before layout is computed.
    // Scan ALL rows, not just first-child, in case the header isn't row 1.
    // Optimization: Short-circuit loop instead of mapping all cells to a new array
    if (isMarksRoute(url)) {
        for (const t of tables) {
            const cells = t.querySelectorAll('th, td');
            let hasWeightage = false;
            let hasObtained = false;
            for (const c of cells) {
                const text = c.textContent.trim().toLowerCase();
                if (text === 'weightage') hasWeightage = true;
                if (text.includes('obtained')) hasObtained = true;
                if (hasWeightage && hasObtained) break;
            }
            if (hasWeightage && hasObtained) {
                if (t.querySelectorAll('tbody tr, .m-datatable__row').length > 1 || cells.length > 5) {
                    return true;
                }
            }
        }
    }

    if (isTranscriptRoute(url)) {
        for (const t of tables) {
            const cells = t.querySelectorAll('th, td');
            let hasCode = false;
            let hasCourse = false;
            for (const c of cells) {
                const text = c.textContent.trim().toLowerCase();
                if (text === 'code') hasCode = true;
                if (text.includes('course')) hasCourse = true;
                if (hasCode && hasCourse) break;
            }
            if (hasCode && hasCourse) {
                if (t.querySelectorAll('tbody tr, .m-datatable__row').length > 1 || cells.length > 5) {
                    return true;
                }
            }
        }
    }

    if (isAttendanceRoute(url)) {
        for (const t of tables) {
            const cells = t.querySelectorAll('th, td');
            for (const c of cells) {
                if (c.textContent.toLowerCase().includes('presence')) return true;
            }
        }
    }

    return false;
}

function triggerOverhaul(url) {
    clearTimeout(failSafeTimer);
    clearTimeout(slowCacheTimer);
    slowCacheTimer = null;
    window.ffDismissSlowCacheFallback && window.ffDismissSlowCacheFallback();
    if (!isUiEnabled()) {
        document.documentElement.classList.remove('ff-veil-native');
        return;
    }
    overhaulSettleUntil = Date.now() + 1500;
    if (isMarksRoute(url))           window.ffRunMarks      && window.ffRunMarks();
    else if (isTranscriptRoute(url)) window.ffRunTranscript && window.ffRunTranscript();
    else if (isAttendanceRoute(url)) window.ffRunAttendance && window.ffRunAttendance();

    // Guard watcher only for pages where we replace the UI (not attendance)
    if (!isAttendanceRoute(url)) startGuardWatcher(url);

    // Unveil the page now that our gorgeous UI is injected!
    document.documentElement.classList.remove('ff-veil-native');
}

// ── Persistent Guard ──────────────────────────────────────────────────────
/**
 * After we inject #ff-root, the SPA might STILL do async work (lazy data
 * fetching, re-renders, etc.) that removes our node or restores hidden
 * elements. This observer watches for exactly that and re-injects.
 */
function startGuardWatcher(url) {
    if (guardObserver) guardObserver.disconnect();
    if (!isUiEnabled()) return;

    guardObserver = new MutationObserver(() => {
        guardObserver.takeRecords(); // Prevent mutation queue memory bloat
        if (!isUiEnabled()) return;
        const root = document.getElementById('ff-root');

        if (!root && Date.now() >= overhaulSettleUntil) {
            // Our UI was wiped — re-inject after a short settle
            clearTimeout(debounceTimer);
            debounceTimer = setTimeout(() => {
                if (isUiEnabled() && !document.getElementById('ff-root') && checkTablesReady(location.href.toLowerCase())) {
                    triggerOverhaul(location.href.toLowerCase());
                }
            }, 400);
        }
    });

    const guardTarget = document.querySelector('.m-body, .m-page') || document.body;
    if (!guardTarget) return;

    guardObserver.observe(guardTarget, { 
        childList: true, 
        subtree: true 
    });
}

// ── SPA Navigation Observer ───────────────────────────────────────────────
// Flex uses both hash routes (#/Student/Home) and standard routes (/Student/Home).
// This normalizes them to extract just the meaningful path (student/home).
function extractRoute(url) {
    try {
        const u = new URL(url);
        let path = u.pathname + u.hash;
        path = path.replace(/#/g, '').replace(/^\/+/, '').replace(/\/+$/, '').split('?')[0].toLowerCase();
        if (path === '' || path === 'student') return 'student/home';
        return path;
    } catch (e) { return ''; }
}

function syncSidebar() {
    const doSync = () => {
        const currentRoute = extractRoute(location.href.toLowerCase());

        document.querySelectorAll('.m-menu__item').forEach(li => {
            li.classList.remove('m-menu__item--active', 'm-menu__item--open');
            const link = li.querySelector('a');
            if (link && link.href) {
                const linkRoute = extractRoute(link.href);
                
                // Strict equality guarantees "Marks" doesn't overlap with "Marks PLO Report"
                // However, Course Registration varies (e.g., /Student/CourseRegistrationBS)
                const isMatch = (currentRoute === linkRoute && currentRoute !== '') || 
                                (linkRoute.includes('courseregistration') && currentRoute.includes('courseregistration'));

                if (isMatch) {
                    li.classList.add('m-menu__item--active', 'm-menu__item--open');
                }
            }
        });
    };
    
    clearSyncSidebarTimers();
    doSync();
    // Angular router can sometimes wipe our classes during its digest cycle moments after navigation.
    // Staggered timeouts ensure our highlights stick permanently.
    syncSidebarTimers.push(setTimeout(doSync, 50));
    syncSidebarTimers.push(setTimeout(doSync, 200));
    syncSidebarTimers.push(setTimeout(doSync, 600));
}

function handleNavChange() {
    if (isCloudflareChallenge()) {
        try { sessionStorage.removeItem('ff_pending_tutorial_replay'); } catch (e) {}
        document.documentElement.classList.remove('ff-veil-native', 'ff-dark', 'ff-enabled', 'ff-sidebar-collapsed', 'ff-sidebar-animating');
        document.getElementById('ff-sidebar-toggle')?.remove();
        tearDown();
        return;
    }

    const isLoginRoute = location.pathname.toLowerCase().includes('/login') || location.hash.toLowerCase().includes('/login');
    window.ffRunSessionGuard && window.ffRunSessionGuard();
    if (isLoginRoute) {
        try { sessionStorage.removeItem('ff_pending_tutorial_replay'); } catch (e) {}
    } else {
        syncSidebar();
    }

    const url = location.href.toLowerCase();
    const key = isMarksRoute(url)       ? 'marks'
              : isTranscriptRoute(url)  ? 'transcript'
              : isAttendanceRoute(url)  ? 'attendance'
              : null;

    const samePageAlreadyDone =
        url === lastUrl && key === lastRunKey && document.getElementById('ff-root');
    if (samePageAlreadyDone) {
        window.ffInjectTopbarToggle && window.ffInjectTopbarToggle();
        window.ffInjectUpdateNote && window.ffInjectUpdateNote();
        window.ffEasterEggs && window.ffEasterEggs.onNavChange && window.ffEasterEggs.onNavChange();
        window.ffInjectSidebarToggle && window.ffInjectSidebarToggle();
        if (url.includes('feedbackquestions') && isUiEnabled()) window.ffRunFeedback && window.ffRunFeedback();
        return;
    }

    const changed = url !== lastUrl || key !== lastRunKey;
    lastUrl    = url;
    lastRunKey = key;

    if (key !== 'marks') {
        sessionStorage.removeItem('ff_manual_sem');
        try { sessionStorage.removeItem('ff_pending_tutorial_replay'); } catch (e) {}
    }

    if (!isUiEnabled()) {
        document.documentElement.classList.remove('ff-veil-native', 'ff-enabled');
        if (changed) tearDown();
        window.ffInjectTopbarToggle && window.ffInjectTopbarToggle();
        window.ffInjectUpdateNote && window.ffInjectUpdateNote();
        window.ffSyncSidebarState && window.ffSyncSidebarState();
        return;
    }

    if (!key) {
        // Navigated away to a normal page — lift the veil immediately and tear down
        document.documentElement.classList.remove('ff-veil-native');
        tearDown();
        window.ffInjectTopbarToggle && window.ffInjectTopbarToggle();
        window.ffInjectUpdateNote && window.ffInjectUpdateNote();
        window.ffEasterEggs && window.ffEasterEggs.onNavChange && window.ffEasterEggs.onNavChange();
        window.ffInjectSidebarToggle && window.ffInjectSidebarToggle();
        if (url.includes('feedbackquestions')) window.ffRunFeedback && window.ffRunFeedback();
        return;
    }

    if (changed) {
        // Drop the veil immediately to prevent flash of ugly native UI!
        if (key === 'marks' || key === 'transcript') {
            document.documentElement.classList.add('ff-veil-native');
        } else {
            document.documentElement.classList.remove('ff-veil-native');
        }

        tearDown();
        window.ffInjectTopbarToggle && window.ffInjectTopbarToggle();
        window.ffInjectUpdateNote && window.ffInjectUpdateNote();
        window.ffEasterEggs && window.ffEasterEggs.onNavChange && window.ffEasterEggs.onNavChange();
        window.ffInjectSidebarToggle && window.ffInjectSidebarToggle();

        // Immediate check — page may already be fully loaded with no pending mutations
        const curUrl = location.href.toLowerCase();
        if (checkTablesReady(curUrl)) {
            triggerOverhaul(curUrl);
        } else {
            startScanWatcher();
        }
    }
}

function setUiEnabled(enabled) {
    if (!enabled) {
        document.documentElement.classList.remove('ff-veil-native', 'ff-enabled');
        tearDown();
        window.ffSyncSidebarState && window.ffSyncSidebarState();
        window.ffSyncFirefoxMobileHeader && window.ffSyncFirefoxMobileHeader();
        return;
    }
    document.documentElement.classList.add('ff-enabled');
    window.ffSyncFirefoxMobileHeader && window.ffSyncFirefoxMobileHeader();
    lastUrl = null;
    lastRunKey = null;
    handleNavChange();
}

function tearDown() {
    clearTimeout(debounceTimer);
    clearTimeout(failSafeTimer);
    clearTimeout(slowCacheTimer);
    slowCacheTimer = null;
    window.ffDismissSlowCacheFallback && window.ffDismissSlowCacheFallback();
    clearSyncSidebarTimers();
    if (window.ffTopbarRetry) { clearInterval(window.ffTopbarRetry); window.ffTopbarRetry = null; }
    if (window.ffStopGtPoller) { window.ffStopGtPoller(); }
    else if (window.ffGtPoller) { clearInterval(window.ffGtPoller); window.ffGtPoller = null; window.ffAngularReady = false; window.ffStartTime = null; }
    if (window.ffSyncPoller) { clearInterval(window.ffSyncPoller); window.ffSyncPoller = null; }
    if (scanObserver)  { scanObserver.disconnect();  scanObserver  = null; }
    if (guardObserver) { guardObserver.disconnect(); guardObserver = null; }
    if (window.ffRecaptchaObserver) { window.ffRecaptchaObserver.disconnect(); window.ffRecaptchaObserver = null; }
    document.getElementById('ff-root')?.remove();
    document.querySelectorAll('[data-ff-hidden]').forEach(el => {
        el.style.display = '';
        delete el.dataset.ffHidden;
    });
    // Clean up overlays and event listeners
    window.ffTearDownMarks && window.ffTearDownMarks();
    window.ffTearDownTranscript && window.ffTearDownTranscript();
    window.ffTearDownAttendance && window.ffTearDownAttendance();
    window.ffTearDownFeedback && window.ffTearDownFeedback();
    window.ffTearDownTranscriptLetter && window.ffTearDownTranscriptLetter();
    window.ffEasterEggs && window.ffEasterEggs.tearDown && window.ffEasterEggs.tearDown();
    if (isCloudflareChallenge() || !location.pathname.toLowerCase().includes('/login')) {
        window.ffTearDownLoginAutoSignIn && window.ffTearDownLoginAutoSignIn();
    }
}

function watchNavigation() {
    if (isCloudflareChallenge()) {
        document.documentElement.classList.remove('ff-veil-native', 'ff-dark', 'ff-enabled', 'ff-sidebar-collapsed', 'ff-sidebar-animating');
        document.getElementById('ff-sidebar-toggle')?.remove();
        tearDown();
        return;
    }

    window.addEventListener('popstate',   handleNavChange);
    window.addEventListener('hashchange', handleNavChange);

    if (!window._ffOriginalPushState) {
        window._ffOriginalPushState = history.pushState.bind(history);
        window._ffOriginalReplaceState = history.replaceState.bind(history);
        history.pushState    = (...a) => { window._ffOriginalPushState(...a);    handleNavChange(); };
        history.replaceState = (...a) => { window._ffOriginalReplaceState(...a); handleNavChange(); };
    }

    // Handle the page we're already on
    handleNavChange();
}

// ── Change Detection ──────────────────────────────────────────────────────
function buildSnapshotKey(courseName, catName, itemLabel) {
    return `${catName}||${itemLabel}`;
}

function diffAndSave(marksData, semesterId, callback) {
    const semName = document.querySelector('select#SemId option:checked')?.textContent?.trim() || semesterId;
    const studentId = window.ffGetCurrentStudentId ? window.ffGetCurrentStudentId() : null;
    let settled = false;
    let fallbackTimer = null;
    const finish = (changedSet, updatesArr, archivedSemesters) => {
        if (settled) return;
        settled = true;
        if (fallbackTimer) {
            clearTimeout(fallbackTimer);
            fallbackTimer = null;
        }
        if (callback) callback(changedSet, updatesArr, archivedSemesters || []);
    };

    fallbackTimer = setTimeout(() => {
        finish(new Set(), [], []);
    }, 2500);

    try {
        chrome.runtime.sendMessage({ action: 'processDiff', marksData, semesterId, semesterName: semName, studentId }, (response) => {
            if (chrome.runtime.lastError) {
                finish(new Set(), [], []);
                return;
            }
            if (response && response.changedKeys) {
                finish(new Set(response.changedKeys), response.allUpdates || [], response.archivedSemesters || []);
            } else {
                finish(new Set(), [], []);
            }
        });
    } catch (e) {
        finish(new Set(), [], []);
    }
}


    window.ffDiffAndSave        = diffAndSave;
    window.ffBuildKey           = buildSnapshotKey;
    window.ffWatch              = watchNavigation;
    window.ffSetUiEnabled       = setUiEnabled;
    window.ffIsMarksRoute       = isMarksRoute;
    window.ffIsTranscriptRoute  = isTranscriptRoute;
    window.ffIsAttendanceRoute  = isAttendanceRoute;
})();
