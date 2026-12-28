// ff-attendance.js — Absent analytics overlay
// Appends a small bar above each attendance table. Never modifies original UI.

(function() {
    'use strict';
    let attTimer    = null;
    let attObserver = null;
    let _attThemeListener = null;
    let _attCreditListener = null;
    let _attSemOutsideClick = null;
    let _attSemEscapeHandler = null;
    let _attSemLoadingTimer = null;
    let _lastAttIsDark = null;
    let _processedTables = new WeakSet();
    let _activeTables = new Map();

    const TAB_LINK_SELECTOR = '.nav-tabs a, .nav-tabs .nav-link, .m-tabs-line a, .m-tabs-line .m-tabs__link, [role="tablist"] [role="tab"], [data-toggle="tab"], [data-bs-toggle="tab"]';

    function getSubjectTabLinks() {
        return Array.from(document.querySelectorAll(TAB_LINK_SELECTOR));
    }

    function isUiEnabled() {
        try { return localStorage.getItem('ff_ui_enabled') !== 'false'; }
        catch (e) { return true; }
    }

// ── Entry point called by ff-observer ─────────────────────────────────────
function runAttendance() {
    if (!isUiEnabled()) {
        tearDownAttendance();
        return;
    }
    if (attObserver) { attObserver.disconnect(); attObserver = null; }

    _lastAttIsDark = document.documentElement.classList.contains('ff-dark');
    enhanceSemesterDropdown();
    enhanceAttendanceTables();

    // Watch for inner-page tab switches (same URL, new table content)
    const area = document.querySelector('.m-content, #m-content, .m-wrapper') || document.body;
    attObserver = new MutationObserver(() => {
        clearTimeout(attTimer);
        attTimer = setTimeout(() => {
            if (!isUiEnabled()) {
                tearDownAttendance();
                return;
            }
            if (attObserver) attObserver.disconnect();
            enhanceSemesterDropdown();
            enhanceAttendanceTables();
            if (attObserver) attObserver.observe(area, { childList: true, subtree: true });
        }, 400);
    });
    attObserver.observe(area, { childList: true, subtree: true });

    // Re-render bars ONLY when ReFlex dark/light theme actually flips
    if (!_attThemeListener) {
        _attThemeListener = (e) => {
            if (!isUiEnabled()) return;
            const nowDark = e && e.detail && typeof e.detail.isDark === 'boolean'
                ? e.detail.isDark
                : document.documentElement.classList.contains('ff-dark');
            if (nowDark === _lastAttIsDark) return;
            _lastAttIsDark = nowDark;

            document.querySelectorAll('.ff-att-bar').forEach(el => el.remove());
            clearTabWarningDots();
            // Unhide any rows that were previously hidden by the "Show Absents Only" filter
            document.querySelectorAll('table tr[data-ff-att-hidden="1"]').forEach(row => {
                row.style.display = '';
                delete row.dataset.ffAttHidden;
            });
            _activeTables.forEach((_, tbl) => {
                tbl._ffAttFiltered = false;
                delete tbl._ffCourseHeading;
                delete tbl._ffAttSig;
            });
            // Clear processed cache so bars are rebuilt with new theme colours
            _processedTables = new WeakSet();
            _activeTables.clear();
            enhanceAttendanceTables();
        };
        window.addEventListener('ff-theme-changed', _attThemeListener);
    }

    // Re-evaluate bars & tab dots when credit-hour cache loads or ghost-sync finishes
    if (!_attCreditListener) {
        _attCreditListener = () => {
            if (!isUiEnabled()) return;
            if (attObserver) attObserver.disconnect();
            try {
                let tabLinks = null;
                _activeTables.forEach((meta, table) => {
                    if (!table.isConnected) {
                        _activeTables.delete(table);
                        return;
                    }
                    const latestCr = Math.max(1, detectCreditHours(table));
                    if (latestCr !== table._ffCreditHours) {
                        if (!tabLinks) tabLinks = getSubjectTabLinks();
                        buildBar(table, meta.presenceIdx, meta.durationIdx, tabLinks);
                    }
                });
            } finally {
                if (attObserver) attObserver.observe(area, { childList: true, subtree: true });
            }
        };
        window.addEventListener('ff-credit-cache-updated', _attCreditListener);
    }
}

// ── Find & process every attendance table on the visible page ─────────────
function getTableSignature(table) {
    const rows = getDataRows(table);
    return `${rows.length}|${rows.map(r => r.textContent.trim().length).join(',')}`;
}

function enhanceAttendanceTables() {
    const missingCodes = [];
    let cachedTabLinks = null;
    document.querySelectorAll('table').forEach(table => {
        if (_processedTables.has(table)) {
            const meta = _activeTables.get(table);
            if (meta) {
                const nextSig = getTableSignature(table);
                if (nextSig !== table._ffAttSig) {
                    if (!cachedTabLinks) cachedTabLinks = getSubjectTabLinks();
                    buildBar(table, meta.presenceIdx, meta.durationIdx, cachedTabLinks);
                }
            }
            return;
        }

        const hCells = Array.from(
            table.querySelectorAll('tr:first-child th, tr:first-child td')
        ).map(c => c.textContent.trim().toLowerCase());

        if (!hCells.some(h => h.includes('presence'))) {
            _processedTables.add(table); // not an attendance table, skip on future scans
            return;
        }

        if (!cachedTabLinks) {
            cachedTabLinks = getSubjectTabLinks();
        }

        const presenceIdx = hCells.findIndex(h => h.includes('presence'));
        const durationIdx = hCells.findIndex(h => h.includes('duration'));
        table.classList.add('ff-att-table');
        buildBar(table, presenceIdx, durationIdx, cachedTabLinks);
        _processedTables.add(table);
        _activeTables.set(table, { presenceIdx, durationIdx });

        const code = extractCourseCode(findCourseHeading(table));
        if (code && (!window.ffGetCreditHours || window.ffGetCreditHours(code) === null)) {
            missingCodes.push(code);
        }
    });

    if (missingCodes.length > 0 && typeof window.ffEnsureCreditHoursForCodes === 'function') {
        window.ffEnsureCreditHoursForCodes(missingCodes);
    }
}

// ─ Universal English + Desi student warning message pools ─
const DESI_WARNS = {
    drop: [
        'Drop scenez. You exceeded the allowed offs.',
        'Jeo ustaad. Aur bunk maaro.',
        'Exceeded the {maxAbsents} offs limit. Mubarak ho, repeat confirmed 🤝',
        'Attendance short ho chuki hai. Good luck explaining this to your parents.',
        'Drop it before it drops your GPA.',
        'Limit cross ho chuki hai. Aglay saal milte hain.',
        'Nalaik insaan, {maxAbsents} offs khatam ho chuki hain aur abhi bhi bunk maar rahe ho.'
    ],
    0: [
        'Itni azaadi kisne di thi bhai? Last line pe kharay ho.',
        'You\'ve used all {maxAbsents} offs. Good luck buddy.',
        'Ab wheelchair pe bhi aana pare toh class aao, there\'s literally no margin left.',
        'Subah 8 baje ki neend pyari hai ya repeat ki fee?',
        'Boundary line pe kharay ho, one more bunk and it\'s over.',
        'No more offs allowed. Khuda ka khof karo aur class jao.'
    ],
    1: [
        'Sirf 1 off bacha hai. Chill out on the bunks.',
        'Bhai seedhi baat hai, you only have 1 off left before you\'re on the edge.',
        'One more off and you hit the {maxAbsents} offs limit.',
        'Thora dimagh chala lo, save this last off for an emergency.',
        'Sirf 1 off reh gaya hai out of {maxAbsents}, don\'t waste it.'
    ],
    2: [
        'Sirf 2 offs bache hain, scene tight ho raha hai.',
        'You\'re burning through your offs way too fast.',
        '2 offs left out of {maxAbsents}. Bhai ab thora sambhal jao.',
        'Dhabba baad mein chale jana, attendance bacha lo abhi.'
    ],
    3: [
        'Scene thora off lag raha hai, {absents} offs already ho chuki hain.',
        'Itna chill scene kahan se laate ho bhai? {absents} offs ho chuki hain.',
        '{remaining} left before drop scenez. Don\'t push it.',
        'Classes attend karna shuru kar do abhi se.'
    ]
};

const PERFECT_ATT_MSGS = [
    '100% attendance. Teacher se zyada toh aap class mein hote ho.',
    '100% attendance! Keep up the consistency, it genuinely pays off.',
    '8 baje ki class bhi nahi chhori? Respect hai ustaad.',
    'Mood bana to {maxAbsents}h ka poora quota semester ke baad use karlena.',
    'Zero bunks so far. Aapki neend ko salaam.',
    'Not a single absent yet. Proxy lagane walon ke liye ek misaal.',
    'Zero absents so far — solid discipline, keep it going!',
    'Clean 100% record — showing up every day is half the battle won.'
];

const PERFECT_COLOR = { dark: '#34d399', light: '#059669' };

const TIER_COLORS = {
    drop: { dark: '#f87171', light: '#b91c1c' }, // Deep Velvet Red (Exceeded limit)
    0:    { dark: '#ef4444', light: '#dc2626' }, // Bright Crimson (0 offs left)
    1:    { dark: '#f43f5e', light: '#e11d48' }, // Vivid Rose (1 off left)
    2:    { dark: '#fb923c', light: '#ea580c' }, // Warm Peach / Coral (2 offs left)
    3:    { dark: '#38bdf8', light: '#0284c7' }  // Sky Blue (3+ offs left)
};

/**
 * Computes allowed absent hours for a course.
 * Defaults to the 15h/credit baseline (1cr→3h, 2cr→6h, 3cr→9h), and expands in
 * 0.5h increments (uncapped) when conducted class hours allow extra offs at >= 80% attendance.
 */
function computeAllowedAbsentHours(creditHours, totalMarkedHours) {
    const safeCr = Math.max(1, Number.isFinite(creditHours) ? creditHours : 1);
    const baseMax = safeCr * 3;
    const conducted = Number.isFinite(totalMarkedHours) && totalMarkedHours > 0 ? totalMarkedHours : 0;
    const dynamicMax = Math.floor((conducted * 0.20 + 1e-9) * 2) / 2;
    return Math.max(baseMax, dynamicMax);
}

/**
 * Computes warning tier, remaining offs, and theme-appropriate color for a subject.
 */
function getAttendanceTier(absents, warnAt, maxAbsents, isDark, isPerfect = false) {
    const remaining = Math.round((maxAbsents - absents) * 10) / 10;
    let tierKey;
    if (isPerfect)           tierKey = 'perfect';
    else if (remaining < 0)  tierKey = 'drop';
    else if (remaining <= 0) tierKey = 0;
    else if (remaining <= 1) tierKey = 1;
    else if (remaining <= 2) tierKey = 2;
    else                     tierKey = 3;

    const danger = !isPerfect && absents >= warnAt;
    const activeColor = isPerfect
        ? (isDark ? PERFECT_COLOR.dark : PERFECT_COLOR.light)
        : danger
            ? (isDark ? TIER_COLORS[tierKey].dark : TIER_COLORS[tierKey].light)
            : (isDark ? '#94a3b8' : '#2c3e50');

    return { remaining, tierKey, danger, activeColor };
}

function getWarningMessage(table, absents, warnAt, maxAbsents, forceNew = false, isPerfect = false) {
    const { remaining, tierKey } = getAttendanceTier(absents, warnAt, maxAbsents, false, isPerfect);

    // Return cached message if not forced, same tier, same absents, AND same maxAbsents
    if (!forceNew && table._ffCachedWarnKey === tierKey && table._ffCachedAbsents === absents && table._ffCachedMaxAbsents === maxAbsents && table._ffCachedWarnMsg) {
        return table._ffCachedWarnMsg;
    }

    const pool = tierKey === 'perfect' ? PERFECT_ATT_MSGS : DESI_WARNS[tierKey];
    // Exclude the currently displayed template so re-rolling always produces a new line
    const currentTemplate = table._ffCachedRawTemplate;
    const available = (forceNew && pool.length > 1 && currentTemplate)
        ? pool.filter(t => t !== currentTemplate)
        : pool;
    const candidates = available.length > 0 ? available : pool;
    const rawTemplate = candidates[Math.floor(Math.random() * candidates.length)];
    const remainingStr = remaining === 1 ? '1 off' : `${Math.max(0, remaining)} offs`;

    const finalMsg = rawTemplate
        .replace(/{remaining}/g, remainingStr)
        .replace(/{absents}/g, absents)
        .replace(/{maxAbsents}/g, maxAbsents);

    table._ffCachedWarnKey = tierKey;
    table._ffCachedAbsents = absents;
    table._ffCachedMaxAbsents = maxAbsents;
    table._ffCachedRawTemplate = rawTemplate;
    table._ffCachedWarnMsg = finalMsg;
    return finalMsg;
}

// ── Build and inject the info bar ─────────────────────────────────────────
function buildBar(table, presenceIdx, durationIdx, cachedTabLinks) {
    // ─ detect credit hours from nearby heading ─
    const creditHours = Math.max(1, detectCreditHours(table));
    table._ffCreditHours = creditHours;

    // ─ count absent & conducted HOURS (each lecture × its duration) ─
    const dataRows = getDataRows(table);
    table._ffAttSig = `${dataRows.length}|${dataRows.map(r => r.textContent.trim().length).join(',')}`;
    let absentHours = 0;
    let totalMarkedHours = 0;
    let hasMarkedClasses = false;
    dataRows.forEach(row => {
        const tds = row.querySelectorAll('td');
        const presCell = tds[presenceIdx];
        const presText = presCell ? presCell.textContent.trim().toUpperCase() : '';
        const isMarkedRow = Boolean(presText && presText !== '-');
        const parsedDur = durationIdx >= 0 ? parseFloat(tds[durationIdx]?.textContent) : NaN;
        const dur = Number.isFinite(parsedDur) && parsedDur >= 0 ? parsedDur : 1;
        if (isMarkedRow) {
            hasMarkedClasses = true;
            totalMarkedHours += dur;
        }
        const isAbsentRow = presText === 'A';
        row.classList.toggle('ff-att-row-absent', isAbsentRow);
        if (presCell) {
            presCell.classList.toggle('ff-att-cell-absent', isAbsentRow);
            presCell.querySelectorAll('.ff-att-dispute-btn').forEach(el => el.remove());
            if (isAbsentRow) {
                const courseHeading = findCourseHeading(table) || 'Course';
                const courseCode = extractCourseCode(courseHeading) || 'COURSE';
                const rowMeta = extractAttendanceRowDetails(row, tds, durationIdx);
                const disputeBtn = document.createElement('button');
                disputeBtn.type = 'button';
                disputeBtn.className = 'ff-att-dispute-btn';
                disputeBtn.title = 'Draft attendance review email';
                disputeBtn.setAttribute('aria-label', `Draft attendance review email for ${courseCode} on ${rowMeta.date}`);
                disputeBtn.innerHTML = '<svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="16" rx="2"></rect><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"></path></svg>';
                disputeBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    openDisputeDialog({
                        courseHeading,
                        courseCode,
                        date: rowMeta.date,
                        duration: rowMeta.duration
                    });
                });
                presCell.appendChild(disputeBtn);
            }
        }
        if (isAbsentRow) {
            absentHours += dur;
        }
    });
    absentHours = Math.round(absentHours * 100) / 100;
    totalMarkedHours = Math.round(totalMarkedHours * 100) / 100;

    const baseMaxAbsents = creditHours * 3;   // 1cr→3h, 2cr→6h, 3cr→9h
    const maxAbsents = computeAllowedAbsentHours(creditHours, totalMarkedHours);
    const warnAt = Math.max(creditHours * 2, Math.round((maxAbsents - creditHours) * 100) / 100);

    const absents = absentHours; // alias for readability below
    const isPerfect = absents === 0 && hasMarkedClasses;

    // ─ detect current theme ─
    const isDark = document.documentElement.classList.contains('ff-dark');
    const tier   = getAttendanceTier(absents, warnAt, maxAbsents, isDark, isPerfect);
    const { danger, activeColor } = tier;

    // ─ build bar ─
    const bar = document.createElement('div');
    bar.className = 'ff-att-bar';

    // Counter pill
    const counter = document.createElement('span');
    counter.className = 'ff-att-counter';
    counter.style.color = activeColor;
    counter.textContent = `Absent Hours: ${absents} / ${maxAbsents}h`;
    if (maxAbsents > baseMaxAbsents) {
        const bonus = Math.round((maxAbsents - baseMaxAbsents) * 10) / 10;
        counter.title = `Adjusted from ${baseMaxAbsents}h (+${bonus}h) based on ${totalMarkedHours}h conducted classes (≥80% rule)`;
    }

    // Warning or 100% attendance message
    const warn = document.createElement('button');
    warn.type = 'button';
    if (danger || isPerfect) {
        warn.className = 'ff-att-warn';
        warn.style.color = activeColor;
        warn.title = 'Click to roll';
        warn.textContent = getWarningMessage(table, absents, warnAt, maxAbsents, false, isPerfect);

        let isRolling = false;
        warn.addEventListener('click', () => {
            if (isRolling) return;
            isRolling = true;
            warn.style.transform = 'scale(0.92)';
            warn.style.opacity = '0.5';
            setTimeout(() => {
                warn.textContent = getWarningMessage(table, absents, warnAt, maxAbsents, true, isPerfect);
                warn.style.transform = 'scale(1)';
                warn.style.opacity = '1';
                setTimeout(() => { isRolling = false; }, 140);
            }, 120);
        });
    }

    // Filter button
    let filtered = Boolean(table._ffAttFiltered);
    const sortBtn = document.createElement('button');
    sortBtn.type = 'button';
    sortBtn.className = 'ff-att-filter-btn' + (filtered ? ' is-active' : '');
    sortBtn.textContent = filtered ? 'Show All' : 'Show Absents Only';

    sortBtn.addEventListener('click', () => {
        const rows = getDataRows(table);
        if (!filtered) {
            rows.forEach(row => {
                const presCell = row.querySelectorAll('td')[presenceIdx];
                const isAbsent = presCell && presCell.textContent.trim().toUpperCase() === 'A';
                if (isAbsent) {
                    row.style.display = '';
                    delete row.dataset.ffAttHidden;
                } else {
                    row.style.display = 'none';
                    row.dataset.ffAttHidden = '1';
                }
            });
            sortBtn.textContent = 'Show All';
            filtered = true;
        } else {
            rows.forEach(row => {
                row.style.display = '';
                delete row.dataset.ffAttHidden;
            });
            sortBtn.textContent = 'Show Absents Only';
            filtered = false;
        }
        sortBtn.classList.toggle('is-active', filtered);
        table._ffAttFiltered = filtered;
    });

    bar.appendChild(counter);
    if (danger || isPerfect) bar.appendChild(warn);
    bar.appendChild(sortBtn);

    while (table.previousElementSibling && table.previousElementSibling.classList.contains('ff-att-bar')) {
        table.previousElementSibling.remove();
    }
    table.parentNode.insertBefore(bar, table);

    syncTabWarningDot(table, tier, dataRows.length, isDark, cachedTabLinks);
}

