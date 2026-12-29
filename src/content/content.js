// content.js — ReFlex dashboard renderer + topbar controls
// Depends on: ff-observer.js (ffDiffAndSave), runMarks.js (runMarks), runTranscript.js (runTranscript)

(function() {
    'use strict';
    // ══════════════════════════════════════════════════════════════════════════
    // 1. STATE INIT — Apply persisted theme & UI preference before any render
    // ══════════════════════════════════════════════════════════════════════════

    let ffUIEnabled = (() => {
        try { return localStorage.getItem('ff_ui_enabled') !== 'false'; }
        catch (e) { return true; }
    })(); // Default: ReFlex UI on
    let _outsideClickHandler = null; // Hoisted ref for drawer outside-click listener
    let _semDropdownCloseHandler = null; // Hoisted ref for semester dropdown listener
    let _overlayEscapeHandler = null; // Hoisted ref for Escape dismissal across overlays
    let _tabArrowNavHandler = null; // Hoisted ref for page-wide Left/Right tab navigation
    let _activeCustomSelect = null; // Active custom select dropdown state
    let _gpaSidebarOpen = false; // Hoisted ref before initReFlex runs ffTearDownMarks
    let _gpaCloseTimer = null; // Pending GPA drawer DOM removal timer
    let _initialBarTimer = null; // Pending initial Marks bar animation timer
    let _syncFailsafeTimer = null; // Recovery timer if manual sync response stalls
    let _lastMarksSemId = null; // Tracks semester ID across same-semester re-renders

    function resetSyncButtonState() {
        clearTimeout(_syncFailsafeTimer);
        _syncFailsafeTimer = null;
        const syncBtnSvg = document.querySelector('#ff-sync-marks-btn svg');
        const syncBtn = document.querySelector('#ff-sync-marks-btn');
        if (syncBtnSvg) syncBtnSvg.style.transform = `rotate(${(parseInt(syncBtnSvg.dataset.rot || 0, 10) + 0)}deg)`;
        if (syncBtn) {
            syncBtn.style.pointerEvents = 'auto';
            syncBtn.style.opacity = '1';
        }
    }

    function extractStudentIdFromDoc(doc) {
        try {
            if (!doc || typeof doc.querySelector !== 'function') return null;
            const emailEl = doc.querySelector('#m_header_topbar .m-card-user__email, .m-topbar__user-profile .m-card-user__email, .m-card-user__email');
            if (emailEl) {
                const email = (emailEl.textContent || '').trim().toLowerCase();
                if (email && email.includes('@')) return email;
            }
            const nameEl = doc.querySelector('#m_header_topbar .m-topbar__username, .m-topbar__username, .m-topbar .username');
            if (nameEl) {
                const cleaned = (nameEl.textContent || '')
                    .replace(/^(hello|hi|welcome)[,:\s]+/i, '')
                    .replace(/\s+/g, ' ')
                    .trim()
                    .toLowerCase();
                if (cleaned && cleaned !== 'student' && cleaned !== 'user') {
                    const slug = cleaned.replace(/[^a-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
                    if (slug) return slug;
                }
            }
        } catch (e) {}
        return null;
    }

    function extractFastRollCanonical(raw) {
        if (!raw || typeof raw !== 'string') return null;
        const s = raw.trim().toLowerCase();
        let m = s.match(/^(\d{2})([a-z])-?(\d{4})$/);
        if (m) return `${m[2]}${m[1]}${m[3]}`;
        m = s.match(/^([a-z])(\d{2})(\d{4})@/);
        if (m) return `${m[1]}${m[2]}${m[3]}`;
        return null;
    }

    function isSameStudentAlias(scopeA, scopeB) {
        const a = String(scopeA || '').trim();
        const b = String(scopeB || '').trim();
        if (!a || !b || a === 'default' || b === 'default') return false;
        if (a === b) return true;
        const ca = extractFastRollCanonical(a);
        const cb = extractFastRollCanonical(b);
        return Boolean(ca && cb && ca === cb);
    }

    function getCurrentStudentId() {
        if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return null;
        return extractStudentIdFromDoc(document);
    }
    window.ffGetCurrentStudentId = getCurrentStudentId;

function initState() {
    if (window.ffIsCloudflareChallenge && window.ffIsCloudflareChallenge()) return;
    try {
        chrome.storage.sync.get(['ffTheme', 'flexUiEnabled'], data => {
            if (chrome.runtime.lastError) {
                console.warn('ReFlex: Could not load settings.', chrome.runtime.lastError.message);
                return;
            }
            if (window.ffIsCloudflareChallenge && window.ffIsCloudflareChallenge()) return;

            // Theme — sync with cached localStorage and only notify if state actually changed
            const prevDark = document.documentElement.classList.contains('ff-dark');
            const wantDark = data.ffTheme === 'dark';
            try { localStorage.setItem('ff_theme', wantDark ? 'dark' : 'light'); } catch (e) {}

            if (wantDark) {
                document.documentElement.classList.add('ff-dark');
            } else {
                document.documentElement.classList.remove('ff-dark');
            }
            if (wantDark !== prevDark) {
                window.dispatchEvent(new CustomEvent('ff-theme-changed', { detail: { isDark: wantDark } }));
            }

            // UI enabled state
            const prevUiEnabled = ffUIEnabled;
            ffUIEnabled = data.flexUiEnabled !== false;
            try { localStorage.setItem('ff_ui_enabled', ffUIEnabled); } catch (e) {}
            const uiSwitch = document.querySelector('#ff-topbar-controls .ff-switch');
            if (uiSwitch) {
                uiSwitch.classList.toggle('on', ffUIEnabled);
                uiSwitch.title = ffUIEnabled ? 'Switch to Original UI' : 'Switch to ReFlex UI';
                uiSwitch.setAttribute('aria-checked', String(ffUIEnabled));
                uiSwitch.setAttribute('aria-label', uiSwitch.title);
            }
            if (ffUIEnabled !== prevUiEnabled && window.ffSetUiEnabled) {
                window.ffSetUiEnabled(ffUIEnabled);
                if (ffUIEnabled) startVisibilityAwarePolling();
            } else if (ffUIEnabled) {
                document.documentElement.classList.add('ff-enabled');
            } else {
                document.documentElement.classList.remove('ff-enabled');
            }
            ffMountFirefoxMobileHeader();
        });
    } catch (e) {
        console.warn('ReFlex: Extension context invalidated. Please refresh the page.');
    }
}


const FF_PENDING_TUTORIAL_KEY = 'ff_pending_tutorial_replay';
const FF_PENDING_TUTORIAL_TTL_MS = 20000;
let _cachedMarksUrl = null;

function normalizeFlexRoute(url) {
    try {
        const u = new URL(url, location.origin);
        let path = u.pathname + u.hash;
        path = path.replace(/#/g, '').replace(/^\/+/, '').replace(/\/+$/, '').split('?')[0].toLowerCase();
        if (path === '' || path === 'student') return 'student/home';
        return path;
    } catch (e) {
        return '';
    }
}

function findSidebarMarksLink() {
    let found = null;
    document.querySelectorAll('.m-menu__item a[href], #m_aside_left a[href]').forEach(a => {
        if (found) return;
        const rawHref = a.getAttribute('href') || '';
        if (!rawHref || rawHref === '#' || rawHref.startsWith('javascript:')) return;
        const r = normalizeFlexRoute(a.href);
        if (r === 'student/marks' || r === 'student/studentmarks') {
            found = a;
        }
    });
    return found;
}

function cacheSidebarMarksUrl() {
    if (window.ffIsCloudflareChallenge && window.ffIsCloudflareChallenge()) return;
    if (isLoginOrLoggedOutPage()) return;
    const marksLink = findSidebarMarksLink();
    if (marksLink && marksLink.href && marksLink.href.startsWith('https://flexstudent.nu.edu.pk/')) {
        if (_cachedMarksUrl === marksLink.href) return;
        _cachedMarksUrl = marksLink.href;
        try {
            chrome.storage.local.set({ ff_marks_url: marksLink.href });
        } catch (e) {}
    }
}

function isMarksPageRoute() {
    if (typeof window.ffIsMarksRoute === 'function') {
        return window.ffIsMarksRoute(location.href);
    }
    const route = normalizeFlexRoute(location.href);
    return route === 'student/marks' || route === 'student/studentmarks' || (route.includes('marks') && !route.includes('plo'));
}

function isLoginOrLoggedOutPage() {
    const path = (location.pathname + location.hash).toLowerCase();
    if (path.includes('/login')) return true;
    if (document.querySelector('.m-login')) return true;
    if (!document.querySelector('#m_aside_left, #m_header, #ff-root') && document.querySelector('form[action*="login" i], input[type="password"]')) {
        return true;
    }
    return false;
}

function clearPendingTutorialReplay() {
    try { sessionStorage.removeItem(FF_PENDING_TUTORIAL_KEY); } catch (e) {}
    window._ffReplayPending = false;
    if (window._ffPendingTutorialTimer) {
        clearTimeout(window._ffPendingTutorialTimer);
        window._ffPendingTutorialTimer = null;
    }
}

// Listener for messages from popup
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === 'REPLAY_TUTORIAL') {
        if (window.ffIsCloudflareChallenge && window.ffIsCloudflareChallenge()) {
            clearPendingTutorialReplay();
            sendResponse({ ok: false, reason: 'cloudflare' });
            return;
        }

        if (isLoginOrLoggedOutPage()) {
            clearPendingTutorialReplay();
            sendResponse({ ok: false, reason: 'not_logged_in' });
            return;
        }

        if (!ffUIEnabled) {
            clearPendingTutorialReplay();
            sendResponse({ ok: false, reason: 'ui_disabled' });
            return;
        }

        if (isMarksPageRoute()) {
            if (document.querySelector('#ff-root .ff-marks-empty-state')) {
                clearPendingTutorialReplay();
                sendResponse({ ok: false, reason: 'no_marks' });
                return;
            }

            const hasCoursePanels = Boolean(document.querySelector('#ff-root .ff-course-panel'));
            if (!hasCoursePanels) {
                const emptyAlert = document.querySelector('.m-alert--outline.alert-danger');
                if (emptyAlert && emptyAlert.textContent.includes('No Record Found')) {
                    sendResponse({ ok: false, reason: 'no_marks' });
                } else {
                    sendResponse({ ok: false, reason: 'marks_loading' });
                }
                return;
            }

            if (document.getElementById('ff-tutorial-overlay')) {
                sendResponse({ ok: true, status: 'already_open' });
                return;
            }

            clearPendingTutorialReplay();
            try {
                chrome.storage.local.set({ ff_tutorial_v2_status: 'in_progress' });
            } catch (e) {}
            if (window.ffRunTutorial) {
                window.ffRunTutorial();
                sendResponse({ ok: true, status: 'started' });
            } else {
                sendResponse({ ok: false, reason: 'not_on_marks' });
            }
            return;
        }

        // Not on Marks: if user is on an authenticated Flex portal page, navigate to Marks and auto-start
        const isAuthenticatedPortal = Boolean(document.querySelector('#m_aside_left, .m-page'));
        if (!isAuthenticatedPortal) {
            clearPendingTutorialReplay();
            sendResponse({ ok: false, reason: 'not_on_marks' });
            return;
        }

        try {
            sessionStorage.setItem(FF_PENDING_TUTORIAL_KEY, String(Date.now()));
        } catch (e) {}

        const marksLink = findSidebarMarksLink();
        if (marksLink && marksLink.href) {
            _cachedMarksUrl = marksLink.href;
        }

        sendResponse({ ok: true, status: 'navigating_to_marks' });
        setTimeout(() => {
            if (marksLink) {
                marksLink.click();
            } else {
                window.location.assign(_cachedMarksUrl || 'https://flexstudent.nu.edu.pk/');
            }
        }, 50);
    } else if (request.action === 'MARKS_ARCHIVE_UPDATED') {
        if (Array.isArray(request.archivedSemesters)) {
            _archivedSemestersList = request.archivedSemesters;
        }
        if (ffUIEnabled && isMarksPageRoute() && window._ffSemesterInfo && typeof ffRefreshMarksSemesterDropdown === 'function') {
            window._ffSemesterInfo = ffMergeSemesterInfoWithArchive(window._ffSemesterInfo, _archivedSemestersList);
            ffRefreshMarksSemesterDropdown();
        }
    } else if (request.action === 'NEW_MARKS_DATA' || request.action === 'SYNC_COMPLETED') {
        if (request.action === 'SYNC_COMPLETED') {
            resetSyncButtonState();
            if (request.archivedOnly) {
                ffShowToast('Showing saved archive — this semester is no longer live on Flex.', 'info');
                return;
            }
            if (request.error) {
                ffShowToast('Could not sync marks right now. Please try again.', 'error');
                return;
            }
        }
        if (!ffUIEnabled || !isMarksPageRoute()) return;
        // Keep archived semester view isolated from background live-semester refreshes
        if (window._ffViewingArchivedSemId) {
            if (request.semId && request.semId === window._ffViewingArchivedSemId && Array.isArray(request.marksData) && request.marksData.length > 0) {
                ffSwitchMarksSemester(window._ffViewingArchivedSemId);
            }
            return;
        }
        if (request.semId && request.semId === window._ffCurrentSemesterId && request.marksData) {
            // Background worker sent fresh data for the active semester
            // The raw background fetch lacks the lazy-loaded Grand Totals, so we graft them from the live DOM!
            document.querySelectorAll('tr.GrandtotalColumn').forEach(gtRow => {
                if (!gtRow.textContent.trim().match(/\d/)) return;
                const gtContainer = gtRow.closest('[id$="-Grand_Total_Marks"]') || gtRow.closest('table')?.closest('[id$="-Grand_Total_Marks"]');
                if (gtContainer) {
                    const code = gtContainer.id.split('-')[0].trim();
                    const targetCourse = request.marksData.find(c => c.courseName.includes(code));
                    if (targetCourse) {
                        const tds = Array.from(gtRow.querySelectorAll('td'));
                        const extractVal = (className, idx) => {
                            const el = gtRow.querySelector('.' + className);
                            const text = (el || tds[idx])?.textContent.trim() || '';
                            const match = text.match(/[-+]?[0-9]*\.?[0-9]+/);
                            return match ? parseFloat(match[0]) : null;
                        };
                        targetCourse.grandTotal = {
                            totalMarks: extractVal('GrandtotalColMarks', 0),
                            obtainedMarks: extractVal('GrandtotalObtMarks', 1),
                            classAverage: extractVal('GrandtotalClassAvg', 2),
                            min: extractVal('GrandtotalClassMin', 3),
                            max: extractVal('GrandtotalClassMax', 4),
                            stdDev: extractVal('GrandtotalClassStdDev', 5) || extractVal('GrandtotalClassStd', 5)
                        };
                    }
                }
            });
            
            // We hot-swap it without reloading the page!
            window._ffBackgroundMarksCache = request.marksData;
        }
        const incomingHasMarks = Array.isArray(request.marksData) && request.marksData.some(c => c && Array.isArray(c.categories) && c.categories.length > 0);
        if (!incomingHasMarks && document.querySelector('#ff-root .ff-marks-empty-state') && window.ffEasterEggs && typeof window.ffEasterEggs.isGamePlaying === 'function' && window.ffEasterEggs.isGamePlaying()) {
            return;
        }
        if (window.ffRunMarks) window.ffRunMarks(false);
    }
});

window.ffSyncPoller = null;
function startVisibilityAwarePolling() {
    if (window.ffIsCloudflareChallenge && window.ffIsCloudflareChallenge()) return;
    if (!ffUIEnabled) return;
    if (window.ffSyncPoller) clearInterval(window.ffSyncPoller);
    window.ffSyncPoller = setInterval(() => {
        if (!ffUIEnabled || document.visibilityState !== 'visible') return;
        if (isMarksPageRoute()) {
            try {
                chrome.runtime.sendMessage({ action: 'triggerBackgroundCheck' }).catch(()=>{});
            } catch(e){}
        }
    }, 4 * 60 * 1000); // 4 minutes
}
window.ffStartVisibilityAwarePolling = startVisibilityAwarePolling;


// ══════════════════════════════════════════════════════════════════════════
// 2. THEME & TOPBAR TOGGLE — Instant single-frame switch + topbar injection
// ══════════════════════════════════════════════════════════════════════════

function getThemeIconSvg(isDark) {
    if (isDark) {
        return `<svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"></circle><path d="M12 2v2"></path><path d="M12 20v2"></path><path d="m4.93 4.93 1.41 1.41"></path><path d="m17.66 17.66 1.41 1.41"></path><path d="M2 12h2"></path><path d="M20 12h2"></path><path d="m6.34 17.66-1.41 1.41"></path><path d="m19.07 4.93-1.41 1.41"></path></svg>`;
    }
    return `<svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"></path></svg>`;
}

function ffShowToast(message, type = 'info', durationMs = 3600) {
    document.querySelectorAll('.ff-toast').forEach(t => t.remove());
    const toast = document.createElement('div');
    toast.className = `ff-toast ff-toast-${type}`;
    toast.setAttribute('role', 'status');
    toast.textContent = message;
    document.body.appendChild(toast);
    requestAnimationFrame(() => toast.classList.add('open'));
    const wait = typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 3600;
    setTimeout(() => {
        toast.classList.remove('open');
        setTimeout(() => toast.remove(), 220);
    }, wait);
}
window.ffShowToast = ffShowToast;

let _themeTransitionRaf = null;
let _themeTransitionTimeout = null;

function ffToggleTheme() {
    if (_themeTransitionRaf) {
        cancelAnimationFrame(_themeTransitionRaf);
        _themeTransitionRaf = null;
    }
    if (_themeTransitionTimeout) {
        clearTimeout(_themeTransitionTimeout);
        _themeTransitionTimeout = null;
    }

    const removeLock = () => {
        const el = document.getElementById('ff-transition-lock');
        if (el) el.remove();
        _themeTransitionRaf = null;
        if (_themeTransitionTimeout) {
            clearTimeout(_themeTransitionTimeout);
            _themeTransitionTimeout = null;
        }
    };

    // Single-frame transition-lock: Temporarily suppress all transitions across the entire DOM
    let lock = document.getElementById('ff-transition-lock');
    if (!lock) {
        lock = document.createElement('style');
        lock.id = 'ff-transition-lock';
        lock.textContent = `
            *, *::before, *::after {
                -webkit-transition: none !important;
                -moz-transition: none !important;
                -o-transition: none !important;
                -ms-transition: none !important;
                transition: none !important;
            }
        `;
        (document.head || document.documentElement).appendChild(lock);
    }

    const nowDark = document.documentElement.classList.toggle('ff-dark');

    // Synchronize all theme switch buttons on the page
    document.querySelectorAll('.ff-theme-switch').forEach(btn => {
        btn.classList.toggle('dark', nowDark);
        const icon = btn.querySelector('.ff-theme-icon');
        if (icon) icon.innerHTML = getThemeIconSvg(nowDark);
        btn.title = nowDark ? 'Switch to Light Mode' : 'Switch to Dark Mode';
        btn.setAttribute('aria-label', btn.title);
    });

    // Force synchronous reflow so every element commits and renders in this exact single frame
    void (document.documentElement ? document.documentElement.offsetHeight : 0);

    // Re-enable normal UI transitions after paint flushes
    _themeTransitionRaf = requestAnimationFrame(() => {
        _themeTransitionRaf = requestAnimationFrame(removeLock);
    });

    // Fallback timer: guarantees removal within 200ms even if tab is switched/inactive
    _themeTransitionTimeout = setTimeout(removeLock, 200);

    // Persist theme state
    try { localStorage.setItem('ff_theme', nowDark ? 'dark' : 'light'); } catch (e) {}
    try {
        chrome.storage.sync.set({ ffTheme: nowDark ? 'dark' : 'light' }, () => {
            if (chrome.runtime.lastError) { /* ignore */ }
        });
    } catch (e) {
        console.warn('ReFlex: Could not save theme state (Extension context invalidated). Please refresh the page.');
    }

    // Dispatch event for other components (e.g. recaptcha-themer)
    window.dispatchEvent(new CustomEvent('ff-theme-changed', { detail: { isDark: nowDark } }));
    ffMountFirefoxMobileHeader();
}
window.ffToggleTheme = ffToggleTheme;

function ffEnsureBrandLogoLabel() {
    document.querySelectorAll('a.m-brand__logo-wrapper').forEach(a => {
        if (!a.getAttribute('aria-label')) a.setAttribute('aria-label', 'Flex Home');
    });
}

function ffScrollActiveSidebarItem() {
    const activeItem = document.querySelector('#m_aside_left .m-menu__item--active');
    if (activeItem && typeof activeItem.scrollIntoView === 'function') {
        try { activeItem.scrollIntoView({ block: 'nearest' }); } catch (e) {}
    }
}

let _ffMobileHeaderResizeBound = false;
function ffMountFirefoxMobileHeader(navEl) {
    try {
        if (typeof navigator === 'undefined' || !/\bFirefox\//.test(navigator.userAgent || '')) return;
        const nav = navEl ||
            document.getElementById('ff-topbar-controls')?.parentElement ||
            document.querySelector('.m-topbar__nav.m-nav, .m-topbar .m-nav, #m_header_topbar .m-nav, .m-topbar__nav, .ff-fx-mobile-nav');
        if (!nav) return;

        if (!_ffMobileHeaderResizeBound) {
            _ffMobileHeaderResizeBound = true;
            window.addEventListener('resize', () => ffMountFirefoxMobileHeader());
        }

        const rootCl = document.documentElement.classList;
        const shouldMountMobile = window.innerWidth <= 1024 && (rootCl.contains('ff-enabled') || rootCl.contains('ff-dark'));

        if (!shouldMountMobile) {
            if (nav._ffOrigParent && nav.parentNode !== nav._ffOrigParent && nav._ffOrigParent.isConnected) {
                const ref = (nav._ffOrigNextSibling && nav._ffOrigNextSibling.parentNode === nav._ffOrigParent)
                    ? nav._ffOrigNextSibling
                    : null;
                nav._ffOrigParent.insertBefore(nav, ref);
            }
            nav.classList.remove('ff-fx-mobile-nav');
            rootCl.remove('ff-fx-mobile-mounted');
            return;
        }

        const hamburger = document.getElementById('m_aside_left_offcanvas_toggle');
        const tools = (hamburger && hamburger.parentElement) || document.querySelector('#m_header .m-brand__tools');
        if (!tools) return;
        if (!nav._ffOrigParent) {
            nav._ffOrigParent = nav.parentNode;
            nav._ffOrigNextSibling = nav.nextSibling;
        }
        if (nav.parentNode !== tools) {
            tools.insertBefore(nav, (hamburger && hamburger.parentNode === tools) ? hamburger : null);
        }
        nav.classList.add('ff-fx-mobile-nav');
        if (nav.parentNode === tools) {
            rootCl.add('ff-fx-mobile-mounted');
        }

        if (typeof nav.querySelector === 'function') {
            const profileDrop = nav.querySelector('.m-topbar__user-profile');
            if (profileDrop && !profileDrop.dataset?.ffFxMobileBound) {
                if (profileDrop.dataset) profileDrop.dataset.ffFxMobileBound = '1';
                const clampProfileMenu = () => {
                    if (window.innerWidth > 1024) return;
                    const wrap = profileDrop.querySelector('.m-dropdown__wrapper');
                    if (!wrap || !wrap.style) return;
                    wrap.style.setProperty('position', 'fixed', 'important');
                    wrap.style.setProperty('top', '62px', 'important');
                    wrap.style.setProperty('right', '12px', 'important');
                    wrap.style.setProperty('left', 'auto', 'important');
                    wrap.style.setProperty('margin', '0', 'important');
                    wrap.style.setProperty('transform', 'none', 'important');
                    wrap.style.setProperty('translate', 'none', 'important');
                    wrap.style.setProperty('width', 'min(280px, calc(100vw - 24px))', 'important');
                    wrap.style.setProperty('min-width', '0', 'important');
                    wrap.style.setProperty('z-index', '250', 'important');
                };
                profileDrop.addEventListener('click', () => {
                    clampProfileMenu();
                    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(clampProfileMenu);
                    setTimeout(clampProfileMenu, 50);
                });
            }
        }
    } catch (e) {}
}
window.ffSyncFirefoxMobileHeader = ffMountFirefoxMobileHeader;

function ffInjectTopbarToggle() {
    ffEnsureBrandLogoLabel();
    ffScrollActiveSidebarItem();
    if (window.ffIsCloudflareChallenge && window.ffIsCloudflareChallenge()) return;
    if (isLoginOrLoggedOutPage()) return;
    cacheSidebarMarksUrl();
    if (document.getElementById('ff-topbar-controls')) {
        ffMountFirefoxMobileHeader();
        return;
    }

    // Try multiple topbar nav selectors in priority order
    const nav = document.querySelector(
        '.m-topbar__nav.m-nav,' +
        '.m-topbar .m-nav,' +
        '#m_header_topbar .m-nav,' +
        '.m-topbar__nav'
    );
    
    if (!nav) {
        // Retry if not found (SPA might still be rendering)
        if (!window.ffTopbarRetry) {
            let retryCount = 0;
            window.ffTopbarRetry = setInterval(() => {
                retryCount++;
                if (retryCount > 30 || isLoginOrLoggedOutPage()) { // 15 seconds max or logged out
                    clearInterval(window.ffTopbarRetry);
                    window.ffTopbarRetry = null;
                    return;
                }
                if (document.getElementById('ff-topbar-controls')) {
                    clearInterval(window.ffTopbarRetry);
                    window.ffTopbarRetry = null;
                } else if (document.querySelector('.m-topbar__nav.m-nav, .m-topbar .m-nav, #m_header_topbar .m-nav, .m-topbar__nav')) {
                    clearInterval(window.ffTopbarRetry);
                    window.ffTopbarRetry = null;
                    ffInjectTopbarToggle();
                }
            }, 500);
        }
        return;
    }

    const wrapper = document.createElement('li');
    wrapper.id = 'ff-topbar-controls';
    wrapper.className = 'm-nav__item ff-topbar-controls';

    // ── UI Toggle (ReFlex on / Original off) ────────────────────────────
    const sw = document.createElement('button');
    sw.type = 'button';
    sw.className = 'ff-switch' + (ffUIEnabled ? ' on' : '');
    sw.title = ffUIEnabled ? 'Switch to Original UI' : 'Switch to ReFlex UI';
    sw.setAttribute('role', 'switch');
    sw.setAttribute('aria-checked', String(ffUIEnabled));
    sw.setAttribute('aria-label', sw.title);
    const iconUrl = chrome.runtime.getURL('assets/icons/reflex-icon-24.png');
    sw.innerHTML = `<span class="ff-switch-thumb"><img src="${iconUrl}" width="10" height="10" alt=""></span>`;
    sw.addEventListener('click', () => {
        ffUIEnabled = !ffUIEnabled;
        sw.classList.toggle('on', ffUIEnabled);
        sw.title = ffUIEnabled ? 'Switch to Original UI' : 'Switch to ReFlex UI';
        sw.setAttribute('aria-checked', String(ffUIEnabled));
        sw.setAttribute('aria-label', sw.title);
        
        localStorage.setItem('ff_ui_enabled', ffUIEnabled);
        
        // ONLY the storage call goes in the try-catch
        try {
            chrome.storage.sync.set({ flexUiEnabled: ffUIEnabled }, () => {
                if (chrome.runtime.lastError) { /* ignore */ }
            });
        } catch (e) {
            console.warn('ReFlex: Could not save UI state (Extension context invalidated). Please refresh the page.');
        }
        if (!ffUIEnabled) {
            if (window.ffSetUiEnabled) {
                window.ffSetUiEnabled(false);
            } else {
                document.getElementById('ff-root')?.remove();
                document.documentElement.classList.remove('ff-veil-native', 'ff-enabled');
                document.querySelectorAll('[data-ff-hidden]').forEach(el => {
                    el.style.display = '';
                    delete el.dataset.ffHidden;
                });
                window.ffSyncSidebarState && window.ffSyncSidebarState();
            }
        } else {
            document.documentElement.classList.add('ff-enabled');
            if (window.ffSetUiEnabled) {
                window.ffSetUiEnabled(true);
            } else {
                const url = location.href.toLowerCase();
                if (url.includes('marks'))      window.ffRunMarks      && window.ffRunMarks();
                else if (url.includes('transcript')) window.ffRunTranscript && window.ffRunTranscript();
                else if (url.includes('attendance')) window.ffRunAttendance && window.ffRunAttendance();
                window.ffInjectSidebarToggle && window.ffInjectSidebarToggle();
            }
        }
        if (window.ffEasterEggs && typeof window.ffEasterEggs.onUiToggle === 'function') {
            window.ffEasterEggs.onUiToggle(ffUIEnabled, sw);
        }
    });

    // ── Theme Toggle (Sun / Moon SVG) ────────────────────────────────────
    const isDark = document.documentElement.classList.contains('ff-dark');
    const themeBtn = document.createElement('button');
    themeBtn.type = 'button';
    themeBtn.className = 'ff-theme-switch' + (isDark ? ' dark' : '');
    themeBtn.title = isDark ? 'Switch to Light Mode' : 'Switch to Dark Mode';
    themeBtn.setAttribute('aria-label', themeBtn.title);
    themeBtn.innerHTML = `<span class="ff-theme-icon" aria-hidden="true">${getThemeIconSvg(isDark)}</span>`;
    themeBtn.addEventListener('click', () => {
        ffToggleTheme();
    });

    const swLabel = document.createElement('span');
    swLabel.className = 'ff-switch-label';
    swLabel.textContent = 'ReFlex';
    swLabel.setAttribute('aria-hidden', 'true');

    wrapper.appendChild(swLabel);
    wrapper.appendChild(sw);
    wrapper.appendChild(themeBtn);
    nav.prepend(wrapper);
    ffMountFirefoxMobileHeader(nav);
}
window.ffInjectTopbarToggle = ffInjectTopbarToggle;

// ══════════════════════════════════════════════════════════════════════════
// 2.5. LOGIN PAGE TOGGLE & RECAPTCHA THEMING
// ══════════════════════════════════════════════════════════════════════════

function ffEnhanceLoginAutofill() {
    if (!window.location.pathname.toLowerCase().includes('/login')) return;
    try {
        const forms = Array.from(document.querySelectorAll('form'));
        const loginForm = forms.find(f => f.querySelector('input[type="password"]')) || null;
        const scope = loginForm || document;
        const passInput = scope.querySelector('input[type="password"]');
        if (!passInput) return;

        if (loginForm) {
            const formAc = (loginForm.getAttribute('autocomplete') || '').trim().toLowerCase();
            if (!formAc || formAc === 'off') {
                loginForm.setAttribute('autocomplete', 'on');
            }
        }

        const rollInput =
            scope.querySelector('input[name*="user" i]:not([type="hidden"]), input[name*="roll" i]:not([type="hidden"]), input[id*="inputmask" i]:not([type="hidden"]), input[placeholder*="roll" i]:not([type="hidden"])') ||
            scope.querySelector('input[type="text"]:not([type="hidden"])');

        if (rollInput) {
            const rollAc = (rollInput.getAttribute('autocomplete') || '').trim().toLowerCase();
            if (!rollAc || rollAc === 'off') {
                rollInput.setAttribute('autocomplete', 'username');
            }
        }

        const passAc = (passInput.getAttribute('autocomplete') || '').trim().toLowerCase();
        if (!passAc || passAc === 'off' || passAc === 'new-password') {
            passInput.setAttribute('autocomplete', 'current-password');
        }
    } catch (e) {}
}
window.ffEnhanceLoginAutofill = ffEnhanceLoginAutofill;

function ffInjectLoginToggle() {
    if (!window.location.pathname.toLowerCase().includes('/login')) return;
    if (document.getElementById('ff-login-theme-toggle')) return;

    const isDark = document.documentElement.classList.contains('ff-dark');
    const themeBtn = document.createElement('button');
    themeBtn.type = 'button';
    themeBtn.id = 'ff-login-theme-toggle';
    themeBtn.className = 'ff-theme-switch ff-login-theme-switch' + (isDark ? ' dark' : '');
    themeBtn.title = isDark ? 'Switch to Light Mode' : 'Switch to Dark Mode';
    themeBtn.setAttribute('aria-label', themeBtn.title);
    themeBtn.innerHTML = `<span class="ff-theme-icon" aria-hidden="true">${getThemeIconSvg(isDark)}</span>`;
    
    themeBtn.addEventListener('click', () => {
        ffToggleTheme();
    });

    document.body.appendChild(themeBtn);
}
window.ffInjectLoginToggle = ffInjectLoginToggle;

function ffInjectRecaptchaThemer() {
    if (!window.location.pathname.toLowerCase().includes('/login')) return;

    // Synchronously pre-stamp dark theme before injecting the main-world script
    // so Turnstile/reCAPTCHA mounts dark on its very first render pass.
    if (document.documentElement.classList.contains('ff-dark')) {
        try {
            document.querySelectorAll('.g-recaptcha:not([data-theme]), .cf-turnstile:not([data-theme])').forEach(el => {
                el.setAttribute('data-theme', 'dark');
            });
        } catch (e) {}
    }

    // Inject main-world script to intercept grecaptcha / turnstile
    const script = document.createElement('script');
    script.src = chrome.runtime.getURL('src/content/recaptcha-themer.js');
    (document.head || document.documentElement).appendChild(script);

    // DOM Observer for existing/new recaptcha or turnstile elements
    const observer = new MutationObserver((mutations) => {
        const isDark = document.documentElement.classList.contains('ff-dark');
        if (!isDark) return;

        let shouldReset = false;
        mutations.forEach(m => {
            if (m.target && m.target.nodeType === 1 && m.target.closest && m.target.closest('.g-recaptcha, .cf-turnstile')) return;
            m.addedNodes.forEach(n => {
                if (n.nodeType === 1) {
                    if (n.classList && (n.classList.contains('g-recaptcha') || n.classList.contains('cf-turnstile'))) {
                        if (!n.hasAttribute('data-theme')) {
                            n.setAttribute('data-theme', 'dark');
                            if (n.childElementCount > 0) shouldReset = true;
                        }
                    } else if (n.querySelectorAll) {
                        n.querySelectorAll('.g-recaptcha:not([data-theme="dark"]), .cf-turnstile:not([data-theme="dark"])').forEach(el => {
                            el.setAttribute('data-theme', 'dark');
                            if (el.childElementCount > 0) shouldReset = true;
                        });
                    }
                }
            });
        });

        if (shouldReset) {
             window.dispatchEvent(new CustomEvent('ff-theme-changed', { detail: { isDark: true } }));
        }
    });

    observer.observe(document.body, { childList: true, subtree: true });
    window.ffRecaptchaObserver = observer;
}
window.ffInjectRecaptchaThemer = ffInjectRecaptchaThemer;

// ══════════════════════════════════════════════════════════════════════════
// 2.55. LOGIN REMEMBER ME AUTO SIGN-IN & LOGOUT GUARD
// ══════════════════════════════════════════════════════════════════════════

const FF_AUTOLOGIN_ATTEMPT_KEY = 'ff_autologin_attempt';
const FF_MANUAL_LOGOUT_KEY = 'ff_manual_logout_ts';
const FF_AUTOLOGIN_LOCK_KEY = 'ff_autologin_lock_ts';
const FF_AUTOLOGIN_ATTEMPT_TTL_MS = 25 * 1000;
const FF_AUTOLOGIN_BOUNCE_GUARD_MS = 8 * 1000;
const FF_MANUAL_LOGOUT_TTL_MS = 60 * 1000;
const FF_AUTOLOGIN_LOCK_TTL_MS = 5 * 1000;
const FF_AUTOLOGIN_COUNTDOWN_MS = 650;
const FF_AUTOLOGIN_MAX_WAIT_MS = 90 * 1000;
const FF_AUTOLOGIN_NO_WIDGET_GRACE_MS = 2500;

let _ffLogoutGuardBound = false;
let _ffCommitAttemptedForLoad = false;
let _ffLoginAutoState = null;
let _ffBounceClearTimer = null;

function isIncognitoContext() {
    try {
        return Boolean(typeof chrome !== 'undefined' && chrome.extension && chrome.extension.inIncognitoContext);
    } catch (e) {
        return false;
    }
}

function sendVaultMessage(payload, callback) {
    try {
        if (typeof chrome === 'undefined' || !chrome.runtime || typeof chrome.runtime.sendMessage !== 'function') {
            if (callback) callback(null);
            return;
        }
        chrome.runtime.sendMessage(payload, (res) => {
            if (chrome.runtime && chrome.runtime.lastError) {
                if (callback) callback(null);
                return;
            }
            if (callback) callback(res || null);
        });
    } catch (e) {
        if (callback) callback(null);
    }
}

function ffSafeSessionGet(key) {
    try { return sessionStorage.getItem(key); } catch (e) { return null; }
}

function ffSafeSessionSet(key, val) {
    try { sessionStorage.setItem(key, String(val)); } catch (e) {}
}

function ffSafeSessionRemove(key) {
    try { sessionStorage.removeItem(key); } catch (e) {}
}

function ffSafeLocalGet(key) {
    try { return localStorage.getItem(key); } catch (e) { return null; }
}

function ffSafeLocalSet(key, val) {
    try { localStorage.setItem(key, String(val)); } catch (e) {}
}

function ffSetLoginInputValue(input, val) {
    if (!input) return;
    try {
        const proto = (typeof window !== 'undefined' && window.HTMLInputElement && window.HTMLInputElement.prototype)
            ? window.HTMLInputElement.prototype
            : null;
        const setter = proto ? Object.getOwnPropertyDescriptor(proto, 'value')?.set : null;
        if (setter) setter.call(input, val);
        else input.value = val;
    } catch (e) {
        input.value = val;
    }
    try {
        const Evt = typeof Event === 'function' ? Event : null;
        if (Evt && typeof input.dispatchEvent === 'function') {
            input.dispatchEvent(new Evt('setvalue', { bubbles: true }));
            input.dispatchEvent(new Evt('input', { bubbles: true }));
            input.dispatchEvent(new Evt('change', { bubbles: true }));
            input.dispatchEvent(new Evt('keyup', { bubbles: true }));
            input.dispatchEvent(new Evt('blur', { bubbles: true }));
        }
    } catch (e) {}
}

function isMaskOnlyRoll(val) {
    const s = String(val || '').trim();
    return !s || /^[-_\s]+$/.test(s);
}

function isElementVisiblyShown(el) {
    if (!el) return false;
    try {
        if (el.hidden) return false;
        if (el.style && (el.style.display === 'none' || el.style.visibility === 'hidden')) return false;
        if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
            const cs = window.getComputedStyle(el);
            if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0')) return false;
        }
        if ('offsetParent' in el && el.offsetParent === null) return false;
    } catch (e) {}
    return true;
}

function findLogoutTrigger(target) {
    if (!target || typeof target.closest !== 'function') return null;
    const el = target.closest('a, button, [role="button"], input[type="submit"], input[type="button"]');
    if (!el) return null;
    const href = (el.getAttribute && el.getAttribute('href')) || '';
    const id = el.id || '';
    const cls = typeof el.className === 'string' ? el.className : '';
    const onclick = (el.getAttribute && el.getAttribute('onclick')) || '';
    if (/logout|logoff|signout/i.test(`${href} ${id} ${cls} ${onclick}`)) return el;
    const text = (el.textContent || el.value || '').replace(/\s+/g, ' ').trim();
    if (/^(log\s*out|sign\s*out)$/i.test(text)) return el;
    return null;
}

function ffInitAuthenticatedAuthGuard() {
    if (window.ffIsCloudflareChallenge && window.ffIsCloudflareChallenge()) return;
    if (isLoginOrLoggedOutPage()) return;

    const attemptRaw = ffSafeSessionGet(FF_AUTOLOGIN_ATTEMPT_KEY);
    if (attemptRaw) {
        const attemptTs = parseInt(attemptRaw, 10);
        const elapsed = Date.now() - attemptTs;
        if (Number.isNaN(attemptTs) || elapsed < 0 || elapsed >= FF_AUTOLOGIN_BOUNCE_GUARD_MS) {
            ffSafeSessionRemove(FF_AUTOLOGIN_ATTEMPT_KEY);
        } else if (!_ffBounceClearTimer) {
            _ffBounceClearTimer = setTimeout(() => {
                _ffBounceClearTimer = null;
                if (!isLoginOrLoggedOutPage()) {
                    ffSafeSessionRemove(FF_AUTOLOGIN_ATTEMPT_KEY);
                }
            }, FF_AUTOLOGIN_BOUNCE_GUARD_MS - elapsed);
        }
    }
    ffSafeSessionRemove(FF_MANUAL_LOGOUT_KEY);

    if (!_ffCommitAttemptedForLoad && !isIncognitoContext()) {
        const hasPortalChrome = Boolean(document.querySelector('#m_aside_left, #m_header, .m-page'));
        if (hasPortalChrome) {
            _ffCommitAttemptedForLoad = true;
            const commitRetryDelays = [400, 1000];
            const commitPendingWithRetry = (attempt = 0) => {
                if (isLoginOrLoggedOutPage() || ffSafeSessionGet(FF_MANUAL_LOGOUT_KEY)) return;
                sendVaultMessage({ action: 'FF_LOGIN_COMMIT_PENDING' }, (res) => {
                    if (isLoginOrLoggedOutPage() || ffSafeSessionGet(FF_MANUAL_LOGOUT_KEY)) return;
                    if ((!res || res.retryable || res.ok === false) && attempt < commitRetryDelays.length) {
                        setTimeout(() => commitPendingWithRetry(attempt + 1), commitRetryDelays[attempt]);
                    }
                });
            };
            commitPendingWithRetry(0);
        }
    }

    if (!_ffLogoutGuardBound) {
        _ffLogoutGuardBound = true;
        document.addEventListener('click', (e) => {
            if (!findLogoutTrigger(e && e.target)) return;
            ffSafeSessionSet(FF_MANUAL_LOGOUT_KEY, Date.now());
            ffSafeSessionRemove(FF_AUTOLOGIN_ATTEMPT_KEY);
            sendVaultMessage({ action: 'FF_LOGIN_CLEAR_SAVED' });
        }, true);
    }
}
window.ffInitAuthenticatedAuthGuard = ffInitAuthenticatedAuthGuard;

function getLoginDom() {
    const forms = Array.from(document.querySelectorAll('form'));
    const loginForm = forms.find(f => f && typeof f.querySelector === 'function' && f.querySelector('input[type="password"]')) || null;
    const scope = loginForm || document;
    const passInput = scope.querySelector('input[type="password"]');
    if (!passInput) return null;

    const rollInput =
        scope.querySelector('input[name*="user" i]:not([type="hidden"]), input[name*="roll" i]:not([type="hidden"]), input[id*="inputmask" i]:not([type="hidden"]), input[placeholder*="roll" i]:not([type="hidden"])') ||
        scope.querySelector('input[type="text"]:not([type="hidden"])');

    let rememberCheckbox = scope.querySelector('input[type="checkbox"][name*="remember" i], input[type="checkbox"][id*="remember" i]');
    if (!rememberCheckbox && typeof scope.querySelectorAll === 'function') {
        const boxes = Array.from(scope.querySelectorAll('input[type="checkbox"]'));
        rememberCheckbox = boxes.find(cb => {
            const label = cb.closest ? cb.closest('label') : null;
            const txt = (label && label.textContent) || (cb.parentElement && cb.parentElement.textContent) || '';
            return /remember/i.test(txt);
        }) || null;
    }

    let submitBtn = scope.querySelector('#m_login_signin_submit, button[type="submit"], input[type="submit"]');
    if (!submitBtn && typeof scope.querySelectorAll === 'function') {
        const btns = Array.from(scope.querySelectorAll('button, input[type="button"]'));
        submitBtn = btns.find(b => /^(sign\s*in|log\s*in)$/i.test((b.textContent || b.value || '').replace(/\s+/g, ' ').trim())) || null;
    }

    return { loginForm, scope, rollInput, passInput, rememberCheckbox, submitBtn };
}

function hasLoginErrorBanner() {
    try {
        const candidates = document.querySelectorAll(
            '.alert-danger, .m-alert--outline.alert-danger, .validation-summary-errors, .field-validation-error, .toast-error, .swal2-error, .m-login .text-danger'
        );
        for (const el of candidates) {
            if (isElementVisiblyShown(el) && (el.textContent || '').trim().length > 0) {
                return true;
            }
        }
    } catch (e) {}
    return false;
}

function isSignInFormVisible(dom) {
    if (!dom || !dom.submitBtn) return false;
    try {
        const mLogin = document.querySelector('.m-login');
        if (mLogin && mLogin.classList && mLogin.classList.contains('m-login--forget-password')) {
            return false;
        }
    } catch (e) {}
    return isElementVisiblyShown(dom.submitBtn);
}

function getCaptchaReadiness(scope, mountTs) {
    try {
        const doc = scope || document;
        const responses = [];
        if (typeof doc.querySelectorAll === 'function') {
            doc.querySelectorAll('input[name="cf-turnstile-response"], textarea[name="g-recaptcha-response"], input[name="g-recaptcha-response"]')
                .forEach(el => responses.push(el));
        }
        if (doc !== document && typeof document.querySelectorAll === 'function') {
            document.querySelectorAll('input[name="cf-turnstile-response"], textarea[name="g-recaptcha-response"], input[name="g-recaptcha-response"]')
                .forEach(el => { if (!responses.includes(el)) responses.push(el); });
        }
        for (const el of responses) {
            if (typeof el.value === 'string' && el.value.trim().length > 20) {
                return 'ready';
            }
        }
        if (responses.length > 0) return 'waiting';

        const hasWidgetOrScript = Boolean(document.querySelector(
            '.cf-turnstile, iframe[src*="challenges.cloudflare.com/turnstile"], .g-recaptcha, iframe[src*="recaptcha"], script[src*="turnstile"], script[src*="recaptcha"]'
        ));
        if (hasWidgetOrScript) return 'waiting';
    } catch (e) {}

    return (Date.now() - mountTs >= FF_AUTOLOGIN_NO_WIDGET_GRACE_MS) ? 'ready' : 'waiting';
}

function ffTearDownLoginAutoSignIn() {
    if (!_ffLoginAutoState) return;
    const st = _ffLoginAutoState;
    _ffLoginAutoState = null;
    st.cancelled = true;
    if (st.pollTimer) { clearInterval(st.pollTimer); st.pollTimer = null; }
    if (st.countdownTimer) { clearTimeout(st.countdownTimer); st.countdownTimer = null; }
    if (st.evalTimer) { clearTimeout(st.evalTimer); st.evalTimer = null; }
    if (st.readyTimer) { clearTimeout(st.readyTimer); st.readyTimer = null; }
    if (st.vaultRetryTimer) { clearTimeout(st.vaultRetryTimer); st.vaultRetryTimer = null; }
    st.vaultRetryPending = false;
    if (Array.isArray(st.postSubmitTimers)) {
        st.postSubmitTimers.forEach(id => clearTimeout(id));
        st.postSubmitTimers = [];
    }
    if (st.observer && typeof st.observer.disconnect === 'function') {
        st.observer.disconnect();
        st.observer = null;
    }
    if (st.cleanups) {
        st.cleanups.forEach(fn => { try { fn(); } catch (e) {} });
        st.cleanups = [];
    }
    st.statusEl?.remove?.();
    st.hintEl?.remove?.();
}
window.ffTearDownLoginAutoSignIn = ffTearDownLoginAutoSignIn;

function ffInitLoginAutoSignIn() {
    if (!window.location.pathname.toLowerCase().includes('/login')) return;
    if (window.ffIsCloudflareChallenge && window.ffIsCloudflareChallenge()) return;
    if (isIncognitoContext()) return;
    if (_ffLoginAutoState) return;

    const dom = getLoginDom();
    if (!dom || !dom.rollInput || !dom.passInput || !dom.submitBtn) return;

    const state = {
        cancelled: false,
        isProgrammaticFill: false,
        isAutoSubmitting: false,
        lastStageTs: 0,
        mountTs: Date.now(),
        pollTimer: null,
        countdownTimer: null,
        evalTimer: null,
        readyTimer: null,
        vaultRetryTimer: null,
        vaultRetryPending: false,
        vaultVisRetryBound: false,
        postSubmitTimers: [],
        observer: null,
        cleanups: [],
        statusEl: null,
        lastStatusKey: null,
        refillCount: 0,
        precheckedByReflex: false,
        savedRoll: '',
        hintEl: null,
        savedCreds: null,
        countingDown: false
    };
    _ffLoginAutoState = state;

    const addListener = (target, type, fn, opts) => {
        if (!target || typeof target.addEventListener !== 'function') return;
        target.addEventListener(type, fn, opts);
        state.cleanups.push(() => {
            if (typeof target.removeEventListener === 'function') target.removeEventListener(type, fn, opts);
        });
    };

    const stopWatchers = () => {
        if (state.pollTimer) { clearInterval(state.pollTimer); state.pollTimer = null; }
        if (state.countdownTimer) { clearTimeout(state.countdownTimer); state.countdownTimer = null; }
        if (state.evalTimer) { clearTimeout(state.evalTimer); state.evalTimer = null; }
        if (state.readyTimer) { clearTimeout(state.readyTimer); state.readyTimer = null; }
        if (state.vaultRetryTimer) { clearTimeout(state.vaultRetryTimer); state.vaultRetryTimer = null; }
        state.vaultRetryPending = false;
        if (Array.isArray(state.postSubmitTimers) && state.postSubmitTimers.length) {
            state.postSubmitTimers.forEach(id => clearTimeout(id));
            state.postSubmitTimers = [];
        }
        state.countingDown = false;
        if (state.observer && typeof state.observer.disconnect === 'function') {
            state.observer.disconnect();
            state.observer = null;
        }
    };

    const updateRememberHint = () => {
        if (!dom.rememberCheckbox) return;
        if (!state.hintEl) {
            const label = (dom.rememberCheckbox.closest && dom.rememberCheckbox.closest('label')) || dom.rememberCheckbox.parentElement;
            if (!label || typeof document.createElement !== 'function') return;
            const hint = document.createElement('span');
            hint.id = 'ff-remember-hint';
            hint.className = 'ff-remember-hint';
            // Insert after <label class="m-checkbox"> so Metronic's `.m-checkbox > span` checkbox box CSS never applies to it
            if (label.parentNode && typeof label.parentNode.insertBefore === 'function') {
                label.parentNode.insertBefore(hint, label.nextSibling || null);
            } else {
                label.appendChild(hint);
            }
            state.hintEl = hint;
        }
        const checked = Boolean(dom.rememberCheckbox.checked);
        state.hintEl.className = checked ? 'ff-remember-hint' : 'ff-remember-hint is-idle';
        state.hintEl.textContent = checked ? '· Auto sign-in' : '↳ yes, it actually works now';
        state.hintEl.style.display = checked ? 'inline' : 'block';
    };

    const showStatus = (message, { paused = false, showCancel = false } = {}) => {
        if (typeof document.createElement !== 'function') return;
        const statusKey = `${message}|${paused ? 1 : 0}|${showCancel ? 1 : 0}`;
        if (state.statusEl && state.statusEl.isConnected !== false && state.lastStatusKey === statusKey) {
            return;
        }
        if (!state.statusEl) {
            const pill = document.createElement('div');
            pill.id = 'ff-autologin-status';
            pill.className = 'ff-autologin-status';
            pill.setAttribute('role', 'status');
            const anchor = (dom.submitBtn.closest && dom.submitBtn.closest('.m-login__form-action')) || dom.submitBtn;
            if (anchor && anchor.parentNode && typeof anchor.parentNode.insertBefore === 'function') {
                anchor.parentNode.insertBefore(pill, anchor);
            } else if (dom.loginForm && typeof dom.loginForm.appendChild === 'function') {
                dom.loginForm.appendChild(pill);
            }
            state.statusEl = pill;
        }
        state.lastStatusKey = statusKey;
        state.statusEl.className = 'ff-autologin-status' + (paused ? ' is-paused' : '');
        state.statusEl.textContent = '';

        const dot = document.createElement('span');
        dot.className = 'ff-autologin-dot';
        dot.setAttribute('aria-hidden', 'true');
        state.statusEl.appendChild(dot);

        const textSpan = document.createElement('span');
        textSpan.className = 'ff-autologin-text';
        textSpan.textContent = message;
        state.statusEl.appendChild(textSpan);

        if (showCancel) {
            const cancelBtn = document.createElement('button');
            cancelBtn.type = 'button';
            cancelBtn.className = 'ff-autologin-cancel';
            cancelBtn.textContent = 'Cancel';
            cancelBtn.addEventListener('click', (e) => {
                if (e && typeof e.preventDefault === 'function') e.preventDefault();
                cancelAutoSignIn('Auto sign-in cancelled');
            });
            state.statusEl.appendChild(cancelBtn);
        }
    };

    const cancelAutoSignIn = (reasonMsg) => {
        if (state.cancelled && !state.pollTimer && !state.countdownTimer) return;
        state.cancelled = true;
        stopWatchers();
        if (reasonMsg) {
            showStatus(reasonMsg, { paused: true, showCancel: false });
        } else if (state.statusEl && typeof state.statusEl.remove === 'function') {
            state.statusEl.remove();
            state.statusEl = null;
            state.lastStatusKey = null;
        }
    };

    // Bind manual submit staging (2-stage commit) + uncheck clearing
    const handleManualSubmit = () => {
        if (state.isAutoSubmitting) return;
        const now = Date.now();
        if (now - state.lastStageTs < 300) return;
        state.lastStageTs = now;

        state.cancelled = true;
        stopWatchers();

        if (!dom.rememberCheckbox) return;
        if (dom.rememberCheckbox.checked) {
            const roll = (dom.rollInput.value || '').trim();
            const password = dom.passInput.value || '';
            if (!isMaskOnlyRoll(roll) && password) {
                sendVaultMessage({ action: 'FF_LOGIN_STAGE_PENDING', roll, password });
            }
        } else {
            sendVaultMessage({ action: 'FF_LOGIN_CLEAR_SAVED' });
        }
    };

    if (dom.loginForm) addListener(dom.loginForm, 'submit', handleManualSubmit, true);
    addListener(dom.submitBtn, 'click', handleManualSubmit, true);

    if (dom.rememberCheckbox) {
        updateRememberHint();
        addListener(dom.rememberCheckbox, 'change', () => {
            state.precheckedByReflex = false;
            updateRememberHint();
            if (!dom.rememberCheckbox.checked) {
                cancelAutoSignIn('');
                sendVaultMessage({ action: 'FF_LOGIN_CLEAR_SAVED' });
            }
        });
    }

    const handleUserEdit = (e) => {
        if (state.isProgrammaticFill || state.isAutoSubmitting) return;
        if (e && e.isTrusted === false) return;
        if (e && e.type === 'keydown') {
            const k = e.key || '';
            if (k === 'Shift' || k === 'Control' || k === 'Alt' || k === 'Meta' || k === 'CapsLock' || /^F\d{1,2}$/.test(k)) {
                return;
            }
        }
        if (!state.cancelled && (state.savedCreds || state.vaultRetryPending)) {
            cancelAutoSignIn('');
        }
        if (state.precheckedByReflex && dom.rememberCheckbox && state.savedRoll && (e?.target === dom.rollInput || e?.type === 'input' || e?.type === 'paste')) {
            const curRoll = (dom.rollInput.value || '').trim().toLowerCase();
            const origRoll = state.savedRoll.trim().toLowerCase();
            if (curRoll !== origRoll) {
                state.precheckedByReflex = false;
                dom.rememberCheckbox.checked = false;
                updateRememberHint();
            }
        }
    };
    addListener(dom.rollInput, 'input', handleUserEdit);
    addListener(dom.rollInput, 'keydown', handleUserEdit);
    addListener(dom.rollInput, 'paste', handleUserEdit);
    addListener(dom.passInput, 'input', handleUserEdit);
    addListener(dom.passInput, 'keydown', handleUserEdit);
    addListener(dom.passInput, 'paste', handleUserEdit);

    const forgetTrigger = document.querySelector('#m_login_forget_password, a[href*="forget" i], a[href*="forgot" i]');
    if (forgetTrigger) {
        addListener(forgetTrigger, 'click', () => cancelAutoSignIn(''));
    }

    // Check manual logout flag (handles async storage removal race after clicking Logout)
    const manualLogoutRaw = ffSafeSessionGet(FF_MANUAL_LOGOUT_KEY);
    if (manualLogoutRaw) {
        const ts = parseInt(manualLogoutRaw, 10);
        ffSafeSessionRemove(FF_MANUAL_LOGOUT_KEY);
        ffSafeSessionRemove(FF_AUTOLOGIN_ATTEMPT_KEY);
        if (!Number.isNaN(ts) && (Date.now() - ts) < FF_MANUAL_LOGOUT_TTL_MS) {
            if (dom.rememberCheckbox) dom.rememberCheckbox.checked = false;
            updateRememberHint();
            sendVaultMessage({ action: 'FF_LOGIN_CLEAR_SAVED' });
            showStatus('Auto sign-in cleared after logout', { paused: true, showCancel: false });
            return;
        }
    }

    const fillCredentials = (roll, password) => {
        state.isProgrammaticFill = true;
        try {
            if (roll && (isMaskOnlyRoll(dom.rollInput.value) || dom.rollInput.value.trim() !== roll)) {
                ffSetLoginInputValue(dom.rollInput, roll);
            }
            if (password && dom.passInput.value !== password) {
                ffSetLoginInputValue(dom.passInput, password);
            }
        } finally {
            state.isProgrammaticFill = false;
        }
    };

    const attemptAutoSubmit = () => {
        if (state.cancelled || state.isAutoSubmitting || !state.savedCreds) return;
        if (document.visibilityState === 'hidden') {
            state.countingDown = false;
            return;
        }
        if (!isSignInFormVisible(dom)) {
            cancelAutoSignIn('');
            return;
        }
        if (hasLoginErrorBanner()) {
            cancelAutoSignIn('Auto sign-in paused — check your details or click Sign In');
            return;
        }

        // Recover if late jQuery Inputmask wiped Roll No. back to '-'
        fillCredentials(state.savedCreds.roll, state.savedCreds.password);

        if (isMaskOnlyRoll(dom.rollInput.value) || !dom.passInput.value) {
            cancelAutoSignIn('Auto sign-in paused — please enter your details');
            return;
        }

        if (dom.submitBtn.disabled || (dom.submitBtn.classList && dom.submitBtn.classList.contains('m-loader'))) {
            state.countingDown = false;
            return;
        }

        const lockTs = parseInt(ffSafeLocalGet(FF_AUTOLOGIN_LOCK_KEY) || '0', 10);
        if (!Number.isNaN(lockTs) && lockTs > 0 && (Date.now() - lockTs) < FF_AUTOLOGIN_LOCK_TTL_MS) {
            cancelAutoSignIn('Signing in in another tab…');
            return;
        }

        ffSafeSessionSet(FF_AUTOLOGIN_ATTEMPT_KEY, Date.now());
        ffSafeLocalSet(FF_AUTOLOGIN_LOCK_KEY, Date.now());
        state.isAutoSubmitting = true;
        state.cancelled = true;
        stopWatchers();
        showStatus(`Signing in as ${state.savedCreds.roll}…`, { showCancel: false });
        try {
            dom.submitBtn.click();
        } finally {
            state.isAutoSubmitting = false;
        }
        [800, 2000, 4500].forEach(delay => {
            const tid = setTimeout(() => {
                if (_ffLoginAutoState !== state) return;
                if (hasLoginErrorBanner()) {
                    state.postSubmitTimers.forEach(id => clearTimeout(id));
                    state.postSubmitTimers = [];
                    showStatus('Sign-in failed — check error above or click Sign In', { paused: true, showCancel: false });
                }
            }, delay);
            state.postSubmitTimers.push(tid);
        });
    };

    const evaluate = () => {
        if (state.cancelled || state.isAutoSubmitting || !state.savedCreds) return;
        if (document.visibilityState === 'hidden') return;
        if (Date.now() - state.mountTs > FF_AUTOLOGIN_MAX_WAIT_MS) {
            cancelAutoSignIn('Verification timed out — click Sign In when ready');
            return;
        }
        if (!isSignInFormVisible(dom)) {
            cancelAutoSignIn('');
            return;
        }
        if (hasLoginErrorBanner()) {
            cancelAutoSignIn('Auto sign-in paused — check your details or click Sign In');
            return;
        }

        // Keep Inputmask cleanly filled if it initialized after load (capped to avoid input storms)
        if (isMaskOnlyRoll(dom.rollInput.value) && state.refillCount < 10) {
            state.refillCount++;
            fillCredentials(state.savedCreds.roll, state.savedCreds.password);
        }

        const readiness = getCaptchaReadiness(dom.scope, state.mountTs);
        if (readiness === 'ready') {
            if (!state.countingDown) {
                state.countingDown = true;
                showStatus(`Signing in as ${state.savedCreds.roll}…`, { showCancel: true });
                state.countdownTimer = setTimeout(attemptAutoSubmit, FF_AUTOLOGIN_COUNTDOWN_MS);
            }
        } else {
            showStatus('Waiting for Cloudflare verification…', { showCancel: true });
        }
    };

    const VAULT_RETRY_DELAYS = [250, 600, 1200, 2000, 3000];
    const requestSavedVault = (attempt = 0) => {
        if (_ffLoginAutoState !== state || state.cancelled) {
            state.vaultRetryPending = false;
            return;
        }
        state.vaultRetryPending = true;
        sendVaultMessage({ action: 'FF_LOGIN_GET_SAVED' }, (res) => {
            if (_ffLoginAutoState !== state || state.cancelled) {
                state.vaultRetryPending = false;
                return;
            }
            if (!res || res.retryable || res.ok === false) {
                if (attempt < VAULT_RETRY_DELAYS.length) {
                    state.vaultRetryTimer = setTimeout(() => {
                        state.vaultRetryTimer = null;
                        requestSavedVault(attempt + 1);
                    }, VAULT_RETRY_DELAYS[attempt]);
                    return;
                }
                state.vaultRetryPending = false;
                if (document.visibilityState === 'hidden' && !state.vaultVisRetryBound) {
                    state.vaultVisRetryBound = true;
                    addListener(document, 'visibilitychange', () => {
                        if (document.visibilityState === 'visible' && !state.cancelled && !state.savedCreds && _ffLoginAutoState === state) {
                            requestSavedVault(VAULT_RETRY_DELAYS.length);
                        }
                    }, { once: true });
                }
                return;
            }
            state.vaultRetryPending = false;
            if (!res.hasSaved || !res.roll || !res.password) return;

        state.savedRoll = res.roll;
        if (dom.rememberCheckbox) {
            const wasAlreadyChecked = Boolean(dom.rememberCheckbox.checked);
            dom.rememberCheckbox.checked = true;
            if (!wasAlreadyChecked) state.precheckedByReflex = true;
            updateRememberHint();
        }

        const attemptRaw = ffSafeSessionGet(FF_AUTOLOGIN_ATTEMPT_KEY);
        const attemptTs = attemptRaw ? parseInt(attemptRaw, 10) : 0;
        const hadRecentAttempt = !Number.isNaN(attemptTs) && attemptTs > 0 && (Date.now() - attemptTs) < FF_AUTOLOGIN_ATTEMPT_TTL_MS;

        if (hasLoginErrorBanner() || hadRecentAttempt) {
            ffSafeSessionRemove(FF_AUTOLOGIN_ATTEMPT_KEY);
            sendVaultMessage({ action: 'FF_LOGIN_DISCARD_PENDING' });
            showStatus('Auto sign-in paused — check your details or click Sign In', { paused: true, showCancel: false });
            return;
        }

        state.savedCreds = { roll: res.roll, password: res.password };

        let started = false;
        const startAutoFillAndWatch = () => {
            if (started || _ffLoginAutoState !== state || state.cancelled) return;
            started = true;
            if (state.readyTimer) { clearTimeout(state.readyTimer); state.readyTimer = null; }
            fillCredentials(res.roll, res.password);

            addListener(document, 'visibilitychange', () => {
                if (document.visibilityState === 'visible') {
                    state.mountTs = Date.now();
                    evaluate();
                } else if (state.countdownTimer) {
                    clearTimeout(state.countdownTimer);
                    state.countdownTimer = null;
                    state.countingDown = false;
                }
            });

            const isOwnLoginMutation = (mutations) => {
                if (!Array.isArray(mutations) || mutations.length === 0) return false;
                const selfIds = new Set(['ff-autologin-status', 'ff-remember-hint']);
                for (const m of mutations) {
                    if (m && m.target && m.target.nodeType === 1 && typeof m.target.closest === 'function' && m.target.closest('#ff-autologin-status, #ff-remember-hint')) {
                        continue;
                    }
                    const added = m && m.addedNodes ? m.addedNodes : [];
                    const removed = m && m.removedNodes ? m.removedNodes : [];
                    if (added.length + removed.length === 0) return false;
                    let allSelf = true;
                    for (const n of added) {
                        if (!n || n.nodeType !== 1 || !selfIds.has(n.id)) { allSelf = false; break; }
                    }
                    if (allSelf) {
                        for (const n of removed) {
                            if (!n || n.nodeType !== 1 || !selfIds.has(n.id)) { allSelf = false; break; }
                        }
                    }
                    if (!allSelf) return false;
                }
                return true;
            };

            const scheduleEvaluate = () => {
                if (state.cancelled || state.isAutoSubmitting || state.evalTimer) return;
                state.evalTimer = setTimeout(() => {
                    state.evalTimer = null;
                    evaluate();
                }, 80);
            };

            const observeTarget = dom.loginForm || document.body;
            if (typeof MutationObserver === 'function' && observeTarget) {
                state.observer = new MutationObserver((mutations) => {
                    if (isOwnLoginMutation(mutations)) return;
                    scheduleEvaluate();
                });
                state.observer.observe(observeTarget, { childList: true, subtree: true });
            }
            state.pollTimer = setInterval(evaluate, 250);
            evaluate();
        };

        if (document.readyState === 'loading' || document.readyState === 'interactive') {
            showStatus('Preparing auto sign-in…', { showCancel: true });
            const onWinLoad = () => {
                if (state.readyTimer) { clearTimeout(state.readyTimer); state.readyTimer = null; }
                state.readyTimer = setTimeout(startAutoFillAndWatch, 120);
            };
            addListener(window, 'load', onWinLoad, { once: true });
            state.readyTimer = setTimeout(startAutoFillAndWatch, 1200);
        } else {
            startAutoFillAndWatch();
        }
        });
    };
    requestSavedVault(0);
}
window.ffInitLoginAutoSignIn = ffInitLoginAutoSignIn;

// ══════════════════════════════════════════════════════════════════════════
// 2.6. POST-LOGIN UPDATE ANNOUNCEMENT NOTE (v3.2)
// ══════════════════════════════════════════════════════════════════════════

const FF_UPDATE_CONFIG = {
    versionKey: 'v340',
    storageKey: 'ff_update_v340_note_dismissed',
    pillText: "🎉 What's New in v3.4",
    pillCta: "See updates &rarr;",
    badgeText: "🎉 WHAT'S NEW IN v3.4",
    subtitle: "ReFlex has been updated to v3.4!",
    highlights: [
        { title: "Campus Run Mini-Game:", desc: "Play from the extension popup (top-left icon), empty Marks, or whenever Flex goes down." },
        { title: "Marks Grade Messages:", desc: "Motivational quips for every grade — with a golden sparkle finish once a course is complete." },
        { title: "Fun Little Touches:", desc: "Added late-night greetings and a playful UI toggle surprise." }
    ],
    comingSoonNote: "Relative grading support is on the way in a future update.",
    feedbackUrl: "https://tally.so/r/5BJ0lv"
};

function ffInjectUpdateNote() {
    if (window.ffIsCloudflareChallenge && window.ffIsCloudflareChallenge()) return;
    if (isLoginOrLoggedOutPage()) return;
    if (document.getElementById('ff-update-note')) return;

    const showNote = () => {
        if (document.getElementById('ff-update-note')) return;

        const note = document.createElement('div');
        note.id = 'ff-update-note';
        note.className = 'ff-update-note ff-pill-collapsed';

        const listItemsHtml = FF_UPDATE_CONFIG.highlights
            .map(h => `<li><strong>${h.title}</strong> ${h.desc}</li>`)
            .join('');

        note.innerHTML = `
            <div class="ff-note-pill-bar" id="ff-note-pill-bar">
                <span class="ff-note-pill-text">${FF_UPDATE_CONFIG.pillText}</span>
                <span class="ff-note-pill-cta">${FF_UPDATE_CONFIG.pillCta}</span>
            </div>
            <div class="ff-note-card-body" id="ff-note-card-body" style="display: none;">
                <div class="ff-note-header">
                    <span class="ff-note-badge">${FF_UPDATE_CONFIG.badgeText}</span>
                    <button type="button" class="ff-note-close" title="Dismiss" id="ff-note-close-btn">&times;</button>
                </div>
                <div class="ff-note-subtitle">${FF_UPDATE_CONFIG.subtitle}</div>
                <ul class="ff-note-list">
                    ${listItemsHtml}
                </ul>
                ${FF_UPDATE_CONFIG.comingSoonNote ? `<div class="ff-note-guide" style="margin-top:8px;"><strong>Coming soon:</strong> ${FF_UPDATE_CONFIG.comingSoonNote}</div>` : ''}
                <div class="ff-note-guide">
                    <strong>How to share feedback:</strong><br>
                    Click the ReFlex icon in your browser toolbar (pin it from the extensions menu) and tap "Give Feedback", or use the button below.
                </div>
                <div class="ff-note-actions">
                    <a href="${FF_UPDATE_CONFIG.feedbackUrl}" target="_blank" rel="noopener noreferrer" class="ff-note-btn-primary">Give Feedback &rarr;</a>
                    <button type="button" class="ff-note-btn-gotit" id="ff-note-got-it-btn">Got it</button>
                </div>
            </div>
        `;

        const pillBar = note.querySelector('#ff-note-pill-bar');
        const cardBody = note.querySelector('#ff-note-card-body');
        const closeBtn = note.querySelector('#ff-note-close-btn');
        const gotItBtn = note.querySelector('#ff-note-got-it-btn');

        if (pillBar) {
            pillBar.addEventListener('click', () => {
                pillBar.style.display = 'none';
                cardBody.style.display = 'block';
                note.classList.remove('ff-pill-collapsed');
                note.classList.add('ff-pill-expanded');
            });
        }

        const dismiss = (e) => {
            if (e) e.stopPropagation();
            note.classList.add('ff-note-out');
            setTimeout(() => {
                if (note.parentNode) note.remove();
            }, 220);
            try {
                chrome.storage.local.set({ [FF_UPDATE_CONFIG.storageKey]: true });
            } catch (err) {
                sessionStorage.setItem(FF_UPDATE_CONFIG.storageKey, '1');
            }
        };

        if (closeBtn) closeBtn.addEventListener('click', dismiss);
        if (gotItBtn) gotItBtn.addEventListener('click', dismiss);

        document.body.appendChild(note);
    };

    try {
        chrome.storage.local.get([FF_UPDATE_CONFIG.storageKey], (res) => {
            if (res && res[FF_UPDATE_CONFIG.storageKey]) return;
            showNote();
        });
    } catch (e) {
        if (!sessionStorage.getItem(FF_UPDATE_CONFIG.storageKey)) {
            showNote();
        }
    }
}
window.ffInjectUpdateNote = ffInjectUpdateNote;

// ══════════════════════════════════════════════════════════════════════════
// 2.7. RETRACTABLE DESKTOP SIDEBAR
// ══════════════════════════════════════════════════════════════════════════

const FF_SIDEBAR_STORAGE_KEY = 'ff_sidebar_collapsed';
const FF_SIDEBAR_FIXED_KEY = 'ff_sidebar_fixed_mode';
let _ffSidebarAnimTimer = null;
let _ffSidebarResizeTimer = null;
let _ffSidebarListenersBound = false;

function measureAndConfigureSidebar() {
    const aside = document.getElementById('m_aside_left');
    if (!aside) {
        document.getElementById('ff-sidebar-toggle')?.remove();
        return null;
    }

    const root = document.documentElement;
    const computed = window.getComputedStyle(aside);
    const isFixed = computed.position === 'fixed' || document.body.classList.contains('m-aside-left--fixed');
    root.classList.toggle('ff-sidebar-fixed-mode', isFixed);
    try {
        localStorage.setItem(FF_SIDEBAR_FIXED_KEY, String(isFixed));
    } catch (e) {}

    if (window.innerWidth >= 1025) {
        const w = aside.offsetWidth;
        if (w >= 60 && w <= 400) {
            root.style.setProperty('--ff-sidebar-width', w + 'px');
        }
    }

    return aside;
}

function ffSyncSidebarState() {
    const aside = document.getElementById('m_aside_left');
    const btn = document.getElementById('ff-sidebar-toggle');
    const root = document.documentElement;
    const isDesktop = window.innerWidth >= 1025;
    const effectiveCollapsed = Boolean(
        isDesktop &&
        root.classList.contains('ff-enabled') &&
        root.classList.contains('ff-sidebar-collapsed')
    );

    if (aside) {
        aside.inert = effectiveCollapsed;
    }

    if (btn) {
        const label = effectiveCollapsed ? 'Expand sidebar' : 'Collapse sidebar';
        btn.setAttribute('aria-expanded', String(!effectiveCollapsed));
        btn.setAttribute('aria-label', label);
        btn.title = label;
    }
}
window.ffSyncSidebarState = ffSyncSidebarState;

function ffToggleSidebar(forceCollapsed) {
    const root = document.documentElement;
    if (window.innerWidth < 1025 || !root.classList.contains('ff-enabled')) return;
    if (!measureAndConfigureSidebar()) return;

    const nextCollapsed = typeof forceCollapsed === 'boolean'
        ? forceCollapsed
        : !root.classList.contains('ff-sidebar-collapsed');

    if (_ffSidebarAnimTimer) {
        clearTimeout(_ffSidebarAnimTimer);
        _ffSidebarAnimTimer = null;
    }

    root.classList.add('ff-sidebar-animating');
    void root.offsetHeight;
    root.classList.toggle('ff-sidebar-collapsed', nextCollapsed);

    try {
        localStorage.setItem(FF_SIDEBAR_STORAGE_KEY, String(nextCollapsed));
    } catch (e) {}

    ffSyncSidebarState();

    _ffSidebarAnimTimer = setTimeout(() => {
        root.classList.remove('ff-sidebar-animating');
        _ffSidebarAnimTimer = null;
        window.dispatchEvent(new Event('resize'));
    }, 310);
}

function ffInjectSidebarToggle() {
    if (window.ffIsCloudflareChallenge && window.ffIsCloudflareChallenge()) return;
    if (isLoginOrLoggedOutPage()) return;

    const aside = measureAndConfigureSidebar();
    if (!aside) return;

    const root = document.documentElement;
    if (root.classList.contains('ff-enabled')) {
        try {
            const savedCollapsed = localStorage.getItem(FF_SIDEBAR_STORAGE_KEY) === 'true';
            root.classList.toggle('ff-sidebar-collapsed', savedCollapsed);
        } catch (e) {}
    }

    if (!document.getElementById('ff-sidebar-toggle')) {
        const btn = document.createElement('button');
        btn.id = 'ff-sidebar-toggle';
        btn.type = 'button';
        btn.setAttribute('aria-controls', 'm_aside_left');
        btn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6"></polyline></svg>';
        btn.addEventListener('click', (e) => {
            ffToggleSidebar();
            if (e.detail > 0) btn.blur();
        });
        document.body.appendChild(btn);
    }

    if (!_ffSidebarListenersBound) {
        _ffSidebarListenersBound = true;
        window.addEventListener('resize', () => {
            if (_ffSidebarResizeTimer) clearTimeout(_ffSidebarResizeTimer);
            _ffSidebarResizeTimer = setTimeout(() => {
                _ffSidebarResizeTimer = null;
                if (window.innerWidth >= 1025) {
                    measureAndConfigureSidebar();
                }
                ffSyncSidebarState();
            }, 120);
        });
    }

    ffSyncSidebarState();
}
window.ffInjectSidebarToggle = ffInjectSidebarToggle;

// ══════════════════════════════════════════════════════════════════════════
// 3. SHARED HELPERS
// ══════════════════════════════════════════════════════════════════════════

// HTML escape helper — prevents XSS from DOM-sourced strings
const _ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
function esc(str) {
    return String(str).replace(/[&<>"']/g, c => _ESC_MAP[c]);
}

// Stable ID helper — strips characters invalid in HTML id attributes
function safeId(str) {
    return String(str).replace(/[^a-zA-Z0-9_-]/g, '_');
}

// Grade → colour map
const GRADE_COLOURS = {
    'A+': { bg: 'rgba(16,185,129,0.12)',  border: 'rgba(16,185,129,0.3)',  text: '#065f46' },
    'A':  { bg: 'rgba(16,185,129,0.12)',  border: 'rgba(16,185,129,0.3)',  text: '#065f46' },
    'A-': { bg: 'rgba(52,211,153,0.12)',  border: 'rgba(52,211,153,0.3)',  text: '#064e3b' },
    'B+': { bg: 'rgba(59,130,246,0.12)',  border: 'rgba(59,130,246,0.3)',  text: '#1e40af' },
    'B':  { bg: 'rgba(59,130,246,0.12)',  border: 'rgba(59,130,246,0.3)',  text: '#1e40af' },
    'B-': { bg: 'rgba(99,102,241,0.12)',  border: 'rgba(99,102,241,0.3)',  text: '#3730a3' },
    'C+': { bg: 'rgba(245,158,11,0.12)',  border: 'rgba(245,158,11,0.3)',  text: '#92400e' },
    'C':  { bg: 'rgba(245,158,11,0.12)',  border: 'rgba(245,158,11,0.3)',  text: '#92400e' },
    'C-': { bg: 'rgba(245,158,11,0.12)',  border: 'rgba(245,158,11,0.3)',  text: '#92400e' },
    'D+': { bg: 'rgba(239,68,68,0.12)',   border: 'rgba(239,68,68,0.3)',   text: '#991b1b' },
    'D':  { bg: 'rgba(239,68,68,0.12)',   border: 'rgba(239,68,68,0.3)',   text: '#991b1b' },
    'F':  { bg: 'rgba(239,68,68,0.15)',   border: 'rgba(239,68,68,0.4)',   text: '#7f1d1d' },
    'I':  { bg: 'rgba(156,163,175,0.15)', border: 'rgba(156,163,175,0.3)', text: '#4b5563' },
    'W':  { bg: 'rgba(156,163,175,0.15)', border: 'rgba(156,163,175,0.3)', text: '#4b5563' },
    'S':  { bg: 'rgba(16,185,129,0.10)',  border: 'rgba(16,185,129,0.25)', text: '#065f46' },
    'U':  { bg: 'rgba(239,68,68,0.10)',   border: 'rgba(239,68,68,0.25)',  text: '#991b1b' },
};
function gradeStyle(grade) {
    const g = (grade || '').toUpperCase().trim();
    return GRADE_COLOURS[g] || { bg: 'rgba(100,116,139,0.1)', border: 'rgba(100,116,139,0.25)', text: '#475569' };
}

function getGradeTierKey(grade) {
    const g = (grade || '').toUpperCase().trim();
    if (g === 'A+' || g === 'A' || g === 'A-') return 'a';
    if (g === 'B+' || g === 'B' || g === 'B-') return 'b';
    if (g === 'C+' || g === 'C' || g === 'C-') return 'c';
    if (g === 'D+' || g === 'D' || g === 'F' || g === 'U') return 'd';
    if (g === 'S') return 's';
    return 'i';
}

// Non-GPA grades — excluded from SGPA/CGPA calculation (pass/fail, non-credit, incomplete, withdrawn)
const NON_GPA_GRADES = new Set(['-', 'I', 'W', 'NC', 'S', 'U']);

// Dynamic non-credit course registry (populated from transcript portal metadata & persisted in storage)
let _ncCache = {};

function isNonCreditCourse(c) {
    if (!c) return false;
    const type = (c.type || '').replace(/[-_]/g, ' ').replace(/\s+/g, ' ').trim().toUpperCase();
    const remarks = (c.remarks || '').replace(/[-_]/g, ' ').replace(/\s+/g, ' ').trim().toUpperCase();
    const grade = (c.grade || '').trim().toUpperCase();
    const name = (c.name || c.courseName || '').replace(/\s+/g, ' ').trim().toUpperCase();
    const rawCode = (c.code || '').trim().toUpperCase();
    const code = rawCode || ((c.name || c.courseName || '').match(/([A-Z]{2,4}\d{4})/i) || [])[1]?.toUpperCase() || '';

    // 1. Explicit Portal Type column flags
    if (type.includes('NON CREDIT') || type === 'NC' || type === 'AUDIT') return true;

    // 2. Explicit Portal Remarks column flags
    if (/\bNC\b/.test(remarks) || remarks.includes('NON CREDIT')) return true;

    // 3. Explicit Portal Grade flags (S = Satisfactory, U = Unsatisfactory, NC = Non-Credit)
    if (grade === 'S' || grade === 'U' || grade === 'NC') return true;

    // 4. Explicit 0 Credit Hours or 'NC' in CrdHrs
    const rawCr = c.crhrs ?? c.cr;
    if (rawCr !== undefined && rawCr !== null && rawCr !== '') {
        const parsed = parseFloat(rawCr);
        if (parsed === 0 || (typeof rawCr === 'string' && rawCr.toUpperCase() === 'NC')) return true;
    }

    // 5. Course heading / text markers on Marks page (e.g. "Course (NC)" or "Course (Non-Credit)")
    if (name.includes('(NC)') || name.includes('(NON-CREDIT)') || name.includes('(NON CREDIT)') || name.includes('NON-CREDIT') || name.includes('NON CREDIT')) return true;

    // 6. Registered in transcript non-credit cache
    if (code && _ncCache[code]) return true;

    return false;
}

function isGpaGrade(grade, remarks, type, course) {
    const g = (grade || '').trim().toUpperCase();
    if (!g || NON_GPA_GRADES.has(g)) return false;
    if (isNonCreditCourse(course || { grade, remarks, type })) return false;
    return true;
}

// GPA tiers (for projection)
const GPA_TIERS = [
    { label: 'A+',  gpa: 4.00, pct: 90 },
    { label: 'A',   gpa: 4.00, pct: 86 },
    { label: 'A-',  gpa: 3.67, pct: 82 },
    { label: 'B+',  gpa: 3.33, pct: 78 },
    { label: 'B',   gpa: 3.00, pct: 74 },
    { label: 'B-',  gpa: 2.67, pct: 70 },
    { label: 'C+',  gpa: 2.33, pct: 66 },
    { label: 'C',   gpa: 2.00, pct: 62 },
    { label: 'C-',  gpa: 1.67, pct: 58 },
    { label: 'D+',  gpa: 1.33, pct: 54 },
    { label: 'D',   gpa: 1.00, pct: 50 },
    { label: 'F',   gpa: 0.00, pct: 0  },
];
const MCA_GRADE_ORDER = ['D', 'D+', 'C-', 'C', 'C+', 'B-', 'B', 'B+', 'A-', 'A', 'A+'];
const MCA_GRADE_GPA = {
    'A+': 4.00, 'A': 4.00, 'A-': 3.67, 'B+': 3.33, 'B': 3.00, 'B-': 2.67,
    'C+': 2.33, 'C': 2.00, 'C-': 1.67, 'D+': 1.33, 'D': 1.00, 'F': 0.00
};
function buildRelativeMcaTiers(mcaIn) {
    if (mcaIn === null || mcaIn === undefined || typeof mcaIn === 'boolean' || Array.isArray(mcaIn)) {
        return GPA_TIERS;
    }
    if (typeof mcaIn === 'string' && mcaIn.trim() === '') return GPA_TIERS;
    const raw = Number(mcaIn);
    if (!Number.isFinite(raw)) return GPA_TIERS;
    // Clamp to 30..89 so the center-grade invariant holds across the entire range
    const mca = Math.max(30, Math.min(89, Math.round(raw)));
    const center = mca < 50 ? 'C+' : (mca < 65 ? 'B-' : 'B');
    const centerIdx = MCA_GRADE_ORDER.indexOf(center);
    const lo = mca - 2;
    const starts = {};
    for (let i = 0; i <= 9; i++) {
        starts[MCA_GRADE_ORDER[i]] = lo + 5 * (i - centerIdx);
    }
    starts['A'] = Math.max(65, Math.min(90, starts['A']));
    starts['A+'] = Math.min(95, starts['A'] + 5);
    if (starts['D'] > 50) starts['D'] = 50;
    for (const g of MCA_GRADE_ORDER) {
        if (starts[g] < 30) starts[g] = 30;
    }
    const tiers = [];
    let ceiling = Infinity;
    for (let i = MCA_GRADE_ORDER.length - 1; i >= 0; i--) {
        const g = MCA_GRADE_ORDER[i];
        if (starts[g] < ceiling) {
            tiers.push({ label: g, gpa: MCA_GRADE_GPA[g], pct: starts[g] });
            ceiling = starts[g];
        }
    }
    tiers.push({ label: 'F', gpa: 0.00, pct: 0 });
    return tiers;
}
function pctToGrade(pct, customTiers) {
    const tiers = Array.isArray(customTiers) && customTiers.length > 0 ? customTiers : GPA_TIERS;
    const rounded = Math.round(pct);
    return tiers.find(t => rounded >= t.pct) || tiers[tiers.length - 1];
}

function mountRoot() {
    let root = document.getElementById('ff-root');
    if (root) root.remove();
    root = document.createElement('div');
    root.id = 'ff-root';
    // Check each selector separately: .m-body is an ancestor of .m-content, so a
    // combined selector would match .m-body first and leave native content beside #ff-root.
    const content = document.querySelector('.m-content') || document.querySelector('#m-content') || document.querySelector('.m-body');
    if (content) content.prepend(root);
    else document.body.appendChild(root);
    return root;
}

function hideNative() {
    document.querySelectorAll('.m-portlet, .m-subheader, .m-alert').forEach(el => {
        if (!el.closest('#ff-root')) {
            el.dataset.ffHidden = '1';
            el.style.display = 'none';
        }
    });
    // Native semester <select> (Marks/Attendance) sits outside .m-portlet. Hide its
    // wrapper but keep the select in the DOM so form submission still works.
    const sem = document.querySelector('select#SemId');
    const semWrap = sem && (sem.closest('.row') || sem.closest('form'));
    const existingRoot = document.getElementById('ff-root');
    const contentHost = document.querySelector('.m-content') || document.querySelector('#m-content') || document.querySelector('.m-body');
    if (semWrap && !semWrap.closest('#ff-root') && (!existingRoot || !semWrap.contains(existingRoot)) && (!contentHost || !semWrap.contains(contentHost))) {
        semWrap.dataset.ffHidden = '1';
        semWrap.style.display = 'none';
    }
}

// Credit-hour & CGPA baseline caches for attendance & GPA planner (scoped per student)
let _crCache = {};
let _cgpaBaseline = null;
let _transcriptSemesters = null;
let _activeStudentScope = null;
let _crCacheLoaded = false;
let _crCacheLoadPromise = null;
let _ghostTranscriptPromise = null;
const _ghostFetchedUrls = new Set();
const _transcriptSemSyncedKeys = new Set();
let _archivedSemestersList = [];
let _backfillTriggeredForScope = null;
let _semBackfillTimer = null;
let _archiveSwitchSeq = 0;
let _activeSemDropdownCtx = null;

function resetStudentMemoryCachesIfChanged() {
    const curSid = typeof getCurrentStudentId === 'function' ? getCurrentStudentId() : null;
    if (curSid && _activeStudentScope && curSid !== _activeStudentScope) {
        _crCache = {};
        _ncCache = {};
        _cgpaBaseline = null;
        _transcriptSemesters = null;
        _crCacheLoaded = false;
        _crCacheLoadPromise = null;
        _ghostFetchedUrls.clear();
        _transcriptSemSyncedKeys.clear();
        _archivedSemestersList = [];
        _backfillTriggeredForScope = null;
        window._ffViewingArchivedSemId = null;
        _activeStudentScope = curSid;
        return true;
    }
    if (curSid && !_activeStudentScope) {
        _activeStudentScope = curSid;
    }
    return false;
}

function resolveStudentCacheKey() {
    const curSid = typeof getCurrentStudentId === 'function' ? getCurrentStudentId() : null;
    return curSid || _activeStudentScope || 'default';
}

function normalizeCourseCode(raw) {
    const cleaned = String(raw || '').replace(/[\s-]+/g, '').trim().toUpperCase();
    const m = cleaned.match(/([A-Z]{2,4}\d{4})/);
    return m ? m[1] : '';
}

window.ffGetCreditHours = (code) => {
    const key = normalizeCourseCode(code);
    return key && _crCache[key] !== undefined ? _crCache[key] : null;
};

function dispatchCreditCacheUpdated() {
    try {
        window.dispatchEvent(new CustomEvent('ff-credit-cache-updated'));
    } catch (e) {}
}

function persistStudentCaches() {
    try {
        const sid = resolveStudentCacheKey();
        chrome.storage.local.get(['ff_student_caches'], (res) => {
            const allCaches = (res && res.ff_student_caches && typeof res.ff_student_caches === 'object')
                ? res.ff_student_caches
                : {};
            const nextScoped = {
                ...(allCaches[sid] || {}),
                creditCache: _crCache,
                ncCache: _ncCache
            };
            if (_cgpaBaseline && typeof _cgpaBaseline.courses === 'object') {
                nextScoped.cgpaBaseline = _cgpaBaseline;
            }
            if (_transcriptSemesters && typeof _transcriptSemesters === 'object') {
                nextScoped.transcriptSemesters = _transcriptSemesters;
            }
            allCaches[sid] = nextScoped;
            const payload = { ff_student_caches: allCaches };
            if (sid !== 'default') payload.ff_active_student_id = sid;
            chrome.storage.local.set(payload);
        });
    } catch (e) {}
}

function persistCreditAndNcCaches() {
    persistStudentCaches();
}

function gradeToPoints(grade) {
    const g = (grade || '').trim().toUpperCase();
    const match = GPA_TIERS.find(t => t.label === g);
    return match ? match.gpa : null;
}

function buildCgpaBaselineFromCourseList(courseEntries) {
    const courses = {};
    (courseEntries || []).forEach(c => {
        if (!c) return;
        const code = normalizeCourseCode(c.code || c.name || c.courseName);
        const cr = parseFloat(c.crhrs ?? c.cr);
        const grade = (c.grade || '').trim().toUpperCase();
        const remarks = (c.remarks || '').trim().toUpperCase();
        const type = (c.type || '').trim().toUpperCase();
        if (!code || !(cr > 0) || cr > 12) return;
        if (!isGpaGrade(grade, remarks, type, { ...c, code })) return;

        const parsedPts = parseFloat(c.points);
        const pts = !isNaN(parsedPts) ? parsedPts : gradeToPoints(grade);
        if (pts === null || isNaN(pts) || pts < 0 || pts > 4.01) return;

        // Deduplicate by course code, keeping the latest finalized attempt
        courses[code] = { cr, pts };
    });

    let totalPoints = 0;
    let totalCrHrs = 0;
    Object.values(courses).forEach(entry => {
        totalPoints += entry.pts * entry.cr;
        totalCrHrs += entry.cr;
    });

    return {
        version: 1,
        courses,
        totalPoints,
        totalCrHrs,
        updatedAt: Date.now()
    };
}

function computeTranscriptSemesterMetrics(semesters) {
    const latestGpaCourses = new Map();
    const earnedCourses = new Set();
    const attemptCounts = new Map();
    const lastAttemptByCode = new Map();
    let runningCalcAttempted = 0;

    (semesters || []).forEach(sem => {
        if (!sem || !Array.isArray(sem.courses)) return;
        let semPoints = 0;
        let semGpaCrHrs = 0;
        let semAttemptedCr = 0;
        let semEarnedCr = 0;

        sem.courses.forEach(c => {
            if (!c) return;
            const cr = parseFloat(c.crhrs) || 0;
            const parsedPts = parseFloat(c.points);
            const grade = (c.grade || '').trim().toUpperCase();
            const remarks = (c.remarks || '').trim().toUpperCase();
            const type = (c.type || '').trim().toUpperCase();
            const isNC = isNonCreditCourse(c);
            const isWithdrawn = grade === 'W';
            const code = normalizeCourseCode(c.code || c.name || c.courseName);
            const pts = !isNaN(parsedPts) ? parsedPts : (gradeToPoints(grade) ?? 0);

            c._prevGrade = null;
            c._prevSemName = null;
            c._supersededBySem = null;

            if (code && !isWithdrawn && lastAttemptByCode.has(code)) {
                const prev = lastAttemptByCode.get(code);
                c._prevGrade = prev.grade;
                c._prevSemName = prev.semName;
                if (prev.courseRef) prev.courseRef._supersededBySem = sem.name;
            }

            const prevAttempts = code ? (attemptCounts.get(code) || 0) : 0;
            const remarkNumMatch = remarks.match(/\bR(?:EPEAT)?[-\s]?(\d+)\b/);
            const remarkRepeat = remarkNumMatch ? parseInt(remarkNumMatch[1], 10) : (/\bREPEAT\b/.test(remarks) ? 1 : 0);
            const repeatCount = !isWithdrawn ? Math.max(prevAttempts, remarkRepeat) : remarkRepeat;
            c._isRepeat = repeatCount > 0;
            c._repeatCount = repeatCount;
            if (code && !isWithdrawn) {
                attemptCounts.set(code, prevAttempts + 1);
                lastAttemptByCode.set(code, { grade: c.grade, pts, semName: sem.name, courseRef: c });
            }

            if (cr > 0 && !isNC && !isWithdrawn) {
                semAttemptedCr += cr;
            }

            const isPassed = cr > 0 && !isNC && !isWithdrawn && grade !== 'F' && grade !== 'FA' && grade !== 'I' && grade !== 'U' && grade !== 'NC' && grade !== '-' && grade !== '—' && grade !== '';
            if (isPassed) {
                semEarnedCr += cr;
                if (code) earnedCourses.add(`${code}:${cr}`);
            }

            // Deduplicate repeated courses in cumulative CGPA by keeping the latest attempt
            if (cr > 0 && isGpaGrade(grade, remarks, type, c)) {
                semPoints += pts * cr;
                semGpaCrHrs += cr;
                const key = code || `${c.code || ''}_${c.name || ''}`;
                latestGpaCourses.set(key, { cr, pts });
            }
        });

        let runningPoints = 0;
        let runningGpaCrHrs = 0;
        latestGpaCourses.forEach(entry => {
            runningPoints += entry.pts * entry.cr;
            runningGpaCrHrs += entry.cr;
        });

        let runningCalcEarned = 0;
        earnedCourses.forEach(token => {
            const parts = token.split(':');
            runningCalcEarned += parseFloat(parts[parts.length - 1]) || 0;
        });

        runningCalcAttempted += semAttemptedCr;

        sem.sgpa = semGpaCrHrs > 0 ? (semPoints / semGpaCrHrs).toFixed(2) : '—';
        sem.cgpa = runningGpaCrHrs > 0 ? (runningPoints / runningGpaCrHrs).toFixed(2) : '—';
        sem.gpaCrHrs = semGpaCrHrs;
        sem.semCrHrs = semAttemptedCr;
        sem.semEarnedCrHrs = semEarnedCr;
        sem.cumCrHrs = (sem.portalCrAtt !== null && sem.portalCrAtt !== undefined) ? sem.portalCrAtt : runningCalcAttempted;
        sem.cumEarnedCrHrs = (sem.portalCrErnd !== null && sem.portalCrErnd !== undefined) ? sem.portalCrErnd : runningCalcEarned;
    });

    return semesters;
}

const UNGRADED_SIMULATABLE_GRADES = new Set(['', '-', '—', '–', 'I', 'IP']);

function isSimulatableTranscriptCourse(c) {
    if (!c) return false;
    const cr = parseFloat(c.crhrs) || 0;
    if (cr <= 0) return false;
    if (isNonCreditCourse(c)) return false;
    const g = String(c.grade || '').trim().toUpperCase();
    if (g === 'W' || g === 'S' || g === 'U' || g === 'NC') return false;
    return isGpaGrade(g, c.remarks, c.type, c) || UNGRADED_SIMULATABLE_GRADES.has(g);
}

function isUngradedTranscriptCourse(c) {
    if (!isSimulatableTranscriptCourse(c)) return false;
    const g = String(c.grade || '').trim().toUpperCase();
    return UNGRADED_SIMULATABLE_GRADES.has(g);
}

function computeSimulatedTranscriptMetrics(baseSemesters, overrides) {
    const hasOverrides = Boolean(overrides && Object.keys(overrides).length > 0);
    const cloned = (baseSemesters || []).map((sem, sIdx) => ({
        ...sem,
        courses: (sem.courses || []).map((c, cIdx) => {
            const copy = { ...c };
            const key = `${sIdx}:${cIdx}`;
            copy._origGrade = c.grade;
            copy._origPts = !isNaN(parseFloat(c.points)) ? parseFloat(c.points) : (gradeToPoints(c.grade) ?? 0);
            copy._origWasUngraded = isUngradedTranscriptCourse(c);
            copy._isSimulated = false;
            if (hasOverrides && Object.prototype.hasOwnProperty.call(overrides, key)) {
                const nextGrade = String(overrides[key] || '').trim().toUpperCase();
                const nextPts = gradeToPoints(nextGrade);
                if (nextPts !== null && isSimulatableTranscriptCourse(c)) {
                    copy.grade = nextGrade;
                    copy.points = nextPts.toFixed(2);
                    copy._isSimulated = nextGrade !== String(c.grade || '').trim().toUpperCase();
                }
            }
            return copy;
        })
    }));
    return computeTranscriptSemesterMetrics(cloned);
}

function mapMarksDataToTranscriptOverrides(sem, semIdx, marksData, opts = {}) {
    const overridesMap = {};
    const marksMetaMap = {};
    let matchedCount = 0;
    let skippedUngradedCount = 0;
    let totalUngradedCourses = 0;

    const clonedMarks = (Array.isArray(marksData) ? marksData : []).map(mc => ({
        ...mc,
        categories: (mc && Array.isArray(mc.categories) ? mc.categories : []).map(cat => ({
            ...cat,
            items: (cat && Array.isArray(cat.items) ? cat.items : []).map(item => ({ ...item }))
        }))
    }));

    const preprocess = opts.applyBestOfN || (typeof applyBestOfNPreprocessing === 'function' ? applyBestOfNPreprocessing : null);
    const reconcile = opts.reconcileWeights || (typeof reconcileCategoryWeights === 'function' ? reconcileCategoryWeights : null);
    const statsFn = opts.computeCourseStats || (typeof computeCourseStats === 'function' ? computeCourseStats : null);

    if (clonedMarks.length > 0) {
        if (preprocess) preprocess(clonedMarks);
        if (reconcile) reconcile(clonedMarks);
    }

    const normTitle = (s) => String(s || '')
        .toLowerCase()
        .replace(/^[a-z]{2,4}\d{3,4}\s*[-–—:]\s*/i, '')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();

    const byCode = new Map();
    const byName = new Map();
    clonedMarks.forEach(mc => {
        const stats = statsFn ? statsFn(mc) : null;
        const rawLabel = mc.name || mc.courseName || '';
        const code = normalizeCourseCode(mc.code || rawLabel);
        const title = normTitle(rawLabel);
        const entry = { stats, mc };
        if (code && !byCode.has(code)) byCode.set(code, entry);
        if (title && !byName.has(title)) byName.set(title, entry);
    });

    const derivedSemId = (opts && opts.semId)
        || (typeof _ffDeriveSemIdFromName === 'function' ? _ffDeriveSemIdFromName(sem && sem.name) : null);

    ((sem && Array.isArray(sem.courses)) ? sem.courses : []).forEach((c, cIdx) => {
        if (!isUngradedTranscriptCourse(c)) return;
        totalUngradedCourses++;
        const code = normalizeCourseCode(c.code || c.name);
        const title = normTitle(c.name);
        const entry = (code && byCode.get(code)) || (title && byName.get(title)) || null;
        if (!entry || !entry.stats || !(entry.stats.gradedWeight > 0)) {
            skippedUngradedCount++;
            return;
        }
        const activeTiers = typeof _ffGetActiveTiersForCourse === 'function'
            ? _ffGetActiveTiersForCourse(code || entry.mc.code || entry.mc.courseName, entry.stats.classAvgPct, derivedSemId).tiers
            : GPA_TIERS;
        const tier = pctToGrade(entry.stats.overallPct, activeTiers);
        const key = `${semIdx}:${cIdx}`;
        overridesMap[key] = tier.label;
        marksMetaMap[key] = {
            pct: entry.stats.overallPct,
            gradedWeight: entry.stats.gradedWeight,
            predictedGrade: tier.label
        };
        matchedCount++;
    });

    return { overridesMap, marksMetaMap, matchedCount, skippedUngradedCount, totalUngradedCourses };
}

function persistCgpaBaseline(baseline) {
    if (!baseline || typeof baseline.courses !== 'object') return;
    _cgpaBaseline = baseline;
    persistStudentCaches();
}

function applyCourseCreditEntry(c) {
    if (!c) return false;
    const upperCode = normalizeCourseCode(c.code || c.name || c.courseName);
    if (!upperCode) return false;

    const cr = parseFloat(c.crhrs);
    const grade = (c.grade || '').trim().toUpperCase();
    const isNC = isNonCreditCourse({ ...c, code: upperCode });

    if (isNC) {
        _crCache[upperCode] = (!isNaN(cr) && cr > 0) ? cr : 0;
        _ncCache[upperCode] = true;
        return true;
    }
    if (!isNaN(cr) && cr > 0 && cr <= 12 && grade !== 'NC' && grade !== 'S' && grade !== 'U') {
        _crCache[upperCode] = cr;
        _ncCache[upperCode] = false;
        return true;
    }
    return false;
}

function normalizeSemesterKey(raw) {
    if (!raw) return '';
    const s = String(raw).replace(/[-_/]+/g, ' ').replace(/\s+/g, ' ').trim();
    const m1 = s.match(/\b(Fall|Spring|Summer)\s+(\d{4})\b/i);
    if (m1) return `${m1[1].toLowerCase()} ${m1[2]}`;
    const m2 = s.match(/\b(\d{4})\s+(Fall|Spring|Summer)\b/i);
    if (m2) return `${m2[2].toLowerCase()} ${m2[1]}`;
    return s.toLowerCase();
}

function isUngradedTranscriptGrade(grade) {
    const g = String(grade || '').trim().toUpperCase();
    return g === '' || g === '-' || g === '—' || g === 'I';
}

function buildTranscriptSemestersMap(semesters) {
    const map = {};
    (semesters || []).forEach(sem => {
        if (!sem || !Array.isArray(sem.courses)) return;
        const semKey = normalizeSemesterKey(sem.name);
        if (!semKey) return;
        const byCode = new Map();
        sem.courses.forEach(c => {
            if (!c) return;
            const code = normalizeCourseCode(c.code || c.name || c.courseName);
            if (!code) return;
            const cr = parseFloat(c.crhrs ?? c.cr);
            const grade = String(c.grade || '').trim().toUpperCase();
            const remarks = String(c.remarks || '').trim();
            const type = String(c.type || '').trim();
            const isWithdrawn = grade === 'W' || /\bWITHDRAWN?\b/i.test(remarks);
            const isNC = isNonCreditCourse({ ...c, code, crhrs: c.crhrs ?? c.cr, grade, remarks, type });
            // Strictly exclude non-credit, 0-credit, invalid-credit, and withdrawn courses
            if (isNC || isWithdrawn || isNaN(cr) || cr <= 0 || cr > 12) return;

            const ungraded = isUngradedTranscriptGrade(grade);
            const parsedPts = parseFloat(c.points);
            const pts = !isNaN(parsedPts) ? parsedPts : gradeToPoints(grade);
            const hasValidPts = pts !== null && !isNaN(pts) && pts >= 0 && pts <= 4.01;
            const finalized = !ungraded && hasValidPts && isGpaGrade(grade, remarks, type, { ...c, code });
            if (!ungraded && !finalized) return;

            byCode.set(code, {
                code,
                name: String(c.name || code).trim(),
                cr,
                grade: ungraded ? 'I' : grade,
                points: finalized ? pts : null,
                ungraded
            });
        });
        map[semKey] = Array.from(byCode.values());
    });
    return map;
}

function getTranscriptOnlyPlannerCourses(marksData, transcriptSemesters, semesterName, ncCache) {
    if (!transcriptSemesters || typeof transcriptSemesters !== 'object') return [];
    const semKey = normalizeSemesterKey(semesterName);
    if (!semKey || !Array.isArray(transcriptSemesters[semKey])) return [];

    const marksCodes = new Set();
    (marksData || []).forEach(c => {
        const code = normalizeCourseCode(c && c.courseName);
        if (code) marksCodes.add(code);
    });

    return transcriptSemesters[semKey].filter(c => {
        if (!c || !c.code) return false;
        if (marksCodes.has(c.code)) return false;
        if (ncCache && ncCache[c.code] === true) return false;
        if (isNonCreditCourse({ code: c.code, name: c.name, crhrs: c.cr, grade: c.grade })) return false;
        return c.cr > 0 && c.cr <= 12;
    });
}

function extractCreditHoursFromDoc(doc) {
    if (!doc) return 0;
    let updatedCount = 0;
    let foundTranscriptTable = false;
    const baselineEntries = [];
    const extractedSemesters = [];
    const semPattern = /\b(Fall|Spring|Summer)\s+\d{4}\b/i;
    const tables = doc.querySelectorAll('table');
    tables.forEach(table => {
        const rows = Array.from(table.querySelectorAll('tr'));
        let headerRowIdx = -1;
        let hCells = [];
        let codeIdx = -1;
        let crIdx = -1;

        for (let i = 0; i < Math.min(rows.length, 5); i++) {
            const cells = Array.from(rows[i].querySelectorAll('th, td'))
                .map(cell => cell.textContent.replace(/\s+/g, ' ').trim().toLowerCase());
            const cIdx = cells.findIndex(h => h === 'code' || h === 'course code');
            const hCrIdx = cells.findIndex(h =>
                h === 'crdhrs' || h === 'credit hours' || h === 'credits' ||
                h.includes('cr.') || h.includes('crd') || h.includes('credit') || /\bcr\b/.test(h)
            );
            if (cIdx !== -1 && hCrIdx !== -1) {
                headerRowIdx = i;
                hCells = cells;
                codeIdx = cIdx;
                crIdx = hCrIdx;
                break;
            }
        }
        if (headerRowIdx === -1) return;
        foundTranscriptTable = true;

        // Extract semester name using same Strategy 1 + Strategy 2 as runTranscript.js
        let semName = '';
        for (let i = 0; i < headerRowIdx; i++) {
            const text = rows[i].textContent || '';
            const m = text.match(semPattern);
            if (m) { semName = m[0].replace(/\s+/g, ' ').trim(); break; }
            const cleaned = text.split(/Cr\.?\s*Att/i)[0].trim().split('\n')[0].trim();
            if (cleaned && cleaned.length > 3 && cleaned.length < 30) {
                semName = cleaned;
            }
        }
        if (!semName) {
            let curr = table;
            for (let up = 0; up < 3 && curr && curr !== doc.body && !semName; up++) {
                let sibling = curr.previousElementSibling;
                while (sibling && !semName) {
                    const text = sibling.textContent || '';
                    const m = text.match(semPattern);
                    if (m) { semName = m[0].replace(/\s+/g, ' ').trim(); break; }
                    if (sibling.tagName === 'TABLE' || (sibling.querySelector && sibling.querySelector('table'))) break;
                    sibling = sibling.previousElementSibling;
                }
                curr = curr.parentElement;
            }
        }
        if (!semName) semName = 'Semester ' + (extractedSemesters.length + 1);

        const exactNameIdx = hCells.findIndex(h => h === 'course name' || h === 'course title' || h === 'course');
        const nameIdx = exactNameIdx !== -1 ? exactNameIdx : hCells.findIndex((h, idx) => idx !== codeIdx && h.includes('course'));
        const gradeIdx = hCells.indexOf('grade');
        const pointsIdx = hCells.findIndex(h => h === 'points' || h.includes('point'));
        const typeIdx = hCells.findIndex(h => h === 'type' || h.includes('type'));
        const remarksIdx = hCells.findIndex(h => h === 'remarks' || h.includes('remark'));

        const readCell = (tds, idx) => (idx >= 0 && tds[idx])
            ? tds[idx].textContent.replace(/\s+/g, ' ').trim()
            : '';

        const tableCourses = [];
        for (let i = headerRowIdx + 1; i < rows.length; i++) {
            const tds = rows[i].querySelectorAll('td');
            if (tds.length <= Math.max(codeIdx, crIdx)) continue;
            const code = readCell(tds, codeIdx);
            const crhrs = readCell(tds, crIdx);
            if (!code || !crhrs) continue;

            const entry = {
                code,
                name: readCell(tds, nameIdx),
                grade: readCell(tds, gradeIdx),
                points: readCell(tds, pointsIdx),
                crhrs,
                type: readCell(tds, typeIdx),
                remarks: readCell(tds, remarksIdx)
            };
            baselineEntries.push(entry);
            tableCourses.push(entry);

            const ok = applyCourseCreditEntry(entry);
            if (ok) updatedCount++;
        }
        if (tableCourses.length > 0) {
            extractedSemesters.push({ name: semName, courses: tableCourses });
        }
    });
    if (foundTranscriptTable) {
        _cgpaBaseline = buildCgpaBaselineFromCourseList(baselineEntries);
        _transcriptSemesters = buildTranscriptSemestersMap(extractedSemesters);
        persistStudentCaches();
    }
    return updatedCount;
}

function findPortalMenuUrl(matcher) {
    let found = '';
    document.querySelectorAll('.m-menu__item a').forEach(a => {
        if (found) return;
        const rawHref = a.getAttribute('href');
        if (!rawHref || rawHref === '#' || rawHref.startsWith('javascript:')) return;
        if (!a.href || !a.href.startsWith('https://flexstudent.nu.edu.pk/')) return;
        const r = normalizeFlexRoute(a.href);
        if (matcher(r)) found = a.href;
    });
    return found;
}

async function fetchAndExtractCreditHours(url, opts = {}) {
    if (!url || (!opts.force && _ghostFetchedUrls.has(url))) return 0;
    if (window.ffIsCloudflareChallenge && window.ffIsCloudflareChallenge()) return 0;
    if (isLoginOrLoggedOutPage()) return 0;
    _ghostFetchedUrls.add(url);

    try {
        const res = await fetch(url, { credentials: 'same-origin' });
        if (!res.ok) return 0;
        const finalUrl = (res.url || '').toLowerCase();
        if (finalUrl.includes('/login') || finalUrl.includes('/cdn-cgi/')) return 0;
        const html = await res.text();
        if (!html || /\/cdn-cgi\/challenge-platform\/|id=["']challenge-form["']|class=["'][^"']*m-login|type=["']password["']/i.test(html)) {
            return 0;
        }
        const doc = new DOMParser().parseFromString(html, 'text/html');
        return extractCreditHoursFromDoc(doc);
    } catch (e) {
        return 0;
    }
}

function loadCreditAndNcCaches() {
    resetStudentMemoryCachesIfChanged();
    if (_crCacheLoadPromise) return _crCacheLoadPromise;
    _crCacheLoadPromise = new Promise((resolve) => {
        try {
            chrome.storage.local.get([
                'ff_student_caches', 'ff_active_student_id',
                'ff_credit_cache', 'ff_nc_cache', 'ff_cgpa_baseline', 'ff_marks_url'
            ], (res) => {
                const liveSid = getCurrentStudentId();
                const sid = liveSid || (res && res.ff_active_student_id) || 'default';
                if (sid !== 'default') _activeStudentScope = sid;

                const allCaches = (res && res.ff_student_caches && typeof res.ff_student_caches === 'object')
                    ? res.ff_student_caches
                    : {};
                const activeHint = (res && res.ff_active_student_id) || null;
                const isAliasMatch = Boolean(activeHint && isSameStudentAlias(activeHint, sid));
                const canAdoptLegacy = !activeHint || activeHint === sid || isAliasMatch;
                let scoped = allCaches[sid];
                if (!scoped && sid !== 'default') {
                    if (isAliasMatch && allCaches[activeHint]) {
                        scoped = allCaches[activeHint];
                    } else if (!activeHint && allCaches['default']) {
                        scoped = allCaches['default'];
                    }
                    if (scoped) {
                        allCaches[sid] = scoped;
                        if (isAliasMatch && activeHint !== sid) delete allCaches[activeHint];
                        if (!activeHint && allCaches['default']) delete allCaches['default'];
                        chrome.storage.local.set({ ff_student_caches: allCaches, ff_active_student_id: sid });
                    }
                }
                if (!scoped && canAdoptLegacy && (res?.ff_credit_cache || res?.ff_nc_cache || res?.ff_cgpa_baseline)) {
                    scoped = {
                        creditCache: res.ff_credit_cache || {},
                        ncCache: res.ff_nc_cache || {},
                        cgpaBaseline: res.ff_cgpa_baseline || null
                    };
                    allCaches[sid] = scoped;
                    const migratePayload = { ff_student_caches: allCaches };
                    if (sid !== 'default') migratePayload.ff_active_student_id = sid;
                    chrome.storage.local.set(migratePayload);
                }

                if (scoped && scoped.creditCache) {
                    Object.entries(scoped.creditCache).forEach(([k, v]) => {
                        const norm = normalizeCourseCode(k) || k.toUpperCase();
                        if (_crCache[norm] === undefined) _crCache[norm] = v;
                    });
                }
                if (scoped && scoped.ncCache) {
                    Object.entries(scoped.ncCache).forEach(([k, v]) => {
                        const norm = normalizeCourseCode(k) || k.toUpperCase();
                        if (_ncCache[norm] === undefined) _ncCache[norm] = v;
                    });
                }
                if (scoped && scoped.cgpaBaseline && typeof scoped.cgpaBaseline.courses === 'object') {
                    if (!_cgpaBaseline) _cgpaBaseline = scoped.cgpaBaseline;
                }
                if (scoped && scoped.transcriptSemesters && typeof scoped.transcriptSemesters === 'object') {
                    if (!_transcriptSemesters) _transcriptSemesters = scoped.transcriptSemesters;
                }
                if (res && typeof res.ff_marks_url === 'string' && res.ff_marks_url.startsWith('https://flexstudent.nu.edu.pk/')) {
                    _cachedMarksUrl = res.ff_marks_url;
                }
                _crCacheLoaded = true;
                dispatchCreditCacheUpdated();
                resolve();
            });
        } catch (e) {
            _crCacheLoaded = true;
            resolve();
        }
    });
    return _crCacheLoadPromise;
}

window.ffEnsureCreditHoursForCodes = async function(codes = [], opts = {}) {
    await loadCreditAndNcCaches();

    const normalized = (Array.isArray(codes) ? codes : [])
        .map(normalizeCourseCode)
        .filter(Boolean);
    const hasMissing = normalized.length > 0
        ? normalized.some(c => _crCache[c] === undefined)
        : Object.keys(_crCache).length === 0;
    const needBaseline = Boolean(opts && opts.ensureCgpaBaseline && !_cgpaBaseline);
    const needTranscriptSemesters = Boolean(opts && opts.ensureTranscriptSemesters);

    if (!hasMissing && !needBaseline && !needTranscriptSemesters) return false;

    if (_ghostTranscriptPromise) {
        return await _ghostTranscriptPromise;
    }

    _ghostTranscriptPromise = (async () => {
        const transcriptUrl = findPortalMenuUrl(r => r === 'student/transcript' || r === 'transcript')
            || `${location.origin}/Student/Transcript`;
        const added = await fetchAndExtractCreditHours(transcriptUrl, { force: needBaseline || needTranscriptSemesters });

        if (added > 0 || _transcriptSemesters) {
            persistStudentCaches();
            dispatchCreditCacheUpdated();
        }
        return added > 0 || Boolean(_cgpaBaseline) || Boolean(_transcriptSemesters);
    })();

    try {
        return await _ghostTranscriptPromise;
    } finally {
        _ghostTranscriptPromise = null;
    }
};

function clearGlobalTabArrowNav() {
    if (_tabArrowNavHandler) {
        document.removeEventListener('keydown', _tabArrowNavHandler);
        _tabArrowNavHandler = null;
    }
}

function attachGlobalTabArrowNav(tabListEl) {
    clearGlobalTabArrowNav();
    if (!tabListEl) return;
    _tabArrowNavHandler = (e) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
        if (!tabListEl.isConnected) {
            clearGlobalTabArrowNav();
            return;
        }
        const active = document.activeElement;
        if (active && (
            active.tagName === 'INPUT' ||
            active.tagName === 'TEXTAREA' ||
            active.tagName === 'SELECT' ||
            active.isContentEditable ||
            tabListEl.contains(active)
        )) {
            return;
        }
        if (_activeCustomSelect || _gpaSidebarOpen) return;
        if (document.querySelector('.ff-updates-drawer.open, .ff-semester-dropdown.open, #ff-letter-modal-backdrop, #ff-tutorial-overlay, #ff-wrapped-backdrop')) {
            return;
        }
        const tabs = Array.from(tabListEl.querySelectorAll('.ff-tab'));
        if (tabs.length <= 1) return;
        let cur = tabs.findIndex(t => t.classList.contains('active'));
        if (cur === -1) cur = 0;
        const next = e.key === 'ArrowRight'
            ? (cur + 1) % tabs.length
            : (cur - 1 + tabs.length) % tabs.length;
        e.preventDefault();
        tabs[next].click();
    };
    document.addEventListener('keydown', _tabArrowNavHandler);
}

window.ffTearDownMarks = function() {
    if (_outsideClickHandler) {
        document.removeEventListener('click', _outsideClickHandler);
        _outsideClickHandler = null;
    }
    if (_semDropdownCloseHandler) {
        document.removeEventListener('click', _semDropdownCloseHandler);
        _semDropdownCloseHandler = null;
    }
    if (_overlayEscapeHandler) {
        document.removeEventListener('keydown', _overlayEscapeHandler);
        _overlayEscapeHandler = null;
    }
    clearGlobalTabArrowNav();
    closeActiveCustomSelect(false);
    clearTimeout(_initialBarTimer);
    _initialBarTimer = null;
    clearTimeout(_gpaCloseTimer);
    _gpaCloseTimer = null;
    if (_semBackfillTimer) {
        clearTimeout(_semBackfillTimer);
        _semBackfillTimer = null;
        _backfillTriggeredForScope = null;
    }
    _archiveSwitchSeq++;
    _activeSemDropdownCtx = null;
    if (window._ffGpaThemeHandler) {
        window.removeEventListener('ff-theme-changed', window._ffGpaThemeHandler);
        window._ffGpaThemeHandler = null;
    }
    document.getElementById('ff-gpa-backdrop')?.remove();
    _gpaSidebarOpen = false;
    _lastMarksSemId = null;
    window._ffViewingArchivedSemId = null;
    window._ffBackgroundMarksCache = null;
    resetSyncButtonState();
    if (window.ffTearDownTutorial) {
        window.ffTearDownTutorial();
    }
    if (window._ffPendingTutorialTimer) {
        clearTimeout(window._ffPendingTutorialTimer);
        window._ffPendingTutorialTimer = null;
    }
    window._ffReplayPending = false;
};

// ══════════════════════════════════════════════════════════════════════════
// 4. MARKS DASHBOARD
// ══════════════════════════════════════════════════════════════════════════

// ─ All-Semester Archive & Top-3 Dropdown Helpers ──────────────────────
const TOP_VISIBLE_SEM_COUNT = 3;

function ffDeriveSemOrder(semId, semName) {
    const idStr = String(semId || '').trim();
    if (/^\d{5}$/.test(idStr)) return parseInt(idStr, 10);
    const s = String(semName || '').trim();
    const termMatch = s.match(/\b(spring|summer|fall)\b/i);
    const yearMatch = s.match(/\b(20\d{2})\b/);
    if (!termMatch || !yearMatch) return 0;
    const t = termMatch[1].toLowerCase();
    const y = parseInt(yearMatch[1], 10);
    return y * 10 + (t === 'spring' ? 1 : (t === 'summer' ? 2 : 3));
}

function ffMergeSemesterInfoWithArchive(baseSemInfo, archivedList) {
    if (typeof resetStudentMemoryCachesIfChanged === 'function') resetStudentMemoryCachesIfChanged();
    if (Array.isArray(archivedList) && archivedList.length > 0) {
        _archivedSemestersList = archivedList.slice();
    }
    const liveOptsRaw = (Array.isArray(window._ffLiveSemesterOptions) && window._ffLiveSemesterOptions.length > 0)
        ? window._ffLiveSemesterOptions
        : ((baseSemInfo && Array.isArray(baseSemInfo.options)) ? baseSemInfo.options.filter(o => !o.isArchived) : []);

    const seen = new Set();
    const merged = [];
    liveOptsRaw.forEach(o => {
        const id = String(o.id);
        if (!id || seen.has(id)) return;
        seen.add(id);
        merged.push({ id, name: o.name, isArchived: false });
    });

    const older = _archivedSemestersList
        .filter(a => a && a.id && !seen.has(String(a.id)))
        .map(a => ({
            id: String(a.id),
            name: a.name || String(a.id),
            order: a.order || ffDeriveSemOrder(a.id, a.name),
            isArchived: true
        }))
        .sort((a, b) => (b.order - a.order) || String(b.id).localeCompare(String(a.id)));

    older.forEach(a => {
        seen.add(a.id);
        merged.push({ id: a.id, name: a.name, isArchived: true });
    });

    if (merged.length === 0 && !baseSemInfo) return null;
    const selectedId = (baseSemInfo && baseSemInfo.selectedId !== undefined && baseSemInfo.selectedId !== null)
        ? String(baseSemInfo.selectedId)
        : (merged[0]?.id || null);
    const matchedOpt = merged.find(o => o.id === selectedId);
    const selectedName = (baseSemInfo && baseSemInfo.selectedName && baseSemInfo.selectedName !== selectedId)
        ? baseSemInfo.selectedName
        : (matchedOpt?.name || (baseSemInfo && baseSemInfo.selectedName) || merged[0]?.name || null);

    return { options: merged, selectedId, selectedName };
}
window.ffMergeSemesterInfoWithArchive = ffMergeSemesterInfoWithArchive;

function ffPopulateMarksSemesterDropdown(dropdown, semBtn, semesterInfo, syncSemOpen) {
    dropdown.innerHTML = '';
    dropdown.classList.remove('is-expanded-more');
    dropdown.scrollTop = 0;

    const options = (semesterInfo && Array.isArray(semesterInfo.options)) ? semesterInfo.options : [];
    const hasMore = options.length > TOP_VISIBLE_SEM_COUNT;
    let moreBtn = null;
    let moreBtnLabel = null;

    const setMoreExpanded = (expanded) => {
        if (!moreBtn || !moreBtnLabel) return;
        const on = Boolean(expanded);
        dropdown.classList.toggle('is-expanded-more', on);
        moreBtn.classList.toggle('expanded', on);
        moreBtn.setAttribute('aria-expanded', on ? 'true' : 'false');
        moreBtnLabel.textContent = on ? 'Load less' : 'Load more';
        if (!on) dropdown.scrollTop = 0;
    };

    options.forEach((opt, idx) => {
        const isSelected = String(opt.id) === String(semesterInfo.selectedId);
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'ff-semester-option'
            + (isSelected ? ' active' : '')
            + (idx >= TOP_VISIBLE_SEM_COUNT ? ' ff-semester-option-extra' : '');
        item.setAttribute('role', 'option');
        item.setAttribute('aria-selected', isSelected ? 'true' : 'false');
        item.dataset.semId = String(opt.id);
        item.textContent = opt.name;
        item.addEventListener('click', () => {
            if (String(opt.id) === String(semesterInfo.selectedId)) {
                syncSemOpen(false);
                return;
            }
            syncSemOpen(false);
            ffSwitchMarksSemester(opt.id, opt.name, () => {
                const titleNode = semBtn.querySelector('span');
                if (titleNode) titleNode.textContent = opt.name + ' (Loading...)';
            });
        });
        dropdown.appendChild(item);
    });

    if (hasMore) {
        moreBtn = document.createElement('button');
        moreBtn.type = 'button';
        moreBtn.className = 'ff-semester-more-btn';
        moreBtn.setAttribute('aria-expanded', 'false');

        moreBtnLabel = document.createElement('span');
        moreBtnLabel.textContent = 'Load more';
        moreBtn.appendChild(moreBtnLabel);
        moreBtn.insertAdjacentHTML(
            'beforeend',
            '<svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"></polyline></svg>'
        );
        moreBtn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            setMoreExpanded(!dropdown.classList.contains('is-expanded-more'));
        });
        dropdown.appendChild(moreBtn);
    }

    return { setMoreExpanded };
}

function ffRefreshMarksSemesterDropdown() {
    const ctx = _activeSemDropdownCtx;
    if (!ctx || !ctx.dropdown || !ctx.dropdown.isConnected) return;
    if (ctx.dropdown.classList.contains('open')) {
        ctx.pendingRefresh = true;
        return; // never mutate while user is actively interacting; flush on close
    }
    ctx.pendingRefresh = false;
    const info = window._ffSemesterInfo;
    if (!info || !Array.isArray(info.options) || info.options.length <= 1) return;
    const populated = ffPopulateMarksSemesterDropdown(ctx.dropdown, ctx.semBtn, info, ctx.syncSemOpen);
    ctx.setMoreExpanded = populated.setMoreExpanded;
}

function ffSwitchMarksSemester(targetSemId, targetSemName, onLoadingUi) {
    const idStr = String(targetSemId || '').trim();
    if (!idStr) return;
    const seq = ++_archiveSwitchSeq;
    sessionStorage.setItem('ff_manual_sem', 'true');

    const nativeSelect = document.querySelector('select#SemId');
    const form = nativeSelect?.closest('form');
    const hasNativeOpt = Boolean(nativeSelect && Array.from(nativeSelect.options).some(o => o.value === idStr));

    if (hasNativeOpt && nativeSelect) {
        const wasArchived = Boolean(window._ffViewingArchivedSemId);
        window._ffViewingArchivedSemId = null;
        if (nativeSelect.value === idStr && wasArchived) {
            if (window.ffRunMarks) window.ffRunMarks(false);
            return;
        }
        if (form) {
            if (typeof onLoadingUi === 'function') onLoadingUi();
            nativeSelect.value = idStr;
            nativeSelect.dispatchEvent(new Event('change', { bubbles: true }));
            if (typeof window.$ !== 'undefined') window.$(nativeSelect).trigger('change');
            else form.submit();
            return;
        }
    }

    // Archived-only semester (no longer in Flex's native select#SemId)
    try {
        chrome.runtime.sendMessage({
            action: 'GET_ARCHIVED_SEMESTER',
            semId: idStr,
            studentId: getCurrentStudentId()
        }, (res) => {
            if (seq !== _archiveSwitchSeq || !ffUIEnabled || !isMarksPageRoute()) return;
            if (chrome.runtime.lastError || !res || !res.found || !Array.isArray(res.marksData) || res.marksData.length === 0) {
                ffShowToast('Archived marks are not available for this semester.', 'error');
                return;
            }
            window._ffViewingArchivedSemId = idStr;
            if (window.ffStopGtPoller) window.ffStopGtPoller();
            window._ffCurrentSemesterId = idStr;
            const nextSemInfo = ffMergeSemesterInfoWithArchive({
                options: window._ffLiveSemesterOptions || [],
                selectedId: idStr,
                selectedName: res.semName || targetSemName || idStr
            }, res.archivedSemesters);
            window._ffSemesterInfo = nextSemInfo;
            if (window.renderMarksDashboard) {
                window.renderMarksDashboard(res.marksData, new Set(), {
                    semesterInfo: nextSemInfo,
                    allUpdates: window._ffLastAllUpdates || [],
                    isArchivedView: true
                });
            }
        });
    } catch (e) {
        ffShowToast('Could not load archived semester right now.', 'error');
    }
}
window.ffSwitchMarksSemester = ffSwitchMarksSemester;

function ffTriggerSemesterArchiveBackfill(liveOptions, activeSemId) {
    if (!Array.isArray(liveOptions) || liveOptions.length === 0) return;
    if (window.ffIsCloudflareChallenge && window.ffIsCloudflareChallenge()) return;
    const scopeKey = `${resolveStudentCacheKey()}::${String(activeSemId || '')}`;
    if (_backfillTriggeredForScope === scopeKey) return;
    _backfillTriggeredForScope = scopeKey;

    clearTimeout(_semBackfillTimer);
    _semBackfillTimer = setTimeout(async () => {
        _semBackfillTimer = null;
        if (!ffUIEnabled || !isMarksPageRoute()) return;
        try {
            if (!_transcriptSemesters && window.ffEnsureCreditHoursForCodes) {
                await window.ffEnsureCreditHoursForCodes([], { ensureTranscriptSemesters: true });
            }
        } catch (e) {}
        const transcriptSemesterNames = (_transcriptSemesters && typeof _transcriptSemesters === 'object')
            ? Object.keys(_transcriptSemesters)
            : [];
        try {
            chrome.runtime.sendMessage({
                action: 'BACKFILL_SEMESTER_ARCHIVE',
                liveOptions: liveOptions.map(o => ({ id: String(o.id), name: o.name })),
                activeSemId: String(activeSemId || ''),
                transcriptSemesterNames,
                studentId: getCurrentStudentId()
            }, (res) => {
                if (chrome.runtime.lastError || !res) return;
                if (Array.isArray(res.archivedSemesters) && res.archivedSemesters.length > 0) {
                    _archivedSemestersList = res.archivedSemesters;
                    if (ffUIEnabled && isMarksPageRoute() && window._ffSemesterInfo) {
                        window._ffSemesterInfo = ffMergeSemesterInfoWithArchive(window._ffSemesterInfo, _archivedSemestersList);
                        ffRefreshMarksSemesterDropdown();
                    }
                }
            });
        } catch (e) {}
    }, 900);
}
window.ffTriggerSemesterArchiveBackfill = ffTriggerSemesterArchiveBackfill;

// ─ Empty State Helper ─────────────────────────────────────────────────
function showMarksEmptyState(root, semesterName) {
    const existing = root.querySelector('.ff-marks-empty-state');
    if (existing) existing.remove();

    const empty = document.createElement('div');
    empty.className = 'ff-marks-empty-state';
    empty.innerHTML = `
        <div style="font-size: 3rem; margin-bottom: 16px;">📚</div>
        <h3 style="margin: 0 0 8px 0; font-size: 1.3rem; font-weight: 600; color: var(--text-color);">
            No assessments available${semesterName ? ' for ' + esc(semesterName) : ''}
        </h3>
        <p style="margin: 0 0 20px 0; color: var(--text-muted); font-size: 0.95rem; max-width: 400px;">
            Your marks will appear here once your instructors upload assessments. Check back soon!
        </p>
    `;
    root.appendChild(empty);
    if (window.ffEasterEggs && typeof window.ffEasterEggs.mountEmptyMarksGameTrigger === 'function') {
        window.ffEasterEggs.mountEmptyMarksGameTrigger(empty);
    }
}

function applyBestOfNPreprocessing(marksData) {
    marksData.forEach(course => {
        if (!course.categories) return;
        course.categories.forEach(cat => {
            if (cat.items) {
                cat.items.forEach(item => { delete item._isDropped; });
            }
            if (cat.givenWeightage > 0 && cat.items && cat.items.length > 0) {
                let sumWeights = 0;
                let firstWeight = null;
                let allSameWeight = true;
                let gradedItems = [];
                
                cat.items.forEach(item => {
                    if (item.weight > 0) {
                        sumWeights += item.weight;
                        if (firstWeight === null) firstWeight = item.weight;
                        else if (item.weight !== firstWeight) allSameWeight = false;
                        
                        const effObt = getEffectiveObtained(item);
                        if (effObt !== null && item.total > 0) {
                            gradedItems.push(item);
                        }
                    }
                });

                if (allSameWeight && firstWeight > 0 && sumWeights > (cat.givenWeightage + 0.01)) {
                    const N = Math.round(cat.givenWeightage / firstWeight);
                    if (N > 0 && gradedItems.length > N) {
                        gradedItems.sort((a, b) => {
                            const pctA = getEffectiveObtained(a) / a.total;
                            const pctB = getEffectiveObtained(b) / b.total;
                            return pctB - pctA;
                        });
                        
                        for (let i = N; i < gradedItems.length; i++) {
                            gradedItems[i]._isDropped = true;
                        }
                    }
                }
            }
        });
    });
}

function getItemWeight(item) {
    return (item && typeof item._effectiveWeight === 'number') ? item._effectiveWeight : (item?.weight || 0);
}

function isImplicitZeroItem(item) {
    if (!item) return false;
    if (item.obtained !== null && item.obtained !== undefined) return false;
    return item.avg !== null && item.avg !== undefined && !isNaN(item.avg) && item.total > 0;
}

function getEffectiveObtained(item) {
    if (!item) return null;
    if (item.obtained !== null && item.obtained !== undefined) return item.obtained;
    return isImplicitZeroItem(item) ? 0 : null;
}

function isTwoDecimalMatch(exact, displayed) {
    if (!(exact > 0) || !(displayed > 0)) return false;
    if (Math.abs(exact - displayed) <= 1e-9) return false;
    const truncated = Math.floor(exact * 100 + 1e-9) / 100;
    const rounded = Math.round(exact * 100 + 1e-9) / 100;
    return Math.abs(truncated - displayed) < 1e-9 || Math.abs(rounded - displayed) < 1e-9;
}

function isNonQuarterTwoDecimal(val) {
    if (!(val > 0)) return false;
    const cents = Math.round(val * 100);
    return (cents % 10 !== 0) && (cents % 25 !== 0);
}

function scaleUnequalItems(activeItems, targetTotal, fractionalCandidates) {
    if (fractionalCandidates && fractionalCandidates.length > 0) {
        const candSet = new Set(fractionalCandidates);
        const fracSum = fractionalCandidates.reduce((acc, item) => acc + item.weight, 0);
        const fixedSum = activeItems.reduce((acc, item) => candSet.has(item) ? acc : acc + item.weight, 0);
        const targetFracSum = targetTotal - fixedSum;
        if (fracSum > 0 && targetFracSum > 0) {
            const scale = targetFracSum / fracSum;
            fractionalCandidates.forEach(item => { item._effectiveWeight = item.weight * scale; });
            return;
        }
    }
    const sumActive = activeItems.reduce((acc, item) => acc + item.weight, 0);
    if (sumActive > 0 && targetTotal > 0) {
        const scale = targetTotal / sumActive;
        activeItems.forEach(item => { item._effectiveWeight = item.weight * scale; });
    }
}

function reconcileCategoryWeights(marksData) {
    if (!Array.isArray(marksData)) return;
    marksData.forEach(course => {
        if (!course.categories) return;
        course.categories.forEach(cat => {
            if (!cat.items || cat.items.length === 0) return;

            // Reset prior reconciliation so repeated calls are idempotent
            cat.items.forEach(item => { delete item._effectiveWeight; });

            const allWeighted = cat.items.filter(item => item.weight > 0);
            const activeItems = allWeighted.filter(item => !item._isDropped);
            const k = activeItems.length;
            if (k === 0) return;

            const firstWeight = activeItems[0].weight;
            const allSameActive = activeItems.every(item => Math.abs(item.weight - firstWeight) < 1e-9);
            const sumActive = activeItems.reduce((acc, item) => acc + item.weight, 0);
            const minWeight = Math.min(...activeItems.map(item => item.weight));

            // 1. Best-of-N fractional split (handles partially graded and fully dropped states)
            if (cat.givenWeightage > 0 && allWeighted.length > 0) {
                const rawFirst = allWeighted[0].weight;
                const allSameRaw = allWeighted.every(item => Math.abs(item.weight - rawFirst) < 1e-9);
                const sumRaw = allWeighted.reduce((acc, item) => acc + item.weight, 0);
                if (allSameRaw && sumRaw > cat.givenWeightage + 0.01) {
                    const N = Math.round(cat.givenWeightage / rawFirst);
                    if (N > 0) {
                        const unit = cat.givenWeightage / N;
                        if (isTwoDecimalMatch(unit, rawFirst)) {
                            activeItems.forEach(item => { item._effectiveWeight = unit; });
                            return;
                        }
                    }
                }
            }

            // 2. Tier 1: Reconcile against explicit FLEX Total.Weightage when gap is pure rounding drift
            if (cat.givenWeightage > 0) {
                const diff = Math.abs(cat.givenWeightage - sumActive);
                if (diff > 1e-6) {
                    if (allSameActive && diff <= k * 0.01 + 1e-6 && isTwoDecimalMatch(cat.givenWeightage / k, firstWeight)) {
                        const unit = cat.givenWeightage / k;
                        activeItems.forEach(item => { item._effectiveWeight = unit; });
                        return;
                    }
                    if (!allSameActive) {
                        const fractionalItems = activeItems.filter(item => Math.abs(item.weight - Math.round(item.weight)) > 1e-9);
                        const driftCount = fractionalItems.length > 0 ? fractionalItems.length : k;
                        if (diff <= driftCount * 0.01 + 1e-6 && diff < minWeight * 0.5) {
                            scaleUnequalItems(activeItems, cat.givenWeightage, fractionalItems);
                            return;
                        }
                    }
                }
            }

            // 3. Tier 2: Fallback when givenWeightage is missing or itself truncated
            if (k >= 2 && allSameActive) {
                let candidateTarget = null;
                if (k <= 25) candidateTarget = Math.round(sumActive * 2) / 2;
                else if (k <= 50) candidateTarget = Math.round(sumActive);

                if (candidateTarget !== null) {
                    const diff = Math.abs(candidateTarget - sumActive);
                    if (diff > 1e-6 && diff <= k * 0.01 + 1e-6 && isTwoDecimalMatch(candidateTarget / k, firstWeight)) {
                        const unit = candidateTarget / k;
                        activeItems.forEach(item => { item._effectiveWeight = unit; });
                        return;
                    }
                }
            }

            if (k >= 2 && !allSameActive) {
                const nonQuarter2dp = activeItems.filter(item => isNonQuarterTwoDecimal(item.weight));
                if (nonQuarter2dp.length >= 2) {
                    const candidateTarget = Math.round(sumActive);
                    const diff = Math.abs(candidateTarget - sumActive);
                    if (diff > 1e-6 && diff <= nonQuarter2dp.length * 0.01 + 1e-6 && diff < minWeight * 0.5) {
                        scaleUnequalItems(activeItems, candidateTarget, nonQuarter2dp);
                    }
                }
            }
        });
    });
}

function computeCourseStats(course) {
    const categoryStats = new Map();
    let totalObtained = 0;
    let gradedWeight = 0;
    let totalAvgObtained = 0;
    let avgGradedWeight = 0;

    (course.categories || []).forEach(cat => {
        let catObtained = 0, catTotal = 0, catWeight = 0;
        let catAvgObtained = 0, catAvgTotal = 0, catAvgWeight = 0;
        let catTotalWeight = 0;
        let comparableObtained = 0, comparableAvg = 0;
        let comparableWtObtained = 0, comparableAvgWt = 0, hasComparableWt = false;
        let catWtObtained = 0;
        let catAvgWtObtained = 0;
        let hasAvg = false;
        let gradedCount = 0;

        (cat.items || []).forEach(item => {
            if (!item._isDropped) {
                const w = getItemWeight(item);
                catTotalWeight += w;

                const effObt = getEffectiveObtained(item);
                if (effObt !== null) {
                    catObtained += effObt;
                    catTotal += item.total;
                    if (w > 0 && item.total > 0) {
                        catWeight += w;
                        catWtObtained += (effObt / item.total) * w;
                        gradedCount++;
                    }
                }
                if (item.avg !== null && item.avg !== undefined) {
                    catAvgObtained += item.avg;
                    catAvgTotal += item.total;
                    if (w > 0 && item.total > 0) {
                        catAvgWeight += w;
                        catAvgWtObtained += (item.avg / item.total) * w;
                    }
                    hasAvg = true;
                }
                if (effObt !== null && item.avg !== null && item.avg !== undefined) {
                    comparableObtained += effObt;
                    comparableAvg += item.avg;
                    if (w > 0 && item.total > 0) {
                        comparableWtObtained += (effObt / item.total) * w;
                        comparableAvgWt += (item.avg / item.total) * w;
                        hasComparableWt = true;
                    }
                }
            }
        });

        // Adopt FLEX's full-precision Total.Obtained Marks when consistent with reconciled item math
        if (gradedCount > 0 && cat.givenObtained !== null && cat.givenObtained !== undefined) {
            if (Math.abs(cat.givenObtained - catWtObtained) <= 0.005) {
                catWtObtained = cat.givenObtained;
            }
        }

        categoryStats.set(cat, {
            catObtained,
            catTotal,
            catWeight,
            catAvgObtained,
            catAvgTotal,
            catAvgWeight,
            catTotalWeight,
            comparableObtained,
            comparableAvg,
            comparableWtObtained,
            comparableAvgWt,
            hasComparableWt,
            catWtObtained,
            catAvgWtObtained,
            hasAvg
        });

        totalObtained += catWtObtained;
        gradedWeight += catWeight;
        totalAvgObtained += catAvgWtObtained;
        avgGradedWeight += catAvgWeight;
    });

    const overallPct = gradedWeight > 0 ? (totalObtained / gradedWeight * 100) : 0;
    const classAvgPct = avgGradedWeight > 0 ? (totalAvgObtained / avgGradedWeight * 100) : 0;
    const isFullyGraded = gradedWeight >= 99.8 - 1e-6;
    if (isFullyGraded && gradedWeight < 100) {
        totalObtained = overallPct;
        gradedWeight = 100;
    }
    if (avgGradedWeight >= 99.8 - 1e-6 && avgGradedWeight < 100) {
        totalAvgObtained = classAvgPct;
        avgGradedWeight = 100;
    }
    const ungradedWeight = isFullyGraded ? 0 : Math.max(0, 100 - gradedWeight);

    return {
        totalObtained,
        totalWeight: gradedWeight,
        gradedWeight,
        ungradedWeight,
        totalAvgObtained,
        avgGradedWeight,
        overallPct,
        classAvgPct,
        isFullyGraded,
        categoryStats
    };
}

let _ffGradingSchemesCache = {};
let _ffGradingSchemesLoaded = false;
let _ffGradingSchemesLoading = false;
let _ffGradingSchemesDirty = false;
const _ffGradingSchemesDeleted = new Set();
const _ffGradingSchemesListeners = [];

function _ffClampMca(val, fallbackAvgPct) {
    const fallback = (fallbackAvgPct > 0 && Number.isFinite(Number(fallbackAvgPct)))
        ? Math.max(30, Math.min(89, Math.round(Number(fallbackAvgPct))))
        : 65;
    if (val === null || val === undefined || typeof val === 'boolean' || Array.isArray(val)) return fallback;
    if (typeof val === 'string' && val.trim() === '') return fallback;
    const num = Number(val);
    return Number.isFinite(num) ? Math.max(30, Math.min(89, Math.round(num))) : fallback;
}

function _ffSchemeStorageKey(courseCode, semIdOverride) {
    const sid = (typeof resolveStudentCacheKey === 'function' ? resolveStudentCacheKey() : null) || 'default';
    const semId = semIdOverride || window._ffCurrentSemesterId || 'unknown';
    const normCode = (typeof normalizeCourseCode === 'function' ? normalizeCourseCode(courseCode) : '')
        || String(courseCode || '').toUpperCase();
    return `${sid}::${semId}::${normCode}`;
}

function _ffFlushGradingSchemesListeners() {
    const listeners = _ffGradingSchemesListeners.splice(0, _ffGradingSchemesListeners.length);
    listeners.forEach(fn => {
        try { fn(_ffGradingSchemesCache); } catch (e) {}
    });
}

function _ffLoadGradingSchemes(cb) {
    if (_ffGradingSchemesLoaded) {
        if (typeof cb === 'function') cb(_ffGradingSchemesCache);
        return;
    }
    if (typeof cb === 'function') _ffGradingSchemesListeners.push(cb);
    if (_ffGradingSchemesLoading) return;
    _ffGradingSchemesLoading = true;
    try {
        chrome.storage.local.get(['ff_grading_schemes_v1'], (res) => {
            const stored = (res && res.ff_grading_schemes_v1 && typeof res.ff_grading_schemes_v1 === 'object')
                ? res.ff_grading_schemes_v1
                : {};
            // Preserve local edits made before initial storage read resolved
            const merged = { ...stored, ..._ffGradingSchemesCache };
            _ffGradingSchemesDeleted.forEach(k => { delete merged[k]; });
            _ffGradingSchemesDeleted.clear();
            _ffGradingSchemesCache = merged;
            _ffGradingSchemesLoaded = true;
            _ffGradingSchemesLoading = false;
            if (_ffGradingSchemesDirty) {
                _ffGradingSchemesDirty = false;
                try { chrome.storage.local.set({ ff_grading_schemes_v1: _ffGradingSchemesCache }); } catch (e) {}
            }
            _ffFlushGradingSchemesListeners();
        });
    } catch (e) {
        _ffGradingSchemesLoaded = true;
        _ffGradingSchemesLoading = false;
        _ffFlushGradingSchemesListeners();
    }
}

function _ffGetCourseScheme(courseCode, fallbackAvgPct, semIdOverride) {
    const key = _ffSchemeStorageKey(courseCode, semIdOverride);
    const saved = _ffGradingSchemesCache[key];
    if (saved && saved.mode === 'rel') {
        return { mode: 'rel', mca: _ffClampMca(saved.mca, fallbackAvgPct) };
    }
    return { mode: 'abs', mca: _ffClampMca(undefined, fallbackAvgPct) };
}

function _ffSetCourseScheme(courseCode, next) {
    const key = _ffSchemeStorageKey(courseCode);
    if (next && next.mode === 'rel') {
        _ffGradingSchemesDeleted.delete(key);
        _ffGradingSchemesCache[key] = { mode: 'rel', mca: _ffClampMca(next.mca, next.fallbackAvgPct) };
    } else {
        delete _ffGradingSchemesCache[key];
        if (!_ffGradingSchemesLoaded) _ffGradingSchemesDeleted.add(key);
    }
    if (_ffGradingSchemesLoaded) {
        try { chrome.storage.local.set({ ff_grading_schemes_v1: _ffGradingSchemesCache }); } catch (e) {}
    } else {
        _ffGradingSchemesDirty = true;
        _ffLoadGradingSchemes();
    }
}

function _ffGetActiveTiersForCourse(courseCode, fallbackAvgPct, semIdOverride) {
    const scheme = _ffGetCourseScheme(courseCode, fallbackAvgPct, semIdOverride);
    return {
        scheme,
        tiers: scheme.mode === 'rel' ? buildRelativeMcaTiers(scheme.mca) : GPA_TIERS
    };
}

function _ffBuildThresholdsInnerHtml(tiers, activeTierLabel, overallPct, classAvgPct) {
    return tiers.filter(t => t.pct > 0).map(t => {
        const hideLine = Math.abs(t.pct - overallPct) < 1.0 || (classAvgPct > 0 && Math.abs(t.pct - classAvgPct) < 1.0);
        const isGolden = t.label === activeTierLabel;
        return `
        <div class="ff-threshold" style="left: ${t.pct}%">
            <div class="ff-threshold-line" style="${hideLine ? 'opacity: 0 !important;' : ''}"></div>
            <span class="ff-threshold-pct ${isGolden ? 'ff-threshold-golden' : ''}">${t.pct}</span>
            <span class="ff-threshold-label ${isGolden ? 'ff-threshold-golden' : ''}">${t.label}</span>
        </div>
        `;
    }).join('');
}

function _ffBuildMobileScalePillsHtml(tiers, activeTierLabel) {
    const mobileScaleTiers = tiers.filter(t => t.pct > 0).slice().sort((a, b) => a.pct - b.pct);
    return mobileScaleTiers.map(t => `
        <span class="ff-mobile-scale-pill${t.label === activeTierLabel ? ' is-current' : ''}" data-tier-pct="${t.pct}">
            <strong class="ff-mobile-scale-grade">${t.label}</strong>
            <span class="ff-mobile-scale-pct">${t.pct}%</span>
        </span>
    `).join('');
}

function renderMarksDashboard(marksData, changedKeys, options = {}) {
    if (!ffUIEnabled) return;
    try {
        const reqTokEl = document.querySelector('input[name="__RequestVerificationToken"]');
        if (reqTokEl && reqTokEl.value && typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
            chrome.storage.local.set({ ff_request_token: reqTokEl.value });
        }
    } catch (e) {}
    applyBestOfNPreprocessing(marksData);
    reconcileCategoryWeights(marksData);
    
    if (window.ffTearDownTutorial) {
        window.ffTearDownTutorial();
    }

    // Clear old click handler BEFORE wiping DOM to prevent detached closure leaks
    if (_outsideClickHandler) {
        document.removeEventListener('click', _outsideClickHandler);
        _outsideClickHandler = null;
    }
    if (_semDropdownCloseHandler) {
        document.removeEventListener('click', _semDropdownCloseHandler);
        _semDropdownCloseHandler = null;
    }
    if (_overlayEscapeHandler) {
        document.removeEventListener('keydown', _overlayEscapeHandler);
        _overlayEscapeHandler = null;
    }
    clearGlobalTabArrowNav();
    closeActiveCustomSelect(false);
    clearTimeout(_initialBarTimer);
    _initialBarTimer = null;
    clearTimeout(_gpaCloseTimer);
    _gpaCloseTimer = null;
    if (window._ffGpaThemeHandler) {
        window.removeEventListener('ff-theme-changed', window._ffGpaThemeHandler);
        window._ffGpaThemeHandler = null;
    }
    document.getElementById('ff-gpa-backdrop')?.remove();
    _gpaSidebarOpen = false;

    hideNative();

    const curSemId = options.semesterInfo?.selectedId || window._ffCurrentSemesterId || 'unknown';
    let preservedCourseCode = null;
    let preservedCourseIdx = null;
    if (options.activeCourseIdx === undefined && _lastMarksSemId === curSemId) {
        const existingTabs = Array.from(document.querySelectorAll('#ff-root .ff-course-tabs .ff-tab'));
        const activeIdx = existingTabs.findIndex(t => t.classList.contains('active'));
        if (activeIdx >= 0) {
            preservedCourseIdx = activeIdx;
            preservedCourseCode = existingTabs[activeIdx].querySelector('.ff-tab-code')?.textContent?.trim()?.toUpperCase() || null;
        }
    }
    _lastMarksSemId = curSemId;

    const root = mountRoot();

    // ─ Recent Updates Drawer ──────────────────────────────────────────
    let recentUpdates = [];
    if (options.allUpdates) {
        recentUpdates = options.allUpdates.map(upd => {
            const courseIdx = marksData.findIndex(c => c.courseName === upd.fullCourseName);
            return { ...upd, courseIdx };
        });
    } else {
        marksData.forEach((course, courseIdx) => {
            const codeMatch = course.courseName.match(/^([A-Z]{2,4}\d{4})/i);
            const courseCode = codeMatch ? codeMatch[1] : course.courseName.substring(0, 7);

            course.categories.forEach(cat => {
                cat.items.forEach(item => {
                    const courseKey = `${course.courseName}||${cat.name}||${item.label}`;
                    if (changedKeys && changedKeys.has(courseKey + '|NEW')) {
                        const qStr = `${courseKey.replace(/\|\|/g, ' > ')} (NEW)`;
                        const semId = window._ffCurrentSemesterId || 'unknown';
                        const semName = (window._ffSemesterInfo && window._ffSemesterInfo.selectedName) || semId;
                        recentUpdates.push({ semId, semName, courseCode, courseIdx, fullCourseName: course.courseName, catName: cat.name, item, type: 'NEW', courseKey: `${semId}::${courseKey}`, queueString: `[${semName}] ${qStr}` });
                    } else if (changedKeys && changedKeys.has(courseKey + '|UPDATED')) {
                        const qStr = `${courseKey.replace(/\|\|/g, ' > ')} (UPDATED)`;
                        const semId = window._ffCurrentSemesterId || 'unknown';
                        const semName = (window._ffSemesterInfo && window._ffSemesterInfo.selectedName) || semId;
                        recentUpdates.push({ semId, semName, courseCode, courseIdx, fullCourseName: course.courseName, catName: cat.name, item, type: 'UPDATED', courseKey: `${semId}::${courseKey}`, queueString: `[${semName}] ${qStr}` });
                    }
                });
            });
        });
    }

    // ─ Inline Updates Anchor & Popover ────────────────────────────────
    const updatesAnchor = document.createElement('div');
    updatesAnchor.className = 'ff-updates-anchor';

    const updatesBtn = document.createElement('button');
    updatesBtn.type = 'button';
    updatesBtn.id = 'ff-updates-trigger-btn';
    updatesBtn.className = 'ff-header-action-btn ff-updates-trigger-btn';
    updatesBtn.setAttribute('aria-expanded', options.drawerOpen ? 'true' : 'false');
    updatesBtn.setAttribute('aria-haspopup', 'true');
    updatesBtn.title = 'Recent Marks Updates';
    updatesBtn.innerHTML = `<svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"></path><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"></path></svg><span>Updates</span><span class="ff-updates-count-badge${recentUpdates.length === 0 ? ' is-zero' : ''}">${recentUpdates.length}</span>`;

    const drawer = document.createElement('div');
    drawer.className = 'ff-updates-drawer';
    
    let updatesHtml = '';
    if (recentUpdates.length > 0) {
        recentUpdates.forEach(upd => {
            const badgeClass = upd.type === 'NEW' ? 'ff-badge-new' : 'ff-badge-upd';
            const obtainedStr = (upd.item.obtained !== null && upd.item.obtained !== undefined) ? upd.item.obtained : '-';
            let itemName = upd.item.label;
            if (!isNaN(itemName) || itemName.length <= 2) {
                itemName = upd.catName + ' #' + itemName;
            }
            
            let sName = upd.semName;
            if (/^\d{5}$/.test(sName)) {
                const nativeSelect = document.querySelector('select#SemId');
                if (nativeSelect) {
                    const opt = Array.from(nativeSelect.options).find(o => o.value === sName);
                    if (opt) sName = opt.textContent.trim();
                }
            }

            let semBadgeHtml = '';
            if (upd.semId && upd.semId !== window._ffCurrentSemesterId) {
                semBadgeHtml = `<span style="font-size: 10px; background: rgba(100,116,139,0.1); border: 1px solid var(--border-color); color: var(--text-muted); padding: 2px 6px; border-radius: 4px; margin-right: 6px; line-height: 1;">${esc(sName)}</span>`;
            }
            
            updatesHtml += `
                <div class="ff-updates-drawer-row" role="button" tabindex="0" data-course-idx="${upd.courseIdx}" data-sem-id="${esc(upd.semId)}" data-cat-name="${esc(upd.catName)}" data-item-label="${esc(upd.item.label)}">
                    <div class="ff-updates-drawer-row-left">
                        <span class="ff-updates-drawer-row-course">${esc(upd.courseCode)}</span>
                        ${semBadgeHtml}
                        <span class="ff-updates-drawer-row-item">${esc(itemName)} (${esc(upd.catName)})</span>
                    </div>
                    <div class="ff-updates-drawer-row-right" style="display: flex; align-items: center; gap: 8px;">
                        <span class="ff-updates-drawer-row-score">${esc(String(obtainedStr))} / ${esc(String(upd.item.total))}</span>
                        <span class="${badgeClass}">${upd.type}</span>
                        <button type="button" class="ff-mark-read-btn" data-course-key="${esc(upd.courseKey)}" data-queue-string="${esc(upd.queueString)}" title="Mark as Read" aria-label="Mark as read">✓</button>
                    </div>
                </div>
            `;
        });
    } else {
        updatesHtml = `
            <div class="ff-updates-empty">
                <span style="font-size: 1.6rem;">🎉</span>
                <span>No new updates. All your grades are up-to-date!</span>
            </div>
        `;
    }

    drawer.innerHTML = `
        <div class="ff-updates-drawer-content">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px;">
                <h3 style="margin: 0;"><svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"></path><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"></path></svg> Recent Updates</h3>
                ${recentUpdates.length > 0 ? `<button type="button" id="ff-mark-all-read">Mark All ✓</button>` : ''}
            </div>
            <div class="ff-updates-list">
                ${updatesHtml}
            </div>
        </div>
    `;

    updatesAnchor.appendChild(updatesBtn);
    updatesAnchor.appendChild(drawer);

    // ─ Mark As Read Listeners ──────────────────────────────────────────
    const markAllBtn = drawer.querySelector('#ff-mark-all-read');
    if (markAllBtn) {
        markAllBtn.addEventListener('click', async (e) => {
            e.stopPropagation(); // prevent row click
            const uiKeys = recentUpdates.map(u => u.courseKey);
            const queueStrings = recentUpdates.map(u => u.queueString);
            markAllBtn.disabled = true;
            try {
                const semesterId = window._ffCurrentSemesterId || 'unknown';
                const studentId = getCurrentStudentId();
                const response = await chrome.runtime.sendMessage({ action: 'markAsRead', uiKeys, queueStrings, semesterId, studentId });
                if (!response || response.status !== 'processed') throw new Error('Mark as read failed');
            } catch (err) {
                markAllBtn.disabled = false;
                markAllBtn.style.color = 'var(--danger-color)';
                setTimeout(() => markAllBtn.style.color = 'var(--text-muted)', 2000);
                return;
            }
            
            // Instantly clear the UI visually without reloading
            drawer.querySelector('.ff-updates-list').innerHTML = `
                <div class="ff-updates-empty">
                    <span style="font-size: 1.6rem;">🎉</span>
                    <span>No new updates. All your grades are up-to-date!</span>
                </div>
            `;
            const badgeEl = updatesBtn.querySelector('.ff-updates-count-badge');
            if (badgeEl) {
                badgeEl.textContent = '0';
                badgeEl.classList.add('is-zero');
            }
            markAllBtn.remove(); // hide the Mark All button
        });
    }

    drawer.querySelectorAll('.ff-mark-read-btn').forEach(btn => {
        btn.addEventListener('click', async (e) => {
            e.stopPropagation(); // prevent row click
            const uiKey = btn.getAttribute('data-course-key');
            const qStr = btn.getAttribute('data-queue-string');
            btn.disabled = true;
            try {
                const semesterId = window._ffCurrentSemesterId || 'unknown';
                const studentId = getCurrentStudentId();
                const response = await chrome.runtime.sendMessage({ action: 'markAsRead', uiKeys: [uiKey], queueStrings: [qStr], semesterId, studentId });
                if (!response || response.status !== 'processed') throw new Error('Mark as read failed');
            } catch (err) {
                btn.disabled = false;
                btn.style.color = 'var(--danger-color)';
                setTimeout(() => btn.style.color = 'var(--text-muted)', 2000);
                return;
            }
            
            // Instantly remove this specific row visually
            const row = btn.closest('.ff-updates-drawer-row');
            if (row) row.remove();
            
            // Update the header count dynamically
            const list = drawer.querySelector('.ff-updates-list');
            const remainingRows = list.querySelectorAll('.ff-updates-drawer-row').length;
            
            const badgeEl = updatesBtn.querySelector('.ff-updates-count-badge');
            if (remainingRows === 0) {
                list.innerHTML = `
                    <div class="ff-updates-empty">
                        <span style="font-size: 1.6rem;">🎉</span>
                        <span>No new updates. All your grades are up-to-date!</span>
                    </div>
                `;
                if (badgeEl) {
                    badgeEl.textContent = '0';
                    badgeEl.classList.add('is-zero');
                }
                if (markAllBtn) markAllBtn.remove();
            } else if (badgeEl) {
                badgeEl.textContent = String(remainingRows);
                badgeEl.classList.remove('is-zero');
            }
        });
    });

    // Toggle updates popover open/close
    let semDropdownCloseFn = null;
    const syncUpdatesOpen = (isOpen) => {
        if (isOpen && semDropdownCloseFn) semDropdownCloseFn();
        drawer.classList.toggle('open', isOpen);
        updatesBtn.classList.toggle('open', isOpen);
        updatesBtn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    };
    updatesBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        syncUpdatesOpen(!drawer.classList.contains('open'));
    });
    
    // Restore preserved state
    if (options.drawerOpen) syncUpdatesOpen(true);

    // Click outside closes drawer
    _outsideClickHandler = (e) => {
        if (!updatesAnchor.contains(e.target) && drawer.classList.contains('open')) {
            syncUpdatesOpen(false);
        }
    };
    document.addEventListener('click', _outsideClickHandler);

    if (recentUpdates.length > 0) {
        // Click on update row handles navigation
        drawer.querySelectorAll('.ff-updates-drawer-row').forEach(row => {
            row.addEventListener('click', () => {
                const cIdx = parseInt(row.getAttribute('data-course-idx'));
                const updSemId = row.getAttribute('data-sem-id');
                const catName = row.getAttribute('data-cat-name');
                const itemLabel = row.getAttribute('data-item-label');

                if (updSemId && updSemId !== 'unknown' && updSemId !== window._ffCurrentSemesterId) {
                    // Update is from another semester — switch live or archived cleanly
                    syncUpdatesOpen(false);
                    ffSwitchMarksSemester(updSemId, upd.semName);
                    return;
                }

                // 1. Switch tab
                if (cIdx >= 0) {
                    const tabs = root.querySelectorAll('.ff-course-tabs .ff-tab');
                    if (tabs[cIdx]) {
                        tabs[cIdx].click();
                    }

                    // 2. Scroll and highlight
                    setTimeout(() => {
                        const targetId = `item-${cIdx}-${safeId(catName)}-${safeId(itemLabel)}`;
                        const targetRow = document.getElementById(targetId);
                        if (targetRow) {
                            targetRow.scrollIntoView({ behavior: 'smooth', block: 'center' });
                            targetRow.classList.add('ff-pulse-highlight');
                            setTimeout(() => {
                                targetRow.classList.remove('ff-pulse-highlight');
                            }, 2500);
                        }
                    }, 150);
                }

                // 3. Close drawer
                syncUpdatesOpen(false);
            });
            row.addEventListener('keydown', (e) => {
                if (e.target.closest('.ff-mark-read-btn')) return;
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    row.click();
                }
            });
        });
    }

    // ─ Header ─────────────────────────────────────────────────────────
    const header = document.createElement('div');
    header.className = 'ff-header';
    
    const headerBar = document.createElement('div');
    headerBar.className = 'ff-header-bar';

    const titleWrapper = document.createElement('div');
    titleWrapper.className = 'ff-header-left';

    const actionsWrapper = document.createElement('div');
    actionsWrapper.className = 'ff-header-actions';
    
    const title = document.createElement('h2');
    title.innerHTML = `Marks`;
    title.style.margin = '0';
    
    // ─ Semester Selector ──────────────────────────────────────────────
    const semesterInfo = ffMergeSemesterInfoWithArchive(options.semesterInfo || window._ffSemesterInfo || null);
    window._ffSemesterInfo = semesterInfo;
    let semesterDropdownEl = null;

    if (semesterInfo && semesterInfo.options && semesterInfo.options.length > 1) {
        const semWrapper = document.createElement('div');
        semWrapper.className = 'ff-semester-wrapper';

        const currentSemName = semesterInfo.selectedName || semesterInfo.options[0]?.name || 'Current';
        const semBtn = document.createElement('button');
        semBtn.type = 'button';
        semBtn.className = 'ff-semester-selector';
        semBtn.setAttribute('aria-haspopup', 'listbox');
        semBtn.setAttribute('aria-expanded', 'false');
        semBtn.innerHTML = `<span>${esc(currentSemName)}</span><svg class="ff-semester-chevron" aria-hidden="true" xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"></polyline></svg>`;

        const dropdown = document.createElement('div');
        dropdown.className = 'ff-semester-dropdown';
        dropdown.setAttribute('role', 'listbox');
        semesterDropdownEl = dropdown;

        const dropdownCtx = { dropdown, semBtn, syncSemOpen: null, setMoreExpanded: null, pendingRefresh: false };
        const syncSemOpen = (isOpen) => {
            if (isOpen) syncUpdatesOpen(false);
            // Always reset to top 3 + "Load more" on every open and close
            if (dropdownCtx.setMoreExpanded) dropdownCtx.setMoreExpanded(false);
            dropdown.scrollTop = 0;
            dropdown.classList.toggle('open', isOpen);
            semBtn.classList.toggle('open', isOpen);
            semBtn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
            if (!isOpen && dropdownCtx.pendingRefresh) {
                dropdownCtx.pendingRefresh = false;
                ffRefreshMarksSemesterDropdown();
            }
        };
        dropdownCtx.syncSemOpen = syncSemOpen;
        semDropdownCloseFn = () => syncSemOpen(false);

        const populated = ffPopulateMarksSemesterDropdown(dropdown, semBtn, semesterInfo, syncSemOpen);
        dropdownCtx.setMoreExpanded = populated.setMoreExpanded;
        _activeSemDropdownCtx = dropdownCtx;

        const getVisibleDropdownItems = () => {
            const expanded = dropdown.classList.contains('is-expanded-more');
            const sel = expanded
                ? '.ff-semester-option, .ff-semester-more-btn'
                : '.ff-semester-option:not(.ff-semester-option-extra), .ff-semester-more-btn';
            return Array.from(dropdown.querySelectorAll(sel));
        };

        semBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            syncSemOpen(!dropdown.classList.contains('open'));
        });

        semBtn.addEventListener('keydown', (e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                if (!dropdown.classList.contains('open')) syncSemOpen(true);
                const items = getVisibleDropdownItems();
                if (items.length === 0) return;
                const target = e.key === 'ArrowUp'
                    ? items[items.length - 1]
                    : (items.find(el => el.classList.contains('active')) || items[0]);
                target.focus();
            }
        });

        dropdown.addEventListener('keydown', (e) => {
            if (e.key === 'Tab') {
                syncSemOpen(false);
                return;
            }
            const items = getVisibleDropdownItems();
            if (items.length === 0) return;
            const curIdx = items.indexOf(document.activeElement);
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                items[curIdx === -1 ? 0 : (curIdx + 1) % items.length].focus();
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                items[curIdx === -1 ? items.length - 1 : (curIdx - 1 + items.length) % items.length].focus();
            } else if (e.key === 'Home') {
                e.preventDefault();
                items[0].focus();
            } else if (e.key === 'End') {
                e.preventDefault();
                items[items.length - 1].focus();
            }
        });

        semWrapper.appendChild(semBtn);
        semWrapper.appendChild(dropdown);
        titleWrapper.appendChild(title);
        titleWrapper.appendChild(semWrapper);
    } else {
        titleWrapper.appendChild(title);
    }

    // Close semester dropdown when clicking outside — only register if the dropdown was actually created
    if (semesterDropdownEl) {
        _semDropdownCloseHandler = (e) => {
            if (!semesterDropdownEl.parentNode?.contains(e.target)) {
                if (semDropdownCloseFn) semDropdownCloseFn();
                else {
                    semesterDropdownEl.classList.remove('open');
                    const semBtn = document.querySelector('.ff-semester-selector');
                    if (semBtn) {
                        semBtn.classList.remove('open');
                        semBtn.setAttribute('aria-expanded', 'false');
                    }
                }
            }
        };
        document.addEventListener('click', _semDropdownCloseHandler);
    }

    _overlayEscapeHandler = (e) => {
        if (e.key !== 'Escape') return;
        if (_activeCustomSelect) {
            e.preventDefault();
            closeActiveCustomSelect(true);
            return;
        }
        const gpaSidebar = document.getElementById('ff-gpa-sidebar');
        if (_gpaSidebarOpen && gpaSidebar) {
            e.preventDefault();
            if (window.ffCloseGpaPlanner) window.ffCloseGpaPlanner(true);
            return;
        }
        if (drawer.classList.contains('open')) {
            e.preventDefault();
            syncUpdatesOpen(false);
            updatesBtn.focus();
            return;
        }
        if (semesterDropdownEl && semesterDropdownEl.classList.contains('open')) {
            e.preventDefault();
            if (semDropdownCloseFn) semDropdownCloseFn();
            const semBtnEl = document.querySelector('.ff-semester-selector');
            if (semBtnEl) semBtnEl.focus();
        }
    };
    document.addEventListener('keydown', _overlayEscapeHandler);

    const syncBtn = document.createElement('button');
    syncBtn.type = 'button';
    syncBtn.id = 'ff-sync-marks-btn';
    syncBtn.className = 'ff-header-action-btn';
    syncBtn.title = 'Sync Marks';
    syncBtn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="transition: transform 0.4s;"><polyline points="23 4 23 10 17 10"></polyline><polyline points="1 20 1 14 7 14"></polyline><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"></path></svg><span>Sync marks</span>`;

    syncBtn.addEventListener('click', () => {
        if (syncBtn.style.pointerEvents === 'none') return;
        syncBtn.style.pointerEvents = 'none';
        syncBtn.style.opacity = '0.5';
        const svg = syncBtn.querySelector('svg');
        svg.style.transform = `rotate(${(parseInt(svg.dataset.rot || 0, 10) + 360)}deg)`;
        svg.dataset.rot = (parseInt(svg.dataset.rot || 0, 10) + 360);
        clearTimeout(_syncFailsafeTimer);
        _syncFailsafeTimer = setTimeout(() => {
            resetSyncButtonState();
            ffShowToast('Sync timed out. Please try again.', 'error');
        }, 16000);
        try {
            chrome.runtime.sendMessage({
                action: 'syncSpecificSemester',
                semId: window._ffCurrentSemesterId || 'unknown',
                semName: (window._ffSemesterInfo && window._ffSemesterInfo.selectedName) || undefined,
                studentId: getCurrentStudentId()
            }).then((res) => {
                if (res && res.status === 'locked') {
                    resetSyncButtonState();
                }
            }).catch(() => {});
        } catch (e) {}
    });

    const gpaBtn = document.createElement('button');
    gpaBtn.type = 'button';
    gpaBtn.id = 'ff-gpa-planner-btn';
    gpaBtn.className = 'ff-header-action-btn';
    gpaBtn.title = 'GPA Planner';
    gpaBtn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><circle cx="12" cy="12" r="6"></circle><circle cx="12" cy="12" r="2"></circle></svg><span>GPA Planner</span>`;

    gpaBtn.addEventListener('click', () => {
        if (window.ffToggleGpaPlanner) window.ffToggleGpaPlanner(marksData);
    });

    actionsWrapper.appendChild(syncBtn);
    actionsWrapper.appendChild(gpaBtn);
    actionsWrapper.appendChild(updatesAnchor);
    headerBar.appendChild(titleWrapper);
    headerBar.appendChild(actionsWrapper);
    header.appendChild(headerBar);
    
    root.appendChild(header);

    // ─ Empty Semester / New Student State ──────────────────────────────
    if (marksData.length === 0) {
        // Auto-fallback logic: strictly across LIVE native select#SemId options
        const liveFallbackOpts = (Array.isArray(window._ffLiveSemesterOptions) && window._ffLiveSemesterOptions.length > 0)
            ? window._ffLiveSemesterOptions
            : (semesterInfo && semesterInfo.options ? semesterInfo.options.filter(o => !o.isArchived) : []);
        if (liveFallbackOpts.length > 1 && !window._ffViewingArchivedSemId) {
            const isManual = sessionStorage.getItem('ff_manual_sem') === 'true';
            const currIndex = liveFallbackOpts.findIndex(o => String(o.id) === String(semesterInfo?.selectedId));
            
            if (!isManual && currIndex !== -1 && currIndex < liveFallbackOpts.length - 1) {
                const nativeSelect = document.querySelector('select#SemId');
                const form = nativeSelect?.closest('form');
                
                if (nativeSelect && form) {
                    // Temporarily show a notice that we are redirecting
                    const notice = document.createElement('div');
                    notice.className = 'ff-semester-notice';
                    notice.style.cssText = 'padding: 16px; background: rgba(59, 130, 246, 0.1); border: 1px solid rgba(59, 130, 246, 0.2); border-radius: 8px; margin-bottom: 24px; display: flex; align-items: center; gap: 12px;';
                    notice.innerHTML = `
                        <span style="font-size: 1.3rem;">📋</span>
                        <span><strong>${esc(semesterInfo.selectedName || 'Current semester')}</strong> has no assessments yet. Searching for latest grades...</span>
                    `;
                    root.appendChild(notice);
                    
                    try {
                        chrome.storage.local.get(null, (data) => {
                            let targetOpt = null;
                            const snapKeys = Object.keys(data || {});
                            
                            // Look for the first older live semester that has cached snapshots
                            for (let i = currIndex + 1; i < liveFallbackOpts.length; i++) {
                                const checkId = liveFallbackOpts[i].id;
                                if (snapKeys.some(k => k.startsWith(`ff_snap_${checkId}__`) || (k.startsWith('ff_snap_') && k.includes(`__${checkId}__`)))) {
                                    targetOpt = liveFallbackOpts[i];
                                    break;
                                }
                            }
                            
                            // If no snapshots found (e.g. fresh install), just cascade to the immediate next one
                            if (!targetOpt) {
                                targetOpt = liveFallbackOpts[currIndex + 1];
                            }
                            
                            notice.innerHTML = `
                                <span style="font-size: 1.3rem;">📋</span>
                                <span><strong>${esc(semesterInfo.selectedName || 'Current semester')}</strong> has no assessments yet. Redirecting to <strong>${esc(targetOpt.name)}</strong>...</span>
                            `;
                            
                            nativeSelect.value = targetOpt.id;
                            nativeSelect.dispatchEvent(new Event('change', { bubbles: true }));
                            if (typeof window.$ !== 'undefined') window.$(nativeSelect).trigger('change');
                            else form.submit();
                        });
                        return;
                    } catch (e) {
                        const fallbackOpt = liveFallbackOpts[currIndex + 1];
                        notice.innerHTML = `
                            <span style="font-size: 1.3rem;">📋</span>
                            <span><strong>${esc(semesterInfo.selectedName || 'Current semester')}</strong> has no assessments yet. Redirecting to <strong>${esc(fallbackOpt.name)}</strong>...</span>
                        `;
                        nativeSelect.value = fallbackOpt.id;
                        nativeSelect.dispatchEvent(new Event('change', { bubbles: true }));
                        if (typeof window.$ !== 'undefined') window.$(nativeSelect).trigger('change');
                        else form.submit();
                        return;
                    }
                }
            }
        }
        
        // Show the empty state.
        clearPendingTutorialReplay();
        showMarksEmptyState(root, semesterInfo?.selectedName);
        return;
    }

    // ─ Course tabs ────────────────────────────────────────────────────
    const tabBar = document.createElement('div');
    tabBar.className = 'ff-course-tabs';
    tabBar.setAttribute('role', 'tablist');
    tabBar.setAttribute('aria-label', 'Courses');
    tabBar.addEventListener('keydown', (e) => {
        if (document.getElementById('ff-tutorial-overlay')) {
            if (['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Enter', ' '].includes(e.key)) {
                e.preventDefault();
            }
            return;
        }
        const tabs = Array.from(tabBar.querySelectorAll('.ff-tab'));
        const cur = tabs.indexOf(document.activeElement);
        if (cur === -1 || tabs.length === 0) return;
        let next = -1;
        if (e.key === 'ArrowRight') next = (cur + 1) % tabs.length;
        else if (e.key === 'ArrowLeft') next = (cur - 1 + tabs.length) % tabs.length;
        else if (e.key === 'Home') next = 0;
        else if (e.key === 'End') next = tabs.length - 1;
        if (next >= 0) {
            e.preventDefault();
            tabs[next].focus();
            tabs[next].click();
        }
    });
    header.appendChild(tabBar);
    attachGlobalTabArrowNav(tabBar);

    let activeCourse = 0;
    if (options.activeCourseIdx !== undefined) {
        activeCourse = Math.max(0, Math.min(options.activeCourseIdx, Math.max(0, marksData.length - 1)));
    } else if (preservedCourseCode) {
        const matchedIdx = marksData.findIndex(c => {
            const m = c.courseName.match(/^([A-Z]{2,4}\d{4})/i);
            const codeStr = (m ? m[1] : c.courseName.substring(0, 7)).trim().toUpperCase();
            return codeStr === preservedCourseCode;
        });
        if (matchedIdx !== -1) activeCourse = matchedIdx;
        else if (preservedCourseIdx !== null && preservedCourseIdx < marksData.length) activeCourse = preservedCourseIdx;
    } else if (preservedCourseIdx !== null && preservedCourseIdx < marksData.length) {
        activeCourse = preservedCourseIdx;
    }
    const panels = [];
    const getBarEdgeAttr = (pct) => {
        const n = Number(pct);
        if (!Number.isFinite(n)) return '';
        if (n < 15) return 'left';
        if (n > 85) return 'right';
        return '';
    };
    const getLivePct = (el, track, mode) => {
        if (!el) return null;
        const fallback = Math.min(Math.max(parseFloat(el.dataset.pct) || 0, 0), 100);
        if (!track) return fallback;
        const trackRect = track.getBoundingClientRect();
        if (trackRect.width <= 0) return fallback;
        const elRect = el.getBoundingClientRect();
        const pct = mode === 'width'
            ? (elRect.width / trackRect.width) * 100
            : ((elRect.left + elRect.width / 2 - trackRect.left) / trackRect.width) * 100;
        return Number.isFinite(pct) ? Math.min(Math.max(pct, 0), 100) : fallback;
    };

    const scaleSyncCallbacks = [];

    marksData.forEach((course, idx) => {
        // Parse code and short name from full course title
        const codeMatch = course.courseName.match(/^([A-Z]{2,4}\d{4})/i);
        const code = codeMatch ? codeMatch[1] : course.courseName.substring(0, 7);
        // Strip code prefix and section suffix for display
        const displayName = course.courseName
            .replace(/^[A-Z]{2,4}\d{4}-?\s*/i, '')
            .replace(/\s*\(.*\)$/, '')
            .trim();

        // --- BEST OF N & WEIGHT RECONCILIATION PREPROCESSING ---
        // (Handled globally by applyBestOfNPreprocessing + reconcileCategoryWeights at the start of renderMarksDashboard)

        // Compute overall & rolled-up category stats for this course
        const stats = computeCourseStats(course);
        const {
            totalObtained,
            gradedWeight,
            ungradedWeight,
            overallPct,
            isFullyGraded
        } = stats;
        let { totalAvgObtained, avgGradedWeight, classAvgPct } = stats;

        const tab = document.createElement('button');
        tab.type = 'button';
        tab.setAttribute('role', 'tab');
        tab.setAttribute('aria-selected', idx === activeCourse ? 'true' : 'false');
        tab.className = 'ff-tab' + (idx === activeCourse ? ' active' : '') + (isFullyGraded ? ' ff-tab-golden' : '');
        tab.innerHTML = `
            <span class="ff-tab-code">${esc(code)}</span>
            <span class="ff-tab-name">${esc(displayName)}</span>
        `;
        tab.addEventListener('click', () => {
            if (idx === activeCourse) return;
            clearTimeout(_initialBarTimer);
            _initialBarTimer = null;

            const prevPanel = panels[activeCourse];
            const prevTrack = prevPanel?.querySelector('.ff-bar-track');
            const prevBar = prevPanel?.querySelector('.ff-bar-fill');
            const prevPtrAvg = prevPanel?.querySelector('.ff-ptr-avg');
            const prevBarPct = prevBar ? getLivePct(prevBar, prevTrack, 'width') : null;
            const prevAvgPct = prevPtrAvg ? getLivePct(prevPtrAvg, prevTrack, 'left') : null;

            tabBar.querySelectorAll('.ff-tab').forEach(t => {
                t.classList.remove('active');
                t.setAttribute('aria-selected', 'false');
            });
            tab.classList.add('active');
            tab.setAttribute('aria-selected', 'true');
            panels.forEach((p, i) => p.style.display = i === idx ? '' : 'none');
            activeCourse = idx;
            if (window.innerWidth <= 768 && tabBar.scrollWidth > tabBar.clientWidth) {
                tab.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
            }

            const nextPanel = panels[idx];
            const nextBar = nextPanel?.querySelector('.ff-bar-fill');
            const nextPtrMe = nextPanel?.querySelector('.ff-ptr-me');
            const nextPtrAvg = nextPanel?.querySelector('.ff-ptr-avg');
            if (nextBar && prevBarPct !== null) {
                const targetPct = Math.min(Math.max(parseFloat(nextBar.dataset.pct) || 0, 0), 100);
                const shouldMorphAvg = Boolean(nextPtrAvg && prevAvgPct !== null);
                const targetAvgPct = shouldMorphAvg
                    ? Math.min(Math.max(parseFloat(nextPtrAvg.dataset.pct) || 0, 0), 100)
                    : null;

                nextBar.classList.add('ff-bar-morph');
                nextBar.classList.remove('ff-bar-swerve');
                nextBar.style.transition = 'none';
                nextBar.style.width = `${prevBarPct.toFixed(1)}%`;

                if (nextPtrMe) {
                    nextPtrMe.classList.add('ff-bar-morph');
                    nextPtrMe.style.transition = 'none';
                    nextPtrMe.style.left = `${prevBarPct.toFixed(1)}%`;
                }
                if (shouldMorphAvg) {
                    nextPtrAvg.classList.add('ff-bar-morph');
                    nextPtrAvg.style.transition = 'none';
                    nextPtrAvg.style.left = `${prevAvgPct.toFixed(1)}%`;
                }

                void nextBar.offsetWidth;

                nextBar.style.transition = '';
                nextBar.classList.add('ff-bar-swerve');
                nextBar.style.width = `${targetPct.toFixed(1)}%`;
                if (nextPtrMe) {
                    nextPtrMe.style.transition = '';
                    nextPtrMe.style.left = `${targetPct.toFixed(1)}%`;
                }
                if (shouldMorphAvg) {
                    nextPtrAvg.style.transition = '';
                    nextPtrAvg.style.left = `${targetAvgPct.toFixed(1)}%`;
                }
            }
        });
        tabBar.appendChild(tab);

        // ─ Panel for this course ─────────────────────────────────────
        const panel = document.createElement('div');
        panel.className = 'ff-course-panel';
        panel.dataset.courseIdx = String(idx);
        panel.style.display = idx === activeCourse ? '' : 'none';
        root.appendChild(panel);
        panels.push(panel);

        // Build overall progress card
        const overallCard = document.createElement('div');
        overallCard.className = 'ff-progress-card';
        overallCard.style.marginTop = '24px';

        // Use true class average from Grand Total if weightage is completely exhausted
        if (course.grandTotal && course.grandTotal.classAverage !== null && ungradedWeight <= 0.01) {
            classAvgPct = course.grandTotal.classAverage;
            totalAvgObtained = course.grandTotal.classAverage;
            avgGradedWeight = 100;
        }

        const { scheme: initScheme, tiers: activeTiers } = _ffGetActiveTiersForCourse(code, classAvgPct);
        const tier = pctToGrade(overallPct, activeTiers);
        const tierGpa = tier.gpa.toFixed(2);
        const gs = gradeStyle(tier.label);

        const thresholdsHtml = `
            <div class="ff-thresholds">
                ${_ffBuildThresholdsInnerHtml(activeTiers, tier.label, overallPct, classAvgPct)}
            </div>
        `;

        const clampedPct = Math.min(Math.max(overallPct, 0), 100).toFixed(1);
        const clampedAvgPct = Math.min(Math.max(classAvgPct, 0), 100).toFixed(1);
        const meEdge = getBarEdgeAttr(clampedPct);
        const avgEdge = getBarEdgeAttr(clampedAvgPct);
        const mobileScaleHtml = `
            <div class="ff-mobile-scale">
                <button type="button" class="ff-mobile-scale-toggle" aria-expanded="false">
                    <span class="ff-mobile-scale-toggle-label">Grade scale</span>
                    <svg class="ff-mobile-scale-chevron" aria-hidden="true" xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"></polyline></svg>
                </button>
                <div class="ff-mobile-scale-grid" hidden>
                    ${_ffBuildMobileScalePillsHtml(activeTiers, tier.label)}
                </div>
            </div>
        `;
        const isInitialActive = idx === activeCourse;
        const _quipNow = new Date();
        const quipDateKey = `${_quipNow.getFullYear()}-${String(_quipNow.getMonth() + 1).padStart(2, '0')}-${String(_quipNow.getDate()).padStart(2, '0')}`;
        const gradeQuip = window.ffEasterEggs?.getMarksGradeQuip?.(
            tier.label,
            gradedWeight,
            ungradedWeight,
            `${code || displayName}:${tier.label}:${quipDateKey}`
        ) || '';
        const gradeQuipTone = gradeQuip
            ? (window.ffEasterEggs?.getMarksGradeQuipTone?.(tier.label, gradedWeight, ungradedWeight) || 'neutral')
            : 'neutral';

        overallCard.innerHTML = `
            <h3 style="margin-top: 0; margin-bottom: 16px; font-size: 1.4rem; font-weight: 600;">${esc(displayName)}</h3>
            <div class="ff-oa-label">OVERALL PERFORMANCE</div>
            <div class="ff-big-score-row">
                <div class="ff-big-score">
                    ${overallPct.toFixed(2)}%
                    <span class="ff-gpa-badge" data-grade-tier="${getGradeTierKey(tier.label)}" style="background:${gs.bg};border-color:${gs.border};color:${gs.text}">
                        ${tier.label} &nbsp;&middot;&nbsp; ${tierGpa} GPA${initScheme.mode === 'rel' ? ' &middot; MCA' : ''}
                    </span>
                </div>
                ${classAvgPct > 0 ? `
                <div class="ff-right-avg-text">
                    Class Average<br>
                    <strong>${classAvgPct.toFixed(2)}%</strong>
                </div>` : ''}
            </div>
            ${gradeQuip ? `<div class="ff-grade-quip" data-quip-tone="${gradeQuipTone}">${esc(gradeQuip)}</div>` : ''}
            <div class="ff-bar-wrapper">
                <div class="ff-bar-track">
                    <div class="ff-bar-fill" style="width:${isInitialActive ? '0%' : clampedPct + '%'}" data-pct="${clampedPct}"></div>
                    <div class="ff-ptr ff-ptr-me"${meEdge ? ` data-edge="${meEdge}"` : ''} style="left:${isInitialActive ? '0%' : clampedPct + '%'}" data-pct="${clampedPct}">
                        <span class="ff-ptr-label-me">&#9660; ${overallPct.toFixed(2)}%</span>
                        <div class="ff-ptr-line-me"></div>
                    </div>
                    ${classAvgPct > 0 ? `
                    <div class="ff-ptr ff-ptr-avg"${avgEdge ? ` data-edge="${avgEdge}"` : ''} style="left:${clampedAvgPct}%" data-pct="${clampedAvgPct}">
                        <div class="ff-ptr-line-avg"></div>
                        <span class="ff-ptr-label">Class Avg ${classAvgPct.toFixed(2)}%</span>
                    </div>` : ''}
                    ${thresholdsHtml}
                </div>
            </div>
            ${mobileScaleHtml}
            <div class="ff-stats-row">
                <span>Graded to Date: <strong>${totalObtained.toFixed(2)} / ${gradedWeight.toFixed(2)} wt</strong></span>
                ${classAvgPct > 0 ? `<span>Class Average: <strong>${totalAvgObtained.toFixed(2)} / ${avgGradedWeight.toFixed(2)} wt</strong></span>` : ''}
                ${course.grandTotal && course.grandTotal.stdDev !== null && course.grandTotal.stdDev !== undefined ? `<span class="ff-stddev-stat">Std Dev: <strong>${esc(String(course.grandTotal.stdDev))}</strong></span>` : ''}
            </div>

        `;

        // Absolute | Relative (MCA) grading scale switch
        const scaleBar = document.createElement('div');
        scaleBar.className = 'ff-scale-bar';
        scaleBar.innerHTML = `
            <span class="ff-scale-label">GRADING SCALE</span>
            <div class="ff-scale-toggle" role="group" aria-label="Grading scale for ${esc(code)}">
                <button type="button" class="ff-scale-btn${initScheme.mode === 'abs' ? ' active' : ''}" data-mode="abs" aria-pressed="${initScheme.mode === 'abs'}">Absolute</button>
                <button type="button" class="ff-scale-btn${initScheme.mode === 'rel' ? ' active' : ''}" data-mode="rel" aria-pressed="${initScheme.mode === 'rel'}">Relative (MCA)</button>
            </div>
            <label class="ff-mca-wrap" title="Estimated from live class average — edit to test different MCA values" style="${initScheme.mode === 'rel' ? '' : 'display:none;'}">
                <span>Est. MCA</span>
                <span class="ff-mca-val"><input type="number" class="ff-mca-input" min="30" max="89" step="1" value="${initScheme.mca}" aria-label="Modified Class Average for ${esc(code)}"></span>
                <svg class="ff-mca-edit-icon" aria-hidden="true" xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>
            </label>
        `;
        const statsRowEl = overallCard.querySelector('.ff-stats-row');
        if (statsRowEl) statsRowEl.insertAdjacentElement('afterend', scaleBar);
        else overallCard.appendChild(scaleBar);

        if (gradeQuip) {
            const quipEl = overallCard.querySelector('.ff-grade-quip');
            if (quipEl) {
                window.ffEasterEggs?.syncMarksGradeQuip?.(quipEl, gradeQuip, gradeQuipTone, {
                    tierLabel: tier.label,
                    gradedWeight,
                    ungradedWeight
                });
            }
        }

        // Mobile collapsible grade scale toggle
        const mobileScale = overallCard.querySelector('.ff-mobile-scale');
        const scaleToggleBtn = overallCard.querySelector('.ff-mobile-scale-toggle');
        const scaleGrid = overallCard.querySelector('.ff-mobile-scale-grid');
        const barTrackEl = overallCard.querySelector('.ff-bar-track');
        const syncMobileScaleTarget = (targetPct) => {
            if (!scaleGrid) return;
            scaleGrid.querySelectorAll('.ff-mobile-scale-pill').forEach(pill => {
                const pillPct = parseFloat(pill.dataset.tierPct);
                pill.classList.toggle('is-target', targetPct !== null && Number.isFinite(pillPct) && pillPct === targetPct);
            });
        };
        if (mobileScale && scaleToggleBtn && scaleGrid) {
            scaleToggleBtn.addEventListener('click', () => {
                const nextOpen = !mobileScale.classList.contains('open');
                mobileScale.classList.toggle('open', nextOpen);
                scaleGrid.hidden = !nextOpen;
                scaleToggleBtn.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
            });
            if (barTrackEl) {
                barTrackEl.addEventListener('click', () => {
                    if (window.innerWidth <= 768) {
                        scaleToggleBtn.click();
                    }
                });
            }
        }

        // GPA projection row
        let gpaRow = buildGpaProjectionRow(overallPct, gradedWeight, ungradedWeight, syncMobileScaleTarget, activeTiers);
        overallCard.appendChild(gpaRow);

        const applyCourseScaleUi = () => {
            if (!overallCard.isConnected) return;
            const { scheme: curScheme, tiers: curTiers } = _ffGetActiveTiersForCourse(code, classAvgPct);
            const curTier = pctToGrade(overallPct, curTiers);
            const curGs = gradeStyle(curTier.label);
            const badge = overallCard.querySelector('.ff-gpa-badge');
            if (badge) {
                badge.dataset.gradeTier = getGradeTierKey(curTier.label);
                badge.style.background = curGs.bg;
                badge.style.borderColor = curGs.border;
                badge.style.color = curGs.text;
                badge.innerHTML = `${curTier.label} &nbsp;&middot;&nbsp; ${curTier.gpa.toFixed(2)} GPA${curScheme.mode === 'rel' ? ' &middot; MCA' : ''}`;
            }
            const threshEl = overallCard.querySelector('.ff-thresholds');
            if (threshEl) {
                threshEl.innerHTML = _ffBuildThresholdsInnerHtml(curTiers, curTier.label, overallPct, classAvgPct);
            }
            if (scaleGrid) {
                scaleGrid.innerHTML = _ffBuildMobileScalePillsHtml(curTiers, curTier.label);
            }
            const _qNow = new Date();
            const qDateKey = `${_qNow.getFullYear()}-${String(_qNow.getMonth() + 1).padStart(2, '0')}-${String(_qNow.getDate()).padStart(2, '0')}`;
            const nextQuip = window.ffEasterEggs?.getMarksGradeQuip?.(
                curTier.label, gradedWeight, ungradedWeight, `${code || displayName}:${curTier.label}:${qDateKey}`
            ) || '';
            const nextQuipTone = nextQuip
                ? (window.ffEasterEggs?.getMarksGradeQuipTone?.(curTier.label, gradedWeight, ungradedWeight) || 'neutral')
                : 'neutral';
            const existingQuip = overallCard.querySelector('.ff-grade-quip');
            if (nextQuip) {
                let targetQuip = existingQuip;
                if (!targetQuip) {
                    const bigScoreRow = overallCard.querySelector('.ff-big-score-row');
                    if (bigScoreRow && bigScoreRow.parentNode) {
                        targetQuip = document.createElement('div');
                        targetQuip.className = 'ff-grade-quip';
                        bigScoreRow.insertAdjacentElement('afterend', targetQuip);
                    }
                }
                if (targetQuip) {
                    if (window.ffEasterEggs?.syncMarksGradeQuip) {
                        window.ffEasterEggs.syncMarksGradeQuip(targetQuip, nextQuip, nextQuipTone, {
                            tierLabel: curTier.label, gradedWeight, ungradedWeight
                        });
                    } else {
                        targetQuip.dataset.quipTone = nextQuipTone;
                        targetQuip.textContent = nextQuip;
                    }
                }
            } else if (existingQuip) {
                existingQuip.remove();
            }
            const nextGpaRow = buildGpaProjectionRow(overallPct, gradedWeight, ungradedWeight, syncMobileScaleTarget, curTiers);
            if (gpaRow && gpaRow.parentNode) {
                gpaRow.replaceWith(nextGpaRow);
                gpaRow = nextGpaRow;
            }
            scaleBar.querySelectorAll('.ff-scale-btn').forEach((btn) => {
                const isActive = btn.dataset.mode === curScheme.mode;
                btn.classList.toggle('active', isActive);
                btn.setAttribute('aria-pressed', String(isActive));
            });
            const mcaWrap = scaleBar.querySelector('.ff-mca-wrap');
            if (mcaWrap) mcaWrap.style.display = curScheme.mode === 'rel' ? '' : 'none';
            const mcaInputEl = scaleBar.querySelector('.ff-mca-input');
            if (mcaInputEl && document.activeElement !== mcaInputEl) {
                mcaInputEl.value = String(curScheme.mca);
            }
        };

        scaleBar.querySelectorAll('.ff-scale-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                const mode = btn.dataset.mode === 'rel' ? 'rel' : 'abs';
                const mcaInputEl = scaleBar.querySelector('.ff-mca-input');
                const mcaVal = mcaInputEl ? _ffClampMca(mcaInputEl.value, classAvgPct) : _ffClampMca(undefined, classAvgPct);
                _ffSetCourseScheme(code, { mode, mca: mcaVal, fallbackAvgPct: classAvgPct });
                applyCourseScaleUi();
            });
        });
        const mcaInputEl = scaleBar.querySelector('.ff-mca-input');
        if (mcaInputEl) {
            mcaInputEl.addEventListener('input', () => {
                const rawStr = mcaInputEl.value.trim();
                if (!rawStr) return;
                const val = Number(rawStr);
                if (!Number.isFinite(val) || val < 30 || val > 89) return;
                _ffSetCourseScheme(code, { mode: 'rel', mca: val, fallbackAvgPct: classAvgPct });
                applyCourseScaleUi();
            });
            const commitMcaInput = () => {
                const clamped = _ffClampMca(mcaInputEl.value, classAvgPct);
                mcaInputEl.value = String(clamped);
                if (_ffGetCourseScheme(code, classAvgPct).mode === 'rel') {
                    _ffSetCourseScheme(code, { mode: 'rel', mca: clamped, fallbackAvgPct: classAvgPct });
                    applyCourseScaleUi();
                }
            };
            mcaInputEl.addEventListener('change', commitMcaInput);
            mcaInputEl.addEventListener('blur', commitMcaInput);
        }
        scaleSyncCallbacks.push(applyCourseScaleUi);
        panel.appendChild(overallCard);

        // Animate the bar fill for the initially visible course
        if (isInitialActive) {
            requestAnimationFrame(() => {
                clearTimeout(_initialBarTimer);
                _initialBarTimer = setTimeout(() => {
                    _initialBarTimer = null;
                    if (!panel.isConnected || panel.style.display === 'none') return;
                    const bar = overallCard.querySelector('.ff-bar-fill[data-pct]');
                    const ptrMe = overallCard.querySelector('.ff-ptr-me[data-pct]');
                    if (!bar) return;
                    const target = `${Math.min(Math.max(parseFloat(bar.dataset.pct) || 0, 0), 100).toFixed(1)}%`;
                    bar.classList.remove('ff-bar-swerve');
                    void bar.offsetWidth;
                    bar.classList.add('ff-bar-swerve');
                    bar.style.width = target;
                    if (ptrMe) ptrMe.style.left = target;
                }, 60);
            });
        }

        // ─ Category cards grid ───────────────────────────────────────
        const grid = document.createElement('div');
        grid.className = 'ff-cards-grid';
        panel.appendChild(grid);

        course.categories.forEach(cat => {
            if (!cat.items || cat.items.length === 0) return;

            const {
                catObtained,
                catTotal,
                catWeight,
                catAvgObtained,
                catAvgTotal,
                catAvgWeight,
                catTotalWeight,
                comparableObtained,
                comparableAvg,
                comparableWtObtained,
                comparableAvgWt,
                hasComparableWt,
                catWtObtained,
                catAvgWtObtained,
                hasAvg
            } = stats.categoryStats.get(cat);
            const useWeightedDiff = hasAvg && hasComparableWt;
            const rawDiff = hasAvg ? (comparableObtained - comparableAvg) : null;
            const wtDiff = useWeightedDiff ? (comparableWtObtained - comparableAvgWt) : null;
            const catDiffRaw = useWeightedDiff ? wtDiff : rawDiff;
            const catDiff = (catDiffRaw !== null && Math.abs(catDiffRaw) < 0.005) ? 0 : catDiffRaw;
            const isBelow = catDiff !== null && catDiff < 0;
            const diffSign = catDiff !== null ? (catDiff >= 0 ? '+' : '') : '';
            const diffClass = catDiff !== null ? (catDiff >= 0 ? 'is-positive' : 'is-negative') : '';
            const diffUnit = useWeightedDiff ? ' wt' : '';
            const diffTitle = useWeightedDiff
                ? 'Weighted difference vs class average'
                : 'Raw marks difference vs class average';

            const card = document.createElement('div');
            card.className = 'ff-card' + (isBelow ? ' ff-alert' : '');

            card.innerHTML = `
                <div class="ff-card-top-row">
                    <span class="ff-card-weight-meta">${catTotalWeight.toFixed(1)}% of overall</span>
                    ${catDiff !== null ? `<span class="ff-card-diff ${diffClass}" title="${diffTitle}">${diffSign}${catDiff.toFixed(2)}${diffUnit} vs avg</span>` : ''}
                </div>
                <p class="ff-cat-title">${esc(cat.name)}</p>
                <div class="ff-card-scores">
                    <div class="ff-score-col ff-my-score-col" role="button" tabindex="0" style="cursor:pointer; user-select:none;" title="Click to toggle between marks and weightage">
                        <span class="ff-score-label">MY SCORE <span class="ff-swap-cue" aria-hidden="true">⇄</span></span>
                        <span class="ff-score ff-my-score-val" style="transition: opacity 0.15s ease-in-out;">${catObtained.toFixed(2)} / ${catTotal.toFixed(2)}</span>
                    </div>
                    ${hasAvg ? `
                    <div class="ff-score-col right ff-avg-score-col" role="button" tabindex="0" style="cursor:pointer; user-select:none;" title="Click to toggle between marks and weightage">
                        <span class="ff-score-label">CLASS AVG <span class="ff-swap-cue" aria-hidden="true">⇄</span></span>
                        <span class="ff-score-avg ff-avg-score-val" style="transition: opacity 0.15s ease-in-out;">${catAvgObtained.toFixed(2)} / ${catAvgTotal.toFixed(2)}</span>
                    </div>` : ''}
                </div>
            `;

            let showMyWeightage = false;
            const myScoreCol = card.querySelector('.ff-my-score-col');
            const myScoreVal = card.querySelector('.ff-my-score-val');
            if (myScoreCol && myScoreVal) {
                myScoreCol.addEventListener('click', () => {
                    myScoreVal.style.opacity = '0';
                    setTimeout(() => {
                        showMyWeightage = !showMyWeightage;
                        myScoreVal.textContent = showMyWeightage 
                            ? `${catWtObtained.toFixed(2)} / ${catWeight.toFixed(1)} wt` 
                            : `${catObtained.toFixed(2)} / ${catTotal.toFixed(2)}`;
                        myScoreVal.style.opacity = '1';
                    }, 150);
                });
                myScoreCol.addEventListener('keydown', (e) => {
                    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); myScoreCol.click(); }
                });
            }

            if (hasAvg) {
                let showAvgWeightage = false;
                const avgScoreCol = card.querySelector('.ff-avg-score-col');
                const avgScoreVal = card.querySelector('.ff-avg-score-val');
                if (avgScoreCol && avgScoreVal) {
                    avgScoreCol.addEventListener('click', () => {
                        avgScoreVal.style.opacity = '0';
                        setTimeout(() => {
                            showAvgWeightage = !showAvgWeightage;
                            avgScoreVal.textContent = showAvgWeightage 
                                ? `${catAvgWtObtained.toFixed(2)} / ${catAvgWeight.toFixed(1)} wt` 
                                : `${catAvgObtained.toFixed(2)} / ${catAvgTotal.toFixed(2)}`;
                            avgScoreVal.style.opacity = '1';
                        }, 150);
                    });
                    avgScoreCol.addEventListener('keydown', (e) => {
                        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); avgScoreCol.click(); }
                    });
                }
            }

            // Item rows
            const itemsTable = document.createElement('div');
            itemsTable.className = 'ff-items-table';

            cat.items.forEach(item => {
                const isImplicitZero = isImplicitZeroItem(item);
                const effObt = getEffectiveObtained(item);
                const obtainedStr = (item.obtained !== null && item.obtained !== undefined) ? item.obtained : '-';
                const itemPct = (item.total > 0 && effObt !== null) ? (effObt / item.total * 100) : 0;
                const avgPct  = (item.avg !== null && item.avg !== undefined && item.total > 0) ? (item.avg / item.total * 100) : null;
                const isItemBelow = avgPct !== null && effObt !== null && itemPct < avgPct;

                // Change detection badges
                const courseKey = `${course.courseName}||${cat.name}||${item.label}`;
                let badge = '';
                if (item._isDropped) {
                    badge = '<span class="ff-badge-dropped" style="background:#64748b;color:#fff;font-size:0.65rem;padding:2px 6px;border-radius:4px;margin-right:6px;font-weight:700;letter-spacing:0.5px;">DROPPED</span>';
                } else {
                    if (changedKeys && changedKeys.has(courseKey + '|NEW'))     badge = '<span class="ff-badge-new">NEW</span>';
                    if (changedKeys && changedKeys.has(courseKey + '|UPDATED')) badge = '<span class="ff-badge-upd">UPD</span>';
                }

                const minMaxHtml = (item.min !== null && item.max !== null)
                    ? `<span class="ff-item-minmax">Min ${esc(String(item.min))} | Max ${esc(String(item.max))}</span>` : '';

                const row = document.createElement('div');
                row.id = `item-${idx}-${safeId(cat.name)}-${safeId(item.label)}`;
                row.className = 'ff-item-row' + (isItemBelow ? ' ff-item-below' : '');
                if (item._isDropped) row.style.opacity = '0.5';
                let itemName = item.label;
                if (!isNaN(itemName) || itemName.length <= 2) {
                    itemName = cat.name + ' #' + itemName;
                }

                const effW = getItemWeight(item);
                const wtTitle = (typeof item._effectiveWeight === 'number')
                    ? `Contributes ${Number(effW.toFixed(3))}% to final grade (FLEX displays ${item.weight}%)`
                    : `Contributes ${item.weight}% to final grade`;

                const valTitleAttr = isImplicitZero
                    ? (item._isDropped
                        ? ' title="No mark entered — dropped by Best-of-N"'
                        : ' title="No mark entered, but class average is published — counted as 0 in totals"')
                    : '';

                row.innerHTML = `
                    <span class="ff-item-label ff-item-label-cell">
                        ${isItemBelow ? '<i class="ff-warn-icon">!</i>' : ''}
                        ${badge}<span class="ff-item-label-text" title="${esc(itemName)}">${esc(itemName)}</span>
                    </span>
                    <span class="ff-item-weightage ff-item-weightage-cell" title="${esc(wtTitle)}">${esc(String(item.weight))}%</span>
                    <span class="ff-item-val ff-item-val-cell"${valTitleAttr}>${esc(String(obtainedStr))} / ${esc(String(item.total))}</span>
                    <span class="ff-item-avg ff-item-avg-cell">${item.avg !== null && item.avg !== undefined ? `avg ${esc(String(item.avg.toFixed ? item.avg.toFixed(1) : item.avg))}` : ''}</span>
                    <span class="ff-item-minmax-cell">${minMaxHtml}</span>
                `;
                itemsTable.appendChild(row);
            });

            card.appendChild(itemsTable);
            grid.appendChild(card);
        });

        // ─ Grand Final Marks Card ─────────────────────────────────────
        if (course.grandTotal) {
            const gt = course.grandTotal;
            const gtCard = document.createElement('div');
            gtCard.className = 'ff-grand-total-card';
            gtCard.dataset.courseName = course.courseName;
            
            const totalStr = gt.totalMarks !== null ? gt.totalMarks : '-';
            const obtStr = gt.obtainedMarks !== null ? gt.obtainedMarks : '-';
            const avgStr = gt.classAverage !== undefined && gt.classAverage !== null ? gt.classAverage : '-';
            const minStr = gt.min !== null ? gt.min : '-';
            const maxStr = gt.max !== null ? gt.max : '-';
            const stdStr = gt.stdDev !== null ? gt.stdDev : '-';
            
            gtCard.innerHTML = `
                <div class="ff-gt-header">Grand Final Marks</div>
                <div class="ff-gt-grid">
                    <div class="ff-gt-stat"><span class="ff-gt-label">TOTAL</span><span class="ff-gt-val">${esc(String(totalStr))}</span></div>
                    <div class="ff-gt-stat"><span class="ff-gt-label">OBTAINED</span><span class="ff-gt-val ff-gt-highlight">${esc(String(obtStr))}</span></div>
                    <div class="ff-gt-stat"><span class="ff-gt-label">CLASS AVG</span><span class="ff-gt-val">${esc(String(avgStr))}</span></div>
                    <div class="ff-gt-stat"><span class="ff-gt-label">MIN</span><span class="ff-gt-val">${esc(String(minStr))}</span></div>
                    <div class="ff-gt-stat"><span class="ff-gt-label">MAX</span><span class="ff-gt-val">${esc(String(maxStr))}</span></div>
                    <div class="ff-gt-stat"><span class="ff-gt-label">STD DEV</span><span class="ff-gt-val">${esc(String(stdStr))}</span></div>
                </div>
            `;
            
            panel.appendChild(gtCard);
        }
    });

    if (!_ffGradingSchemesLoaded) {
        _ffLoadGradingSchemes(() => {
            scaleSyncCallbacks.forEach(fn => fn());
        });
    }

    // Record explicit non-credit courses from Marks and background-sync missing credit hours from Transcript
    const marksCodes = [];
    marksData.forEach(course => {
        const upperCode = normalizeCourseCode(course.courseName);
        if (!upperCode) return;
        marksCodes.push(upperCode);
        if (_crCache[upperCode] === undefined && isNonCreditCourse({ code: upperCode, courseName: course.courseName })) {
            _crCache[upperCode] = 0;
            _ncCache[upperCode] = true;
        }
    });
    if (marksCodes.length > 0 && typeof window.ffEnsureCreditHoursForCodes === 'function') {
        window.ffEnsureCreditHoursForCodes(marksCodes);
    }

    // ── TRIGGER FIRST-TIME OR PENDING REPLAY TUTORIAL ──
    try {
        const rawPending = sessionStorage.getItem(FF_PENDING_TUTORIAL_KEY);
        if (rawPending) {
            sessionStorage.removeItem(FF_PENDING_TUTORIAL_KEY);
            const ts = parseInt(rawPending, 10);
            if (!isNaN(ts) && Date.now() - ts < FF_PENDING_TUTORIAL_TTL_MS) {
                window._ffReplayPending = true;
            }
        }
    } catch (e) {}

    const scheduleTutorialLaunch = () => {
        clearTimeout(window._ffPendingTutorialTimer);
        window._ffPendingTutorialTimer = setTimeout(() => {
            window._ffReplayPending = false;
            window._ffPendingTutorialTimer = null;
            if (ffUIEnabled && window.ffRunTutorial && document.querySelector('#ff-root .ff-course-panel')) {
                window.ffRunTutorial();
            }
        }, 800); // Wait for DOM injection and CSS animations to settle
    };

    if (window._ffReplayPending) {
        try { chrome.storage.local.set({ ff_tutorial_v2_status: 'in_progress' }); } catch (e) {}
        scheduleTutorialLaunch();
    } else {
        try {
            chrome.storage.local.get(['ff_tutorial_v2_status'], (res) => {
                if (!res.ff_tutorial_v2_status || res.ff_tutorial_v2_status === 'unseen') {
                    chrome.storage.local.set({ ff_tutorial_v2_status: 'in_progress' });
                    scheduleTutorialLaunch();
                }
            });
        } catch(e) {}
    }
}
window.ffRunMarks = (isSilent) => { if (typeof runMarks === 'function') runMarks(isSilent); };

window.updateGrandTotalCardsInDOM = (marksData) => {
    applyBestOfNPreprocessing(marksData);
    reconcileCategoryWeights(marksData);
    if (!_ffGradingSchemesLoaded) {
        _ffLoadGradingSchemes(() => {
            if (typeof window.updateGrandTotalCardsInDOM === 'function') window.updateGrandTotalCardsInDOM(marksData);
        });
    }
    marksData.forEach(course => {
        if (!course.grandTotal) return;
        let gtCard = Array.from(document.querySelectorAll('.ff-grand-total-card')).find(el => el.dataset.courseName === course.courseName);
        if (!gtCard) {
            const panels = Array.from(document.querySelectorAll('#ff-root > div')).filter(div => !div.classList.contains('ff-header') && !div.classList.contains('ff-updates-drawer') && div.querySelector('.ff-progress-card'));
            const panel = panels[marksData.indexOf(course)];
            if (!panel) return;
            
            gtCard = document.createElement('div');
            gtCard.className = 'ff-grand-total-card';
            gtCard.dataset.courseName = course.courseName;
            panel.appendChild(gtCard);
        }
        
        const gt = course.grandTotal;
        const totalStr = gt.totalMarks !== null ? gt.totalMarks : '-';
        const obtStr = gt.obtainedMarks !== null ? gt.obtainedMarks : '-';
        const avgStr = gt.classAverage !== undefined && gt.classAverage !== null ? gt.classAverage : '-';
        const minStr = gt.min !== null ? gt.min : '-';
        const maxStr = gt.max !== null ? gt.max : '-';
        const stdStr = gt.stdDev !== null ? gt.stdDev : '-';
        
        gtCard.innerHTML = `
            <div class="ff-gt-header">Grand Final Marks</div>
            <div class="ff-gt-grid">
                <div class="ff-gt-stat"><span class="ff-gt-label">TOTAL</span><span class="ff-gt-val">${esc(String(totalStr))}</span></div>
                <div class="ff-gt-stat"><span class="ff-gt-label">OBTAINED</span><span class="ff-gt-val ff-gt-highlight">${esc(String(obtStr))}</span></div>
                <div class="ff-gt-stat"><span class="ff-gt-label">CLASS AVG</span><span class="ff-gt-val">${esc(String(avgStr))}</span></div>
                <div class="ff-gt-stat"><span class="ff-gt-label">MIN</span><span class="ff-gt-val">${esc(String(minStr))}</span></div>
                <div class="ff-gt-stat"><span class="ff-gt-label">MAX</span><span class="ff-gt-val">${esc(String(maxStr))}</span></div>
                <div class="ff-gt-stat"><span class="ff-gt-label">STD DEV</span><span class="ff-gt-val">${esc(String(stdStr))}</span></div>
            </div>
        `;
        
        // ── SURGICAL UPDATE OF ENTIRE PERFORMANCE CARD ──
        // The panel is the direct parent of the grand total card (a plain div with no class)
        const panel = gtCard.parentElement;
        if (!panel) return;
        
        // Recompute the user's overall score from latest data
        const {
            totalObtained,
            gradedWeight,
            ungradedWeight,
            totalAvgObtained,
            avgGradedWeight,
            overallPct
        } = computeCourseStats(course);
        // ── UPDATE CLASS AVERAGE IF WEIGHTAGE IS 100% ──
        let classAvgPct = avgGradedWeight > 0 ? (totalAvgObtained / avgGradedWeight * 100) : 0;
        let displayAvgObtained = totalAvgObtained;
        let displayAvgTotal = avgGradedWeight;

        if (gt.classAverage !== null && gt.classAverage !== undefined && (100 - gradedWeight) <= 0.01) {
            classAvgPct = gt.classAverage;
            displayAvgObtained = gt.classAverage;
            displayAvgTotal = 100;
        }

        const courseCodeForScale = (typeof normalizeCourseCode === 'function' ? normalizeCourseCode(course.courseName) : '')
            || (course.courseName || '').substring(0, 7);
        const { scheme: curCourseScheme, tiers: curCourseTiers } = _ffGetActiveTiersForCourse(courseCodeForScale, classAvgPct);
        const tier = pctToGrade(overallPct, curCourseTiers);
        const gs = gradeStyle(tier.label);
        
        // Update big score text + GPA badge
        const bigScore = panel.querySelector('.ff-big-score');
        if (bigScore) {
            if (bigScore.firstChild && bigScore.firstChild.nodeType === 3) {
                bigScore.firstChild.nodeValue = overallPct.toFixed(2) + '% ';
            }
            const badge = bigScore.querySelector('.ff-gpa-badge');
            if (badge) {
                badge.dataset.gradeTier = getGradeTierKey(tier.label);
                badge.style.background = gs.bg;
                badge.style.borderColor = gs.border;
                badge.style.color = gs.text;
                badge.innerHTML = `${tier.label} &nbsp;&middot;&nbsp; ${tier.gpa.toFixed(2)} GPA${curCourseScheme.mode === 'rel' ? ' &middot; MCA' : ''}`;
            }
        }

        // Update grade quip in-place if grade or completion state changed
        const _quipNow = new Date();
        const quipDateKey = `${_quipNow.getFullYear()}-${String(_quipNow.getMonth() + 1).padStart(2, '0')}-${String(_quipNow.getDate()).padStart(2, '0')}`;
        const courseKeyMatch = (course.courseName || '').match(/^([A-Z]{2,4}\d{4})/i);
        const courseKey = courseKeyMatch ? courseKeyMatch[1] : (course.courseName || '').substring(0, 7);
        const refreshedQuip = window.ffEasterEggs?.getMarksGradeQuip?.(
            tier.label,
            gradedWeight,
            ungradedWeight,
            `${courseKey}:${tier.label}:${quipDateKey}`
        ) || '';
        const refreshedQuipTone = refreshedQuip
            ? (window.ffEasterEggs?.getMarksGradeQuipTone?.(tier.label, gradedWeight, ungradedWeight) || 'neutral')
            : 'neutral';
        const existingQuip = panel.querySelector('.ff-grade-quip');
        if (refreshedQuip) {
            let targetQuip = existingQuip;
            if (!targetQuip) {
                const bigScoreRow = panel.querySelector('.ff-big-score-row');
                if (bigScoreRow && bigScoreRow.parentNode) {
                    targetQuip = document.createElement('div');
                    targetQuip.className = 'ff-grade-quip';
                    bigScoreRow.insertAdjacentElement('afterend', targetQuip);
                }
            }
            if (targetQuip) {
                if (window.ffEasterEggs?.syncMarksGradeQuip) {
                    window.ffEasterEggs.syncMarksGradeQuip(targetQuip, refreshedQuip, refreshedQuipTone, {
                        tierLabel: tier.label,
                        gradedWeight,
                        ungradedWeight
                    });
                } else {
                    targetQuip.dataset.quipTone = refreshedQuipTone;
                    targetQuip.textContent = refreshedQuip;
                }
            }
        } else if (existingQuip) {
            existingQuip.remove();
        }
        
        // Update bar fill
        const clampedPctStr = Math.min(Math.max(overallPct, 0), 100).toFixed(1);
        const barFill = panel.querySelector('.ff-bar-fill');
        if (barFill) {
            barFill.dataset.pct = clampedPctStr;
            barFill.style.width = `${clampedPctStr}%`;
        }
        
        // Update "me" pointer
        const ptrMe = panel.querySelector('.ff-ptr-me');
        if (ptrMe) {
            ptrMe.dataset.pct = clampedPctStr;
            ptrMe.style.left = `${clampedPctStr}%`;
            const mePctNum = Number(clampedPctStr);
            if (mePctNum < 15) ptrMe.dataset.edge = 'left';
            else if (mePctNum > 85) ptrMe.dataset.edge = 'right';
            else delete ptrMe.dataset.edge;
        }

        // Sync thresholds & active tier on mobile grade scale ladder
        const threshEl = panel.querySelector('.ff-thresholds');
        if (threshEl) {
            threshEl.innerHTML = _ffBuildThresholdsInnerHtml(curCourseTiers, tier.label, overallPct, classAvgPct);
        }
        const mobileScaleGrid = panel.querySelector('.ff-mobile-scale-grid');
        if (mobileScaleGrid) {
            mobileScaleGrid.innerHTML = _ffBuildMobileScalePillsHtml(curCourseTiers, tier.label);
            const targetSel = panel.querySelector('.ff-tier-sel');
            const activeTargetPct = targetSel && !targetSel.disabled ? parseFloat(targetSel.value) : NaN;
            if (Number.isFinite(activeTargetPct)) {
                mobileScaleGrid.querySelectorAll('.ff-mobile-scale-pill').forEach(pill => {
                    pill.classList.toggle('is-target', parseFloat(pill.dataset.tierPct) === activeTargetPct);
                });
            }
        }
        
        const ptrLabelMe = panel.querySelector('.ff-ptr-label-me');
        if (ptrLabelMe) ptrLabelMe.innerHTML = `&#9660; ${overallPct.toFixed(2)}%`;
        
        // Update stats row — graded to date + Std Dev
        const statsRow = panel.querySelector('.ff-stats-row');
        if (statsRow) {
            const spans = statsRow.querySelectorAll('span');
            if (spans.length > 0) {
                spans[0].innerHTML = `Graded to Date: <strong>${totalObtained.toFixed(2)} / ${gradedWeight.toFixed(2)} wt</strong>`;
            }
            if (gt.stdDev !== null && gt.stdDev !== undefined) {
                let stdEl = statsRow.querySelector('.ff-stddev-stat');
                if (!stdEl) {
                    stdEl = document.createElement('span');
                    stdEl.className = 'ff-stddev-stat';
                    statsRow.appendChild(stdEl);
                }
                stdEl.innerHTML = `Std Dev: <strong>${esc(String(gt.stdDev))}</strong>`;
            }
        }

        const mcaInputGt = panel.querySelector('.ff-scale-bar .ff-mca-input');
        if (mcaInputGt && curCourseScheme.mode === 'abs' && document.activeElement !== mcaInputGt) {
            mcaInputGt.value = String(curCourseScheme.mca);
        }
        
        if (classAvgPct > 0) {
            const rightAvgText = panel.querySelector('.ff-right-avg-text strong');
            if (rightAvgText) rightAvgText.textContent = classAvgPct.toFixed(2) + '%';
            
            const clampedAvgStr = Math.min(Math.max(classAvgPct, 0), 100).toFixed(1);
            const ptrAvg = panel.querySelector('.ff-ptr-avg');
            if (ptrAvg) {
                ptrAvg.dataset.pct = clampedAvgStr;
                ptrAvg.style.left = `${clampedAvgStr}%`;
                const avgPctNum = Number(clampedAvgStr);
                if (avgPctNum < 15) ptrAvg.dataset.edge = 'left';
                else if (avgPctNum > 85) ptrAvg.dataset.edge = 'right';
                else delete ptrAvg.dataset.edge;
            }
            
            const ptrLabel = panel.querySelector('.ff-ptr-avg .ff-ptr-label');
            if (ptrLabel) ptrLabel.textContent = 'Class Avg ' + classAvgPct.toFixed(2) + '%';
            
            if (statsRow) {
                const spans = statsRow.querySelectorAll('span');
                if (spans.length > 1 && !spans[1].classList.contains('ff-stddev-stat')) {
                    spans[1].innerHTML = `Class Average: <strong>${displayAvgObtained.toFixed(2)} / ${displayAvgTotal.toFixed(2)} wt</strong>`;
                }
            }
        }
    });
};

// ── GPA Projection Row ──────────────────────────────────────────────────
// ── Shared Custom Select Dropdown (matches Marks/Attendance selector) ───────
function closeActiveCustomSelect(restoreFocus = false) {
    if (!_activeCustomSelect) return;
    const state = _activeCustomSelect;
    _activeCustomSelect = null;

    document.removeEventListener('click', state.onOutsideClick);
    window.removeEventListener('resize', state.onResize);
    window.removeEventListener('scroll', state.onWindowScroll);
    document.removeEventListener('keydown', state.onMenuKeydown);
    if (state.scrollContainer && state.onScroll) {
        state.scrollContainer.removeEventListener('scroll', state.onScroll);
    }
    if (state.drawerEl && state.onDrawerTransitionEnd) {
        state.drawerEl.removeEventListener('transitionend', state.onDrawerTransitionEnd);
    }

    if (state.trigger) {
        state.trigger.classList.remove('open');
        state.trigger.setAttribute('aria-expanded', 'false');
    }
    if (state.menu) {
        state.menu.classList.remove('open');
        const reduced = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (reduced) {
            state.menu.remove();
        } else {
            setTimeout(() => {
                if (state.menu && state.menu.isConnected) state.menu.remove();
            }, 180);
        }
    }
    if (restoreFocus && state.trigger && state.trigger.isConnected) {
        state.trigger.focus();
    }
}

function enhanceCustomSelect(nativeSelect, opts = {}) {
    if (!nativeSelect) return null;
    const {
        triggerClass = '',
        menuClass = '',
        align = 'right',
        minMenuWidth = 136
    } = opts;

    nativeSelect.style.display = 'none';
    nativeSelect.setAttribute('aria-hidden', 'true');
    nativeSelect.tabIndex = -1;

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = ['ff-semester-selector', 'ff-custom-select-trigger', triggerClass].filter(Boolean).join(' ');
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');

    const labelSpan = document.createElement('span');
    labelSpan.className = 'ff-custom-select-label';
    trigger.appendChild(labelSpan);
    trigger.insertAdjacentHTML(
        'beforeend',
        '<svg class="ff-semester-chevron" aria-hidden="true" xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"></polyline></svg>'
    );

    const syncTrigger = (shouldClose = true) => {
        const selectedOpt = nativeSelect.selectedOptions[0] || Array.from(nativeSelect.options).find(o => !o.hidden) || nativeSelect.options[0];
        labelSpan.textContent = selectedOpt ? selectedOpt.textContent.trim() : '';
        trigger.disabled = Boolean(nativeSelect.disabled);
        trigger.classList.toggle('ff-gpa-select-f', nativeSelect.classList.contains('ff-gpa-select-f'));
        trigger.classList.toggle('ff-gpa-select-i', nativeSelect.classList.contains('ff-gpa-select-i'));
        if (shouldClose && _activeCustomSelect && _activeCustomSelect.nativeSelect === nativeSelect) {
            closeActiveCustomSelect(false);
        }
    };

    const openMenu = (focusTarget = null) => {
        if (nativeSelect.disabled) return;
        if (_activeCustomSelect && _activeCustomSelect.nativeSelect === nativeSelect) {
            closeActiveCustomSelect(false);
            return;
        }
        closeActiveCustomSelect(false);

        const menu = document.createElement('div');
        menu.className = ['ff-semester-dropdown', 'ff-custom-select-menu', menuClass].filter(Boolean).join(' ');
        menu.setAttribute('role', 'listbox');
        menu.style.position = 'fixed';
        menu.style.zIndex = '10050';

        const visibleOpts = Array.from(nativeSelect.options).filter(o => !o.hidden);
        visibleOpts.forEach(opt => {
            const isSelected = opt.value === nativeSelect.value && !opt.disabled;
            const item = document.createElement('button');
            item.type = 'button';
            item.className = 'ff-semester-option' + (isSelected ? ' active' : '') + (opt.disabled ? ' is-disabled' : '');
            item.setAttribute('role', 'option');
            item.setAttribute('aria-selected', isSelected ? 'true' : 'false');
            if (opt.disabled) {
                item.disabled = true;
                item.setAttribute('aria-disabled', 'true');
            }
            item.textContent = opt.textContent.trim();
            item.addEventListener('click', (e) => {
                e.stopPropagation();
                if (opt.disabled) return;
                nativeSelect.value = opt.value;
                syncTrigger(false);
                nativeSelect.dispatchEvent(new Event('change', { bubbles: true }));
                closeActiveCustomSelect(e.detail === 0);
            });
            menu.appendChild(item);
        });

        document.body.appendChild(menu);

        const positionMenu = () => {
            const rect = trigger.getBoundingClientRect();
            const menuW = Math.max(rect.width, minMenuWidth);
            const vpW = document.documentElement.clientWidth || window.innerWidth;
            const vpH = document.documentElement.clientHeight || window.innerHeight;
            menu.style.width = menuW + 'px';
            menu.style.minWidth = menuW + 'px';

            const left = align === 'right'
                ? Math.max(8, Math.min(vpW - menuW - 8, rect.right - menuW))
                : Math.max(8, Math.min(vpW - menuW - 8, rect.left));

            menu.classList.remove('ff-drop-up');
            const naturalH = Math.min(menu.scrollHeight || 365, 365);
            const spaceBelow = vpH - rect.bottom - 10;
            const spaceAbove = rect.top - 10;

            if (spaceBelow < naturalH && spaceAbove > spaceBelow) {
                const maxH = Math.max(120, Math.min(365, spaceAbove));
                const usedH = Math.min(naturalH, maxH);
                menu.style.maxHeight = maxH + 'px';
                menu.style.top = Math.max(8, rect.top - usedH - 6) + 'px';
                menu.style.transformOrigin = align === 'right' ? 'bottom right' : 'bottom left';
                menu.classList.add('ff-drop-up');
            } else {
                menu.style.maxHeight = Math.max(120, Math.min(365, spaceBelow)) + 'px';
                menu.style.top = (rect.bottom + 6) + 'px';
                menu.style.transformOrigin = align === 'right' ? 'top right' : 'top left';
            }
            menu.style.left = left + 'px';
        };

        positionMenu();

        trigger.classList.add('open');
        trigger.setAttribute('aria-expanded', 'true');

        const scrollContainer = trigger.closest('.ff-gpa-list');
        const drawerEl = trigger.closest('.ff-gpa-sidebar');
        const onDrawerTransitionEnd = (e) => {
            if (e.target === drawerEl && _activeCustomSelect && _activeCustomSelect.menu === menu) {
                positionMenu();
            }
        };
        const onOutsideClick = (e) => {
            if (!menu.contains(e.target) && !trigger.contains(e.target)) {
                closeActiveCustomSelect(false);
            }
        };
        const onResize = () => closeActiveCustomSelect(false);
        const onWindowScroll = () => closeActiveCustomSelect(false);
        const onScroll = () => closeActiveCustomSelect(false);
        const onMenuKeydown = (e) => {
            const enabled = Array.from(menu.querySelectorAll('.ff-semester-option:not(:disabled)'));
            if (e.key === 'Tab') {
                closeActiveCustomSelect(false);
                return;
            }
            if (enabled.length === 0) return;
            const curIdx = enabled.indexOf(document.activeElement);
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                const next = curIdx === -1 ? 0 : (curIdx + 1) % enabled.length;
                enabled[next].focus();
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                const prev = curIdx === -1 ? enabled.length - 1 : (curIdx - 1 + enabled.length) % enabled.length;
                enabled[prev].focus();
            } else if (e.key === 'Home') {
                e.preventDefault();
                enabled[0].focus();
            } else if (e.key === 'End') {
                e.preventDefault();
                enabled[enabled.length - 1].focus();
            }
        };

        _activeCustomSelect = {
            nativeSelect,
            trigger,
            menu,
            scrollContainer,
            drawerEl,
            onDrawerTransitionEnd,
            onOutsideClick,
            onResize,
            onWindowScroll,
            onScroll,
            onMenuKeydown
        };

        document.addEventListener('click', onOutsideClick);
        window.addEventListener('resize', onResize);
        window.addEventListener('scroll', onWindowScroll, { passive: true });
        document.addEventListener('keydown', onMenuKeydown);
        if (scrollContainer) scrollContainer.addEventListener('scroll', onScroll, { passive: true });
        if (drawerEl) drawerEl.addEventListener('transitionend', onDrawerTransitionEnd);

        requestAnimationFrame(() => {
            if (_activeCustomSelect && _activeCustomSelect.menu === menu) {
                menu.classList.add('open');
                menu.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
                if (focusTarget === 'active-or-first') {
                    const targetEl = menu.querySelector('.ff-semester-option.active:not(:disabled)') || menu.querySelector('.ff-semester-option:not(:disabled)');
                    if (targetEl) targetEl.focus();
                } else if (focusTarget === 'last') {
                    const enabled = menu.querySelectorAll('.ff-semester-option:not(:disabled)');
                    if (enabled.length > 0) enabled[enabled.length - 1].focus();
                }
            }
        });
    };

    trigger.addEventListener('click', (e) => {
        e.stopPropagation();
        openMenu(null);
    });
    trigger.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            if (!_activeCustomSelect || _activeCustomSelect.nativeSelect !== nativeSelect) {
                openMenu('active-or-first');
            }
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            if (!_activeCustomSelect || _activeCustomSelect.nativeSelect !== nativeSelect) {
                openMenu('last');
            }
        }
    });

    nativeSelect._ffSyncCustomSelect = syncTrigger;
    nativeSelect._ffCustomTrigger = trigger;
    nativeSelect.insertAdjacentElement('afterend', trigger);
    syncTrigger();
    return trigger;
}

function buildGpaProjectionRow(currentPct, gradedWeight, ungradedWeight, onTargetChange, customTiers) {
    const activeTiers = Array.isArray(customTiers) && customTiers.length > 0 ? customTiers : GPA_TIERS;
    const row = document.createElement('div');
    row.className = 'ff-gpa-row';

    const controlsWrap = document.createElement('div');
    controlsWrap.className = 'ff-gpa-controls';

    const label = document.createElement('span');
    label.className = 'ff-gpa-label';
    label.textContent = 'TARGET GRADE';
    controlsWrap.appendChild(label);

    // Tier dropdown
    const sel = document.createElement('select');
    sel.className = 'ff-tier-sel';
    const availableTiers = activeTiers.filter(t => t.gpa >= 2.0);
    availableTiers.forEach(t => {
        const opt = document.createElement('option');
        opt.value = t.pct;
        opt.textContent = `${t.label} (${t.gpa.toFixed(2)})`;
        sel.appendChild(opt);
    });
    controlsWrap.appendChild(sel);
    row.appendChild(controlsWrap);

    const result = document.createElement('span');
    row.appendChild(result);

    const noWeightBadge = document.createElement('span');
    noWeightBadge.className = 'ff-gpa-impossible';
    noWeightBadge.textContent = 'No remaining weight';
    noWeightBadge.style.display = 'none';
    noWeightBadge.style.marginLeft = '8px';
    row.appendChild(noWeightBadge);

    let showWeightage = true;
    result.setAttribute('role', 'button');
    result.tabIndex = 0;
    result.style.cursor = 'pointer';
    result.title = 'Click to toggle between percentage and weightage';
    result.addEventListener('click', () => {
        showWeightage = !showWeightage;
        update();
    });
    result.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            showWeightage = !showWeightage;
            update();
        }
    });

    function setDualText(desktopText, mobileText) {
        result.innerHTML = `<span class="ff-gpa-text-desktop">${esc(desktopText)}</span><span class="ff-gpa-text-mobile">${esc(mobileText)}</span>`;
    }

    function update() {
        const target = parseFloat(sel.value);
        // Because the university rounds up from .5, the minimum percentage needed is target - 0.5
        const minTarget = target > 0 ? target - 0.5 : 0;
        const currentContrib = currentPct * (gradedWeight / 100);
        
        if (ungradedWeight <= 0) {
            result.className = 'ff-gpa-top';
            result.textContent = 'Target achieved';
            noWeightBadge.style.display = '';
            if (typeof onTargetChange === 'function') onTargetChange(null);
        } else {
            noWeightBadge.style.display = 'none';
            if (typeof onTargetChange === 'function') onTargetChange(Number.isFinite(target) ? target : null);
            if (currentContrib >= minTarget) {
                result.className = 'ff-gpa-top';
                result.textContent = 'Already achieved!';
            } else {
                const neededWeight = minTarget - currentContrib;
                const neededOnRemaining = (neededWeight / ungradedWeight) * 100;
                const tierObj = activeTiers.find(t=>t.pct===target);
                const suffix = tierObj ? ` → ${tierObj.label} (${tierObj.gpa.toFixed(2)})` : '';

                if (neededOnRemaining > 100) {
                    result.className = 'ff-gpa-impossible';
                    if (showWeightage) {
                        setDualText(
                            `Impossible (need ${neededWeight.toFixed(2)} weight on remaining ${ungradedWeight.toFixed(2)} weight)${suffix}`,
                            `Impossible · need ${neededWeight.toFixed(2)} / ${ungradedWeight.toFixed(2)} wt`
                        );
                    } else {
                        setDualText(
                            `Impossible (need ${neededOnRemaining.toFixed(1)}% on remaining ${ungradedWeight.toFixed(1)}%)${suffix}`,
                            `Impossible · need ${neededOnRemaining.toFixed(1)}% on remaining ${ungradedWeight.toFixed(1)}%`
                        );
                    }
                } else {
                    result.className = 'ff-gpa-next';
                    if (showWeightage) {
                        setDualText(
                            `Need ${neededWeight.toFixed(2)} weight on remaining ${ungradedWeight.toFixed(2)} weight${suffix}`,
                            `Need ${neededWeight.toFixed(2)} / ${ungradedWeight.toFixed(2)} remaining wt`
                        );
                    } else {
                        setDualText(
                            `Need ${neededOnRemaining.toFixed(1)}% on remaining ${ungradedWeight.toFixed(1)}%${suffix}`,
                            `Need ${neededOnRemaining.toFixed(1)}% on remaining ${ungradedWeight.toFixed(1)}%`
                        );
                    }
                }
            }
        }
    }
    sel.addEventListener('change', update);
    
    if (ungradedWeight <= 0) {
        sel.disabled = true;
        const currentTier = pctToGrade(currentPct, activeTiers);
        const exists = availableTiers.some(t => t.pct === currentTier.pct);
        if (!exists) {
            const opt = document.createElement('option');
            opt.value = currentTier.pct;
            opt.textContent = `${currentTier.label} (${currentTier.gpa.toFixed(2)})`;
            sel.appendChild(opt);
        }
        sel.value = currentTier.pct;
    } else {
        // Pre-select the tier just above current (accounting for rounding)
        const roundedCurrent = Math.round(currentPct);
        const nextTier = availableTiers.findLast(t => t.pct > roundedCurrent);
        if (nextTier) sel.value = nextTier.pct;
        else sel.value = availableTiers[0].pct;
    }
    
    enhanceCustomSelect(sel, {
        triggerClass: 'ff-tier-sel-trigger',
        menuClass: 'ff-tier-sel-menu',
        align: 'left',
        minMenuWidth: 132
    });
    update();
    return row;
}

// ══════════════════════════════════════════════════════════════════════════
// 5. TRANSCRIPT DASHBOARD
// ══════════════════════════════════════════════════════════════════════════

let _pdfGenerating = false;

async function triggerTranscriptPrint(sems, triggerBtn = null) {
    if (!sems || !Array.isArray(sems) || sems.length === 0) return;
    if (_pdfGenerating) return;
    _pdfGenerating = true;
    const origHtml = triggerBtn ? triggerBtn.innerHTML : null;
    if (triggerBtn) {
        triggerBtn.disabled = true;
        triggerBtn.classList.add('is-loading');
        triggerBtn.innerHTML = `<span class="ff-spinner" aria-hidden="true"></span><span>Generating…</span>`;
    }

    try {
        const userName = document.querySelector('.m-topbar .username, .m-topbar [class*="name"]')?.textContent?.trim() || 'Student';
        const preparedSems = sems.map(sem => {
            if (!sem) return null;
            const courses = Array.isArray(sem.courses) ? sem.courses.map(c => {
                const pts = parseFloat(c.points) || 0;
                const gpaText = isGpaGrade(c.grade, c.remarks, c.type, c) ? pts.toFixed(2) : 'N/A';
                return {
                    code: c.code || '',
                    name: c.name || '',
                    crhrs: c.crhrs,
                    points: c.points,
                    grade: c.grade || '—',
                    gpaText
                };
            }) : [];
            return {
                name: sem.name,
                sgpa: sem.sgpa,
                cgpa: sem.cgpa,
                semCrHrs: sem.semCrHrs,
                cumCrHrs: sem.cumCrHrs,
                cumEarnedCrHrs: sem.cumEarnedCrHrs,
                courses
            };
        });

        const response = await chrome.runtime.sendMessage({
            action: 'GENERATE_TRANSCRIPT_PDF',
            payload: { sems: preparedSems, userName }
        });

        if (!response || !response.success || !response.dataUri) {
            throw new Error(response?.error || 'Offscreen PDF generation failed');
        }

        const commaIdx = response.dataUri.indexOf(',');
        const base64 = commaIdx !== -1 ? response.dataUri.slice(commaIdx + 1) : response.dataUri;
        const binary = atob(base64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
            bytes[i] = binary.charCodeAt(i);
        }

        const blob = new Blob([bytes], { type: 'application/pdf' });
        const blobUrl = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = (response.filename || 'transcript') + '.pdf';
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        setTimeout(() => {
            a.remove();
            URL.revokeObjectURL(blobUrl);
        }, 10000);
    } catch (e) {
        if (e?.message && e.message.includes('Extension context invalidated')) {
            ffShowToast('ReFlex was updated in the background. Please refresh the page and try again.', 'error');
            return;
        }
        console.error('PDF generation failed:', e);
        ffShowToast('Could not generate the PDF right now. Please try again.', 'error');
    } finally {
        _pdfGenerating = false;
        if (triggerBtn && origHtml !== null && triggerBtn.isConnected) {
            triggerBtn.disabled = false;
            triggerBtn.classList.remove('is-loading');
            triggerBtn.innerHTML = origHtml;
        }
    }
}


const _ffTranscriptMarksCache = new Map();
const FF_TRANSCRIPT_MARKS_CACHE_TTL_MS = 5 * 60 * 1000;

async function _ffParseMarksHtmlViaBg(html) {
    const sendOnce = () => new Promise((resolve) => {
        try {
            chrome.runtime.sendMessage({ action: 'PARSE_SEMESTER_HTML', html }, (res) => {
                if (chrome.runtime.lastError) resolve({ __retry: true });
                else resolve({ __retry: false, data: res || null });
            });
        } catch (e) {
            resolve({ __retry: false, data: null });
        }
    });
    const first = await sendOnce();
    if (!first.__retry) return first.data;
    await new Promise((r) => setTimeout(r, 150));
    const second = await sendOnce();
    return second.__retry ? null : second.data;
}

async function _ffFetchMarksText(url, options) {
    let lastErr = { ok: false, auth: false, timedOut: false, networkErr: true, status: 0, html: '' };
    for (let attempt = 0; attempt <= 1; attempt++) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8000);
        try {
            const res = await fetch(url, { ...options, credentials: 'include', signal: controller.signal });
            const status = res ? res.status : 0;
            if (res && res.redirected && res.url && res.url.toLowerCase().includes('/login')) {
                return { ok: false, auth: true, timedOut: false, networkErr: false, status, html: '' };
            }
            if (!res || !res.ok) {
                lastErr = { ok: false, auth: false, timedOut: false, networkErr: status === 0 || status >= 500, status, html: '' };
                if (status >= 500 && attempt === 0) {
                    await new Promise((r) => setTimeout(r, 350));
                    continue;
                }
                return lastErr;
            }
            const html = await res.text();
            const isAuth = /m-login|cf-turnstile|just a moment|action=["'][^"']*login/i.test(html) && !/select[^>]+id=["']?SemId/i.test(html);
            return { ok: !isAuth, auth: isAuth, timedOut: false, networkErr: false, status, html };
        } catch (e) {
            const isAbort = Boolean(e && e.name === 'AbortError');
            lastErr = { ok: false, auth: false, timedOut: isAbort, networkErr: !isAbort, status: 0, html: '' };
            if (attempt === 0) {
                await new Promise((r) => setTimeout(r, 350));
                continue;
            }
            return lastErr;
        } finally {
            clearTimeout(timer);
        }
    }
    return lastErr;
}

function _ffDeriveSemIdFromName(semName) {
    const order = ffDeriveSemOrder('', semName);
    return order > 0 ? String(order) : '';
}

function _ffExtractSemFormDetails(html, fallbackAction) {
    let action = fallbackAction;
    let token = '';
    if (typeof html === 'string' && html) {
        try {
            const doc = new DOMParser().parseFromString(html, 'text/html');
            const sel = doc.querySelector('select#SemId');
            const form = sel ? sel.closest('form') : null;
            if (form) {
                const rawAction = form.getAttribute('action');
                if (rawAction && rawAction.trim()) {
                    const resolved = new URL(rawAction.trim(), 'https://flexstudent.nu.edu.pk/');
                    if (resolved.origin === 'https://flexstudent.nu.edu.pk') action = resolved.href;
                }
                const tokEl = form.querySelector('input[name="__RequestVerificationToken"]');
                if (tokEl && tokEl.value) token = tokEl.value;
            }
        } catch (e) {}
        if (!token) {
            const tokMatch = html.match(/<input[^>]+name=["']__RequestVerificationToken["'][^>]+value=["']([^"']+)["']/i)
                || html.match(/<input[^>]+value=["']([^"']+)["'][^>]+name=["']__RequestVerificationToken["']/i);
            if (tokMatch && tokMatch[1]) token = tokMatch[1];
        }
    }
    return { action, token };
}

async function _ffReadArchivedMarksForTranscript(semId) {
    const sendOnce = () => new Promise((resolve) => {
        try {
            chrome.runtime.sendMessage({
                action: 'GET_ARCHIVED_SEMESTER',
                semId,
                studentId: typeof getCurrentStudentId === 'function' ? getCurrentStudentId() : null
            }, (res) => {
                if (chrome.runtime.lastError) resolve({ __retry: true });
                else resolve({ __retry: false, data: res || null });
            });
        } catch (e) {
            resolve({ __retry: false, data: null });
        }
    });
    const first = await sendOnce();
    if (!first.__retry) return first.data;
    await new Promise((r) => setTimeout(r, 150));
    const second = await sendOnce();
    return second.__retry ? null : second.data;
}

function _ffIsSemMismatch(parsed, targetKey, expectedSemId) {
    const semInfo = parsed && parsed.semesterInfo;
    if (!semInfo) return false;
    const postSelName = semInfo.selectedName || '';
    const postSelKey = normalizeSemesterKey(postSelName);
    if (postSelKey && targetKey && postSelKey !== targetKey) return true;
    const postSelId = semInfo.selectedId ? String(semInfo.selectedId) : '';
    if (!postSelKey && postSelId && expectedSemId && postSelId !== String(expectedSemId)) return true;
    return false;
}

async function fetchMarksForTranscriptSemester(semName, opts = {}) {
    const forceLive = Boolean(opts && opts.forceLive);
    const targetKey = normalizeSemesterKey(semName);
    const studentId = typeof getCurrentStudentId === 'function' ? getCurrentStudentId() : null;
    const cacheKey = `${studentId || 'default'}::${targetKey}`;
    const saveCache = (marksData) => {
        if (targetKey && Array.isArray(marksData) && marksData.length > 0) {
            _ffTranscriptMarksCache.set(cacheKey, { ts: Date.now(), marksData });
        }
    };

    // 1. Instant session memory cache (Predict from Marks)
    if (!forceLive && targetKey) {
        const cached = _ffTranscriptMarksCache.get(cacheKey);
        if (cached && (Date.now() - cached.ts) <= FF_TRANSCRIPT_MARKS_CACHE_TTL_MS && Array.isArray(cached.marksData) && cached.marksData.length > 0) {
            return { ok: true, marksData: cached.marksData, source: 'cache' };
        }
    }

    // 2. Read saved archive once upfront (~5ms)
    const derivedSemId = _ffDeriveSemIdFromName(semName);
    let archivedFallback = null;
    if (derivedSemId) {
        const archRes = await _ffReadArchivedMarksForTranscript(derivedSemId);
        if (archRes && archRes.found && Array.isArray(archRes.marksData) && archRes.marksData.length > 0) {
            archivedFallback = archRes.marksData;
            if (!forceLive && archRes.updatedAt > 0 && (Date.now() - archRes.updatedAt * 1000) <= FF_TRANSCRIPT_MARKS_CACHE_TTL_MS) {
                saveCache(archivedFallback);
                return { ok: true, marksData: archivedFallback, source: 'archive-fresh' };
            }
        }
    }

    let authBlocked = false;
    let timedOut = false;
    let networkErr = false;
    let shouldTryGet = true;
    const postUrl = 'https://flexstudent.nu.edu.pk/Student/StudentMarks';
    const marksLink = typeof findSidebarMarksLink === 'function' ? findSidebarMarksLink() : null;
    const getUrl = (marksLink && marksLink.href) || _cachedMarksUrl || 'https://flexstudent.nu.edu.pk/Student/Marks';

    try {
        // 3. Fast 1-call direct POST when semester ID is known
        if (derivedSemId) {
            const directBody = new URLSearchParams();
            directBody.append('SemId', derivedSemId);
            const postRes = await _ffFetchMarksText(postUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: directBody.toString()
            });
            if (postRes.auth) {
                authBlocked = true;
                shouldTryGet = false;
            } else if (postRes.timedOut || postRes.networkErr) {
                timedOut = postRes.timedOut;
                networkErr = postRes.networkErr;
                shouldTryGet = false; // Avoid double-timeout stacking
            } else if (postRes.ok && postRes.html) {
                const parsed = await _ffParseMarksHtmlViaBg(postRes.html);
                if (parsed) {
                    const semInfo = parsed.semesterInfo;
                    const mismatch = _ffIsSemMismatch(parsed, targetKey, derivedSemId);
                    if (!mismatch) {
                        if (Array.isArray(parsed.marksData) && parsed.marksData.length > 0) {
                            saveCache(parsed.marksData);
                            return { ok: true, marksData: parsed.marksData, source: 'live' };
                        }
                        if (semInfo) shouldTryGet = false; // Term matched and is genuinely empty
                    } else if (semInfo && Array.isArray(semInfo.options)) {
                        const matchOpt = semInfo.options.find(o => normalizeSemesterKey(o.name) === targetKey);
                        const formDetails = _ffExtractSemFormDetails(postRes.html, postUrl);
                        if (matchOpt && matchOpt.id && (String(matchOpt.id) !== derivedSemId || formDetails.token)) {
                            const retryBody = new URLSearchParams();
                            retryBody.append('SemId', String(matchOpt.id));
                            if (formDetails.token) retryBody.append('__RequestVerificationToken', formDetails.token);
                            const retryRes = await _ffFetchMarksText(formDetails.action, {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                                body: retryBody.toString()
                            });
                            if (retryRes.auth) authBlocked = true;
                            else if (retryRes.timedOut) timedOut = true;
                            else if (retryRes.networkErr) networkErr = true;
                            else if (retryRes.ok && retryRes.html) {
                                const retryParsed = await _ffParseMarksHtmlViaBg(retryRes.html);
                                const postSelName = retryParsed && retryParsed.semesterInfo ? retryParsed.semesterInfo.selectedName : '';
                                const postSelKey = normalizeSemesterKey(postSelName);
                                if (retryParsed && !(postSelKey && targetKey && postSelKey !== targetKey) && Array.isArray(retryParsed.marksData) && retryParsed.marksData.length > 0) {
                                    saveCache(retryParsed.marksData);
                                    return { ok: true, marksData: retryParsed.marksData, source: 'live' };
                                }
                            }
                            shouldTryGet = false;
                        } else if (semInfo.options.length > 0 && !matchOpt) {
                            shouldTryGet = false; // Term not listed on live Marks page
                        }
                    }
                }
            }
        }

        // 4. Fallback GET path (only when direct POST errored with HTTP 4xx or no derivedSemId)
        if (shouldTryGet) {
            const initial = await _ffFetchMarksText(getUrl, { method: 'GET' });
            if (initial.auth) authBlocked = true;
            else if (initial.timedOut) timedOut = true;
            else if (initial.networkErr) networkErr = true;
            if (initial.ok && initial.html) {
                let parsed = await _ffParseMarksHtmlViaBg(initial.html);
                const semInfo = parsed && parsed.semesterInfo;
                const selectedKey = semInfo ? normalizeSemesterKey(semInfo.selectedName) : '';
                if (semInfo && targetKey && selectedKey !== targetKey && Array.isArray(semInfo.options)) {
                    const matchOpt = semInfo.options.find(o => normalizeSemesterKey(o.name) === targetKey);
                    if (matchOpt && matchOpt.id) {
                        const formDetails = _ffExtractSemFormDetails(initial.html, postUrl);
                        const body = new URLSearchParams();
                        body.append('SemId', String(matchOpt.id));
                        if (formDetails.token) body.append('__RequestVerificationToken', formDetails.token);
                        const postRes = await _ffFetchMarksText(formDetails.action, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                            body: body.toString()
                        });
                        if (postRes.auth) authBlocked = true;
                        else if (postRes.timedOut) timedOut = true;
                        else if (postRes.networkErr) networkErr = true;
                        if (postRes.ok && postRes.html) {
                            parsed = await _ffParseMarksHtmlViaBg(postRes.html);
                            const postSelName = parsed && parsed.semesterInfo ? parsed.semesterInfo.selectedName : '';
                            const postSelKey = normalizeSemesterKey(postSelName);
                            if (postSelKey && targetKey && postSelKey !== targetKey) {
                                parsed = null;
                            }
                        } else {
                            parsed = null;
                        }
                    } else {
                        parsed = null;
                    }
                }
                if (parsed && Array.isArray(parsed.marksData) && parsed.marksData.length > 0) {
                    saveCache(parsed.marksData);
                    return { ok: true, marksData: parsed.marksData, source: 'live' };
                }
            }
        }
    } catch (e) {}

    // 5. Fallback to saved archive when live fetch failed or returned nothing
    if (archivedFallback) {
        return { ok: true, marksData: archivedFallback, source: 'archive-fallback' };
    }

    // 6. Honest failure reason
    return {
        ok: false,
        reason: authBlocked ? 'auth' : (timedOut ? 'timeout' : (networkErr ? 'network' : 'empty'))
    };
}

if (typeof window !== 'undefined') {
    window.ffFetchMarksForTranscriptSemester = fetchMarksForTranscriptSemester;
    window.ffDeriveSemIdFromName = _ffDeriveSemIdFromName;
}

let _ffTranscriptCleanup = null;

function renderTranscriptDashboard(semesters) {
    if (typeof _ffTranscriptCleanup === 'function') {
        _ffTranscriptCleanup();
        _ffTranscriptCleanup = null;
    }
    if (!ffUIEnabled) return;
    clearGlobalTabArrowNav();
    hideNative();

    const root = mountRoot();

    const header = document.createElement('div');
    header.className = 'ff-header';
    header.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; width:100%; flex-wrap: wrap; gap: 16px;">
            <h2 style="margin: 0;">Transcript Dashboard</h2>
            <div class="ff-transcript-actions" style="display:${semesters.length === 0 ? 'none' : 'flex'}; gap:12px; flex-wrap:wrap; align-items:center;">
                <span class="ff-wrapped-btn-wrap">
                    <button id="ff-wrapped-btn" class="ff-btn ff-wrapped-trigger-btn" title="Open ReFlex Wrapped">
                        <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2L14.6 9.4L22 12L14.6 14.6L12 22L9.4 14.6L2 12L9.4 9.4Z"/></svg>
                        <span>Wrapped</span>
                        <span class="ff-wrapped-ready-dot" aria-hidden="true"></span>
                    </button>
                    <span class="ff-wrapped-hint" aria-hidden="true">↳ spotify got wrapped, flex got cooked</span>
                </span>
                <button id="ff-dl-sem-btn" class="ff-btn ff-btn-outline" title="Download Current Semester PDF">
                    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>
                    <span>Current Semester</span>
                </button>
                <button id="ff-dl-all-btn" class="ff-btn ff-btn-primary" title="Download Full Transcript PDF">
                    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>
                    <span>Full Transcript</span>
                </button>
            </div>
        </div>
    `;
    root.appendChild(header);
    
    // ─ Empty Transcript / New Student State ──────────────────────────────
    if (semesters.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'ff-marks-empty-state';
        empty.style.marginTop = '40px';
        empty.innerHTML = `
            <div style="font-size: 3rem; margin-bottom: 16px;">🎓</div>
            <h3 style="margin: 0 0 8px 0; font-size: 1.3rem; font-weight: 600; color: var(--text-color);">
                No academic records found
            </h3>
            <p style="margin: 0 0 20px 0; color: var(--text-muted); font-size: 0.95rem; max-width: 400px;">
                Your transcript is currently empty. Your courses and grades will appear here once your first semester concludes.
            </p>
        `;
        root.appendChild(empty);
        return;
    }
    
    let currentSemesterIndex = semesters.length > 0 ? semesters.length - 1 : 0;
    const wrappedSeenKeys = new Set();
    let wrappedSeenLoaded = false;

    function getWrappedSeenKey(semObj) {
        const sid = typeof getCurrentStudentId === 'function' ? (getCurrentStudentId() || 'default') : 'default';
        const skey = typeof normalizeSemesterKey === 'function'
            ? normalizeSemesterKey(semObj && semObj.name)
            : String((semObj && semObj.name) || '').trim().toLowerCase();
        return `${sid}::${skey}`;
    }

    function syncWrappedReadyBadge() {
        const btn = document.getElementById('ff-wrapped-btn');
        if (!btn) return;
        const curSem = semesters[currentSemesterIndex];
        if (!curSem) {
            btn.classList.remove('is-ready');
            return;
        }
        const st = window.FFWrappedStats && typeof window.FFWrappedStats.computeSemesterWrappedStats === 'function'
            ? window.FFWrappedStats.computeSemesterWrappedStats(semesters, currentSemesterIndex)
            : null;
        const isReady = Boolean(st && !st.isOngoing);
        const seenKey = getWrappedSeenKey(curSem);
        const showDot = wrappedSeenLoaded && isReady && !wrappedSeenKeys.has(seenKey);
        btn.classList.toggle('is-ready', showDot);
        btn.title = showDot
            ? `${curSem.name} Wrapped is ready!`
            : (isReady ? `Open ${curSem.name} Wrapped` : `${curSem.name} is still in progress`);
    }

    try {
        chrome.storage.local.get(['ff_wrapped_seen'], (res) => {
            const list = res && Array.isArray(res.ff_wrapped_seen) ? res.ff_wrapped_seen : [];
            list.forEach(k => { if (typeof k === 'string') wrappedSeenKeys.add(k); });
            wrappedSeenLoaded = true;
            syncWrappedReadyBadge();
        });
    } catch (e) {
        wrappedSeenLoaded = true;
    }

    setTimeout(() => {
        const dlSemBtn = document.getElementById('ff-dl-sem-btn');
        const dlAllBtn = document.getElementById('ff-dl-all-btn');
        const wrappedBtn = document.getElementById('ff-wrapped-btn');
        if (dlSemBtn) dlSemBtn.onclick = () => triggerTranscriptPrint([semesters[currentSemesterIndex]], dlSemBtn);
        if (dlAllBtn) dlAllBtn.onclick = () => triggerTranscriptPrint(semesters, dlAllBtn);
        if (wrappedBtn) {
            wrappedBtn.onclick = () => {
                if (!window.ffWrapped || typeof window.ffWrapped.open !== 'function') return;
                const curSem = semesters[currentSemesterIndex];
                const st = window.FFWrappedStats && typeof window.FFWrappedStats.computeSemesterWrappedStats === 'function'
                    ? window.FFWrappedStats.computeSemesterWrappedStats(semesters, currentSemesterIndex)
                    : null;
                if (curSem && st && !st.isOngoing) {
                    const seenKey = getWrappedSeenKey(curSem);
                    if (!wrappedSeenKeys.has(seenKey)) {
                        wrappedSeenKeys.add(seenKey);
                        try { chrome.storage.local.set({ ff_wrapped_seen: Array.from(wrappedSeenKeys).slice(-60) }); } catch (e) {}
                    }
                    syncWrappedReadyBadge();
                }
                let studentName = 'Student';
                try {
                    const el = document.querySelector('.m-topbar .username, .m-topbar [class*="name"]');
                    const raw = (el && el.textContent ? el.textContent : '').replace(/^(hello|hi|welcome)[,:\s]+/i, '').replace(/\s+/g, ' ').trim();
                    const parts = raw.split(/\s+/).filter(t => t && !/\d/.test(t)).map(t => t.replace(/^[^a-zA-Z]+|[^a-zA-Z]+$/g, '')).filter(Boolean);
                    if (parts.length > 0) studentName = parts.map(p => p.charAt(0).toUpperCase() + p.slice(1).toLowerCase()).join(' ');
                } catch (e) {}
                const studentId = typeof getCurrentStudentId === 'function' ? (getCurrentStudentId() || 'default') : 'default';
                window.ffWrapped.open({
                    semesters,
                    activeSemIdx: currentSemesterIndex,
                    mode: 'semester',
                    studentName,
                    studentId
                });
            };
        }
        syncWrappedReadyBadge();
    }, 0);

    // Pre-calculate running SGPA, deduplicated repeat-course CGPA, and credit hours for all semesters
    computeTranscriptSemesterMetrics(semesters);
    const allTranscriptCourses = [];
    semesters.forEach(sem => {
        sem.courses.forEach(c => {
            allTranscriptCourses.push(c);
            // Cache credit hours and register non-credit courses
            applyCourseCreditEntry(c);
        });
    });

    // Persist credit-hour, transcript semester & CGPA baseline caches to storage for Attendance & GPA Planner
    _cgpaBaseline = buildCgpaBaselineFromCourseList(allTranscriptCourses);
    _transcriptSemesters = buildTranscriptSemestersMap(semesters);
    persistStudentCaches();
    dispatchCreditCacheUpdated();

    // ── Transcript Redesign State ──────────────────────────────────────────
    let trendOpen = false;
    let gradeFilter = 'ALL';
    let openPopoverKey = null;
    let lastLetterSemIdx = -1;
    let isFetchingMarks = false;
    let fetchStatusMsg = '';
    let fetchSeq = 0;
    const overrides = {};
    const marksMeta = {};

    const GRADE_GROUP_ORDER = ['A+/A', 'A-', 'B+', 'B', 'B-', 'C+', 'C', 'C-', 'D+', 'D', 'F', 'Non-GPA'];

    function trGradeGroup(grade) {
        const g = String(grade || '').trim().toUpperCase();
        if (!g || g === '-' || g === '—' || g === 'W' || g === 'I' || g === 'NC' || g === 'S' || g === 'U') {
            return 'Non-GPA';
        }
        if (g === 'A+' || g === 'A') return 'A+/A';
        return g;
    }

    function trGroupColor(label) {
        if (label === 'A+/A') return 'var(--ff-tr-tier-a)';
        if (label === 'A-') return 'var(--ff-tr-tier-am)';
        if (label.startsWith('B')) return 'var(--ff-tr-tier-b)';
        if (label.startsWith('C')) return 'var(--ff-tr-tier-c)';
        if (label.startsWith('D') || label === 'F') return 'var(--ff-tr-tier-d)';
        return 'var(--ff-tr-tier-i)';
    }

    function trShortSemLabel(name, totalCount) {
        const raw = String(name || '').trim();
        const m = raw.match(/\b(Spring|Summer|Fall)\s+(\d{4})\b/i);
        if (!m) return raw.length > 9 ? raw.slice(0, 8) + '…' : raw;
        const term = m[1].toLowerCase();
        const yr = m[2].slice(-2);
        if (totalCount >= 6) {
            const abbr = term === 'spring' ? 'S' : term === 'summer' ? 'Su' : 'F';
            return abbr + yr;
        }
        return m[1].charAt(0).toUpperCase() + m[1].slice(1).toLowerCase() + ' ' + yr;
    }

    function isLabCourse(c) {
        return /\blab\b/i.test(c.name || '') || /\blab\b/i.test(c.type || '');
    }

    function parseNumGpa(val) {
        const n = parseFloat(val);
        return Number.isFinite(n) ? n : null;
    }

    function getGradedSems(simMets) {
        return simMets
            .map((m, idx) => ({
                m,
                idx,
                sgpa: parseNumGpa(m.sgpa),
                cgpa: parseNumGpa(m.cgpa)
            }))
            .filter(item => item.sgpa !== null);
    }

    function countActiveOverrides() {
        let count = 0;
        Object.keys(overrides).forEach(key => {
            const parts = key.split(':');
            const sIdx = parseInt(parts[0], 10);
            const cIdx = parseInt(parts[1], 10);
            const baseCourse = semesters[sIdx] && semesters[sIdx].courses && semesters[sIdx].courses[cIdx];
            if (!baseCourse) return;
            if (!isSimulatableTranscriptCourse(baseCourse)) return;
            const origG = String(baseCourse.grade || '').trim().toUpperCase();
            const simG = String(overrides[key] || '').trim().toUpperCase();
            if (simG && simG !== origG && gradeToPoints(simG) !== null) count++;
        });
        return count;
    }

    // ── Root Layout Containers ─────────────────────────────────────────────
    const tabsBar = document.createElement('div');
    tabsBar.className = 'ff-tr-tabs-bar';

    const tabsRow = document.createElement('div');
    tabsRow.className = 'ff-course-tabs';
    tabsRow.setAttribute('role', 'tablist');
    tabsRow.setAttribute('aria-label', 'Semesters');
    tabsRow.addEventListener('keydown', (e) => {
        if (document.getElementById('ff-tutorial-overlay')) {
            if (['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Enter', ' '].includes(e.key)) {
                e.preventDefault();
            }
            return;
        }
        const tabs = Array.from(tabsRow.querySelectorAll('.ff-tab'));
        const cur = tabs.indexOf(document.activeElement);
        if (cur === -1 || tabs.length === 0) return;
        let next = -1;
        if (e.key === 'ArrowRight') next = (cur + 1) % tabs.length;
        else if (e.key === 'ArrowLeft') next = (cur - 1 + tabs.length) % tabs.length;
        else if (e.key === 'Home') next = 0;
        else if (e.key === 'End') next = tabs.length - 1;
        if (next >= 0) {
            e.preventDefault();
            tabs[next].focus();
            tabs[next].click();
        }
    });
    attachGlobalTabArrowNav(tabsRow);

    const trendToggleBtn = document.createElement('button');
    trendToggleBtn.type = 'button';
    trendToggleBtn.className = 'ff-tr-spark-btn';
    trendToggleBtn.title = 'Toggle GPA Trend';
    trendToggleBtn.addEventListener('click', () => {
        trendOpen = !trendOpen;
        updateView();
    });

    tabsBar.appendChild(tabsRow);
    tabsBar.appendChild(trendToggleBtn);

    const drawerShell = document.createElement('section');
    drawerShell.className = 'ff-tr-drawer-shell';
    drawerShell.setAttribute('aria-label', 'GPA Trend');

    const drawerInner = document.createElement('div');
    drawerInner.className = 'ff-tr-drawer-inner';

    const trendPanel = document.createElement('div');
    trendPanel.className = 'ff-tr-trend-drawer';

    drawerInner.appendChild(trendPanel);
    drawerShell.appendChild(drawerInner);

    // Create the main card (persistent header preserves ff-letter-dock-btn & envelope across simulations)
    const mainCard = document.createElement('div');
    mainCard.className = 'ff-semester-card ff-transcript-card';

    const semHeader = document.createElement('div');
    semHeader.className = 'ff-sem-header';
    semHeader.style.alignItems = 'center';
    semHeader.style.background = 'transparent';
    semHeader.style.width = '100%';
    semHeader.innerHTML = `
        <div class="ff-sem-title-group">
            <span class="ff-sem-title" style="font-size: 1.4rem;"></span>
            <span class="ff-tr-sem-delta-slot"></span>
        </div>
        <div class="ff-sem-header-right">
            <div class="ff-sem-cr-stats"></div>
            <div class="ff-sem-rings">
                <div class="ff-tr-ring-wrap">
                    <div class="ff-ring ff-tr-sgpa-ring" title="Semester GPA">
                        <span class="ff-tr-sgpa-val"></span><small>SGPA</small>
                    </div>
                    <span class="ff-tr-sgpa-delta"></span>
                </div>
                <div class="ff-tr-ring-wrap">
                    <div class="ff-ring ff-tr-cgpa-ring" title="Cumulative GPA so far">
                        <span class="ff-tr-cgpa-val"></span><small>CGPA</small>
                    </div>
                    <span class="ff-tr-cgpa-delta"></span>
                </div>
            </div>
        </div>
    `;

    const toolbarEl = document.createElement('div');
    toolbarEl.className = 'ff-tr-toolbar';

    const bentoGrid = document.createElement('div');
    bentoGrid.className = 'ff-tr-bento-grid';

    mainCard.appendChild(semHeader);
    mainCard.appendChild(toolbarEl);
    mainCard.appendChild(bentoGrid);

    const semTitleEl = semHeader.querySelector('.ff-sem-title');
    const semDeltaSlot = semHeader.querySelector('.ff-tr-sem-delta-slot');
    const crStatsEl = semHeader.querySelector('.ff-sem-cr-stats');
    const sgpaRingEl = semHeader.querySelector('.ff-tr-sgpa-ring');
    const sgpaValEl = semHeader.querySelector('.ff-tr-sgpa-val');
    const sgpaDeltaEl = semHeader.querySelector('.ff-tr-sgpa-delta');
    const cgpaRingEl = semHeader.querySelector('.ff-tr-cgpa-ring');
    const cgpaValEl = semHeader.querySelector('.ff-tr-cgpa-val');
    const cgpaDeltaEl = semHeader.querySelector('.ff-tr-cgpa-delta');

    // Build semester tabs once (update active & SGPA readout dynamically; hide dash on ungraded terms)
    semesters.forEach((sem, i) => {
        const tab = document.createElement('button');
        tab.type = 'button';
        tab.setAttribute('role', 'tab');
        tab.setAttribute('aria-selected', 'false');
        tab.className = 'ff-tab ff-tr-sem-tab';
        tab.style.flexDirection = 'row';
        tab.style.alignItems = 'center';
        tab.style.gap = '8px';
        tab.style.minWidth = 'auto';
        const hasGpa = parseNumGpa(sem.sgpa) !== null;
        tab.innerHTML = `<span class="ff-tab-code">${esc(sem.name)}</span><span class="ff-tr-tab-gpa"${hasGpa ? '' : ' style="display:none;"'}>${hasGpa ? esc(sem.sgpa) : ''}</span>`;
        tab.onclick = () => {
            if (currentSemesterIndex !== i) {
                currentSemesterIndex = i;
                gradeFilter = 'ALL';
                openPopoverKey = null;
                fetchStatusMsg = '';
                fetchSeq++;
                isFetchingMarks = false;
                updateView();
            }
        };
        tabsRow.appendChild(tab);
    });

    // ── Optimized Sequential Cascade Motion Controller (zero querySelector in rAF) ──
    const trAnim = {
        drawRafId: null,
        morphRafId: null,
        glowTimers: [],
        wasOpen: false,
        lastGradedKey: null,
        lastGradedList: [],
        lastSparkKey: null,
        curSgpa: [],
        curCgpa: [],
        targetSgpa: [],
        targetCgpa: [],
        xPcts: [],
        curXPcts: [],
        targetXPcts: [],
        trailP: 1,
        trailingFade: 1,
        phase: 'idle', // 'idle' | 'adding' | 'removing'
        pendingRemoveKey: null,
        pendingRemoveApply: null,
        curMinY: 3.5,
        curMaxY: 4.0,
        targetMinY: 3.5,
        targetMaxY: 4.0,
        dom: null,
        sparkDom: null
    };

    const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);
    const easeInOutCubic = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
    const easeOutBack = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : 1 + 2.70158 * Math.pow(x - 1, 3) + 1.70158 * Math.pow(x - 1, 2));
    const segProgress = (t, s, e) => (e <= s ? (t >= e ? 1 : 0) : Math.max(0, Math.min(1, (t - s) / (e - s))));
    const lerp = (a, b, t) => a + (b - a) * t;

    function cancelDrawAnim() {
        if (trAnim.drawRafId !== null) {
            cancelAnimationFrame(trAnim.drawRafId);
            trAnim.drawRafId = null;
        }
        trAnim.phase = 'idle';
        trAnim.pendingRemoveKey = null;
        trAnim.pendingRemoveApply = null;
    }
    function cancelMorphAnim() {
        if (trAnim.morphRafId !== null) {
            cancelAnimationFrame(trAnim.morphRafId);
            trAnim.morphRafId = null;
        }
    }
    function clearGlowTimers() {
        while (trAnim.glowTimers.length > 0) {
            clearTimeout(trAnim.glowTimers.pop());
        }
    }
    function cancelAllTrendAnims() {
        cancelDrawAnim();
        cancelMorphAnim();
        clearGlowTimers();
    }

    function computeChartBounds(graded) {
        if (graded.length === 0) return { minY: 3.5, maxY: 4.0 };
        const allVals = graded.flatMap(g => g.cgpa !== null ? [g.sgpa, g.cgpa] : [g.sgpa]);
        const rawMin = Math.min(...allVals);
        const rawMax = Math.max(...allVals);
        let minY = Math.max(0, Math.floor((rawMin - 0.12) * 4) / 4);
        let maxY = Math.min(4.0, Math.ceil((rawMax + 0.08) * 4) / 4);
        if (maxY - minY < 0.5) minY = Math.max(0, maxY - 0.5);
        return { minY, maxY };
    }

    function computeXPcts(count) {
        if (count <= 0) return [];
        if (count === 1) return [50];
        const usable = count === 2 ? 72 : 88;
        const offset = (100 - usable) / 2;
        const out = [];
        for (let i = 0; i < count; i++) {
            out.push(offset + (i / (count - 1)) * usable);
        }
        return out;
    }

    function setNodeVisibleAt(idx, visible) {
        const dom = trAnim.dom;
        if (!dom) return;
        const hide = !visible;
        if (dom.nodeEls && dom.nodeEls[idx]) dom.nodeEls[idx].classList.toggle('is-hidden', hide);
        if (dom.cdotEls && dom.cdotEls[idx]) dom.cdotEls[idx].classList.toggle('is-hidden', hide);
        if (dom.xlblEls && dom.xlblEls[idx]) dom.xlblEls[idx].classList.toggle('is-hidden', hide);
    }

    function setPlotClipRight(xPct) {
        const dom = trAnim.dom;
        if (!dom || !dom.svgEl) return;
        const clamped = Math.max(0, Math.min(100, xPct));
        dom.svgEl.style.clipPath = clamped >= 99.9
            ? ''
            : `inset(-24px ${(100 - clamped).toFixed(2)}% -24px 0)`;
    }

    function clearTrailingInlineStyles() {
        const dom = trAnim.dom;
        if (!dom) return;
        const lists = [dom.nodeEls, dom.cdotEls, dom.xlblEls];
        for (let l = 0; l < lists.length; l++) {
            const arr = lists[l];
            if (!arr) continue;
            for (let i = 0; i < arr.length; i++) {
                const el = arr[i];
                if (!el) continue;
                el.style.opacity = '';
                el.style.transform = '';
                el.style.transition = '';
                el.style.pointerEvents = '';
            }
        }
    }

    function revealAllNodes() {
        const dom = trAnim.dom;
        if (!dom) return;
        for (let i = 0; i < dom.count; i++) {
            setNodeVisibleAt(i, true);
        }
        clearTrailingInlineStyles();
        setPlotClipRight(100);
    }

    function ensureSparkDom(graded) {
        const sparkKey = graded.length >= 2 ? 'multi' : String(graded.length);
        if (trAnim.lastSparkKey === sparkKey && trAnim.sparkDom) return;
        trAnim.lastSparkKey = sparkKey;

        let sparkSvg = '';
        if (graded.length >= 2) {
            sparkSvg =
                `<svg class="ff-tr-spark-svg" width="64" height="18" viewBox="0 0 64 18" aria-hidden="true">` +
                    `<polyline class="ff-tr-spark-line" points="" fill="none" stroke="var(--ff-tr-chart-sgpa)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />` +
                    `<circle class="ff-tr-spark-dot" cx="60" cy="9" r="2.6" fill="var(--ff-tr-chart-sgpa)" stroke="var(--ff-tr-panel-bg)" stroke-width="1.2" />` +
                `</svg>`;
        } else if (graded.length === 1) {
            sparkSvg =
                `<svg class="ff-tr-spark-svg" width="20" height="18" viewBox="0 0 20 18" aria-hidden="true">` +
                    `<circle class="ff-tr-spark-dot" cx="10" cy="9" r="3" fill="var(--ff-tr-chart-sgpa)" />` +
                `</svg>`;
        }

        trendToggleBtn.innerHTML =
            sparkSvg +
            `<span class="ff-tr-spark-val">Trend</span>` +
            `<svg class="ff-tr-spark-caret" aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"></polyline></svg>`;

        trAnim.sparkDom = {
            lineEl: trendToggleBtn.querySelector('.ff-tr-spark-line'),
            dotEl: trendToggleBtn.querySelector('.ff-tr-spark-dot'),
            valEl: trendToggleBtn.querySelector('.ff-tr-spark-val')
        };
    }

    function buildDrawerDom(graded, xPcts) {
        const count = graded.length;
        if (count === 0) {
            trendPanel.innerHTML =
                `<div class="ff-tr-drawer-grid">` +
                    `<div class="ff-tr-drawer-chart"><div class="ff-tr-chart-empty">No graded semesters yet.</div></div>` +
                    `<div class="ff-tr-drawer-meta">` +
                        `<div class="ff-tr-drawer-val-row">` +
                            `<span class="ff-tr-drawer-lbl">CGPA</span>` +
                            `<span class="ff-tr-drawer-val">—</span>` +
                            `<span class="ff-tr-drawer-delta-slot"></span>` +
                        `</div>` +
                        `<div class="ff-tr-drawer-sub">No graded credits yet</div>` +
                    `</div>` +
                `</div>`;
            trAnim.dom = {
                count: 0,
                metaCgpaEl: trendPanel.querySelector('.ff-tr-drawer-val'),
                metaDeltaEl: trendPanel.querySelector('.ff-tr-drawer-delta-slot'),
                metaSubEl: trendPanel.querySelector('.ff-tr-drawer-sub')
            };
            return;
        }

        const totalSemCount = semesters.length;
        const nodesHtml = graded.map((g, pos) => {
            const xPct = xPcts[pos].toFixed(2);
            const title = `${esc(g.m.name)}: SGPA ${g.sgpa.toFixed(2)}${g.cgpa !== null ? ' · CGPA ' + g.cgpa.toFixed(2) : ''}`;
            const cgpaDot = (count >= 2 && g.cgpa !== null)
                ? `<span class="ff-tr-cgpa-dot" data-pos="${pos}" style="left:${xPct}%;top:50%;" aria-hidden="true"></span>`
                : '';
            return cgpaDot +
                `<button type="button" class="ff-tr-plot-node" data-pos="${pos}" data-sem-idx="${g.idx}" style="left:${xPct}%;top:50%;" title="${title}" aria-label="Switch to ${esc(g.m.name)}">` +
                    `<span class="ff-tr-node-val">${g.sgpa.toFixed(2)}</span>` +
                    `<span class="ff-tr-node-dot"></span>` +
                `</button>`;
        }).join('');

        const xLabelsHtml = graded.map((g, pos) => {
            const xPct = xPcts[pos].toFixed(2);
            return `<button type="button" class="ff-tr-x-lbl" data-pos="${pos}" data-sem-idx="${g.idx}" style="left:${xPct}%;">${esc(trShortSemLabel(g.m.name, totalSemCount))}</button>`;
        }).join('');

        const svgHtml = count >= 2
            ? `<svg class="ff-tr-plot-svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">` +
                  `<polyline class="ff-tr-line-cgpa" points="" fill="none" stroke="var(--ff-tr-chart-cgpa)" stroke-width="1.8" stroke-dasharray="4 4" vector-effect="non-scaling-stroke" stroke-linecap="round" stroke-linejoin="round" />` +
                  `<polyline class="ff-tr-line-sgpa" points="" fill="none" stroke="var(--ff-tr-chart-sgpa)" stroke-width="2.2" vector-effect="non-scaling-stroke" stroke-linecap="round" stroke-linejoin="round" />` +
              `</svg>`
            : '';

        const singleCaption = count === 1
            ? `<div class="ff-tr-chart-caption">Trend appears after 2+ graded terms</div>`
            : '';

        trendPanel.innerHTML =
            `<div class="ff-tr-drawer-grid">` +
                `<div class="ff-tr-drawer-chart">` +
                    `<div class="ff-tr-trend-legend">` +
                        `<span class="ff-tr-legend-item"><span class="ff-tr-legend-line is-sgpa"></span>SGPA</span>` +
                        `<span class="ff-tr-legend-item"><span class="ff-tr-legend-line is-cgpa"></span>CGPA</span>` +
                    `</div>` +
                    `<div class="ff-tr-plot-wrap">` +
                        `<div class="ff-tr-y-axis">` +
                            `<span class="ff-tr-y-max">4.00</span>` +
                            `<span class="ff-tr-y-mid">3.75</span>` +
                            `<span class="ff-tr-y-min">3.50</span>` +
                        `</div>` +
                        `<div class="ff-tr-plot-main">` +
                            `<div class="ff-tr-plot-canvas">` +
                                `<div class="ff-tr-plot-gridline" style="top:0%;"></div>` +
                                `<div class="ff-tr-plot-gridline" style="top:50%;"></div>` +
                                `<div class="ff-tr-plot-gridline" style="top:100%;"></div>` +
                                svgHtml +
                                nodesHtml +
                            `</div>` +
                            `<div class="ff-tr-x-axis">${xLabelsHtml}</div>` +
                            singleCaption +
                        `</div>` +
                    `</div>` +
                `</div>` +
                `<div class="ff-tr-drawer-meta">` +
                    `<div class="ff-tr-drawer-val-row">` +
                        `<span class="ff-tr-drawer-lbl">CGPA</span>` +
                        `<span class="ff-tr-drawer-val">—</span>` +
                        `<span class="ff-tr-drawer-delta-slot"></span>` +
                    `</div>` +
                    `<div class="ff-tr-drawer-sub"></div>` +
                `</div>` +
            `</div>`;

        trendPanel.querySelectorAll('[data-sem-idx]').forEach(el => {
            el.addEventListener('click', () => {
                const idx = parseInt(el.getAttribute('data-sem-idx'), 10);
                if (!isNaN(idx) && idx !== currentSemesterIndex) {
                    currentSemesterIndex = idx;
                    gradeFilter = 'ALL';
                    openPopoverKey = null;
                    fetchStatusMsg = '';
                    fetchSeq++;
                    isFetchingMarks = false;
                    updateView();
                }
            });
        });

        const nodeEls = Array.from(trendPanel.querySelectorAll('.ff-tr-plot-node'));
        const nvalEls = nodeEls.map(n => n.querySelector('.ff-tr-node-val'));
        const xlblEls = Array.from(trendPanel.querySelectorAll('.ff-tr-x-lbl'));
        const cdotEls = new Array(count).fill(null);
        trendPanel.querySelectorAll('.ff-tr-cgpa-dot').forEach(dot => {
            const p = parseInt(dot.getAttribute('data-pos'), 10);
            if (!isNaN(p) && p >= 0 && p < count) cdotEls[p] = dot;
        });

        trAnim.dom = {
            count,
            yMaxEl: trendPanel.querySelector('.ff-tr-y-max'),
            yMidEl: trendPanel.querySelector('.ff-tr-y-mid'),
            yMinEl: trendPanel.querySelector('.ff-tr-y-min'),
            svgEl: trendPanel.querySelector('.ff-tr-plot-svg'),
            lineSgpaEl: trendPanel.querySelector('.ff-tr-line-sgpa'),
            lineCgpaEl: trendPanel.querySelector('.ff-tr-line-cgpa'),
            nodeEls,
            nvalEls,
            cdotEls,
            xlblEls,
            metaCgpaEl: trendPanel.querySelector('.ff-tr-drawer-val'),
            metaDeltaEl: trendPanel.querySelector('.ff-tr-drawer-delta-slot'),
            metaSubEl: trendPanel.querySelector('.ff-tr-drawer-sub')
        };
    }

    function paintGeometry(graded) {
        const count = trAnim.curSgpa.length;
        const xs = trAnim.curXPcts.length === count ? trAnim.curXPcts : trAnim.xPcts;
        const trailP = trAnim.trailP;
        const isTrailAnim = trAnim.phase === 'adding' || trAnim.phase === 'removing';
        const dom = trAnim.dom;
        if (dom && dom.count === count && count >= 1) {
            const minY = trAnim.curMinY;
            const maxY = trAnim.curMaxY;
            const range = Math.max(0.25, maxY - minY);
            const yPctOf = (v) => ((maxY - v) / range) * 100;

            dom.yMaxEl.textContent = maxY.toFixed(2);
            dom.yMidEl.textContent = ((minY + maxY) / 2).toFixed(2);
            dom.yMinEl.textContent = minY.toFixed(2);

            if (count >= 2 && dom.lineSgpaEl) {
                const sPts = [];
                const cPts = [];
                const lastIdx = count - 1;
                for (let i = 0; i < lastIdx; i++) {
                    const xStr = xs[i].toFixed(2);
                    sPts.push(`${xStr},${yPctOf(trAnim.curSgpa[i]).toFixed(2)}`);
                    if (trAnim.curCgpa[i] !== null) {
                        cPts.push(`${xStr},${yPctOf(trAnim.curCgpa[i]).toFixed(2)}`);
                    }
                }
                if (trailP >= 0.999) {
                    const xStr = xs[lastIdx].toFixed(2);
                    sPts.push(`${xStr},${yPctOf(trAnim.curSgpa[lastIdx]).toFixed(2)}`);
                    if (trAnim.curCgpa[lastIdx] !== null) {
                        cPts.push(`${xStr},${yPctOf(trAnim.curCgpa[lastIdx]).toFixed(2)}`);
                    }
                } else if (trailP > 0.002) {
                    const prevIdx = lastIdx - 1;
                    const tx = lerp(xs[prevIdx], xs[lastIdx], trailP);
                    const ts = lerp(trAnim.curSgpa[prevIdx], trAnim.curSgpa[lastIdx], trailP);
                    sPts.push(`${tx.toFixed(2)},${yPctOf(ts).toFixed(2)}`);
                    if (trAnim.curCgpa[prevIdx] !== null && trAnim.curCgpa[lastIdx] !== null) {
                        const tc = lerp(trAnim.curCgpa[prevIdx], trAnim.curCgpa[lastIdx], trailP);
                        cPts.push(`${tx.toFixed(2)},${yPctOf(tc).toFixed(2)}`);
                    }
                }
                dom.lineSgpaEl.setAttribute('points', sPts.join(' '));
                if (dom.lineCgpaEl) dom.lineCgpaEl.setAttribute('points', cPts.join(' '));
            }

            const vis = Math.max(0, Math.min(1, trAnim.trailingFade));
            const sc = 0.55 + Math.max(0, trAnim.trailingFade) * 0.45;

            for (let i = 0; i < count; i++) {
                const xCss = xs[i].toFixed(2) + '%';
                const ys = yPctOf(trAnim.curSgpa[i]);
                if (dom.nodeEls[i]) {
                    dom.nodeEls[i].style.left = xCss;
                    dom.nodeEls[i].style.top = ys.toFixed(2) + '%';
                }
                if (dom.nvalEls[i]) {
                    dom.nvalEls[i].textContent = trAnim.curSgpa[i].toFixed(2);
                    const below = ys < 24 || (trAnim.curCgpa[i] !== null && trAnim.curSgpa[i] < trAnim.curCgpa[i] && ys < 76);
                    dom.nvalEls[i].classList.toggle('is-below', below);
                }
                if (dom.cdotEls[i] && trAnim.curCgpa[i] !== null) {
                    dom.cdotEls[i].style.left = xCss;
                    dom.cdotEls[i].style.top = yPctOf(trAnim.curCgpa[i]).toFixed(2) + '%';
                }
                if (dom.xlblEls[i]) {
                    dom.xlblEls[i].style.left = xCss;
                }
                if (isTrailAnim && i === count - 1) {
                    if (dom.nodeEls[i]) {
                        dom.nodeEls[i].style.transition = 'none';
                        dom.nodeEls[i].style.opacity = vis.toFixed(3);
                        dom.nodeEls[i].style.transform = `translate(-50%, -50%) scale(${sc.toFixed(3)})`;
                        dom.nodeEls[i].style.pointerEvents = vis < 0.2 ? 'none' : '';
                    }
                    if (dom.cdotEls[i]) {
                        dom.cdotEls[i].style.transition = 'none';
                        dom.cdotEls[i].style.opacity = vis.toFixed(3);
                        dom.cdotEls[i].style.transform = `translate(-50%, -50%) scale(${Math.min(1.15, sc).toFixed(3)})`;
                    }
                    if (dom.xlblEls[i]) {
                        dom.xlblEls[i].style.transition = 'none';
                        dom.xlblEls[i].style.opacity = vis.toFixed(3);
                        dom.xlblEls[i].style.pointerEvents = vis < 0.2 ? 'none' : '';
                    }
                }
            }

            const lastCgpa = (count >= 2 && trailP < 0.999 && trAnim.curCgpa[count - 2] !== null && trAnim.curCgpa[count - 1] !== null)
                ? lerp(trAnim.curCgpa[count - 2], trAnim.curCgpa[count - 1], trailP)
                : trAnim.curCgpa[count - 1];
            if (dom.metaCgpaEl) {
                dom.metaCgpaEl.textContent = lastCgpa !== null ? lastCgpa.toFixed(2) : '—';
            }
        }

        // Paint inline sparkline pill in exact lockstep
        const sDom = trAnim.sparkDom;
        if (sDom) {
            if (count >= 2 && sDom.lineEl) {
                const lastIdx = count - 1;
                const includeLast = trailP > 0.002;
                const visCount = includeLast ? count : lastIdx;
                let minV = Infinity;
                let maxV = -Infinity;
                for (let i = 0; i < visCount; i++) {
                    const v = trAnim.curSgpa[i];
                    if (v < minV) minV = v;
                    if (v > maxV) maxV = v;
                }
                const span = Math.max(0.18, maxV - minV);
                const padMin = minV - span * 0.22;
                const padMax = maxV + span * 0.22;
                const W = 64;
                const H = 18;
                const sxOf = (pct) => 4 + (pct / 100) * (W - 8);
                const syOf = (v) => H - 3 - ((v - padMin) / (padMax - padMin)) * (H - 6);
                const pts = [];
                let activeX = W - 4;
                let activeY = H / 2;
                let foundActive = false;
                for (let i = 0; i < lastIdx; i++) {
                    const sx = sxOf(xs[i]);
                    const sy = syOf(trAnim.curSgpa[i]);
                    pts.push(`${sx.toFixed(1)},${sy.toFixed(1)}`);
                    if (graded[i] && graded[i].idx === currentSemesterIndex) {
                        activeX = sx;
                        activeY = sy;
                        foundActive = true;
                    }
                    if (!foundActive && i === lastIdx - 1) {
                        activeX = sx;
                        activeY = sy;
                    }
                }
                if (includeLast) {
                    const tx = trailP >= 0.999 ? xs[lastIdx] : lerp(xs[lastIdx - 1], xs[lastIdx], trailP);
                    const tv = trailP >= 0.999 ? trAnim.curSgpa[lastIdx] : lerp(trAnim.curSgpa[lastIdx - 1], trAnim.curSgpa[lastIdx], trailP);
                    const sx = sxOf(tx);
                    const sy = syOf(tv);
                    pts.push(`${sx.toFixed(1)},${sy.toFixed(1)}`);
                    if ((graded[lastIdx] && graded[lastIdx].idx === currentSemesterIndex) || !foundActive) {
                        activeX = sx;
                        activeY = sy;
                    }
                }
                sDom.lineEl.setAttribute('points', pts.join(' '));
                if (sDom.dotEl) {
                    sDom.dotEl.setAttribute('cx', activeX.toFixed(1));
                    sDom.dotEl.setAttribute('cy', activeY.toFixed(1));
                }
            }
            const lastVal = count === 0
                ? null
                : (count >= 2 && trailP < 0.999 && trAnim.curCgpa[count - 2] !== null && trAnim.curCgpa[count - 1] !== null)
                    ? lerp(trAnim.curCgpa[count - 2], trAnim.curCgpa[count - 1], trailP)
                    : trAnim.curCgpa[count - 1];
            if (sDom.valEl) {
                sDom.valEl.textContent = lastVal !== null ? lastVal.toFixed(2) : 'Trend';
            }
        }
    }

    function playCascadeOpen(graded) {
        cancelDrawAnim();
        cancelMorphAnim();
        const dom = trAnim.dom;
        const count = graded.length;
        if (!dom || dom.count !== count || count === 0) return;

        // Single graded term: gentle milestone pop
        if (count === 1) {
            setNodeVisibleAt(0, false);
            const start = performance.now();
            function tickSingle(now) {
                if (!drawerShell.isConnected) { cancelAllTrendAnims(); return; }
                if (now - start >= 110) {
                    setNodeVisibleAt(0, true);
                    trAnim.drawRafId = null;
                    return;
                }
                trAnim.drawRafId = requestAnimationFrame(tickSingle);
            }
            trAnim.drawRafId = requestAnimationFrame(tickSingle);
            return;
        }

        // 2+ graded terms: Sequential Cascade (Node 1 -> line 1->2 -> beat + Node 2 -> line 2->3 -> ...)
        const xPcts = trAnim.xPcts;
        const segCount = count - 1;
        const segDur = Math.max(130, Math.min(300, Math.round(720 / segCount)));
        const beatDur = Math.max(30, Math.min(80, Math.round(180 / segCount)));
        const initialDelay = 100;
        const segStartDelay = 170;
        const totalDur = segStartDelay + segCount * segDur + (segCount - 1) * beatDur + 40;

        for (let i = 0; i < count; i++) setNodeVisibleAt(i, false);
        setPlotClipRight(xPcts[0]);

        const shown = new Array(count).fill(false);
        const start = performance.now();

        function tick(now) {
            if (!drawerShell.isConnected) { cancelAllTrendAnims(); return; }
            const elapsed = now - start;

            if (!shown[0] && elapsed >= initialDelay) {
                shown[0] = true;
                setNodeVisibleAt(0, true);
            }

            let xEnd = xPcts[0];
            for (let s = 0; s < segCount; s++) {
                const sStart = segStartDelay + s * (segDur + beatDur);
                const sEnd = sStart + segDur;
                if (elapsed >= sEnd) {
                    xEnd = xPcts[s + 1];
                    if (!shown[s + 1]) {
                        shown[s + 1] = true;
                        setNodeVisibleAt(s + 1, true);
                    }
                } else if (elapsed > sStart) {
                    const p = easeOutCubic((elapsed - sStart) / segDur);
                    xEnd = xPcts[s] + p * (xPcts[s + 1] - xPcts[s]);
                    break;
                } else {
                    break;
                }
            }

            setPlotClipRight(elapsed >= totalDur ? 100 : xEnd);

            if (elapsed < totalDur) {
                trAnim.drawRafId = requestAnimationFrame(tick);
            } else {
                revealAllNodes();
                trAnim.drawRafId = null;
            }
        }
        trAnim.drawRafId = requestAnimationFrame(tick);
    }

    // Option 3 — Overlapped Stagger (0-480ms X compress, 230-760ms draw line, 560-760ms node pop)
    function playSmoothAddSegment(graded, fromXPcts, fromMinY, fromMaxY, fromTrailP = 0, fromTrailingFade = 0, fromSgpa = null, fromCgpa = null) {
        cancelDrawAnim();
        cancelMorphAnim();
        const dom = trAnim.dom;
        const count = graded.length;
        if (!dom || dom.count !== count || count < 2) {
            trAnim.curXPcts = trAnim.targetXPcts.slice();
            trAnim.curSgpa = trAnim.targetSgpa.slice();
            trAnim.curCgpa = trAnim.targetCgpa.slice();
            trAnim.trailP = 1;
            trAnim.trailingFade = 1;
            trAnim.phase = 'idle';
            paintGeometry(graded);
            revealAllNodes();
            return;
        }

        const startX = new Array(count);
        const startSgpa = new Array(count);
        const startCgpa = new Array(count);
        const targetX = trAnim.targetXPcts;
        const targetSgpa = trAnim.targetSgpa;
        const targetCgpa = trAnim.targetCgpa;
        const lastIdx = count - 1;
        for (let i = 0; i < count; i++) {
            startX[i] = (fromXPcts && fromXPcts[i] !== undefined) ? fromXPcts[i] : targetX[i];
            if (i < lastIdx) {
                startSgpa[i] = (fromSgpa && fromSgpa[i] !== undefined) ? fromSgpa[i] : targetSgpa[i];
                startCgpa[i] = (fromCgpa && fromCgpa[i] !== undefined) ? fromCgpa[i] : targetCgpa[i];
            } else {
                startSgpa[i] = targetSgpa[i];
                startCgpa[i] = targetCgpa[i];
            }
        }
        const targetMinY = trAnim.targetMinY;
        const targetMaxY = trAnim.targetMaxY;

        trAnim.phase = 'adding';
        trAnim.curXPcts = startX.slice();
        trAnim.curSgpa = startSgpa.slice();
        trAnim.curCgpa = startCgpa.slice();
        trAnim.curMinY = fromMinY;
        trAnim.curMaxY = fromMaxY;
        trAnim.trailP = fromTrailP;
        trAnim.trailingFade = fromTrailingFade;

        setPlotClipRight(100);
        for (let i = 0; i < count; i++) setNodeVisibleAt(i, true);
        paintGeometry(graded);

        const dur = 760;
        const start = performance.now();

        function tick(now) {
            if (!drawerShell.isConnected) { cancelAllTrendAnims(); return; }
            const t = Math.min(1, (now - start) / dur);
            const pX = easeInOutCubic(segProgress(t, 0, 480 / 760));
            const pLine = easeOutCubic(segProgress(t, 230 / 760, 1));
            const pNode = easeOutBack(segProgress(t, 560 / 760, 1));

            for (let i = 0; i < count; i++) {
                trAnim.curXPcts[i] = lerp(startX[i], targetX[i], pX);
                if (i < lastIdx) {
                    trAnim.curSgpa[i] = lerp(startSgpa[i], targetSgpa[i], pX);
                    trAnim.curCgpa[i] = (startCgpa[i] !== null && startCgpa[i] !== undefined && targetCgpa[i] !== null && targetCgpa[i] !== undefined)
                        ? lerp(startCgpa[i], targetCgpa[i], pX)
                        : (targetCgpa[i] !== undefined ? targetCgpa[i] : null);
                } else {
                    trAnim.curSgpa[i] = targetSgpa[i];
                    trAnim.curCgpa[i] = targetCgpa[i];
                }
            }
            trAnim.curMinY = lerp(fromMinY, targetMinY, pX);
            trAnim.curMaxY = lerp(fromMaxY, targetMaxY, pX);
            trAnim.trailP = lerp(fromTrailP, 1, pLine);
            trAnim.trailingFade = fromTrailingFade > 0.001 ? Math.max(fromTrailingFade, pNode) : pNode;
            paintGeometry(graded);

            if (t < 1) {
                trAnim.drawRafId = requestAnimationFrame(tick);
            } else {
                trAnim.phase = 'idle';
                trAnim.curXPcts = targetX.slice();
                trAnim.curSgpa = targetSgpa.slice();
                trAnim.curCgpa = targetCgpa.slice();
                trAnim.curMinY = targetMinY;
                trAnim.curMaxY = targetMaxY;
                trAnim.trailP = 1;
                trAnim.trailingFade = 1;
                trAnim.drawRafId = null;
                paintGeometry(graded);
                revealAllNodes();
            }
        }
        trAnim.drawRafId = requestAnimationFrame(tick);
    }

    // Option 3 — Overlapped Stagger Reset (0-220ms node fade, 0-400ms retract line, 200-680ms X/Y/GPA morph)
    function playSmoothRemoveSegment(oldGraded, nextXPcts, nextBounds, nextSgpa, nextCgpa, nextKey, onDone) {
        const fromXPcts = trAnim.curXPcts.slice();
        const fromSgpa = trAnim.curSgpa.slice();
        const fromCgpa = trAnim.curCgpa.slice();
        const fromMinY = trAnim.curMinY;
        const fromMaxY = trAnim.curMaxY;
        const fromTrailP = trAnim.trailP;
        const fromTrailingFade = Math.min(1, trAnim.trailingFade);

        cancelDrawAnim();
        cancelMorphAnim();

        const dom = trAnim.dom;
        if (!dom || dom.count < 2 || fromXPcts.length !== dom.count || nextXPcts.length !== dom.count - 1 || fromSgpa.length !== dom.count) {
            trAnim.phase = 'idle';
            trAnim.pendingRemoveKey = null;
            trAnim.pendingRemoveApply = null;
            onDone();
            return;
        }

        const oldCount = dom.count;
        const keepCount = oldCount - 1;
        const targetSgpaArr = (Array.isArray(nextSgpa) && nextSgpa.length === keepCount)
            ? nextSgpa
            : fromSgpa.slice(0, keepCount);
        const targetCgpaArr = (Array.isArray(nextCgpa) && nextCgpa.length === keepCount)
            ? nextCgpa
            : fromCgpa.slice(0, keepCount);
        trAnim.phase = 'removing';
        trAnim.pendingRemoveKey = nextKey;
        trAnim.pendingRemoveApply = onDone;

        setPlotClipRight(100);
        for (let i = 0; i < oldCount; i++) setNodeVisibleAt(i, true);

        const dur = 680;
        const start = performance.now();

        function tick(now) {
            if (!drawerShell.isConnected) { cancelAllTrendAnims(); return; }
            const t = Math.min(1, (now - start) / dur);
            const kNode = 1 - easeOutCubic(segProgress(t, 0, 220 / 680));
            const kLine = 1 - easeInOutCubic(segProgress(t, 0, 400 / 680));
            const kX = 1 - easeInOutCubic(segProgress(t, 200 / 680, 1));
            const pExpand = 1 - kX;

            trAnim.trailingFade = fromTrailingFade * kNode;
            trAnim.trailP = fromTrailP * kLine;
            for (let i = 0; i < keepCount; i++) {
                trAnim.curXPcts[i] = lerp(fromXPcts[i], nextXPcts[i], pExpand);
                trAnim.curSgpa[i] = lerp(fromSgpa[i], targetSgpaArr[i], pExpand);
                trAnim.curCgpa[i] = (fromCgpa[i] !== null && fromCgpa[i] !== undefined && targetCgpaArr[i] !== null && targetCgpaArr[i] !== undefined)
                    ? lerp(fromCgpa[i], targetCgpaArr[i], pExpand)
                    : (targetCgpaArr[i] !== undefined ? targetCgpaArr[i] : null);
            }
            trAnim.curXPcts[oldCount - 1] = fromXPcts[oldCount - 1];
            trAnim.curMinY = lerp(fromMinY, nextBounds.minY, pExpand);
            trAnim.curMaxY = lerp(fromMaxY, nextBounds.maxY, pExpand);
            paintGeometry(oldGraded);

            if (t < 1) {
                trAnim.drawRafId = requestAnimationFrame(tick);
            } else {
                const cb = trAnim.pendingRemoveApply;
                trAnim.phase = 'idle';
                trAnim.pendingRemoveKey = null;
                trAnim.pendingRemoveApply = null;
                trAnim.drawRafId = null;
                trAnim.trailP = 1;
                trAnim.trailingFade = 1;
                if (cb) cb();
            }
        }
        trAnim.drawRafId = requestAnimationFrame(tick);
    }

    function morphTrendTo(graded, prevTargetSgpa) {
        // If draw-in was still running mid-open/mid-add, snapshot live X before finishing reveal
        let fromXPcts = trAnim.curXPcts.slice();
        if (trAnim.drawRafId !== null) {
            cancelDrawAnim();
            trAnim.trailP = 1;
            trAnim.trailingFade = 1;
            revealAllNodes();
        }
        cancelMorphAnim();

        const count = graded.length;
        if (fromXPcts.length !== count && trAnim.targetXPcts.length === count) {
            fromXPcts = trAnim.targetXPcts.slice();
        }
        // Flash directional green/red halo on moved nodes
        clearGlowTimers();
        if (trAnim.dom && trAnim.dom.nodeEls) {
            trAnim.dom.nodeEls.forEach(n => n.classList.remove('ff-tr-node-glow-up', 'ff-tr-node-glow-down'));
            let anyGlow = false;
            for (let i = 0; i < count; i++) {
                const diff = trAnim.targetSgpa[i] - (prevTargetSgpa[i] !== undefined ? prevTargetSgpa[i] : trAnim.targetSgpa[i]);
                if (Math.abs(diff) >= 0.005 && trAnim.dom.nodeEls[i]) {
                    trAnim.dom.nodeEls[i].classList.add(diff > 0 ? 'ff-tr-node-glow-up' : 'ff-tr-node-glow-down');
                    anyGlow = true;
                }
            }
            if (anyGlow) {
                trAnim.glowTimers.push(setTimeout(() => {
                    if (trAnim.dom && trAnim.dom.nodeEls) {
                        trAnim.dom.nodeEls.forEach(n => n.classList.remove('ff-tr-node-glow-up', 'ff-tr-node-glow-down'));
                    }
                }, 620));
            }
        }

        if (!trendOpen && count < 2) {
            trAnim.curSgpa = trAnim.targetSgpa.slice();
            trAnim.curCgpa = trAnim.targetCgpa.slice();
            trAnim.curXPcts = trAnim.targetXPcts.slice();
            trAnim.curMinY = trAnim.targetMinY;
            trAnim.curMaxY = trAnim.targetMaxY;
            paintGeometry(graded);
            return;
        }

        const fromSgpa = trAnim.curSgpa.slice();
        const fromCgpa = trAnim.curCgpa.slice();
        const fromMinY = trAnim.curMinY;
        const fromMaxY = trAnim.curMaxY;
        const dur = 440;
        const start = performance.now();

        function tick(now) {
            if (!drawerShell.isConnected) { cancelAllTrendAnims(); return; }
            const t = Math.min(1, (now - start) / dur);
            const e = easeOutCubic(t);
            for (let i = 0; i < count; i++) {
                trAnim.curSgpa[i] = fromSgpa[i] + (trAnim.targetSgpa[i] - fromSgpa[i]) * e;
                trAnim.curCgpa[i] = (fromCgpa[i] !== null && trAnim.targetCgpa[i] !== null)
                    ? fromCgpa[i] + (trAnim.targetCgpa[i] - fromCgpa[i]) * e
                    : trAnim.targetCgpa[i];
                if (fromXPcts.length === count && trAnim.targetXPcts.length === count) {
                    trAnim.curXPcts[i] = lerp(fromXPcts[i], trAnim.targetXPcts[i], e);
                }
            }
            trAnim.curMinY = fromMinY + (trAnim.targetMinY - fromMinY) * e;
            trAnim.curMaxY = fromMaxY + (trAnim.targetMaxY - fromMaxY) * e;
            paintGeometry(graded);
            if (t < 1) {
                trAnim.morphRafId = requestAnimationFrame(tick);
            } else {
                trAnim.morphRafId = null;
            }
        }
        trAnim.morphRafId = requestAnimationFrame(tick);
    }

    function buildFilterPillsHtml(sem) {
        const counts = new Map();
        (sem.courses || []).forEach(c => {
            const grp = trGradeGroup(c.grade);
            counts.set(grp, (counts.get(grp) || 0) + 1);
        });
        const total = (sem.courses || []).length;
        const entries = GRADE_GROUP_ORDER.filter(k => counts.has(k)).map(k => ({
            label: k,
            count: counts.get(k),
            color: trGroupColor(k)
        }));
        if (entries.length < 2) return '';

        return `<div class="ff-tr-filter-group">` +
            `<button type="button" class="ff-tr-filter-pill${gradeFilter === 'ALL' ? ' is-active' : ''}" data-filter="ALL">All <span class="ff-tr-chip-count">${total}</span></button>` +
            entries.map(e =>
                `<button type="button" class="ff-tr-filter-pill${gradeFilter === e.label ? ' is-active' : ''}" data-filter="${esc(e.label)}">` +
                    `<span class="ff-tr-chip-dot" style="background:${e.color};"></span>` +
                    `<span>${esc(e.label)}</span>` +
                    `<span class="ff-tr-chip-count">${e.count}</span>` +
                `</button>`
            ).join('') +
        `</div>`;
    }

    function updateView() {
        const simMets = computeSimulatedTranscriptMetrics(semesters, overrides);
        const gradedMets = getGradedSems(simMets);
        const sem = simMets[currentSemesterIndex];
        const baseSem = semesters[currentSemesterIndex];
        const simCount = countActiveOverrides();

        const lastGraded = gradedMets.length > 0 ? gradedMets[gradedMets.length - 1] : null;
        const prevGradedCumulative = gradedMets.length > 1 ? gradedMets[gradedMets.length - 2] : null;
        const lastBase = lastGraded ? semesters[lastGraded.idx] : null;

        // Update tab active states & live SGPA readouts (hide dash on ungraded terms)
        Array.from(tabsRow.children).forEach((tab, i) => {
            tab.classList.toggle('active', i === currentSemesterIndex);
            tab.setAttribute('aria-selected', i === currentSemesterIndex ? 'true' : 'false');
            const gpaSpan = tab.querySelector('.ff-tr-tab-gpa');
            if (gpaSpan && simMets[i]) {
                const hasGpa = parseNumGpa(simMets[i].sgpa) !== null;
                gpaSpan.style.display = hasGpa ? '' : 'none';
                gpaSpan.textContent = hasGpa ? simMets[i].sgpa : '';
            }
        });

        // Update compact inline sparkline pill & CSS Grid dropdown shell
        trendToggleBtn.classList.toggle('is-open', trendOpen);
        trendToggleBtn.setAttribute('aria-expanded', trendOpen ? 'true' : 'false');
        drawerShell.classList.toggle('is-open', trendOpen);

        const gradedKey = gradedMets.map(g => g.idx).join(',');
        const prevKey = trAnim.lastGradedKey;
        const prevCount = prevKey === null ? gradedMets.length : trAnim.targetSgpa.length;
        const prevTargetSgpa = trAnim.targetSgpa.slice();
        const prevCurXPcts = trAnim.curXPcts.slice();
        const prevCurSgpa = trAnim.curSgpa.slice();
        const prevCurCgpa = trAnim.curCgpa.slice();
        const prevCurMinY = trAnim.curMinY;
        const prevCurMaxY = trAnim.curMaxY;
        const prevTrailP = trAnim.trailP;
        const prevTrailingFade = trAnim.trailingFade;
        const prevPhase = trAnim.phase;
        const prevGradedSnapshot = trAnim.lastGradedList || [];
        const topologyChanged = gradedKey !== prevKey;

        const nextTargetSgpa = gradedMets.map(g => g.sgpa);
        const nextTargetCgpa = gradedMets.map(g => g.cgpa);
        const nextBounds = computeChartBounds(gradedMets);
        const valuesChanged = !topologyChanged && nextTargetSgpa.some((v, i) =>
            Math.abs(v - (trAnim.targetSgpa[i] ?? v)) >= 0.0005 ||
            Math.abs((nextTargetCgpa[i] ?? 0) - (trAnim.targetCgpa[i] ?? 0)) >= 0.0005
        );

        const applyFreshTopology = () => {
            const freshX = computeXPcts(gradedMets.length);
            trAnim.lastGradedKey = gradedKey;
            trAnim.lastGradedList = gradedMets;
            trAnim.xPcts = freshX;
            trAnim.targetXPcts = freshX;
            trAnim.curXPcts = freshX.slice();
            trAnim.trailP = 1;
            trAnim.trailingFade = 1;
            trAnim.phase = 'idle';
            trAnim.pendingRemoveKey = null;
            trAnim.pendingRemoveApply = null;
            trAnim.targetSgpa = nextTargetSgpa;
            trAnim.targetCgpa = nextTargetCgpa;
            trAnim.targetMinY = nextBounds.minY;
            trAnim.targetMaxY = nextBounds.maxY;
            trAnim.curSgpa = nextTargetSgpa.slice();
            trAnim.curCgpa = nextTargetCgpa.slice();
            trAnim.curMinY = nextBounds.minY;
            trAnim.curMaxY = nextBounds.maxY;
            ensureSparkDom(gradedMets);
            buildDrawerDom(gradedMets, freshX);
            paintGeometry(gradedMets);
            revealAllNodes();
        };

        const syncMetaAndActive = () => {
            if (trAnim.dom && trAnim.dom.count > 0) {
                for (let pos = 0; pos < trAnim.dom.count; pos++) {
                    const g = gradedMets[pos];
                    if (!g) continue;
                    const isAct = g.idx === currentSemesterIndex;
                    if (trAnim.dom.nodeEls[pos]) {
                        trAnim.dom.nodeEls[pos].classList.toggle('is-active', isAct);
                        trAnim.dom.nodeEls[pos].title = `${g.m.name}: SGPA ${g.sgpa.toFixed(2)}${g.cgpa !== null ? ' · CGPA ' + g.cgpa.toFixed(2) : ''}`;
                    }
                    if (trAnim.dom.xlblEls[pos]) {
                        trAnim.dom.xlblEls[pos].classList.toggle('is-active', isAct);
                    }
                }
                if (trAnim.dom.metaDeltaEl) {
                    let cumDeltaHtml = '';
                    if (lastGraded && prevGradedCumulative && lastGraded.cgpa !== null && prevGradedCumulative.cgpa !== null) {
                        const cd = lastGraded.cgpa - prevGradedCumulative.cgpa;
                        if (Number.isFinite(cd) && Math.abs(cd) >= 0.005) {
                            const up = cd > 0;
                            cumDeltaHtml = `<span class="ff-tr-delta-pill ${up ? 'is-up' : 'is-down'}">${up ? '&#9650; +' : '&#9660; '}${cd.toFixed(2)}</span>`;
                        }
                    }
                    trAnim.dom.metaDeltaEl.innerHTML = cumDeltaHtml;
                }
                if (trAnim.dom.metaSubEl) {
                    const lastBaseCgpa = lastBase ? parseNumGpa(lastBase.cgpa) : null;
                    const isLastCgpaSim = lastGraded && lastGraded.cgpa !== null && lastBaseCgpa !== null && Math.abs(lastGraded.cgpa - lastBaseCgpa) >= 0.005;
                    trAnim.dom.metaSubEl.innerHTML = lastGraded
                        ? `<strong>${esc(lastGraded.m.cumEarnedCrHrs)}</strong> Cr Earned &middot; ${gradedMets.length} Graded` +
                          (isLastCgpaSim ? `<div class="ff-tr-drawer-actual">Actual ${esc(lastBase.cgpa)}</div>` : '')
                        : 'No graded credits yet';
                }
            }
        };

        if (topologyChanged) {
            const isTrailingAdd = Boolean(
                trendOpen &&
                prevKey !== null &&
                prevCount >= 1 &&
                gradedMets.length === prevCount + 1 &&
                gradedKey.startsWith(prevKey + ',')
            );
            const isTrailingRemove = Boolean(
                trendOpen &&
                prevKey !== null &&
                gradedMets.length >= 1 &&
                prevCount === gradedMets.length + 1 &&
                prevKey.startsWith(gradedKey + ',')
            );

            if (isTrailingRemove) {
                if (prevPhase === 'removing' && trAnim.pendingRemoveKey === gradedKey) {
                    trAnim.pendingRemoveApply = () => {
                        applyFreshTopology();
                        syncMetaAndActive();
                    };
                } else {
                    playSmoothRemoveSegment(prevGradedSnapshot, computeXPcts(gradedMets.length), nextBounds, nextTargetSgpa, nextTargetCgpa, gradedKey, () => {
                        applyFreshTopology();
                        syncMetaAndActive();
                    });
                }
            } else {
                cancelAllTrendAnims();
                applyFreshTopology();
                if (trendOpen && isTrailingAdd) {
                    playSmoothAddSegment(gradedMets, prevCurXPcts, prevCurMinY, prevCurMaxY, 0, 0, prevCurSgpa, prevCurCgpa);
                } else if (trendOpen && gradedMets.length > prevCount) {
                    playCascadeOpen(gradedMets);
                }
            }
        } else {
            trAnim.lastGradedList = gradedMets;
            trAnim.targetSgpa = nextTargetSgpa;
            trAnim.targetCgpa = nextTargetCgpa;
            trAnim.targetMinY = nextBounds.minY;
            trAnim.targetMaxY = nextBounds.maxY;
            ensureSparkDom(gradedMets);

            if (prevPhase === 'removing' && trendOpen && gradedMets.length >= 2) {
                trAnim.xPcts = trAnim.targetXPcts.slice();
                playSmoothAddSegment(gradedMets, prevCurXPcts, prevCurMinY, prevCurMaxY, prevTrailP, prevTrailingFade, prevCurSgpa, prevCurCgpa);
            } else if (trendOpen && !trAnim.wasOpen) {
                cancelMorphAnim();
                trAnim.curSgpa = nextTargetSgpa.slice();
                trAnim.curCgpa = nextTargetCgpa.slice();
                trAnim.curMinY = nextBounds.minY;
                trAnim.curMaxY = nextBounds.maxY;
                paintGeometry(gradedMets);
                playCascadeOpen(gradedMets);
            } else if (!trendOpen && trAnim.wasOpen) {
                cancelDrawAnim();
                if (valuesChanged) morphTrendTo(gradedMets, prevTargetSgpa);
                else paintGeometry(gradedMets);
            } else if (valuesChanged) {
                morphTrendTo(gradedMets, prevTargetSgpa);
            } else {
                paintGeometry(gradedMets);
            }
        }

        // Update active node/label states & right-side cumulative delta/subtitle
        if (!(topologyChanged && trendOpen && prevKey !== null && prevCount === gradedMets.length + 1 && prevKey.startsWith(gradedKey + ','))) {
            syncMetaAndActive();
        }

        trAnim.wasOpen = trendOpen;

        // Update semester header surgically so .ff-letter-dock-btn stays mounted
        semTitleEl.textContent = sem.name;
        syncWrappedReadyBadge();

        const numSimSgpa = parseNumGpa(sem.sgpa);
        const numBaseSgpa = parseNumGpa(baseSem.sgpa);
        const numSimCgpa = parseNumGpa(sem.cgpa);
        const numBaseCgpa = parseNumGpa(baseSem.cgpa);
        const priorGraded = gradedMets.filter(g => g.idx < currentSemesterIndex);
        const prevGraded = priorGraded.length > 0 ? priorGraded[priorGraded.length - 1] : null;

        if (numSimSgpa !== null && prevGraded) {
            const sd = numSimSgpa - prevGraded.sgpa;
            if (Math.abs(sd) >= 0.005) {
                const up = sd > 0;
                semDeltaSlot.innerHTML = `<span class="ff-tr-delta-pill ${up ? 'is-up' : 'is-down'}">${up ? '&#9650; +' : '&#9660; '}${sd.toFixed(2)} vs ${esc(prevGraded.m.name)}</span>`;
            } else {
                semDeltaSlot.innerHTML = '';
            }
        } else {
            semDeltaSlot.innerHTML = '';
        }

        crStatsEl.innerHTML =
            `<span class="ff-sem-cr-item" title="Semester Credit Hours: ${sem.semCrHrs}">Semester Cr: <strong>${sem.semCrHrs}</strong></span>` +
            `<span class="ff-sem-cr-item" title="Total Credit Hours: ${sem.cumCrHrs} Attempted | ${sem.cumEarnedCrHrs} Earned">Total Cr: <strong>${sem.cumCrHrs}</strong></span>`;

        sgpaValEl.textContent = sem.sgpa;
        cgpaValEl.textContent = sem.cgpa;

        const isSgpaProjected = numBaseSgpa === null && numSimSgpa !== null;
        const isCgpaProjected = numBaseCgpa === null && numSimCgpa !== null;
        const sgpaDiff = (numSimSgpa !== null && numBaseSgpa !== null) ? (numSimSgpa - numBaseSgpa) : 0;
        const cgpaDiff = (numSimCgpa !== null && numBaseCgpa !== null) ? (numSimCgpa - numBaseCgpa) : 0;

        sgpaRingEl.classList.toggle('ff-ring-sim-proj', isSgpaProjected);
        sgpaRingEl.classList.toggle('ff-ring-sim-up', !isSgpaProjected && sgpaDiff >= 0.005);
        sgpaRingEl.classList.toggle('ff-ring-sim-down', !isSgpaProjected && sgpaDiff <= -0.005);
        if (isSgpaProjected) {
            sgpaDeltaEl.innerHTML = `<span class="ff-tr-delta-pill is-proj">Est.</span>`;
        } else if (Math.abs(sgpaDiff) >= 0.005) {
            const up = sgpaDiff > 0;
            sgpaDeltaEl.innerHTML = `<span class="ff-tr-delta-pill ${up ? 'is-up' : 'is-down'}">${up ? '+' : ''}${sgpaDiff.toFixed(2)}</span>`;
        } else {
            sgpaDeltaEl.innerHTML = '';
        }

        cgpaRingEl.classList.toggle('ff-ring-sim-proj', isCgpaProjected);
        cgpaRingEl.classList.toggle('ff-ring-sim-up', !isCgpaProjected && cgpaDiff >= 0.005);
        cgpaRingEl.classList.toggle('ff-ring-sim-down', !isCgpaProjected && cgpaDiff <= -0.005);
        if (isCgpaProjected) {
            cgpaDeltaEl.innerHTML = `<span class="ff-tr-delta-pill is-proj">Est.</span>`;
        } else if (Math.abs(cgpaDiff) >= 0.005) {
            const up = cgpaDiff > 0;
            cgpaDeltaEl.innerHTML = `<span class="ff-tr-delta-pill ${up ? 'is-up' : 'is-down'}">${up ? '+' : ''}${cgpaDiff.toFixed(2)}</span>`;
        } else {
            cgpaDeltaEl.innerHTML = '';
        }

        // Update whisper-quiet inline toolbar (contextual Predict from Marks on in-progress terms)
        const filterPillsHtml = buildFilterPillsHtml(sem);
        const hasUngradedCourses = (baseSem.courses || []).some(isUngradedTranscriptCourse);
        const hasMarksForSem = Object.keys(marksMeta).some(k => k.startsWith(`${currentSemesterIndex}:`));
        const marksBtnLabel = isFetchingMarks ? 'Fetching…' : (hasMarksForSem ? 'Sync Marks' : 'Predict from Marks');
        const marksBtnHtml = hasUngradedCourses
            ? `<button type="button" class="ff-tr-marks-btn${isFetchingMarks ? ' is-loading' : ''}" data-fetch-marks="1"${isFetchingMarks ? ' disabled' : ''} title="Pull live predicted grades from your Marks tab">` +
                  `<svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"></polyline><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"></path></svg>` +
                  `<span>${marksBtnLabel}</span>` +
              `</button>`
            : '';

        const actionsHtml =
            (fetchStatusMsg ? `<span class="ff-tr-fetch-note">${esc(fetchStatusMsg)}</span>` : '') +
            marksBtnHtml +
            (gradeFilter !== 'ALL' ? `<button type="button" class="ff-tr-reset-btn" data-clear-filter="1">Clear</button>` : '') +
            (simCount > 0 ? `<span class="ff-tr-sim-tag">What-If &middot; ${simCount} changed</span><button type="button" class="ff-tr-reset-btn" data-reset-sim="1">Reset</button>` : '');

        const isToolbarEmpty = !filterPillsHtml && !actionsHtml;
        toolbarEl.classList.toggle('is-empty', isToolbarEmpty);
        toolbarEl.innerHTML = isToolbarEmpty ? '' : `${filterPillsHtml || '<span></span>'}<div class="ff-tr-sim-actions">${actionsHtml}</div>`;

        toolbarEl.querySelectorAll('[data-filter]').forEach(btn => {
            btn.addEventListener('click', () => {
                const f = btn.getAttribute('data-filter');
                gradeFilter = (gradeFilter === f && f !== 'ALL') ? 'ALL' : f;
                openPopoverKey = null;
                updateView();
            });
        });
        const fetchMarksBtn = toolbarEl.querySelector('[data-fetch-marks]');
        if (fetchMarksBtn) {
            fetchMarksBtn.addEventListener('click', async () => {
                if (isFetchingMarks) return;
                isFetchingMarks = true;
                fetchStatusMsg = '';
                openPopoverKey = null;
                const reqSeq = ++fetchSeq;
                const targetIdx = currentSemesterIndex;
                updateView();

                const res = await fetchMarksForTranscriptSemester(semesters[targetIdx].name, { forceLive: hasMarksForSem });
                if (reqSeq !== fetchSeq) return;
                isFetchingMarks = false;

                if (!res || !res.ok) {
                    const r = res && res.reason;
                    fetchStatusMsg = r === 'auth'
                        ? 'Session expired — reload Flex'
                        : r === 'timeout'
                            ? 'Flex timed out — try again'
                            : r === 'network'
                                ? 'Could not reach Flex — try again'
                                : 'No marks found for this term';
                    updateView();
                    return;
                }

                if (!_ffGradingSchemesLoaded) {
                    await new Promise(resolve => _ffLoadGradingSchemes(resolve));
                }
                const mapped = mapMarksDataToTranscriptOverrides(semesters[targetIdx], targetIdx, res.marksData);
                const semPrefix = `${targetIdx}:`;
                Object.keys(marksMeta).forEach(k => {
                    if (k.startsWith(semPrefix)) delete marksMeta[k];
                });
                Object.keys(overrides).forEach(k => {
                    if (k.startsWith(semPrefix)) {
                        const cIdx = parseInt(k.split(':')[1], 10);
                        const bc = semesters[targetIdx].courses[cIdx];
                        if (bc && isUngradedTranscriptCourse(bc)) delete overrides[k];
                    }
                });
                Object.assign(overrides, mapped.overridesMap);
                Object.assign(marksMeta, mapped.marksMetaMap);

                const fallbackNote = res.source === 'archive-fallback' ? ' · saved Marks' : '';
                if (mapped.matchedCount === 0) {
                    fetchStatusMsg = 'No graded assessments on Marks yet';
                } else if (mapped.skippedUngradedCount > 0) {
                    fetchStatusMsg = `${mapped.matchedCount} of ${mapped.totalUngradedCourses} from Marks · ${mapped.skippedUngradedCount} ungraded${fallbackNote}`;
                } else {
                    fetchStatusMsg = `${mapped.matchedCount} predicted from Marks${fallbackNote}`;
                }
                updateView();
            });
        }
        const clearFilterBtn = toolbarEl.querySelector('[data-clear-filter]');
        if (clearFilterBtn) {
            clearFilterBtn.addEventListener('click', () => {
                gradeFilter = 'ALL';
                openPopoverKey = null;
                updateView();
            });
        }
        const resetSimBtn = toolbarEl.querySelector('[data-reset-sim]');
        if (resetSimBtn) {
            resetSimBtn.addEventListener('click', () => {
                Object.keys(overrides).forEach(k => delete overrides[k]);
                Object.keys(marksMeta).forEach(k => delete marksMeta[k]);
                fetchStatusMsg = '';
                openPopoverKey = null;
                updateView();
            });
        }

        // Render 2-Column Bento Course Grid
        bentoGrid.innerHTML = '';
        sem.courses.forEach((c, cIdx) => {
            const baseCourse = baseSem.courses[cIdx] || c;
            const key = `${currentSemesterIndex}:${cIdx}`;
            const cr = parseFloat(c.crhrs) || 0;
            const pts = parseFloat(c.points) || 0;
            const gs = gradeStyle(c.grade);
            const tier = getGradeTierKey(c.grade);
            const simulatable = isSimulatableTranscriptCourse(baseCourse);
            const isPopOpen = simulatable && openPopoverKey === key;
            const grp = trGradeGroup(c.grade);
            const isDimmed = gradeFilter !== 'ALL' && grp !== gradeFilter;

            const weightPct = (cr > 0 && sem.gpaCrHrs > 0 && isGpaGrade(c.grade, c.remarks, c.type, c))
                ? ((cr / sem.gpaCrHrs) * 100).toFixed(1) + '% weight'
                : '';
            const contribPts = (cr > 0 && sem.gpaCrHrs > 0 && isGpaGrade(c.grade, c.remarks, c.type, c) && pts >= 0)
                ? '+' + ((pts * cr) / sem.gpaCrHrs).toFixed(3) + ' pts'
                : '';

            const gpaText = isGpaGrade(c.grade, c.remarks, c.type, c)
                ? pts.toFixed(2) + ' <span class="ff-subject-gpa-unit">GPA</span>'
                : '<span class="ff-subject-gpa-na">N/A</span>';

            const labBadgeHtml = isLabCourse(baseCourse)
                ? '<span class="ff-tr-lab-pill">Lab</span>'
                : '';

            let repeatBadgeHtml = '';
            if (baseCourse._isRepeat) {
                const repLabel = baseCourse._repeatCount > 1 ? `Repeat &times;${baseCourse._repeatCount}` : 'Repeat';
                const repTitle = (baseCourse._prevGrade && baseCourse._prevSemName)
                    ? `Repeated course — replaces ${baseCourse._prevGrade} in ${baseCourse._prevSemName} in CGPA`
                    : 'Repeated course — latest grade replaces earlier attempt in CGPA';
                repeatBadgeHtml = `<span class="ff-repeat-pill ff-tr-repeat-inline" title="${esc(repTitle)}">${repLabel}</span>`;
            }

            const badgeHtml = simulatable
                ? `<button type="button" class="ff-tr-grade-btn ff-grade-badge" data-grade-tier="${tier}" data-open-pop="${key}" aria-expanded="${isPopOpen ? 'true' : 'false'}" aria-label="Grade ${esc(c.grade)} for ${esc(c.name)}. Click to simulate." title="Click to simulate a different grade" style="background:${gs.bg};border-color:${gs.border};color:${gs.text}">` +
                      `<span>${esc(c.grade || '—')}</span>` +
                      `<svg class="ff-tr-caret" aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"></polyline></svg>` +
                  `</button>`
                : `<div class="ff-tr-grade-static ff-grade-badge" data-grade-tier="${tier}" title="Non-GPA grade — excluded from SGPA/CGPA simulation" style="background:${gs.bg};border-color:${gs.border};color:${gs.text}">${esc(c.grade || '—')}</div>`;

            let footerLeftHtml = '';
            if (c._isSimulated && c._origWasUngraded) {
                const meta = marksMeta[key];
                const curUpper = String(c.grade || '').trim().toUpperCase();
                const origDisp = esc(c._origGrade || 'I');
                const isFromMarksUnchanged = Boolean(meta && meta.predictedGrade === curUpper);
                if (isFromMarksUnchanged) {
                    footerLeftHtml =
                        `<div class="ff-tr-sim-diff">` +
                            `<span class="ff-tr-marks-pill" title="${meta.gradedWeight.toFixed(1)}% weight graded on Marks tab">Marks ${meta.pct.toFixed(1)}%</span>` +
                            `<span class="ff-tr-orig-to-sim">${origDisp} &rarr; ${esc(c.grade)}</span>` +
                        `</div>`;
                } else {
                    const marksTip = meta ? ` title="Marks tab currently at ${meta.pct.toFixed(1)}% (${esc(meta.predictedGrade)})"` : '';
                    footerLeftHtml =
                        `<div class="ff-tr-sim-diff">` +
                            `<span class="ff-tr-orig-to-sim"${marksTip}>${origDisp} &rarr; ${esc(c.grade)}</span>` +
                            (contribPts ? `<span class="ff-tr-dot">&bull;</span><span class="ff-tr-contrib">${contribPts}</span>` : '') +
                        `</div>`;
                }
            } else if (c._isSimulated) {
                const courseSgpaDiff = sem.gpaCrHrs > 0 ? ((pts - (c._origPts || 0)) * cr) / sem.gpaCrHrs : 0;
                const up = courseSgpaDiff >= 0;
                const supersededHtml = baseCourse._supersededBySem
                    ? `<span class="ff-tr-superseded" title="This attempt was later repeated in ${esc(baseCourse._supersededBySem)}; later attempt governs final CGPA">Replaced in ${esc(baseCourse._supersededBySem)}</span>`
                    : '';
                footerLeftHtml =
                    `<div class="ff-tr-sim-diff">` +
                        `<span class="ff-tr-orig-to-sim">${esc(c._origGrade)} &rarr; ${esc(c.grade)}</span>` +
                        `<span class="ff-tr-delta-pill ${up ? 'is-up' : 'is-down'}">${up ? '+' : ''}${courseSgpaDiff.toFixed(3)} SGPA</span>` +
                        supersededHtml +
                    `</div>`;
            } else if (weightPct) {
                footerLeftHtml =
                    `<div class="ff-tr-card-stats">` +
                        `<span class="ff-tr-weight">${weightPct}</span>` +
                        (contribPts ? `<span class="ff-tr-dot">&bull;</span><span class="ff-tr-contrib">${contribPts}</span>` : '') +
                    `</div>`;
            } else {
                footerLeftHtml = `<span class="ff-tr-nongpa-note">${isUngradedTranscriptCourse(baseCourse) ? 'In progress' : (isNonCreditCourse(baseCourse) ? 'Non-credit course' : 'Excluded from GPA')}</span>`;
            }

            let popoverHtml = '';
            if (isPopOpen) {
                const origUpper = String(baseCourse.grade || '').trim().toUpperCase();
                const origLabel = baseCourse.grade || 'I';
                const curUpper = String(c.grade || '').trim().toUpperCase();
                const optsHtml = GPA_TIERS.map(t => {
                    const isSel = t.label === curUpper;
                    const isOrig = t.label === origUpper;
                    const cls = `ff-tr-pop-opt${isSel ? ' is-selected' : ''}${isOrig ? ' is-original' : ''}`;
                    return `<button type="button" class="${cls}" data-pick-key="${key}" data-pick-grade="${esc(t.label)}" title="${isOrig ? 'Original grade' : 'Simulate ' + esc(t.label)}">` +
                        `<span>${esc(t.label)}</span>` +
                        `<span class="ff-tr-pop-pts">${t.gpa.toFixed(2)}</span>` +
                        `</button>`;
                }).join('');

                popoverHtml =
                    `<div class="ff-tr-grade-popover" role="dialog" aria-label="Simulate grade for ${esc(c.name)}">` +
                        `<div class="ff-tr-pop-head">` +
                            `<strong>What-If Grade</strong>` +
                            `<span>Actual: <strong>${esc(origLabel)}</strong></span>` +
                        `</div>` +
                        `<div class="ff-tr-pop-grid">${optsHtml}</div>` +
                        (c._isSimulated ? `<button type="button" class="ff-tr-reset-btn ff-tr-pop-restore" data-restore-key="${key}">Restore ${esc(origLabel)}</button>` : '') +
                    `</div>`;
            }

            const card = document.createElement('article');
            card.className = 'ff-tr-card' +
                (c._isSimulated ? ' is-simulated' : '') +
                (isDimmed ? ' is-dimmed' : '') +
                (isPopOpen ? ' is-popover-open' : '');
            card.setAttribute('data-grade-tier', tier);
            card.innerHTML =
                `<div class="ff-tr-card-top">` +
                    `<div class="ff-tr-card-main">` +
                        `<div class="ff-tr-card-title">${esc(c.name)}</div>` +
                        `<div class="ff-tr-card-meta">` +
                            `<span>${esc(c.code)} &middot; ${cr} Cr</span>` +
                            labBadgeHtml +
                            repeatBadgeHtml +
                        `</div>` +
                    `</div>` +
                    badgeHtml +
                `</div>` +
                `<div class="ff-tr-card-footer">` +
                    footerLeftHtml +
                    `<span class="ff-subject-gpa">${gpaText}</span>` +
                `</div>` +
                popoverHtml;

            bentoGrid.appendChild(card);
        });

        // Wire What-If badge & popover interactions
        bentoGrid.querySelectorAll('[data-open-pop]').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const key = btn.getAttribute('data-open-pop');
                openPopoverKey = openPopoverKey === key ? null : key;
                updateView();
            });
        });
        bentoGrid.querySelectorAll('.ff-tr-grade-popover').forEach(pop => {
            pop.addEventListener('click', (e) => e.stopPropagation());
        });
        bentoGrid.querySelectorAll('[data-pick-key]').forEach(btn => {
            btn.addEventListener('click', () => {
                const key = btn.getAttribute('data-pick-key');
                const grade = btn.getAttribute('data-pick-grade');
                const parts = key.split(':');
                const sIdx = parseInt(parts[0], 10);
                const cIdx = parseInt(parts[1], 10);
                const baseCourse = semesters[sIdx] && semesters[sIdx].courses && semesters[sIdx].courses[cIdx];
                if (baseCourse && String(baseCourse.grade || '').trim().toUpperCase() === grade) {
                    delete overrides[key];
                    delete marksMeta[key];
                } else {
                    overrides[key] = grade;
                }
                openPopoverKey = null;
                updateView();
            });
        });
        bentoGrid.querySelectorAll('[data-restore-key]').forEach(btn => {
            btn.addEventListener('click', () => {
                const key = btn.getAttribute('data-restore-key');
                delete overrides[key];
                delete marksMeta[key];
                openPopoverKey = null;
                updateView();
            });
        });

        // Flip open What-If popover upward when near bottom of card or viewport
        const activePop = bentoGrid.querySelector('.ff-tr-grade-popover');
        if (activePop) {
            const popRect = activePop.getBoundingClientRect();
            const cardRect = mainCard.getBoundingClientRect();
            const overflowsDown = popRect.bottom > Math.min(window.innerHeight - 12, cardRect.bottom - 4);
            if (overflowsDown && popRect.top > 120) {
                activePop.classList.add('is-above');
            }
        }

        // Attach celebratory transcript letter only when semester changes (avoids flickering on simulation)
        if (window.ffAttachTranscriptLetter && lastLetterSemIdx !== currentSemesterIndex) {
            lastLetterSemIdx = currentSemesterIndex;
            window.ffAttachTranscriptLetter(mainCard, semesters[currentSemesterIndex]);
        }
    }

    function onDocClick() {
        if (openPopoverKey) {
            openPopoverKey = null;
            updateView();
        }
    }
    function onDocKeydown(e) {
        if (e.key === 'Escape' && openPopoverKey) {
            openPopoverKey = null;
            updateView();
        }
    }
    document.addEventListener('click', onDocClick);
    document.addEventListener('keydown', onDocKeydown);
    _ffTranscriptCleanup = () => {
        cancelAllTrendAnims();
        document.removeEventListener('click', onDocClick);
        document.removeEventListener('keydown', onDocKeydown);
    };

    root.appendChild(tabsBar);
    root.appendChild(drawerShell);
    root.appendChild(mainCard);

    // Select the last semester by default (most recent)
    if (semesters.length > 0) {
        updateView();
    }
}
window.renderMarksDashboard = renderMarksDashboard;
window.renderTranscriptDashboard = renderTranscriptDashboard;
window.ffRunTranscript = () => { if (typeof runTranscript === 'function') runTranscript(); };
window.ffTearDownTranscript = function() {
    if (typeof _ffTranscriptCleanup === 'function') {
        _ffTranscriptCleanup();
        _ffTranscriptCleanup = null;
    }
};

// ══════════════════════════════════════════════════════════════════════════
// 6. TUTORIAL ENGINE
// ══════════════════════════════════════════════════════════════════════════

window.ffRunTutorial = function() {
    if (document.getElementById('ff-tutorial-overlay')) return;

    const overlay = document.createElement('div');
    overlay.id = 'ff-tutorial-overlay';
    overlay.style.cssText = 'position: fixed; top: 0; left: 0; width: 100vw; height: 100vh; background: rgba(0, 0, 0, 0.85); z-index: 100000; pointer-events: all; transition: opacity 0.3s ease; opacity: 0;';
    document.body.appendChild(overlay);
    if (document.activeElement && document.activeElement.closest && document.activeElement.closest('.ff-course-tabs')) {
        document.activeElement.blur();
    }

    const steps = [];
    
    // Step 1: Updates Popover
    const updatesTrigger = document.getElementById('ff-updates-trigger-btn') || document.querySelector('.ff-updates-drawer');
    if (updatesTrigger) {
        steps.push({
            el: updatesTrigger,
            title: 'Smart Notifications',
            text: 'Click here to inspect all newly uploaded marks. You never have to click through courses to find what was just graded—every change is listed right here!',
            pos: 'bottom'
        });
    }

    // Step 2: Sync Marks
    const syncBtn = document.getElementById('ff-sync-marks-btn');
    if (syncBtn) {
        steps.push({
            el: syncBtn,
            title: 'Live Sync Engine',
            text: 'Because the original portal requires a full page reload to fetch new marks, click this to magically beam the latest marks straight from the server to your dashboard without refreshing!',
            pos: 'bottom'
        });
    }

    // Step 3: GPA Planner
    let gpaSidebar = document.getElementById('ff-gpa-sidebar');
    if (gpaSidebar && typeof _gpaSidebarOpen !== 'undefined' && _gpaSidebarOpen) {
        steps.push({
            el: gpaSidebar,
            title: 'GPA Planner Dashboard',
            text: 'Here is your interactive GPA sandbox. You can project your final grades and instantly see how many points each course contributes to your SGPA!',
            pos: 'left'
        });
    } else {
        const gpaBtn = document.getElementById('ff-gpa-planner-btn');
        if (gpaBtn) {
            steps.push({
                el: gpaBtn,
                title: 'GPA Planner',
                text: 'Click here to open your interactive GPA sandbox. You can project your final grades and instantly see how many points each course contributes to your SGPA!',
                pos: 'bottom'
            });
        }
    }

    const isPanelElementVisible = (el) => {
        if (!el || !el.isConnected) return false;
        const style = window.getComputedStyle(el);
        return style.display !== 'none' && style.visibility !== 'hidden' && el.getClientRects().length > 0;
    };

    const tabs = Array.from(document.querySelectorAll('#ff-root .ff-course-tabs .ff-tab'));
    const activeTabIdx = tabs.findIndex(t => t.classList.contains('active'));
    const panels = Array.from(document.querySelectorAll('#ff-root .ff-course-panel'));
    const tabMatchedPanel = (activeTabIdx >= 0 && panels[activeTabIdx]) ? panels[activeTabIdx] : null;
    const activePanel = isPanelElementVisible(tabMatchedPanel)
        ? tabMatchedPanel
        : (panels.find(isPanelElementVisible) || tabMatchedPanel || panels[0] || null);

    // Step 4: Progress Bar
    const progCard = activePanel ? activePanel.querySelector('.ff-progress-card') : null;
    if (isPanelElementVisible(progCard)) {
        steps.push({
            el: progCard,
            title: 'Your Overall Performance',
            text: 'This stylish progress bar gives you a complete overview of your performance at a glance. It dynamically calculates your current standing based on uploaded marks.',
            pos: 'bottom'
        });
    }

    // Step 5: Target Grade Toggle
    const targetRow = activePanel ? activePanel.querySelector('.ff-gpa-row') : null;
    if (isPanelElementVisible(targetRow)) {
        steps.push({
            el: targetRow,
            title: 'Target Grade Calculator',
            text: 'Want an A? Click here to change your Target Grade. ReFlex will instantly calculate exactly what you need to score on your remaining assessments to achieve it!',
            pos: 'bottom'
        });
    }

    // Step 6: Marks Card
    const catCard = activePanel ? activePanel.querySelector('.ff-card') : null;
    if (isPanelElementVisible(catCard)) {
        steps.push({
            el: catCard,
            title: 'Interactive Marks Cards',
            text: 'These stylized cards beautifully display your assignments. Try clicking "My Score" or "Class Average" to instantly toggle your view between raw Marks and Weightage!',
            pos: 'top'
        });
    }

    // Step 7: Topbar Controls & Extension Popup
    const topbarControls = document.getElementById('ff-topbar-controls');
    if (topbarControls) {
        steps.push({
            el: topbarControls,
            title: 'Controls & Extension Menu',
            text: 'Use these topbar switches to toggle ReFlex UI or Light/Dark mode. Open the ReFlex toolbar icon for Email Notifications, Auto Sign-In, feedback, and tutorial replay!',
            pos: 'bottom'
        });
    }

    if (steps.length === 0) {
        try {
            chrome.storage.local.set({ ff_tutorial_v2_status: 'completed' });
        } catch (e) {
            console.warn('ReFlex: Tutorial completion save skipped (Extension context invalidated).');
        }
        overlay.remove();
        return;
    }

    let currentStep = 0;
    
    const tooltip = document.createElement('div');
    tooltip.className = 'ff-tutorial-tooltip';
    tooltip.style.cssText = 'position: absolute; width: 320px; z-index: 100002; opacity: 0; transform: translateY(10px); pointer-events: all;';

    const tooltipTitle = document.createElement('h3');
    tooltipTitle.className = 'ff-tutorial-title';

    const tooltipText = document.createElement('p');
    tooltipText.className = 'ff-tutorial-text';

    const tooltipFooter = document.createElement('div');
    tooltipFooter.className = 'ff-tutorial-footer';

    const tooltipCounter = document.createElement('span');
    tooltipCounter.className = 'ff-tutorial-counter';

    const tooltipBtns = document.createElement('div');
    tooltipBtns.className = 'ff-tutorial-btns';

    const skipBtn = document.createElement('button');
    skipBtn.type = 'button';
    skipBtn.className = 'ff-tutorial-skip';
    skipBtn.textContent = 'Skip';

    const nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'ff-tutorial-next';
    nextBtn.textContent = 'Next';
    
    tooltipBtns.appendChild(skipBtn);
    tooltipBtns.appendChild(nextBtn);
    tooltipFooter.appendChild(tooltipCounter);
    tooltipFooter.appendChild(tooltipBtns);
    
    tooltip.appendChild(tooltipTitle);
    tooltip.appendChild(tooltipText);
    tooltip.appendChild(tooltipFooter);
    document.body.appendChild(tooltip);

    let activeEl = null;
    let activeOrigZ = '';
    let activeOrigPos = '';
    let activeOrigShadow = '';
    let activeOrigRadius = '';
    let elevatedHeader = null;
    let elevatedHeaderOrigZ = '';

    function restoreActiveStyles() {
        if (activeEl) {
            activeEl.style.zIndex = activeOrigZ;
            activeEl.style.position = activeOrigPos;
            activeEl.style.boxShadow = activeOrigShadow;
            activeEl.style.borderRadius = activeOrigRadius;
        }
        if (elevatedHeader) {
            elevatedHeader.style.zIndex = elevatedHeaderOrigZ;
            elevatedHeader = null;
            elevatedHeaderOrigZ = '';
        }
    }

    const tutorialInterval = setInterval(() => {
        if (!activeEl) return;
        if (!activeEl.isConnected) {
            cleanup(true);
            return;
        }
        
        // Dynamically hot-swap activeEl for GPA Planner if user toggles it during the tutorial
        const currentTitle = steps[currentStep]?.title;
        if (currentTitle === 'GPA Planner' || currentTitle === 'GPA Planner Dashboard') {
            const isSidebarOpen = typeof _gpaSidebarOpen !== 'undefined' && _gpaSidebarOpen;
            const targetId = isSidebarOpen ? 'ff-gpa-sidebar' : 'ff-gpa-planner-btn';
            const expectedEl = document.getElementById(targetId);
            
            if (expectedEl && activeEl !== expectedEl) {
                activeEl.style.zIndex = activeOrigZ;
                activeEl.style.position = activeOrigPos;
                
                activeEl = expectedEl;
                activeOrigZ = activeEl.style.zIndex;
                activeOrigPos = activeEl.style.position;
                
                const compPos = window.getComputedStyle(activeEl).position;
                if (compPos === 'static') activeEl.style.position = 'relative';
                activeEl.style.zIndex = '100001';
                
                steps[currentStep].el = activeEl;
                steps[currentStep].pos = isSidebarOpen ? 'left' : 'bottom';
                steps[currentStep].title = isSidebarOpen ? 'GPA Planner Dashboard' : 'GPA Planner';
                steps[currentStep].text = isSidebarOpen ? 'Here is your interactive GPA sandbox. You can project your final grades and instantly see how many points each course contributes to your SGPA!' : 'Click here to open your interactive GPA sandbox. You can project your final grades and instantly see how many points each course contributes to your SGPA!';
                tooltipTitle.textContent = steps[currentStep].title;
                tooltipText.textContent = steps[currentStep].text;
            }
        }
        
        positionTooltip(steps[currentStep]);
    }, 50);

    function renderStep() {
        restoreActiveStyles();

        if (currentStep >= steps.length) {
            closeActiveCustomSelect(false);
            const openUpdates = document.querySelector('.ff-updates-drawer.open');
            if (openUpdates) {
                openUpdates.classList.remove('open');
                const trig = document.getElementById('ff-updates-trigger-btn');
                if (trig) {
                    trig.classList.remove('open');
                    trig.setAttribute('aria-expanded', 'false');
                }
            }
            cleanup();
            return;
        }

        const step = steps[currentStep];
        closeActiveCustomSelect(false);
        if (step.title !== 'GPA Planner' && step.title !== 'GPA Planner Dashboard' && _gpaSidebarOpen && window.ffCloseGpaPlanner) {
            window.ffCloseGpaPlanner(false);
        }
        if (step.title !== 'Smart Notifications') {
            const openUpdates = document.querySelector('.ff-updates-drawer.open');
            if (openUpdates) {
                openUpdates.classList.remove('open');
                const trig = document.getElementById('ff-updates-trigger-btn');
                if (trig) {
                    trig.classList.remove('open');
                    trig.setAttribute('aria-expanded', 'false');
                }
            }
        }
        activeEl = step.el;
        
        activeOrigZ = activeEl.style.zIndex;
        activeOrigPos = activeEl.style.position;
        activeOrigShadow = activeEl.style.boxShadow;
        activeOrigRadius = activeEl.style.borderRadius;
        const compPos = window.getComputedStyle(activeEl).position;
        if (compPos === 'static') activeEl.style.position = 'relative';
        activeEl.style.zIndex = '100001';

        if (activeEl.id === 'ff-topbar-controls') {
            const hdr = activeEl.closest('#m_header, .m-header');
            if (hdr) {
                elevatedHeader = hdr;
                elevatedHeaderOrigZ = hdr.style.zIndex;
                hdr.style.zIndex = '100001';
            }
            const isDark = document.documentElement.classList.contains('ff-dark');
            const ringColor = isDark ? 'rgba(56, 189, 248, 0.9)' : 'rgba(37, 99, 235, 0.9)';
            const glowColor = isDark ? 'rgba(56, 189, 248, 0.32)' : 'rgba(37, 99, 235, 0.25)';
            activeEl.style.borderRadius = '9999px';
            activeEl.style.boxShadow = `0 0 0 3px ${ringColor}, 0 0 18px ${glowColor}`;
        }
        
        activeEl.scrollIntoView({ behavior: 'smooth', block: 'center' });

        tooltipTitle.textContent = step.title;
        tooltipText.textContent = step.text;
        tooltipCounter.textContent = `${currentStep + 1} of ${steps.length}`;
        nextBtn.textContent = currentStep === steps.length - 1 ? 'Finish' : 'Next';

        positionTooltip(step);
        
        if (currentStep === 0) {
            setTimeout(() => {
                overlay.style.opacity = '1';
                tooltip.style.opacity = '1';
                tooltip.style.transform = 'translateY(0)';
            }, 50);
        }
    }

    function positionTooltip(step) {
        if (!activeEl) return;
        const rect = activeEl.getBoundingClientRect();
        const tooltipRect = tooltip.getBoundingClientRect();
        let top = 0;
        let left = rect.left;
        
        let offsetY = step.offsetY || 0;
        
        if (step.pos === 'bottom') {
            top = rect.bottom + 15 + offsetY;
            if (top + (tooltipRect.height || 150) > window.innerHeight) top = rect.top - (tooltipRect.height || 150) - 15 - offsetY;
        } else if (step.pos === 'left') {
            top = rect.top + (rect.height / 2) - ((tooltipRect.height || 150) / 2);
            left = rect.left - 340 - offsetY;
            if (left < 20) left = rect.right + 15 + offsetY;
        } else if (step.pos === 'right') {
            top = rect.top + (rect.height / 2) - ((tooltipRect.height || 150) / 2);
            left = rect.right + 15 + offsetY;
            if (left + 320 > window.innerWidth) left = rect.left - 340 - offsetY;
        } else {
            top = rect.top - (tooltipRect.height || 150) - 15 - offsetY;
            if (top < 0) top = rect.bottom + 15 + offsetY;
        }
        
        const tipW = tooltipRect.width || 320;
        const tipH = tooltipRect.height || 180;
        const maxTop = Math.max(16, window.innerHeight - tipH - 16);
        const maxLeft = Math.max(16, window.innerWidth - tipW - 16);
        top = Math.max(16, Math.min(top, maxTop));
        left = Math.max(16, Math.min(left, maxLeft));

        tooltip.style.top = `${top + window.scrollY}px`;
        tooltip.style.left = `${left + window.scrollX}px`;
    }

    const resizeHandler = () => {
        if (activeEl) positionTooltip(steps[currentStep]);
    };
    window.addEventListener('resize', resizeHandler);

    const tutorialKeyHandler = (e) => {
        if (e.key === 'Escape') {
            e.preventDefault();
            cleanup(false);
        }
    };
    document.addEventListener('keydown', tutorialKeyHandler);

    overlay.addEventListener('click', (e) => {
        if (e.target === overlay) cleanup(false);
    });

    let isCleanedUp = false;
    function cleanup(immediate = false) {
        if (isCleanedUp) return;
        isCleanedUp = true;
        clearInterval(tutorialInterval);
        window.removeEventListener('resize', resizeHandler);
        document.removeEventListener('keydown', tutorialKeyHandler);
        if (window.ffTearDownTutorial === forceTeardown) {
            window.ffTearDownTutorial = null;
        }
        restoreActiveStyles();
        if (immediate) {
            overlay.remove();
            tooltip.remove();
            return;
        }
        overlay.style.opacity = '0';
        tooltip.style.opacity = '0';
        tooltip.style.transform = 'translateY(10px)';
        setTimeout(() => {
            overlay.remove();
            tooltip.remove();
        }, 300);
        try {
            chrome.storage.local.set({ ff_tutorial_v2_status: 'completed' });
        } catch (e) {
            console.warn('ReFlex: Tutorial completion save skipped (Extension context invalidated).');
        }
    }

    function forceTeardown() {
        cleanup(true);
    }
    window.ffTearDownTutorial = forceTeardown;

    nextBtn.onclick = () => {
        currentStep++;
        renderStep();
    };

    skipBtn.onclick = () => cleanup(false);

    renderStep();
};

    let _watchStarted = false;
    function startWatch() {
        if (_watchStarted || typeof window.ffWatch !== 'function') return;
        _watchStarted = true;
        window.ffWatch();
    }
    
    function ensureEdgeFontsInjected() {
        try {
            if (!/\b(Edg|Firefox)\//.test(navigator.userAgent || '')) return;
            if (document.getElementById('ff-edge-fonts')) return;
            if (typeof chrome === 'undefined' || !chrome.runtime || typeof chrome.runtime.getURL !== 'function') return;
            const style = document.createElement('style');
            style.id = 'ff-edge-fonts';
            style.textContent = [
                `@font-face { font-family: 'Inter'; font-style: normal; font-weight: 400; font-display: swap; src: url('${chrome.runtime.getURL('assets/fonts/Inter-Regular.woff2')}') format('woff2'); }`,
                `@font-face { font-family: 'Inter'; font-style: normal; font-weight: 500; font-display: swap; src: url('${chrome.runtime.getURL('assets/fonts/Inter-Medium.woff2')}') format('woff2'); }`,
                `@font-face { font-family: 'Inter'; font-style: normal; font-weight: 600; font-display: swap; src: url('${chrome.runtime.getURL('assets/fonts/Inter-SemiBold.woff2')}') format('woff2'); }`,
                `@font-face { font-family: 'Inter'; font-style: normal; font-weight: 700; font-display: swap; src: url('${chrome.runtime.getURL('assets/fonts/Inter-Bold.woff2')}') format('woff2'); }`
            ].join('\n');
            const target = document.head || document.documentElement || document.body;
            if (target) target.appendChild(style);
        } catch (e) {}
    }

    function initReFlex() {
        if (window.ffIsCloudflareChallenge && window.ffIsCloudflareChallenge()) {
            clearPendingTutorialReplay();
            document.documentElement.classList.remove('ff-veil-native', 'ff-dark', 'ff-enabled');
            return;
        }
        if (isLoginOrLoggedOutPage()) {
            clearPendingTutorialReplay();
        }
        if (typeof navigator !== 'undefined' && /\bFirefox\//.test(navigator.userAgent || '')) {
            document.documentElement.classList.add('ff-firefox');
        }
        initState();
        ensureEdgeFontsInjected();
        if (!isLoginOrLoggedOutPage()) {
            loadCreditAndNcCaches();
            if (ffUIEnabled) startVisibilityAwarePolling();
        }
        startWatch();

        const injectPortalFeatures = () => {
            if (window.ffIsCloudflareChallenge && window.ffIsCloudflareChallenge()) return;
            if (!isLoginOrLoggedOutPage()) {
                ffEnsureBrandLogoLabel();
                ffScrollActiveSidebarItem();
                cacheSidebarMarksUrl();
            }
            if (window.ffInjectLoginToggle) window.ffInjectLoginToggle();
            if (window.ffEnhanceLoginAutofill) window.ffEnhanceLoginAutofill();
            if (window.ffInjectRecaptchaThemer) window.ffInjectRecaptchaThemer();
            if (window.ffInitLoginAutoSignIn) window.ffInitLoginAutoSignIn();
            if (window.ffInitAuthenticatedAuthGuard) window.ffInitAuthenticatedAuthGuard();
            if (window.ffInjectUpdateNote) window.ffInjectUpdateNote();
            if (window.ffEasterEggs && typeof window.ffEasterEggs.init === 'function') window.ffEasterEggs.init();
        };

        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', injectPortalFeatures);
        } else {
            injectPortalFeatures();
        }
    }

    if (typeof window.ffWatch === 'function') {
        initReFlex();
    } else {
        document.addEventListener('DOMContentLoaded', initReFlex);
    }
// ══════════════════════════════════════════════════════════════════════════
// 7. GPA PLANNER SIDEBAR
// ══════════════════════════════════════════════════════════════════════════

let _gpaSelections = {};
let _gpaUnlocked = {};
let _gpaCreditCache = {};
let _gpaNcCache = {};
let _gpaCgpaBaseline = null;
let _gpaTranscriptSemesters = null;
let _gpaShowCgpa = true;
let _gpaSaveTimer = null;
const GPA_TIERS_PLANNER = [
    { label: 'A',   gpa: 4.00, pct: 86 },
    { label: 'A-',  gpa: 3.67, pct: 82 },
    { label: 'B+',  gpa: 3.33, pct: 78 },
    { label: 'B',   gpa: 3.00, pct: 74 },
    { label: 'B-',  gpa: 2.67, pct: 70 },
    { label: 'C+',  gpa: 2.33, pct: 66 },
    { label: 'C',   gpa: 2.00, pct: 62 },
    { label: 'C-',  gpa: 1.67, pct: 58 },
    { label: 'D+',  gpa: 1.33, pct: 54 },
    { label: 'D',   gpa: 1.00, pct: 50 },
    { label: 'F',   gpa: 0.00, pct: 0  },
];
const GPA_PLANNER_UNIQUE_TIERS = Array.from(new Set(GPA_TIERS_PLANNER.map(t => t.gpa)))
    .map(gpa => GPA_TIERS_PLANNER.find(t => t.gpa === gpa))
    .filter(t => t.gpa >= 1.0)
    .sort((a, b) => b.gpa - a.gpa);

let _gpaPlannerKey = 'default::unknown';

function debounceSaveSelections() {
    const saveKey = _gpaPlannerKey;
    const snapSelections = { ..._gpaSelections };
    const snapUnlocked = { ..._gpaUnlocked };
    clearTimeout(_gpaSaveTimer);
    _gpaSaveTimer = setTimeout(() => {
        try {
            chrome.storage.local.get(['ff_gpa_planner_state'], (res) => {
                const stateMap = (res && res.ff_gpa_planner_state && typeof res.ff_gpa_planner_state === 'object')
                    ? res.ff_gpa_planner_state
                    : {};
                stateMap[saveKey] = {
                    selections: snapSelections,
                    unlocked: snapUnlocked
                };
                chrome.storage.local.set({ ff_gpa_planner_state: stateMap });
            });
        } catch(e) {}
    }, 500);
}

window.ffCloseGpaPlanner = function(restoreFocus = false) {
    closeActiveCustomSelect(false);
    document.getElementById('ff-gpa-tooltip')?.remove();
    clearTimeout(_gpaCloseTimer);
    _gpaCloseTimer = null;
    const sidebar = document.getElementById('ff-gpa-sidebar');
    const backdrop = document.getElementById('ff-gpa-backdrop');
    if (window._ffGpaThemeHandler) {
        window.removeEventListener('ff-theme-changed', window._ffGpaThemeHandler);
        window._ffGpaThemeHandler = null;
    }
    if (backdrop) {
        backdrop.dataset.ffClosing = '1';
        backdrop.classList.remove('open');
    }
    if (sidebar) {
        sidebar.dataset.ffClosing = '1';
        sidebar.classList.remove('open');
        sidebar.style.transform = 'translateX(100%)';
    }
    if (backdrop || sidebar) {
        _gpaCloseTimer = setTimeout(() => {
            _gpaCloseTimer = null;
            if (backdrop && backdrop.dataset.ffClosing === '1') backdrop.remove();
            if (sidebar && sidebar.dataset.ffClosing === '1') sidebar.remove();
        }, 310);
    }
    _gpaSidebarOpen = false;
    if (restoreFocus) {
        const trigger = document.getElementById('ff-gpa-planner-btn');
        if (trigger && trigger.isConnected) trigger.focus();
    }
};

window.ffToggleGpaPlanner = function(marksData) {
    let sidebar = document.getElementById('ff-gpa-sidebar');
    const root = document.getElementById('ff-root');
    if (!root) return;

    if (_gpaSidebarOpen && sidebar) {
        window.ffCloseGpaPlanner(false);
        return;
    }

    // If user rapidly reopens while closing animation is running, clear old closing drawer cleanly
    if (sidebar && sidebar.dataset.ffClosing === '1') {
        clearTimeout(_gpaCloseTimer);
        _gpaCloseTimer = null;
        document.getElementById('ff-gpa-backdrop')?.remove();
        sidebar.remove();
        sidebar = null;
    }

    // SPAM LOCK: Prevent multiple sidebars if clicked during animation/async load
    if (sidebar) return;

    document.getElementById('ff-gpa-backdrop')?.remove();
    const backdrop = document.createElement('div');
    backdrop.id = 'ff-gpa-backdrop';
    backdrop.className = 'ff-gpa-backdrop';
    backdrop.addEventListener('click', () => window.ffCloseGpaPlanner(false));
    root.appendChild(backdrop);

    // Create drawer
    sidebar = document.createElement('div');
    sidebar.id = 'ff-gpa-sidebar';
    sidebar.className = 'ff-gpa-sidebar';
    sidebar.setAttribute('role', 'dialog');
    sidebar.setAttribute('aria-modal', 'true');
    sidebar.setAttribute('aria-label', 'GPA Planner');
    sidebar.style.transform = 'translateX(100%)';
    root.appendChild(sidebar);
    _gpaSidebarOpen = true;
    
    // Read async data (scoped per student and per semester)
    chrome.storage.local.get([
        'ff_student_caches', 'ff_active_student_id',
        'ff_credit_cache', 'ff_nc_cache', 'ff_cgpa_baseline', 'ff_gpa_show_cgpa',
        'ff_gpa_planner_state', 'ff_gpa_planner_selections', 'ff_gpa_planner_unlocked'
    ], (res) => {
        if (!sidebar.isConnected || !_gpaSidebarOpen) return;
        const sid = getCurrentStudentId() || _activeStudentScope || (res && res.ff_active_student_id) || 'default';
        const semId = window._ffCurrentSemesterId || 'unknown';
        _gpaPlannerKey = `${sid}::${semId}`;

        const allCaches = (res && res.ff_student_caches && typeof res.ff_student_caches === 'object')
            ? res.ff_student_caches
            : {};
        const activeHint = (res && res.ff_active_student_id) || null;
        const isAliasMatch = Boolean(activeHint && isSameStudentAlias(activeHint, sid));
        const canAdoptLegacy = !activeHint || activeHint === sid || isAliasMatch;
        const scopedCaches = allCaches[sid]
            || (isAliasMatch ? allCaches[activeHint] : null)
            || (!activeHint ? allCaches['default'] : null)
            || null;

        const baseCredits = scopedCaches?.creditCache || (canAdoptLegacy ? (res.ff_credit_cache || {}) : {});
        const baseNc = scopedCaches?.ncCache || (canAdoptLegacy ? (res.ff_nc_cache || {}) : {});
        const baseCgpa = scopedCaches?.cgpaBaseline || (canAdoptLegacy ? (res.ff_cgpa_baseline || null) : null);

        _gpaCreditCache = { ...baseCredits, ..._crCache };
        _gpaNcCache = { ...baseNc, ..._ncCache };
        _gpaCgpaBaseline = _cgpaBaseline || baseCgpa || null;
        _gpaTranscriptSemesters = _transcriptSemesters || scopedCaches?.transcriptSemesters || null;
        _gpaShowCgpa = res.ff_gpa_show_cgpa !== false;

        const activeSemName = (window._ffSemesterInfo && window._ffSemesterInfo.selectedName) || '';
        const activeSemKey = normalizeSemesterKey(activeSemName);
        const getPlannerActiveCodes = () => {
            const codes = new Set();
            marksData.forEach(c => {
                const norm = normalizeCourseCode(c.courseName);
                if (norm) codes.add(norm);
            });
            getTranscriptOnlyPlannerCourses(marksData, _gpaTranscriptSemesters, activeSemName, _gpaNcCache).forEach(tc => {
                if (tc && tc.code) codes.add(tc.code);
            });
            return codes;
        };
        const currentCodes = getPlannerActiveCodes();

        const stateMap = (res && res.ff_gpa_planner_state && typeof res.ff_gpa_planner_state === 'object')
            ? res.ff_gpa_planner_state
            : {};
        const semState = stateMap[_gpaPlannerKey]
            || (isAliasMatch ? stateMap[`${activeHint}::${semId}`] : null)
            || (!activeHint ? stateMap[`default::${semId}`] : null);
        if (semState && typeof semState === 'object') {
            _gpaSelections = { ...(semState.selections || {}) };
            _gpaUnlocked = { ...(semState.unlocked || {}) };
        } else if (canAdoptLegacy && res.ff_gpa_planner_selections && Object.keys(res.ff_gpa_planner_selections).some(k => currentCodes.has(k))) {
            _gpaSelections = { ...res.ff_gpa_planner_selections };
            _gpaUnlocked = { ...(res.ff_gpa_planner_unlocked || {}) };
        } else {
            _gpaSelections = {};
            _gpaUnlocked = {};
        }

        const cleanSelections = () => {
            const activeCodes = getPlannerActiveCodes();
            let dirty = false;
            Object.keys(_gpaSelections).forEach(k => {
                if (!activeCodes.has(k) || (_gpaNcCache && _gpaNcCache[k])) {
                    delete _gpaSelections[k];
                    dirty = true;
                }
            });
            Object.keys(_gpaUnlocked).forEach(k => {
                if (!activeCodes.has(k) || (_gpaNcCache && _gpaNcCache[k])) {
                    delete _gpaUnlocked[k];
                    dirty = true;
                }
            });
            if (dirty) debounceSaveSelections();
        };
        cleanSelections();

        const currentCodesArr = Array.from(currentCodes);
        const needsCreditSync = currentCodesArr.length > 0 && (
            Object.keys(_gpaCreditCache).length === 0 ||
            currentCodesArr.some(code => _gpaCreditCache[code] === undefined)
        );
        const needsCgpaSync = _gpaShowCgpa && !_gpaCgpaBaseline;
        const syncMarker = activeSemKey || '__all__';
        const needsTranscriptSemSync = !_transcriptSemSyncedKeys.has(syncMarker) && (
            !_gpaTranscriptSemesters ||
            (Boolean(activeSemKey) && !Array.isArray(_gpaTranscriptSemesters[activeSemKey]))
        );
        const needsSync = needsCreditSync || needsCgpaSync || needsTranscriptSemSync;
        const showSyncState = (needsCreditSync || needsTranscriptSemSync)
            && Object.keys(_gpaCreditCache).length === 0
            && !_gpaTranscriptSemesters;

        renderGpaPlannerUI(marksData, sidebar, { isSyncing: showSyncState, isSyncingCgpa: needsCgpaSync });

        // Slide in
        requestAnimationFrame(() => {
            requestAnimationFrame(() => {
                if (!sidebar.isConnected || !_gpaSidebarOpen) return;
                void sidebar.offsetWidth;
                backdrop.classList.add('open');
                sidebar.classList.add('open');
                sidebar.style.transform = 'translateX(0)';
            });
        });

        if (needsSync && typeof window.ffEnsureCreditHoursForCodes === 'function') {
            if (needsTranscriptSemSync) _transcriptSemSyncedKeys.add(syncMarker);
            window.ffEnsureCreditHoursForCodes(currentCodesArr, {
                ensureCgpaBaseline: needsCgpaSync,
                ensureTranscriptSemesters: needsTranscriptSemSync
            }).then(() => {
                if (!sidebar.isConnected) return;
                _gpaCreditCache = { ..._gpaCreditCache, ..._crCache };
                _gpaNcCache = { ..._gpaNcCache, ..._ncCache };
                _gpaCgpaBaseline = _cgpaBaseline || _gpaCgpaBaseline;
                _gpaTranscriptSemesters = _transcriptSemesters || _gpaTranscriptSemesters;
                cleanSelections();
                renderGpaPlannerUI(marksData, sidebar, { isSyncing: false, isSyncingCgpa: false });
            });
        }
    });
};

function renderGpaPlannerUI(marksData, sidebar, opts = {}) {
    closeActiveCustomSelect(false);
    const gpaList = sidebar.querySelector('.ff-gpa-list');
    const savedScrollTop = gpaList ? gpaList.scrollTop : sidebar.scrollTop;

    const activeSemName = (window._ffSemesterInfo && window._ffSemesterInfo.selectedName) || '';
    const transcriptOnlyCourses = getTranscriptOnlyPlannerCourses(marksData, _gpaTranscriptSemesters, activeSemName, _gpaNcCache);

    if (Object.keys(_gpaCreditCache).length === 0 && transcriptOnlyCourses.length === 0) {
        const emptyTitle = opts.isSyncing ? 'Syncing credit hours...' : 'Credit-hour data unavailable.';
        const emptyDesc = opts.isSyncing
            ? 'Fetching your course credit hours from <b>Transcript</b> in the background.'
            : 'Visit the <b>Transcript</b> page once (or wait until courses appear on your Transcript) to load credit hours and enable the GPA Planner.';
        sidebar.innerHTML = `
            <div class="ff-gpa-header">
                <h3>GPA Planner</h3>
                <button type="button" class="ff-gpa-close" id="ff-gpa-empty-close-btn" aria-label="Close GPA Planner">&times;</button>
            </div>
            <div class="ff-gpa-empty">
                <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg>
                <p style="font-weight: 600; margin-top: 16px;">${emptyTitle}</p>
                <p style="font-size: var(--ff-text-sm, 13px); color: var(--text-muted); margin-top: 8px; line-height: 1.4;">${emptyDesc}</p>
            </div>
        `;
        const emptyCloseBtn = sidebar.querySelector('#ff-gpa-empty-close-btn');
        if (emptyCloseBtn) {
            emptyCloseBtn.addEventListener('click', (e) => window.ffCloseGpaPlanner(e.detail === 0));
        }
        return;
    }

    let html = `
        <div class="ff-gpa-header">
            <h3>GPA Planner</h3>
            <button type="button" class="ff-gpa-close" id="ff-gpa-close-btn" aria-label="Close GPA Planner">&times;</button>
        </div>
        <div class="ff-gpa-hero">
            <button type="button" id="ff-gpa-reset-btn" class="ff-gpa-reset" title="Reset all to Current" aria-label="Reset all projected grades"><span>↺</span></button>
            <label class="ff-cgpa-toggle" title="Toggle Projected CGPA">
                <span class="ff-cgpa-toggle-label">CGPA</span>
                <input type="checkbox" id="ff-cgpa-toggle-input" ${_gpaShowCgpa ? 'checked' : ''}>
                <span class="ff-cgpa-toggle-track"><span class="ff-cgpa-toggle-thumb"></span></span>
            </label>
            <div class="ff-gpa-hero-grid${_gpaShowCgpa ? '' : ' ff-sgpa-only'}">
                <div class="ff-gpa-hero-col ff-gpa-hero-col-left">
                    <div class="ff-gpa-hero-label">Projected SGPA</div>
                    <div id="ff-gpa-hero-value" class="ff-gpa-hero-value">0.00</div>
                    <div id="ff-sgpa-hero-sub" class="ff-gpa-hero-sub"></div>
                </div>
                <div class="ff-gpa-hero-col ff-gpa-hero-col-cgpa">
                    <div class="ff-gpa-hero-label">Projected CGPA</div>
                    <div id="ff-cgpa-hero-value" class="ff-gpa-hero-value">—</div>
                    <div id="ff-cgpa-hero-delta" class="ff-gpa-delta-pill"></div>
                </div>
            </div>
        </div>
        <div class="ff-gpa-list">
    `;

    const coursesData = [];

    applyBestOfNPreprocessing(marksData);
    reconcileCategoryWeights(marksData);
    if (!_ffGradingSchemesLoaded) {
        _ffLoadGradingSchemes(() => {
            if (sidebar.isConnected && _gpaSidebarOpen) renderGpaPlannerUI(marksData, sidebar, opts);
        });
    }

    marksData.forEach(course => {
        const codeMatch = course.courseName.match(/^([A-Z]{2,4}\d{4})/i);
        if (!codeMatch) return;
        const code = codeMatch[1].toUpperCase();
        const displayName = course.courseName.replace(/^[A-Z]{2,4}\d{4}-?\s*/i, '').replace(/\s*\(.*\)$/, '').trim();
        const cr = _gpaCreditCache[code];
        const isNC = (_gpaNcCache && _gpaNcCache[code] === true) || cr === 0 || isNonCreditCourse({ code, courseName: course.courseName });

        if (isNC) {
            html += `
                <div class="ff-planner-row ff-gpa-excluded">
                    <div class="ff-planner-row-info">
                        <strong>${esc(code)}</strong> - ${esc(displayName)}
                        <div class="ff-planner-row-meta"><span style="color:#10b981;font-weight:600;">✓</span> Non-Credit (Excluded from GPA)</div>
                    </div>
                    <div class="ff-planner-row-action" style="opacity: 0.65; font-size: var(--ff-text-xs, 12px); font-weight: 500;">
                        Pass / Fail
                    </div>
                </div>`;
            return;
        }

        if (!cr || cr <= 0) {
            html += `
                <div class="ff-planner-row ff-gpa-excluded">
                    <div class="ff-planner-row-info">
                        <strong>${esc(code)}</strong> - ${esc(displayName)}
                        <div class="ff-planner-row-meta"><span style="color:#eab308;font-weight:700;">!</span> Excluded (No Credit Info)</div>
                    </div>
                </div>`;
            return;
        }

        const {
            totalObtained,
            gradedWeight,
            ungradedWeight,
            classAvgPct: plannerAvgPct,
            overallPct: currentPct
        } = computeCourseStats(course);
        const isUngradedMarks = gradedWeight <= 0.001;
        const effectivePlannerAvgPct = (course.grandTotal && course.grandTotal.classAverage !== null && course.grandTotal.classAverage !== undefined && ungradedWeight <= 0.01)
            ? course.grandTotal.classAverage
            : plannerAvgPct;
        const { scheme: plannerScheme, tiers: plannerTiers } = _ffGetActiveTiersForCourse(code, effectivePlannerAvgPct);
        const currentTier = pctToGrade(currentPct, plannerTiers);

        let selectedGpa;
        if (isUngradedMarks) {
            const savedSel = _gpaSelections[code];
            if (savedSel === 'I') selectedGpa = null;
            else if (typeof savedSel === 'number' && !Number.isNaN(savedSel)) selectedGpa = savedSel;
            else selectedGpa = null;
        } else {
            selectedGpa = _gpaSelections[code];
            if (selectedGpa === undefined || selectedGpa === 'I' || typeof selectedGpa !== 'number' || Number.isNaN(selectedGpa)) {
                selectedGpa = currentTier.gpa;
            }
        }
        coursesData.push({ code, cr, currentPct, ungradedWeight, selectedGpa, currentTier, totalObtained });
        const isLocked = !isUngradedMarks && (ungradedWeight <= 0.01) && !_gpaUnlocked[code];
        if (isLocked) {
            // Force selected GPA to exactly what was achieved since no weight remains
            selectedGpa = currentTier.gpa;
            const cObj = coursesData.find(c => c.code === code);
            if (cObj) cObj.selectedGpa = selectedGpa;
        }

        const maxPossibleAbsolutePct = totalObtained + ungradedWeight;
        const maxRoundedPct = Math.round(maxPossibleAbsolutePct);
        const uniqueTiers = plannerScheme.mode === 'rel'
            ? plannerTiers.filter(t => t.gpa >= 1.0 && t.label !== 'A+')
            : GPA_PLANNER_UNIQUE_TIERS;

        const hasRestrictions = !isUngradedMarks && ((ungradedWeight <= 0.01) || uniqueTiers.some(t => !(maxRoundedPct >= t.pct || t.gpa <= currentTier.gpa)));
        let unlockIconHtml = '';
        if (hasRestrictions) {
            const svgLock = `<svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`;
            const svgUnlock = `<svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/></svg>`;
            if (_gpaUnlocked[code]) {
                unlockIconHtml = `<button type="button" class="ff-unlock-btn ff-unlocked" data-code="${esc(code)}" title="Restrictions Disabled (Click to Restore)" aria-label="Restore grade restrictions for ${esc(code)}" aria-pressed="true">${svgUnlock}</button>`;
            } else {
                unlockIconHtml = `<button type="button" class="ff-unlock-btn" data-code="${esc(code)}" title="Unlock All Restrictions" aria-label="Unlock all grade restrictions for ${esc(code)}" aria-pressed="false">${svgLock}</button>`;
            }
        }

        const selectClass = selectedGpa === null
            ? ' ff-gpa-select-i'
            : (selectedGpa === 0 ? ' ff-gpa-select-f' : '');

        html += `
            <div class="ff-planner-row">
                <div class="ff-planner-row-info" data-full-name="${esc(code)} - ${esc(displayName)}">
                    <strong>${esc(code)}</strong> - ${esc(displayName)}${plannerScheme.mode === 'rel' ? ` <span class="ff-mca-pill" title="Using Relative grading (MCA ${plannerScheme.mca})">MCA ${plannerScheme.mca}</span>` : ''}
                    <div class="ff-planner-row-meta" id="ff-planner-meta-${esc(code)}"></div>
                </div>
                <div class="ff-planner-row-action" style="display:flex; align-items:center; gap:8px;">
                    ${unlockIconHtml}
                    <select class="ff-gpa-select${selectClass}" data-code="${esc(code)}" ${isLocked ? 'disabled' : ''}>
        `;

        if (isUngradedMarks || selectedGpa === null) {
            html += `<option value="I" ${selectedGpa === null ? 'selected' : ''}>I (Ungraded)</option>`;
        } else if (currentTier.gpa === 0) {
            html += `<option value="0" hidden disabled ${selectedGpa === 0 ? 'selected' : ''}>F (0.00)</option>`;
        }

        uniqueTiers.forEach(t => {
            const isPossible = isUngradedMarks || maxRoundedPct >= t.pct || t.gpa <= currentTier.gpa || _gpaUnlocked[code];
            const labelText = `${t.label} (${t.gpa.toFixed(2)})`;
            if (isPossible || t.gpa === currentTier.gpa) {
                html += `<option value="${t.gpa}" ${selectedGpa === t.gpa ? 'selected' : ''}>${labelText}</option>`;
            } else {
                html += `<option value="${t.gpa}" disabled>${labelText} (x)</option>`;
            }
        });

        html += `
                    </select>
                </div>
            </div>
        `;
    });

    transcriptOnlyCourses.forEach(tc => {
        const code = tc.code;
        const displayName = (tc.name || code).replace(/^[A-Z]{2,4}\d{4}\s*[-:]?\s*/i, '').trim() || tc.name || code;
        const savedSel = _gpaSelections[code];
        let selectedGpa;
        if (savedSel === 'I') {
            selectedGpa = null;
        } else if (typeof savedSel === 'number' && !Number.isNaN(savedSel)) {
            selectedGpa = savedSel;
        } else if (tc.ungraded) {
            selectedGpa = null;
        } else {
            selectedGpa = (tc.points !== null && !Number.isNaN(tc.points)) ? tc.points : null;
        }

        coursesData.push({ code, cr: tc.cr, selectedGpa, isTranscriptOnly: true });

        const selectClass = selectedGpa === null
            ? ' ff-gpa-select-i'
            : (selectedGpa === 0 ? ' ff-gpa-select-f' : '');

        html += `
            <div class="ff-planner-row">
                <div class="ff-planner-row-info" data-full-name="${esc(code)} - ${esc(displayName)}">
                    <strong>${esc(code)}</strong> - ${esc(displayName)}
                    <div class="ff-planner-row-meta" id="ff-planner-meta-${esc(code)}"></div>
                </div>
                <div class="ff-planner-row-action" style="display:flex; align-items:center; gap:8px;">
                    <select class="ff-gpa-select${selectClass}" data-code="${esc(code)}">
        `;

        if (tc.ungraded || selectedGpa === null) {
            html += `<option value="I" ${selectedGpa === null ? 'selected' : ''}>I (Ungraded)</option>`;
        }
        if (!tc.ungraded && tc.points === 0) {
            html += `<option value="0" hidden disabled ${selectedGpa === 0 ? 'selected' : ''}>F (0.00)</option>`;
        }

        GPA_PLANNER_UNIQUE_TIERS.forEach(t => {
            html += `<option value="${t.gpa}" ${selectedGpa === t.gpa ? 'selected' : ''}>${t.label} (${t.gpa.toFixed(2)})</option>`;
        });

        html += `
                    </select>
                </div>
            </div>
        `;
    });

    if (marksData.length === 0 && transcriptOnlyCourses.length === 0) {
        sidebar.innerHTML = `
            <div class="ff-gpa-header">
                <h3>GPA Planner</h3>
                <button type="button" class="ff-gpa-close" id="ff-gpa-empty-close-btn" aria-label="Close GPA Planner">&times;</button>
            </div>
            <div class="ff-gpa-empty">
                <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-bottom: 16px; opacity: 0.8;"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="16" y1="13" x2="8" y2="13"></line><line x1="16" y1="17" x2="8" y2="17"></line><polyline points="10 9 9 9 8 9"></polyline></svg>
                <p style="font-weight: 600;">No Grades Yet</p>
                <p style="font-size: var(--ff-text-sm, 13px); color: var(--text-muted); margin-top: 8px; line-height: 1.4;">The GPA planner will activate once instructors upload assessments for this semester.</p>
            </div>
        `;
        const emptyCloseBtn = sidebar.querySelector('#ff-gpa-empty-close-btn');
        if (emptyCloseBtn) {
            emptyCloseBtn.addEventListener('click', (e) => window.ffCloseGpaPlanner(e.detail === 0));
        }
        return;
    }

    html += `</div>`;
    sidebar.innerHTML = html;

    const newList = sidebar.querySelector('.ff-gpa-list');
    if (newList) {
        newList.scrollTop = savedScrollTop;

        // Hover tooltip for truncated course names inside GPA Planner
        document.getElementById('ff-gpa-tooltip')?.remove();
        const tip = document.createElement('div');
        tip.id = 'ff-gpa-tooltip';
        tip.className = 'ff-gpa-tooltip';
        tip.setAttribute('role', 'tooltip');
        document.body.appendChild(tip);

        const hideTip = () => {
            tip.classList.remove('is-visible');
        };
        const showTipFor = (el) => {
            if (!el || !el.isConnected) return;
            const fullName = el.getAttribute('data-full-name');
            if (!fullName || el.scrollWidth <= el.clientWidth + 1) {
                hideTip();
                return;
            }
            tip.textContent = fullName;
            tip.classList.add('is-visible');
            const rect = el.getBoundingClientRect();
            const tipRect = tip.getBoundingClientRect();
            const left = Math.max(12, Math.min(window.innerWidth - tipRect.width - 12, rect.left));
            let top = rect.top - tipRect.height - 8;
            if (top < 12) top = rect.bottom + 8;
            tip.style.left = `${Math.round(left)}px`;
            tip.style.top = `${Math.round(top)}px`;
        };

        newList.addEventListener('pointerover', (e) => {
            const info = e.target.closest('.ff-planner-row-info[data-full-name]');
            if (info && newList.contains(info)) showTipFor(info);
            else hideTip();
        });
        newList.addEventListener('pointerleave', hideTip);
        newList.addEventListener('scroll', hideTip, { passive: true });
    }
    sidebar.scrollTop = savedScrollTop;

    sidebar.querySelector('#ff-gpa-close-btn').addEventListener('click', (e) => window.ffCloseGpaPlanner(e.detail === 0));

    const selects = sidebar.querySelectorAll('.ff-gpa-select');
    selects.forEach(sel => {
        enhanceCustomSelect(sel, {
            triggerClass: 'ff-gpa-select-trigger',
            menuClass: 'ff-gpa-select-menu',
            align: 'right',
            minMenuWidth: 140
        });
        sel.addEventListener('change', (e) => {
            const code = e.target.dataset.code;
            const rawVal = e.target.value;
            const isUngraded = rawVal === 'I';
            const val = isUngraded ? null : parseFloat(rawVal);
            if (!isUngraded && Number.isNaN(val)) return;
            _gpaSelections[code] = isUngraded ? 'I' : val;
            debounceSaveSelections();
            e.target.classList.toggle('ff-gpa-select-i', isUngraded);
            e.target.classList.toggle('ff-gpa-select-f', !isUngraded && val === 0);
            if (e.target._ffSyncCustomSelect) e.target._ffSyncCustomSelect(false);

            const cObj = coursesData.find(c => c.code === code);
            if (cObj) cObj.selectedGpa = val;

            recalculateSemesterGpa(coursesData, sidebar);
        });
    });

    sidebar.querySelectorAll('.ff-unlock-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const code = btn.dataset.code;
            _gpaUnlocked[code] = !_gpaUnlocked[code];
            const isNowUnlocked = _gpaUnlocked[code];
            
            const cObj = coursesData.find(c => c.code === code);
            const select = sidebar.querySelector(`.ff-gpa-select[data-code="${code}"]`);
            if (!cObj || !select) return;

            if (!isNowUnlocked) {
                delete _gpaSelections[code];
                cObj.selectedGpa = cObj.currentTier.gpa;
                select.value = cObj.currentTier.gpa;
                select.classList.toggle('ff-gpa-select-f', cObj.selectedGpa === 0);
            }
            debounceSaveSelections();

            const isLocked = (cObj.ungradedWeight <= 0.01) && !isNowUnlocked;
            if (isLocked) {
                select.setAttribute('disabled', 'true');
            } else {
                select.removeAttribute('disabled');
            }

            const maxPossibleAbsolutePct = cObj.totalObtained + cObj.ungradedWeight;
            const maxRoundedPct = Math.round(maxPossibleAbsolutePct);
            GPA_PLANNER_UNIQUE_TIERS.forEach(t => {
                const isPossible = maxRoundedPct >= t.pct || t.gpa <= cObj.currentTier.gpa || isNowUnlocked;
                const opt = select.querySelector(`option[value="${t.gpa}"]`);
                if (opt) {
                    if (isPossible || t.gpa === cObj.currentTier.gpa) {
                        opt.removeAttribute('disabled');
                        opt.textContent = `${t.label} (${t.gpa.toFixed(2)})`;
                    } else {
                        opt.setAttribute('disabled', 'true');
                        opt.textContent = `${t.label} (${t.gpa.toFixed(2)}) (x)`;
                    }
                }
            });

            const svgLock = `<svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`;
            const svgUnlock = `<svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/></svg>`;
            
            btn.classList.toggle('ff-unlocked', Boolean(isNowUnlocked));
            btn.setAttribute('aria-pressed', String(Boolean(isNowUnlocked)));
            if (isNowUnlocked) {
                btn.innerHTML = svgUnlock;
                btn.title = "Restrictions Disabled (Click to Restore)";
                btn.setAttribute('aria-label', `Restore grade restrictions for ${code}`);
            } else {
                btn.innerHTML = svgLock;
                btn.title = "Unlock All Restrictions";
                btn.setAttribute('aria-label', `Unlock all grade restrictions for ${code}`);
            }

            if (select._ffSyncCustomSelect) select._ffSyncCustomSelect();
            recalculateSemesterGpa(coursesData, sidebar);
            if (e && e.detail > 0) btn.blur();
        });
    });

    const resetBtn = sidebar.querySelector('#ff-gpa-reset-btn');
    if (resetBtn) {
        let resetConfirmTimer = null;
        resetBtn.addEventListener('click', () => {
            if (!resetBtn.classList.contains('is-confirming')) {
                resetBtn.classList.add('is-confirming');
                resetBtn.innerHTML = '<span>Reset?</span>';
                resetBtn.title = 'Click again to confirm reset';
                resetBtn.setAttribute('aria-label', 'Confirm resetting all projected grades');
                clearTimeout(resetConfirmTimer);
                resetConfirmTimer = setTimeout(() => {
                    if (!resetBtn.isConnected) return;
                    resetBtn.classList.remove('is-confirming');
                    resetBtn.innerHTML = '<span>↺</span>';
                    resetBtn.title = 'Reset all to Current';
                    resetBtn.setAttribute('aria-label', 'Reset all projected grades');
                }, 3000);
                return;
            }
            clearTimeout(resetConfirmTimer);
            _gpaSelections = {};
            _gpaUnlocked = {};
            debounceSaveSelections();
            renderGpaPlannerUI(marksData, sidebar);
        });
    }

    const cgpaToggle = sidebar.querySelector('#ff-cgpa-toggle-input');
    if (cgpaToggle) {
        cgpaToggle.addEventListener('change', (e) => {
            _gpaShowCgpa = Boolean(e.target.checked);
            const grid = sidebar.querySelector('.ff-gpa-hero-grid');
            if (grid) grid.classList.toggle('ff-sgpa-only', !_gpaShowCgpa);
            try { chrome.storage.local.set({ ff_gpa_show_cgpa: _gpaShowCgpa }); } catch (err) {}

            if (_gpaShowCgpa && !_gpaCgpaBaseline && typeof window.ffEnsureCreditHoursForCodes === 'function') {
                recalculateSemesterGpa(coursesData, sidebar, { isSyncingCgpa: true });
                const codesArr = marksData.map(c => normalizeCourseCode(c.courseName)).filter(Boolean);
                window.ffEnsureCreditHoursForCodes(codesArr, { ensureCgpaBaseline: true }).then(() => {
                    if (!sidebar.isConnected) return;
                    _gpaCgpaBaseline = _cgpaBaseline || _gpaCgpaBaseline;
                    recalculateSemesterGpa(coursesData, sidebar, { isSyncingCgpa: false });
                });
            }
        });
    }

    recalculateSemesterGpa(coursesData, sidebar, opts);

    if (window._ffGpaThemeHandler) {
        window.removeEventListener('ff-theme-changed', window._ffGpaThemeHandler);
    }
    window._ffGpaThemeHandler = () => {
        if (!sidebar.isConnected || !_gpaSidebarOpen) {
            window.removeEventListener('ff-theme-changed', window._ffGpaThemeHandler);
            window._ffGpaThemeHandler = null;
            return;
        }
        recalculateSemesterGpa(coursesData, sidebar);
    };
    window.addEventListener('ff-theme-changed', window._ffGpaThemeHandler);
}

function getGpaTierStyle(gpa) {
    const isDark = typeof document !== 'undefined' && document.documentElement.classList.contains('ff-dark');
    const g = Number(gpa.toFixed(2));
    if (g >= 4.00) {
        return {
            color: isDark ? '#FFD700' : '#B45309',
            shadow: isDark ? '0 0 14px rgba(255, 215, 0, 0.45)' : '0 0 10px rgba(234, 179, 8, 0.35)'
        };
    }
    if (g >= 3.70) return { color: isDark ? '#F59E0B' : '#D97706', shadow: '' };
    if (g >= 3.50) return { color: isDark ? '#059669' : '#047857', shadow: '' };
    if (g >= 3.00) return { color: isDark ? '#34D399' : '#16A34A', shadow: '' };
    if (g >= 2.50) return { color: isDark ? '#3B82F6' : '#2563EB', shadow: '' };
    if (g >= 2.00) return { color: isDark ? '#EAB308' : '#CA8A04', shadow: '' };
    return { color: isDark ? '#EF4444' : '#DC2626', shadow: '' };
}

function computeCgpaProjection(coursesData, baseline) {
    let semPts = 0;
    let semCr = 0;
    let ungradedCr = 0;
    const activeCodes = new Set();
    (coursesData || []).forEach(c => {
        if (!c || !(c.cr > 0)) return;
        if (c.selectedGpa === null || c.selectedGpa === undefined || Number.isNaN(Number(c.selectedGpa))) {
            ungradedCr += c.cr;
            return;
        }
        semPts += Number(c.selectedGpa) * c.cr;
        semCr += c.cr;
        if (c.code) activeCodes.add(c.code);
    });
    const semGpa = semCr > 0 ? (semPts / semCr) : 0;

    if (!baseline || typeof baseline.courses !== 'object') {
        return {
            semGpa,
            semCr,
            ungradedCr,
            hasBaseline: false,
            projectedCgpa: null,
            priorCgpa: null,
            delta: null,
            isFirstSem: false
        };
    }

    let allPriorPts = 0;
    let allPriorCr = 0;
    let basePts = 0;
    let baseCr = 0;

    Object.entries(baseline.courses).forEach(([code, entry]) => {
        if (!entry || !(entry.cr > 0)) return;
        const pts = Number(entry.pts);
        const cr = Number(entry.cr);
        if (isNaN(pts) || isNaN(cr)) return;

        allPriorPts += pts * cr;
        allPriorCr += cr;

        if (!activeCodes.has(code)) {
            basePts += pts * cr;
            baseCr += cr;
        }
    });

    const projectedCr = baseCr + semCr;
    const projectedPts = basePts + semPts;
    const projectedCgpa = projectedCr > 0 ? (projectedPts / projectedCr) : null;
    const isFirstSem = allPriorCr === 0;
    const priorCgpa = allPriorCr > 0 ? (allPriorPts / allPriorCr) : null;
    const delta = (priorCgpa !== null && projectedCgpa !== null)
        ? Number((Number(projectedCgpa.toFixed(2)) - Number(priorCgpa.toFixed(2))).toFixed(2))
        : null;

    return {
        semGpa,
        semCr,
        ungradedCr,
        hasBaseline: true,
        projectedCgpa,
        priorCgpa,
        delta,
        isFirstSem
    };
}

function recalculateSemesterGpa(coursesData, sidebar, opts = {}) {
    const proj = computeCgpaProjection(coursesData, _gpaCgpaBaseline);
    const { semGpa, semCr, ungradedCr, hasBaseline, projectedCgpa, priorCgpa, delta, isFirstSem } = proj;

    coursesData.forEach(c => {
        const metaDiv = sidebar.querySelector(`#ff-planner-meta-${esc(c.code)}`);
        if (!metaDiv) return;
        if (c.selectedGpa === null || c.selectedGpa === undefined || Number.isNaN(Number(c.selectedGpa))) {
            metaDiv.innerHTML = `<span class="ff-tr-code">${c.cr} Cr</span> <span class="ff-tr-sep">|</span> <span class="ff-tr-contrib">Ungraded · pick grade</span>`;
        } else if (semCr > 0) {
            const contrib = ((c.selectedGpa * c.cr) / semCr).toFixed(3);
            metaDiv.innerHTML = `<span class="ff-tr-code">${c.cr} Cr</span> <span class="ff-tr-sep">|</span> <span class="ff-tr-contrib">+${contrib} to SGPA</span>`;
        }
    });

    const hero = sidebar.querySelector('#ff-gpa-hero-value');
    if (hero) {
        hero.textContent = semCr > 0 ? semGpa.toFixed(2) : 'N/A';
        if (semCr === 0) {
            hero.style.color = 'var(--text-muted)';
            hero.style.textShadow = '';
        } else {
            const st = getGpaTierStyle(semGpa);
            hero.style.color = st.color;
            hero.style.textShadow = st.shadow;
        }
    }

    const sgpaSub = sidebar.querySelector('#ff-sgpa-hero-sub');
    if (sgpaSub) {
        if (semCr > 0 && ungradedCr > 0) {
            sgpaSub.textContent = `${semCr} Cr (+${ungradedCr} ungraded)`;
        } else if (semCr > 0) {
            sgpaSub.textContent = `${semCr} Cr this sem`;
        } else if (ungradedCr > 0) {
            sgpaSub.textContent = `${ungradedCr} Cr ungraded`;
        } else {
            sgpaSub.textContent = '';
        }
    }

    const cgpaHero = sidebar.querySelector('#ff-cgpa-hero-value');
    const cgpaDelta = sidebar.querySelector('#ff-cgpa-hero-delta');
    if (cgpaHero) {
        if (!hasBaseline || projectedCgpa === null) {
            cgpaHero.textContent = hasBaseline ? 'N/A' : '—';
            cgpaHero.style.color = 'var(--text-muted)';
            cgpaHero.style.textShadow = '';
        } else {
            const st = getGpaTierStyle(projectedCgpa);
            cgpaHero.textContent = projectedCgpa.toFixed(2);
            cgpaHero.style.color = st.color;
            cgpaHero.style.textShadow = st.shadow;
        }
    }

    if (cgpaDelta) {
        if (!hasBaseline) {
            cgpaDelta.className = 'ff-gpa-delta-pill ff-delta-neutral';
            cgpaDelta.textContent = opts.isSyncingCgpa ? 'Syncing...' : 'Visit Transcript';
        } else if (projectedCgpa === null) {
            cgpaDelta.className = 'ff-gpa-delta-pill';
            cgpaDelta.textContent = '';
        } else if (isFirstSem) {
            cgpaDelta.className = 'ff-gpa-delta-pill ff-delta-neutral';
            cgpaDelta.textContent = 'First semester';
        } else if (delta > 0) {
            cgpaDelta.className = 'ff-gpa-delta-pill ff-delta-up';
            cgpaDelta.textContent = `↑ +${delta.toFixed(2)} from ${priorCgpa.toFixed(2)}`;
        } else if (delta < 0) {
            cgpaDelta.className = 'ff-gpa-delta-pill ff-delta-down';
            cgpaDelta.textContent = `↓ ${delta.toFixed(2)} from ${priorCgpa.toFixed(2)}`;
        } else {
            cgpaDelta.className = 'ff-gpa-delta-pill ff-delta-neutral';
            cgpaDelta.textContent = `Unchanged (${priorCgpa.toFixed(2)})`;
        }
    }
}
})();