// ── Helpers ───────────────────────────────────────────────────────────────
function getDataRows(table) {
    // Returns only data rows (skipping header even on headerless-<thead> tables with implicit <tbody>)
    const thead = table.querySelector('thead');
    const tbody = table.querySelector('tbody');
    if (thead && tbody) return Array.from(tbody.querySelectorAll('tr'));
    const allRows = Array.from((tbody || table).querySelectorAll('tr'));
    if (allRows.length === 0) return [];
    const first = allRows[0];
    const hasTh = first.querySelector('th') !== null;
    const isHeaderText = first.textContent.trim().toLowerCase().includes('presence');
    return (!thead && (hasTh || isHeaderText)) ? allRows.slice(1) : allRows;
}

function extractCourseCode(text) {
    const cleaned = String(text || '').replace(/[\s-]+/g, '').trim();
    const match = cleaned.match(/([A-Z]{2,4}\d{4})/i);
    return match ? match[1].toUpperCase() : '';
}

function findCourseHeading(table) {
    if (table._ffCourseHeading) return table._ffCourseHeading;
    let heading = '';
    let node = table.parentElement;
    for (let i = 0; i < 6 && node; i++) {
        const headings = node.querySelectorAll('h2,h3,h4,h5,h6,[class*="title"],[class*="heading"]');
        for (const h of headings) {
            const txt = h.textContent.trim();
            if (/[A-Z]{2,4}[\s-]?\d{4}/i.test(txt)) {
                heading = txt;
                break;
            }
        }
        if (heading) break;

        let sib = node.previousElementSibling;
        for (let j = 0; j < 4 && sib; j++) {
            const txt = sib.textContent?.trim() || '';
            if (/[A-Z]{2,4}[\s-]?\d{4}/i.test(txt)) { heading = txt; break; }
            sib = sib.previousElementSibling;
        }
        if (heading) break;
        node = node.parentElement;
    }
    if (!heading) {
        const paneId = table.closest('.tab-pane')?.id || '';
        if (/[A-Z]{2,4}[\s-]?\d{4}/i.test(paneId)) heading = paneId;
    }
    if (heading) table._ffCourseHeading = heading;
    return heading;
}

function detectCreditHours(table) {
    const heading = findCourseHeading(table);

    // ── Strategy 1: look up exact credit hours from transcript data ──────
    const courseCode = extractCourseCode(heading);
    if (courseCode && typeof window.ffGetCreditHours === 'function') {
        const fromTranscript = window.ffGetCreditHours(courseCode);
        if (fromTranscript !== null && fromTranscript > 0) return fromTranscript;
    }

    // ── Strategy 2: name-based heuristic (fallback) ──────────────────────
    const text = heading.toLowerCase();
    const prefix = (courseCode.match(/^([A-Z]{2,4})\d{4}/) || [])[1] || '';

    if (['CL','EL','SL'].includes(prefix) || text.includes(' lab')) return 1;
    if (prefix === 'SS') return 2;
    return 3;
}

function findSubjectTabForTable(table, cachedTabLinks) {
    const tabLinks = cachedTabLinks || getSubjectTabLinks();
    if (tabLinks.length === 0) return null;

    const portlet = table.closest('.m-portlet, .card');
    const pickPreferred = (matches) => {
        if (matches.length === 0) return null;
        if (matches.length === 1 || !portlet) return matches[0];
        return matches.find(el => portlet.contains(el)) || matches[0];
    };

    // ── Primary: match Bootstrap/Metronic .tab-pane id to tab target ─────
    const pane = table.closest('.tab-pane');
    if (pane && pane.id) {
        const paneId = pane.id;
        const paneMatches = tabLinks.filter(link => {
            const href = link.getAttribute('href') || '';
            const hashIdx = href.indexOf('#');
            const hrefId = hashIdx >= 0 ? href.slice(hashIdx + 1) : '';
            const target = link.getAttribute('data-target') || link.getAttribute('data-bs-target') || '';
            const targetId = target.startsWith('#') ? target.slice(1) : '';
            const controls = link.getAttribute('aria-controls') || '';
            return hrefId === paneId || targetId === paneId || controls === paneId;
        });
        const matched = pickPreferred(paneMatches);
        if (matched) return matched;
    }

    // ── Fallback: match extracted course code against tab text ───────────
    const heading = findCourseHeading(table);
    const courseCode = extractCourseCode(heading) || extractCourseCode(pane?.id || '');
    if (!courseCode) return null;

    const codeRegex = new RegExp(`(?:^|[^A-Z0-9])${courseCode.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$|[^A-Z0-9])`, 'i');
    const textMatches = tabLinks.filter(link => codeRegex.test(link.textContent.trim()));
    return pickPreferred(textMatches);
}

/**
 * Adds or clears a color-coded warning dot in the subject tab without altering tab dimensions.
 */
function syncTabWarningDot(table, tier, rowCount, isDark, cachedTabLinks) {
    const tabLink = findSubjectTabForTable(table, cachedTabLinks);
    if (!tabLink || tabLink.tagName === 'INPUT') return;

    // Never let a 0-row duplicate/placeholder table erase an active dot on the same tab
    if (rowCount === 0 && tabLink.querySelector('.ff-att-tab-dot')) return;

    tabLink.querySelectorAll('.ff-att-tab-dot').forEach(el => el.remove());

    const courseCode = extractCourseCode(findCourseHeading(table) || tabLink.textContent || '') || 'Course';
    if (!tier.danger) {
        tabLink.classList.remove('ff-att-tab-host');
        if (tier.tierKey === 'perfect') {
            tabLink.setAttribute('title', `${courseCode} — 100% attendance`);
            tabLink.setAttribute('aria-label', `${courseCode}, 100% attendance`);
            tabLink.dataset.ffAttLabelSet = '1';
        } else if (tabLink.dataset.ffAttLabelSet === '1') {
            tabLink.removeAttribute('title');
            tabLink.removeAttribute('aria-label');
            delete tabLink.dataset.ffAttLabelSet;
        }
        return;
    }

    const statusLabel = tier.tierKey === 'drop'
        ? `${courseCode} — attendance limit exceeded`
        : tier.remaining <= 0
            ? `${courseCode} — 0 offs left`
            : `${courseCode} — ${tier.remaining} ${tier.remaining === 1 ? 'off' : 'offs'} left`;
    tabLink.setAttribute('title', statusLabel);
    tabLink.setAttribute('aria-label', statusLabel);
    tabLink.dataset.ffAttLabelSet = '1';

    tabLink.classList.add('ff-att-tab-host');
    const dot = document.createElement('span');
    dot.className = 'ff-att-tab-dot';
    dot.setAttribute('aria-hidden', 'true');
    dot.dataset.ffAttTier = String(tier.tierKey);
    dot.style.setProperty('background-color', tier.activeColor, 'important');
    if (isDark) {
        dot.style.setProperty('box-shadow', `0 0 6px ${tier.activeColor}80`, 'important');
    }
    tabLink.appendChild(dot);
}

function clearTabWarningDots() {
    document.querySelectorAll('.ff-att-tab-dot').forEach(el => el.remove());
    document.querySelectorAll('.ff-att-tab-host').forEach(el => el.classList.remove('ff-att-tab-host'));
    document.querySelectorAll('[data-ff-att-label-set="1"]').forEach(el => {
        el.removeAttribute('title');
        el.removeAttribute('aria-label');
        delete el.dataset.ffAttLabelSet;
    });
}

// ── Custom Semester Dropdown (matches Marks tab selector) ──────────────────
function tearDownSemesterDropdown() {
    clearTimeout(_attSemLoadingTimer);
    _attSemLoadingTimer = null;
    if (_attSemOutsideClick) {
        document.removeEventListener('click', _attSemOutsideClick);
        _attSemOutsideClick = null;
    }
    if (_attSemEscapeHandler) {
        document.removeEventListener('keydown', _attSemEscapeHandler);
        _attSemEscapeHandler = null;
    }
    document.querySelectorAll('.ff-att-sem-wrapper').forEach(el => el.remove());
    document.querySelectorAll('select[data-ff-att-sem-hidden="1"]').forEach(sel => {
        sel.style.display = '';
        delete sel.dataset.ffAttSemHidden;
    });
}

function enhanceSemesterDropdown() {
    const nativeSelect = document.querySelector('select#SemId');
    if (!nativeSelect || nativeSelect.options.length === 0) return;

    const existing = document.querySelector('.ff-att-sem-wrapper');
    if (nativeSelect.dataset.ffAttSemHidden === '1' && existing && existing.isConnected) return;

    tearDownSemesterDropdown();

    nativeSelect.dataset.ffAttSemHidden = '1';
    nativeSelect.style.display = 'none';

    const selectedOpt = nativeSelect.selectedOptions[0] || nativeSelect.options[0];
    const selectedValue = nativeSelect.value || (selectedOpt ? selectedOpt.value : '');
    const selectedLabel = (selectedOpt ? selectedOpt.textContent : 'Current').trim();

    const semWrapper = document.createElement('div');
    semWrapper.className = 'ff-semester-wrapper ff-att-sem-wrapper';

    const semBtn = document.createElement('button');
    semBtn.type = 'button';
    semBtn.className = 'ff-semester-selector';
    semBtn.setAttribute('aria-haspopup', 'listbox');
    semBtn.setAttribute('aria-expanded', 'false');

    const semBtnLabel = document.createElement('span');
    semBtnLabel.textContent = selectedLabel;
    semBtn.appendChild(semBtnLabel);
    semBtn.insertAdjacentHTML(
        'beforeend',
        '<svg class="ff-semester-chevron" aria-hidden="true" xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"></polyline></svg>'
    );

    const dropdown = document.createElement('div');
    dropdown.className = 'ff-semester-dropdown';
    dropdown.setAttribute('role', 'listbox');

    const syncSemOpen = (isOpen) => {
        dropdown.classList.toggle('open', isOpen);
        semBtn.classList.toggle('open', isOpen);
        semBtn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    };

    Array.from(nativeSelect.options).forEach(opt => {
        const isSelected = opt.value === selectedValue;
        const optLabel = opt.textContent.trim();
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'ff-semester-option' + (isSelected ? ' active' : '');
        item.dataset.value = opt.value;
        item.setAttribute('role', 'option');
        item.setAttribute('aria-selected', isSelected ? 'true' : 'false');
        item.textContent = optLabel;
        item.addEventListener('click', (e) => {
            if (opt.value === nativeSelect.value) {
                syncSemOpen(false);
                if (e.detail === 0) semBtn.focus();
                return;
            }
            const prevLabel = semBtnLabel.textContent;
            syncSemOpen(false);
            semBtnLabel.textContent = optLabel + ' (Loading...)';
            clearTimeout(_attSemLoadingTimer);
            let submitFallbackTimer = null;
            const cancelTimers = () => {
                clearTimeout(_attSemLoadingTimer);
                clearTimeout(submitFallbackTimer);
            };
            _attSemLoadingTimer = setTimeout(() => {
                if (semBtnLabel.isConnected) semBtnLabel.textContent = nativeSelect.selectedOptions[0]?.textContent?.trim() || prevLabel;
            }, 5000);
            window.addEventListener('pagehide', cancelTimers, { once: true });

            nativeSelect.value = opt.value;
            dropdown.querySelectorAll('.ff-semester-option').forEach(btnOpt => {
                const nowActive = btnOpt.dataset.value === opt.value;
                btnOpt.classList.toggle('active', nowActive);
                btnOpt.setAttribute('aria-selected', nowActive ? 'true' : 'false');
            });
            nativeSelect.dispatchEvent(new Event('change', { bubbles: true }));
            if (typeof window.$ !== 'undefined') window.$(nativeSelect).trigger('change');
            else if (!nativeSelect.getAttribute('onchange')) {
                const form = nativeSelect.closest('form');
                if (form) {
                    submitFallbackTimer = setTimeout(() => {
                        if (nativeSelect.isConnected && form.isConnected) form.submit();
                    }, 150);
                }
            }
        });
        dropdown.appendChild(item);
    });

    semBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        syncSemOpen(!dropdown.classList.contains('open'));
    });

    semBtn.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            if (!dropdown.classList.contains('open')) syncSemOpen(true);
            const items = Array.from(dropdown.querySelectorAll('.ff-semester-option'));
            if (items.length === 0) return;
            const target = e.key === 'ArrowUp'
                ? items[items.length - 1]
                : (dropdown.querySelector('.ff-semester-option.active') || items[0]);
            target.focus();
        }
    });

    _attSemOutsideClick = (e) => {
        if (!semWrapper.contains(e.target)) {
            syncSemOpen(false);
        }
    };
    _attSemEscapeHandler = (e) => {
        if (!dropdown.classList.contains('open')) return;
        if (e.key === 'Escape') {
            e.preventDefault();
            syncSemOpen(false);
            semBtn.focus();
            return;
        }
        if (e.key === 'Tab') {
            syncSemOpen(false);
            return;
        }
        const items = Array.from(dropdown.querySelectorAll('.ff-semester-option'));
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
    };
    document.addEventListener('click', _attSemOutsideClick);
    document.addEventListener('keydown', _attSemEscapeHandler);

    semWrapper.appendChild(semBtn);
    semWrapper.appendChild(dropdown);
    nativeSelect.insertAdjacentElement('afterend', semWrapper);
}

// ── Absent Lecture Review Email Draft Composer ────────────────────────────
const ATT_DISPUTE_DIALOG_ID = 'ff-att-dispute-dialog';
let _attDisputeSaveTimer = null;

function formatStudentSignature(rawId, cachedRoll) {
    const s = String(rawId || '').trim();
    let cleanName = '';
    if (typeof document !== 'undefined' && typeof document.querySelector === 'function') {
        const nameEl = document.querySelector('#m_header_topbar .m-topbar__username, .m-topbar__username, .m-topbar .username');
        if (nameEl) {
            const raw = String(nameEl.textContent || '')
                .replace(/^(hello|hi|welcome)(?:\s+(?:mr|ms|mrs|miss)\.?)?[,:\s]+/i, '')
                .replace(/\s+/g, ' ')
                .trim();
            if (raw && !/^(student|user)$/i.test(raw)) cleanName = raw;
        }
    }
    if (!cleanName && s && !s.includes('@') && /_/.test(s)) {
        cleanName = s.split(/_+/).filter(Boolean).map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
    }

    let roll = String(cachedRoll || '').trim();
    if (!roll) {
        const emailMatch = s.match(/^([a-z])(\d{2})(\d{4})@/i);
        if (emailMatch) roll = `${emailMatch[2]}${emailMatch[1].toUpperCase()}-${emailMatch[3]}`;
    }

    if (cleanName && roll && cleanName.toLowerCase() !== roll.toLowerCase()) {
        return `${cleanName} (${roll})`;
    }
    return roll || cleanName || (s && !s.includes('@') ? s : '') || 'Student';
}

function extractAttendanceRowDetails(row, tds, durationIdx) {
    const cells = Array.from(tds || row.querySelectorAll('td'));
    let date = '';
    for (const td of cells) {
        const txt = td.textContent.replace(/\s+/g, ' ').trim();
        if (/\d{1,2}[-/\s](?:[A-Za-z]{3}|\d{1,2})[-/\s]\d{2,4}/.test(txt) || /\d{4}-\d{2}-\d{2}/.test(txt)) {
            date = txt;
            break;
        }
    }
    const parsedDur = durationIdx >= 0 && cells[durationIdx] ? parseFloat(cells[durationIdx].textContent) : NaN;
    const duration = Number.isFinite(parsedDur) && parsedDur >= 0 ? parsedDur : 1;
    return { date: date || 'the session date', duration };
}

function cleanCourseHeading(raw) {
    return String(raw || '')
        .replace(/attendance\s*pe?r?centage[\s\S]*/i, '')
        .replace(/\s+/g, ' ')
        .trim();
}

function buildDisputeEmailDraft(info) {
    const courseLabel = cleanCourseHeading(info.courseHeading) || info.courseCode || 'this course';
    const date = info.date || 'the session date';
    const dur = Number.isFinite(info.duration) ? info.duration : 1;
    const teacherName = (info.teacherName || '').trim() || 'Sir / Ma\'am';
    const section = (info.section || '').trim();
    const reason = (info.reason || '').trim();
    const roll = (info.roll || '').trim() || 'Student';
    const subject = `Attendance review request — ${info.courseCode || courseLabel} — ${date}`;
    const lines = [
        `Dear ${teacherName},`,
        '',
        `I am writing to respectfully request a review of my attendance record for ${courseLabel} on ${date} (${dur}h session). The FLEX portal currently shows me marked Absent.`,
    ];
    if (section) lines.push('', `Section: ${section}`);
    if (reason) lines.push('', reason);
    lines.push(
        '',
        'If class records confirm that I was present, could you please update my attendance? Thank you for your time.',
        '',
        'Regards,',
        roll
    );
    return { subject, body: lines.join('\n') };
}

function buildGmailComposeUrl(toEmail, subject, body) {
    const to = encodeURIComponent(String(toEmail || '').trim());
    const su = encodeURIComponent(String(subject || ''));
    const bd = encodeURIComponent(String(body || ''));
    return `https://mail.google.com/mail/?view=cm&fs=1&to=${to}&su=${su}&body=${bd}`;
}

function openDisputeDialog(ctx) {
    clearTimeout(_attDisputeSaveTimer);
    _attDisputeSaveTimer = null;
    document.getElementById(ATT_DISPUTE_DIALOG_ID)?.remove();

    const dialog = document.createElement('dialog');
    dialog.id = ATT_DISPUTE_DIALOG_ID;
    dialog.className = 'ff-att-dispute-dialog';
    dialog.setAttribute('closedby', 'any');
    dialog.setAttribute('aria-labelledby', 'ff-att-dispute-title');

    dialog.innerHTML = `
        <div class="ff-att-dispute-head">
            <h3 id="ff-att-dispute-title">Draft Attendance Review Email</h3>
            <button type="button" class="ff-att-dispute-close" aria-label="Close">×</button>
        </div>
        <div class="ff-att-dispute-body">
            <div class="ff-att-dispute-meta"></div>
            <div class="ff-att-dispute-grid">
                <label>Instructor Name <input type="text" data-field="name" placeholder="e.g. Sir Ali Khan"></label>
                <label>Instructor Email <input type="email" data-field="email" placeholder="name@nu.edu.pk"></label>
            </div>
            <label>Your Section <input type="text" data-field="section" placeholder="e.g. BCS-5A"></label>
            <label>Reason / Details <textarea data-field="reason" rows="3" maxlength="1200" placeholder="Briefly explain why you are requesting a review…"></textarea></label>
            <div class="ff-att-dispute-preview-wrap">
                <div class="ff-att-dispute-preview-label">Email Preview</div>
                <pre class="ff-att-dispute-preview"></pre>
            </div>
        </div>
        <div class="ff-att-dispute-foot">
            <button type="button" class="ff-att-dispute-copy">Copy Draft</button>
            <a class="ff-att-dispute-gmail" target="_blank" rel="noopener noreferrer">Open in Gmail <svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"></path><path d="m12 5 7 7-7 7"></path></svg></a>
        </div>
    `;

    // Fallback for browsers without <dialog closedby="any">
    if (typeof HTMLDialogElement !== 'undefined' && !('closedBy' in HTMLDialogElement.prototype)) {
        dialog.addEventListener('click', (event) => {
            if (event.target !== dialog) return;
            const rect = dialog.getBoundingClientRect();
            const inside = (
                rect.top <= event.clientY &&
                event.clientY <= rect.top + rect.height &&
                rect.left <= event.clientX &&
                event.clientX <= rect.left + rect.width
            );
            if (!inside) dialog.close();
        });
    }

    const cleanHeading = cleanCourseHeading(ctx.courseHeading) || ctx.courseCode || 'Course';
    const metaEl = dialog.querySelector('.ff-att-dispute-meta');
    metaEl.textContent = `${cleanHeading} · ${ctx.date} (${ctx.duration}h)`;
    const nameIn = dialog.querySelector('[data-field="name"]');
    const emailIn = dialog.querySelector('[data-field="email"]');
    const sectionIn = dialog.querySelector('[data-field="section"]');
    const reasonIn = dialog.querySelector('[data-field="reason"]');
    const previewEl = dialog.querySelector('.ff-att-dispute-preview');
    const gmailLink = dialog.querySelector('.ff-att-dispute-gmail');
    const copyBtn = dialog.querySelector('.ff-att-dispute-copy');
    const closeBtn = dialog.querySelector('.ff-att-dispute-close');

    const rawId = (typeof window.ffGetCurrentStudentId === 'function' ? window.ffGetCurrentStudentId() : '') || '';
    const studentScope = (rawId || 'default').toLowerCase();
    const contactScope = `${studentScope}::${String(ctx.courseCode || 'COURSE').toUpperCase()}`;
    let cachedRoll = '';

    const syncDraft = () => {
        const draft = buildDisputeEmailDraft({
            courseHeading: cleanHeading,
            courseCode: ctx.courseCode,
            date: ctx.date,
            duration: ctx.duration,
            teacherName: nameIn.value,
            section: sectionIn.value,
            reason: reasonIn.value,
            roll: formatStudentSignature(rawId, cachedRoll)
        });
        previewEl.textContent = `Subject: ${draft.subject}\n\n${draft.body}`;
        gmailLink.href = buildGmailComposeUrl(emailIn.value, draft.subject, draft.body);
        return draft;
    };

    const persistContacts = () => {
        clearTimeout(_attDisputeSaveTimer);
        _attDisputeSaveTimer = setTimeout(() => {
            _attDisputeSaveTimer = null;
            try {
                chrome.storage.local.get(['ff_instructor_contacts_v1', 'ff_student_section_v1'], (res) => {
                    const map = (res && res.ff_instructor_contacts_v1 && typeof res.ff_instructor_contacts_v1 === 'object')
                        ? { ...res.ff_instructor_contacts_v1 }
                        : {};
                    const secMap = (res && res.ff_student_section_v1 && typeof res.ff_student_section_v1 === 'object')
                        ? { ...res.ff_student_section_v1 }
                        : {};
                    map[contactScope] = { name: nameIn.value.trim(), email: emailIn.value.trim() };
                    secMap[studentScope] = sectionIn.value.trim();
                    chrome.storage.local.set({
                        ff_instructor_contacts_v1: map,
                        ff_student_section_v1: secMap
                    });
                });
            } catch (e) {}
        }, 250);
    };

    try {
        chrome.storage.local.get(['ff_instructor_contacts_v1', 'ff_student_section_v1', 'ff_student_profile_v1'], (res) => {
            const map = res && res.ff_instructor_contacts_v1;
            const saved = map && map[contactScope];
            if (saved) {
                if (saved.name) nameIn.value = saved.name;
                if (saved.email) emailIn.value = saved.email;
            }
            const profMap = res && res.ff_student_profile_v1;
            const profile = profMap && (profMap[studentScope] || (studentScope === 'default' ? profMap.default : null));
            if (profile && profile.roll) {
                cachedRoll = String(profile.roll).trim();
            }
            const secMap = res && res.ff_student_section_v1;
            if (secMap && typeof secMap === 'object' && typeof secMap[studentScope] === 'string' && secMap[studentScope].trim()) {
                sectionIn.value = secMap[studentScope];
            } else if (profile && typeof profile.section === 'string' && profile.section.trim()) {
                sectionIn.value = profile.section.trim();
            }
            syncDraft();
        });
    } catch (e) {}

    [nameIn, emailIn, sectionIn, reasonIn].forEach((el) => {
        el.addEventListener('input', () => {
            syncDraft();
            if (el !== reasonIn) persistContacts();
        });
    });

    copyBtn.addEventListener('click', () => {
        const draft = syncDraft();
        const full = `${emailIn.value.trim() ? `To: ${emailIn.value.trim()}\n` : ''}Subject: ${draft.subject}\n\n${draft.body}`;
        const flash = (label) => {
            copyBtn.textContent = label;
            setTimeout(() => { copyBtn.textContent = 'Copy Draft'; }, 1600);
        };
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            navigator.clipboard.writeText(full).then(() => flash('Copied!')).catch(() => flash('Copy failed'));
        } else {
            flash('Copy unavailable');
        }
    });

    closeBtn.addEventListener('click', () => {
        if (typeof dialog.close === 'function') dialog.close();
        else dialog.removeAttribute('open');
    });
    dialog.addEventListener('close', () => {
        clearTimeout(_attDisputeSaveTimer);
        _attDisputeSaveTimer = null;
        dialog.remove();
        const blurTrigger = () => {
            const ae = document.activeElement;
            if (ae && ae.classList && ae.classList.contains('ff-att-dispute-btn')) ae.blur();
        };
        blurTrigger();
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(blurTrigger);
    });

    syncDraft();
    dialog.tabIndex = -1;
    document.body.appendChild(dialog);
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    if (typeof dialog.focus === 'function') dialog.focus({ preventScroll: true });
}

// ── Cleanup (called by ff-observer tearDown) ───────────────────────────────
function tearDownAttendance() {
    if (attObserver) { attObserver.disconnect(); attObserver = null; }
    if (_attThemeListener) {
        window.removeEventListener('ff-theme-changed', _attThemeListener);
        _attThemeListener = null;
    }
    if (_attCreditListener) {
        window.removeEventListener('ff-credit-cache-updated', _attCreditListener);
        _attCreditListener = null;
    }
    _lastAttIsDark = null;
    clearTimeout(attTimer);
    const bars = document.querySelectorAll('.ff-att-bar');
    document.querySelectorAll('table tr[data-ff-att-hidden="1"]').forEach(row => {
        row.style.display = '';
        delete row.dataset.ffAttHidden;
    });
    _activeTables.forEach((_, tbl) => {
        tbl._ffAttFiltered = false;
        delete tbl._ffCourseHeading;
        delete tbl._ffAttSig;
    });
    clearTimeout(_attDisputeSaveTimer);
    _attDisputeSaveTimer = null;
    document.querySelectorAll('.ff-att-dispute-btn').forEach(el => el.remove());
    document.getElementById(ATT_DISPUTE_DIALOG_ID)?.remove();
    document.querySelectorAll('table.ff-att-table').forEach(tbl => tbl.classList.remove('ff-att-table'));
    bars.forEach(el => el.remove());
    clearTabWarningDots();
    tearDownSemesterDropdown();
    _processedTables = new WeakSet();
    _activeTables.clear();
}

    window.ffFormatStudentSignature      = formatStudentSignature;
    window.ffExtractAttendanceRowDetails = extractAttendanceRowDetails;
    window.ffBuildDisputeEmailDraft      = buildDisputeEmailDraft;
    window.ffBuildGmailComposeUrl        = buildGmailComposeUrl;
    window.ffRunAttendance               = runAttendance;
    window.ffTearDownAttendance = tearDownAttendance;
})();
