// ff-transcript-letter.js — Celebratory semester transcript letter & dock controller
// Depends on: ff-letter-messages.json (lazy-loaded into window.FF_LETTER_DATA)
(function () {
    'use strict';

    const STORAGE_KEY = 'ff_transcript_letters';
    const TERM_ORDER = { spring: 1, summer: 2, fall: 3 };
    const MIN_ELIGIBLE_RANK = 20263; // Fall 2026 (2026 * 10 + 3)

    const PENDING_GRADES = new Set(['', '-', '—', '–', 'I', 'IP', 'PENDING', 'TBA', 'N/A']);
    const FINAL_GPA_GRADES = new Set(['A+', 'A', 'A-', 'B+', 'B', 'B-', 'C+', 'C', 'C-', 'D+', 'D', 'F']);
    const FINAL_NC_GRADES = new Set(['S', 'U', 'NC', 'P']);

    const _ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    function escHtml(str) {
        return String(str == null ? '' : str).replace(/[&<>"']/g, ch => _ESC_MAP[ch]);
    }

    let _memoryStore = null;
    let _renderToken = 0;
    let _modalKeyHandler = null;
    let _flyCleanupTimer = null;
    let _sparkleCleanupTimer = null;
    let _letterDataPromise = null;
    let _lastTriggerEl = null;
    let _inertShell = null;

    function getData() {
        return window.FF_LETTER_DATA || null;
    }

    function loadLetterData() {
        const existing = getData();
        if (existing) return Promise.resolve(existing);
        if (_letterDataPromise) return _letterDataPromise;
        let url = '';
        try {
            if (typeof chrome === 'undefined' || !chrome.runtime || typeof chrome.runtime.getURL !== 'function') {
                return Promise.resolve(null);
            }
            url = chrome.runtime.getURL('ff-letter-messages.json');
        } catch (e) {
            return Promise.resolve(null);
        }
        _letterDataPromise = fetch(url)
            .then((res) => {
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                return res.json();
            })
            .then((data) => {
                if (!data || !Array.isArray(data.TIERS)) {
                    throw new Error('Invalid letter data payload');
                }
                window.FF_LETTER_DATA = data;
                return data;
            })
            .catch(() => {
                _letterDataPromise = null;
                return null;
            });
        return _letterDataPromise;
    }

    function ensureLetterFontsInjected() {
        try {
            if (document.getElementById('ff-letter-fonts')) return;
            if (typeof chrome === 'undefined' || !chrome.runtime || typeof chrome.runtime.getURL !== 'function') return;
            const style = document.createElement('style');
            style.id = 'ff-letter-fonts';
            style.textContent = [
                `@font-face { font-family: 'Playpen Sans'; font-style: normal; font-weight: 400 600; font-display: swap; src: url('${chrome.runtime.getURL('fonts/PlaypenSans-Variable.woff2')}') format('woff2'); }`,
                `@font-face { font-family: 'Fredoka'; font-style: normal; font-weight: 600 700; font-display: swap; src: url('${chrome.runtime.getURL('fonts/Fredoka-Variable.woff2')}') format('woff2'); }`
            ].join('\n');
            const target = document.head || document.documentElement || document.body;
            if (target) target.appendChild(style);
        } catch (e) {}
    }

    function parseSemesterInfo(semName) {
        if (!semName || typeof semName !== 'string') return null;
        const m = semName.match(/\b(Spring|Summer|Fall)\s+(\d{4})\b/i);
        if (!m) return null;
        const rawTerm = m[1].toLowerCase();
        const term = rawTerm.charAt(0).toUpperCase() + rawTerm.slice(1);
        const year = parseInt(m[2], 10);
        if (!Number.isFinite(year)) return null;
        const order = TERM_ORDER[rawTerm];
        if (!order) return null;
        return {
            term,
            year,
            rank: year * 10 + order,
            key: `${rawTerm}_${year}`,
            displayName: `${term} ${year}`
        };
    }

    function isSemesterEligible(semName) {
        const info = parseSemesterInfo(semName);
        return Boolean(info && info.rank >= MIN_ELIGIBLE_RANK);
    }

    function isCourseNonCredit(course) {
        if (!course) return false;
        const type = String(course.type || '').replace(/[-_]/g, ' ').replace(/\s+/g, ' ').trim().toUpperCase();
        const remarks = String(course.remarks || '').replace(/[-_]/g, ' ').replace(/\s+/g, ' ').trim().toUpperCase();
        const grade = String(course.grade || '').trim().toUpperCase();
        const name = String(course.name || course.courseName || '').replace(/\s+/g, ' ').trim().toUpperCase();
        if (type.includes('NON CREDIT') || type === 'NC' || type === 'AUDIT') return true;
        if (/\bNC\b/.test(remarks) || remarks.includes('NON CREDIT')) return true;
        if (FINAL_NC_GRADES.has(grade)) return true;
        const rawCr = course.crhrs !== undefined ? course.crhrs : course.cr;
        if (rawCr !== undefined && rawCr !== null && rawCr !== '') {
            const parsed = parseFloat(rawCr);
            if (parsed === 0 || (typeof rawCr === 'string' && rawCr.trim().toUpperCase() === 'NC')) return true;
        }
        if (name.includes('(NC)') || name.includes('(NON-CREDIT)') || name.includes('(NON CREDIT)') || name.includes('NON-CREDIT') || name.includes('NON CREDIT')) return true;
        return false;
    }

    function isSemesterFinalized(sem) {
        if (!sem || !Array.isArray(sem.courses) || sem.courses.length === 0) return false;
        if (!(sem.gpaCrHrs > 0)) return false;
        const sgpaNum = parseFloat(sem.sgpa);
        if (!Number.isFinite(sgpaNum) || sgpaNum < 0 || sgpaNum > 4.01) return false;

        for (let i = 0; i < sem.courses.length; i++) {
            const c = sem.courses[i];
            if (!c) continue;
            const g = String(c.grade || '').trim().toUpperCase();
            if (g === 'W') continue;

            if (isCourseNonCredit(c)) {
                if (PENDING_GRADES.has(g)) return false;
                continue;
            }

            if (PENDING_GRADES.has(g) || !FINAL_GPA_GRADES.has(g)) {
                return false;
            }
        }
        return true;
    }

    function resolveTier(sgpaNum) {
        const data = getData();
        const tiers = data && Array.isArray(data.TIERS) ? data.TIERS : [];
        if (tiers.length === 0) return null;
        const val = Number.isFinite(sgpaNum) ? sgpaNum : 0;
        for (let i = 0; i < tiers.length; i++) {
            if (val >= tiers[i].minSgpa) return tiers[i];
        }
        return tiers[tiers.length - 1];
    }

    function secureRandomInt(max) {
        if (!(max > 1)) return 0;
        try {
            if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
                const arr = new Uint32Array(1);
                const limit = Math.floor(0x100000000 / max) * max;
                let rand;
                do {
                    crypto.getRandomValues(arr);
                    rand = arr[0];
                } while (rand >= limit);
                return rand % max;
            }
        } catch (e) {}
        return Math.floor(Math.random() * max);
    }

    function pickNonRepeatingIndex(poolLength, usedIndicesSet) {
        if (!(poolLength > 0)) return 0;
        const unused = [];
        for (let i = 0; i < poolLength; i++) {
            if (!usedIndicesSet || !usedIndicesSet.has(i)) unused.push(i);
        }
        if (unused.length > 0) {
            return unused[secureRandomInt(unused.length)];
        }
        return secureRandomInt(poolLength);
    }

    function getStudentFirstName() {
        try {
            const el = document.querySelector('.m-topbar .username, .m-topbar [class*="name"]');
            const raw = (el && el.textContent ? el.textContent : '').replace(/\s+/g, ' ').trim();
            if (!raw) return 'Student';
            const cleaned = raw.replace(/^(hello|hi|welcome)[,:\s]+/i, '').trim();
            if (!cleaned) return 'Student';
            const tokens = cleaned.split(/\s+/);
            const nameParts = [];
            for (let i = 0; i < tokens.length; i++) {
                if (/\d/.test(tokens[i])) continue;
                const tok = tokens[i].replace(/^[^a-zA-Z]+|[^a-zA-Z]+$/g, '');
                if (!tok) continue;
                if (/^[a-zA-Z]+(?:[-'][a-zA-Z]+)*$/.test(tok)) {
                    const formatted = tok.split(/([-'])/).map(part => {
                        if (part === '-' || part === "'") return part;
                        return part.charAt(0).toUpperCase() + part.slice(1).toLowerCase();
                    }).join('');
                    nameParts.push(formatted);
                }
            }
            if (nameParts.length > 0) return nameParts.join(' ');
        } catch (e) {}
        return 'Student';
    }

    function readSessionBackup() {
        try {
            const raw = sessionStorage.getItem(STORAGE_KEY);
            if (!raw) return {};
            const parsed = JSON.parse(raw);
            return parsed && typeof parsed === 'object' ? parsed : {};
        } catch (e) {
            return {};
        }
    }

    function writeSessionBackup(records) {
        try {
            sessionStorage.setItem(STORAGE_KEY, JSON.stringify(records));
        } catch (e) {}
    }

    function loadAllRecords(callback) {
        if (_memoryStore && typeof _memoryStore === 'object') {
            callback(_memoryStore);
            return;
        }
        try {
            if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
                chrome.storage.local.get([STORAGE_KEY], (res) => {
                    if (chrome.runtime && chrome.runtime.lastError) {
                        _memoryStore = readSessionBackup();
                        callback(_memoryStore);
                        return;
                    }
                    const stored = res && res[STORAGE_KEY] && typeof res[STORAGE_KEY] === 'object'
                        ? res[STORAGE_KEY]
                        : readSessionBackup();
                    _memoryStore = Object.assign({}, stored);
                    callback(_memoryStore);
                });
                return;
            }
        } catch (e) {}
        _memoryStore = readSessionBackup();
        callback(_memoryStore);
    }

    function saveAllRecords(records) {
        _memoryStore = records;
        writeSessionBackup(records);
        try {
            if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
                chrome.storage.local.set({ [STORAGE_KEY]: records }, () => {
                    if (chrome.runtime && chrome.runtime.lastError) {
                        // Session backup already written
                    }
                });
            }
        } catch (e) {}
    }

    function computePaletteIndex(semInfo) {
        const data = getData();
        const len = data && Array.isArray(data.SEMESTER_PALETTES) ? data.SEMESTER_PALETTES.length : 1;
        const order = TERM_ORDER[semInfo.term.toLowerCase()] || 1;
        return Math.abs(semInfo.year * 3 + order) % Math.max(1, len);
    }

    function getUsedIndicesForTier(allRecords, tierId, excludeKey) {
        const usedMsg = new Set();
        const usedSal = new Set();
        Object.keys(allRecords || {}).forEach(k => {
            if (k === excludeKey) return;
            const rec = allRecords[k];
            if (rec && rec.tierId === tierId) {
                if (Number.isInteger(rec.messageIndex)) usedMsg.add(rec.messageIndex);
                if (Number.isInteger(rec.salutationIndex)) usedSal.add(rec.salutationIndex);
            }
        });
        return { usedMsg, usedSal };
    }

    function getOrCreateRecord(semInfo, sgpaStr, allRecords) {
        const data = getData();
        if (!data) return { record: null, changed: false };

        const sgpaNum = parseFloat(sgpaStr);
        const tier = resolveTier(sgpaNum);
        if (!tier) return { record: null, changed: false };

        const paletteIndex = computePaletteIndex(semInfo);
        const existing = allRecords[semInfo.key];
        const msgCount = tier.messages.length;
        const salCount = tier.salutations.length;
        const psCount = data.SUMMER_POSTSCRIPTS.length;

        if (existing && typeof existing === 'object') {
            let changed = false;
            if (!existing.opened && existing.tierId !== tier.id) {
                const { usedMsg, usedSal } = getUsedIndicesForTier(allRecords, tier.id, semInfo.key);
                existing.tierId = tier.id;
                existing.sgpa = sgpaStr;
                existing.messageIndex = pickNonRepeatingIndex(msgCount, usedMsg);
                existing.salutationIndex = pickNonRepeatingIndex(salCount, usedSal);
                changed = true;
            } else if (!existing.opened && existing.sgpa !== sgpaStr) {
                existing.sgpa = sgpaStr;
                changed = true;
            }

            if (!Number.isInteger(existing.messageIndex) || existing.messageIndex < 0 || existing.messageIndex >= msgCount) {
                const { usedMsg } = getUsedIndicesForTier(allRecords, existing.tierId || tier.id, semInfo.key);
                existing.messageIndex = pickNonRepeatingIndex(msgCount, usedMsg);
                changed = true;
            }
            if (!Number.isInteger(existing.salutationIndex) || existing.salutationIndex < 0 || existing.salutationIndex >= salCount) {
                existing.salutationIndex = secureRandomInt(salCount);
                changed = true;
            }
            if (!Number.isInteger(existing.paletteIndex) || existing.paletteIndex < 0 || existing.paletteIndex >= data.SEMESTER_PALETTES.length) {
                existing.paletteIndex = paletteIndex;
                changed = true;
            }
            if (semInfo.term === 'Summer' && (!Number.isInteger(existing.summerPsIndex) || existing.summerPsIndex < 0 || existing.summerPsIndex >= psCount)) {
                existing.summerPsIndex = secureRandomInt(psCount);
                changed = true;
            }
            if (changed) saveAllRecords(allRecords);
            return { record: existing, changed };
        }

        const { usedMsg, usedSal } = getUsedIndicesForTier(allRecords, tier.id, semInfo.key);
        const record = {
            tierId: tier.id,
            messageIndex: pickNonRepeatingIndex(msgCount, usedMsg),
            salutationIndex: pickNonRepeatingIndex(salCount, usedSal),
            summerPsIndex: semInfo.term === 'Summer' ? secureRandomInt(psCount) : null,
            paletteIndex,
            sgpa: sgpaStr,
            opened: false,
            createdAt: Date.now()
        };
        allRecords[semInfo.key] = record;
        saveAllRecords(allRecords);
        return { record, changed: true };
    }

    function getTierById(tierId) {
        const data = getData();
        if (!data || !Array.isArray(data.TIERS)) return null;
        return data.TIERS.find(t => t.id === tierId) || data.TIERS[data.TIERS.length - 1] || null;
    }

    function buildSparklesMarkup() {
        const starPath = '<path d="M12 1.5L14.6 9.4L22.5 12L14.6 14.6L12 22.5L9.4 14.6L1.5 12L9.4 9.4Z"/>';
        let out = '';
        for (let i = 1; i <= 8; i++) {
            out += `<svg class="ff-letter-sparkle ff-sp-${i}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">${starPath}</svg>`;
        }
        return out;
    }

    function buildEnvelopeCardHtml(semInfo, tier, palette) {
        const data = getData();
        const sealSvg = (data && data.REFLEX_SEAL_SVG) || (data && data.SEAL_SVGS && data.SEAL_SVGS[tier.sealType]) || '';
        return `
            <div class="ff-letter-envelope-card" style="--ff-env-body: ${palette.bodyBg}; --ff-env-flap: ${palette.flapBg}; --ff-env-border: ${palette.borderColor}; --ff-env-seal-bg: ${palette.sealBg}; --ff-env-seal-border: ${palette.sealBorder};">
                <div class="ff-letter-env-flap"></div>
                <div class="ff-letter-env-fold-left"></div>
                <div class="ff-letter-env-fold-right"></div>
                <div class="ff-letter-env-fold-bottom"></div>
                <div class="ff-letter-env-trim"></div>
                <div class="ff-letter-env-stamp">
                    <span>${escHtml(palette.stampLabel)}</span>
                    <strong>${escHtml(semInfo.displayName)}</strong>
                </div>
                <div class="ff-letter-shimmer"></div>
                <div class="ff-letter-seal" aria-hidden="true">
                    ${sealSvg}
                </div>
                ${buildSparklesMarkup()}
            </div>
        `;
    }

    function prefersReducedMotion() {
        try {
            return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        } catch (e) {
            return false;
        }
    }

    function clearModalArtifacts() {
        if (_modalKeyHandler) {
            document.removeEventListener('keydown', _modalKeyHandler);
            _modalKeyHandler = null;
        }
        clearTimeout(_sparkleCleanupTimer);
        _sparkleCleanupTimer = null;
        if (_inertShell) {
            try { _inertShell.inert = false; } catch (e) {}
            _inertShell = null;
        }
        const existing = document.getElementById('ff-letter-modal-backdrop');
        if (existing) existing.remove();
    }

    function clearFlyArtifacts() {
        clearTimeout(_flyCleanupTimer);
        _flyCleanupTimer = null;
        const fly = document.getElementById('ff-letter-fly-clone');
        if (fly) fly.remove();
    }

    function mountDockedIcon(mainCard, sem, semInfo, record, opts) {
        if (!mainCard) return null;
        const options = opts || {};
        const titleGroup = mainCard.querySelector('.ff-sem-title-group') || mainCard.querySelector('.ff-sem-header');
        if (!titleGroup) return null;

        const existingDock = mainCard.querySelector('.ff-letter-dock-btn');
        if (existingDock) existingDock.remove();

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ff-letter-dock-btn';
        if (options.hiddenInitially) {
            btn.style.opacity = '0';
        } else if (options.animatePop) {
            btn.classList.add('ff-letter-dock-pop');
        }
        btn.setAttribute('aria-label', `Open ${semInfo.displayName} Transcript Letter`);
        btn.title = `${semInfo.displayName} Letter`;
        btn.innerHTML = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="4" width="20" height="16" rx="2.5"></rect><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"></path></svg>';

        btn.addEventListener('click', () => {
            openLetterModal(sem, semInfo, record, mainCard, { isFirstOpen: false, isPreview: Boolean(options.isPreview) });
        });

        titleGroup.appendChild(btn);
        return btn;
    }

    function animateEnvelopeToDock(sourceEnvelope, mainCard, sem, semInfo, record, tier, palette, isPreview, focusOnFinish) {
        clearFlyArtifacts();

        if (!sourceEnvelope || !sourceEnvelope.isConnected || !mainCard || !mainCard.isConnected || prefersReducedMotion()) {
            if (sourceEnvelope && sourceEnvelope.parentNode) sourceEnvelope.remove();
            const dockBtn = mountDockedIcon(mainCard, sem, semInfo, record, { animatePop: !prefersReducedMotion(), isPreview });
            if (focusOnFinish && dockBtn && typeof dockBtn.focus === 'function') {
                try { dockBtn.focus({ preventScroll: true }); } catch (e) {}
            }
            return;
        }

        const startRect = sourceEnvelope.getBoundingClientRect();
        const dockBtn = mountDockedIcon(mainCard, sem, semInfo, record, { hiddenInitially: true, isPreview });
        if (!dockBtn) {
            sourceEnvelope.remove();
            return;
        }
        const targetRect = dockBtn.getBoundingClientRect();

        if (startRect.width <= 0 || targetRect.width <= 0) {
            sourceEnvelope.remove();
            dockBtn.style.opacity = '1';
            dockBtn.classList.add('ff-letter-dock-pop');
            if (focusOnFinish && typeof dockBtn.focus === 'function') {
                try { dockBtn.focus({ preventScroll: true }); } catch (e) {}
            }
            return;
        }

        const flyClone = document.createElement('div');
        flyClone.id = 'ff-letter-fly-clone';
        flyClone.className = 'ff-letter-fly-clone';
        flyClone.style.left = `${startRect.left + startRect.width / 2}px`;
        flyClone.style.top = `${startRect.top + startRect.height / 2}px`;
        flyClone.style.width = `${sourceEnvelope.offsetWidth || 220}px`;
        flyClone.style.height = `${sourceEnvelope.offsetHeight || 148}px`;
        flyClone.style.transform = 'translate(-50%, -50%) rotate(-45deg) scale(1)';
        flyClone.innerHTML = buildEnvelopeCardHtml(semInfo, tier, palette);

        sourceEnvelope.remove();
        document.body.appendChild(flyClone);

        const startCenterX = startRect.left + startRect.width / 2;
        const startCenterY = startRect.top + startRect.height / 2;
        const targetCenterX = targetRect.left + targetRect.width / 2;
        const targetCenterY = targetRect.top + targetRect.height / 2;
        const dx = targetCenterX - startCenterX;
        const dy = targetCenterY - startCenterY;

        let finalized = false;
        const finishFly = () => {
            if (finalized) return;
            finalized = true;
            clearFlyArtifacts();
            if (dockBtn && dockBtn.isConnected) {
                dockBtn.style.opacity = '1';
                dockBtn.classList.add('ff-letter-dock-pop');
                if (focusOnFinish && typeof dockBtn.focus === 'function') {
                    try { dockBtn.focus({ preventScroll: true }); } catch (e) {}
                }
            }
        };

        const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (fn) => setTimeout(fn, 16);
        raf(() => {
            raf(() => {
                if (!flyClone.isConnected) {
                    finishFly();
                    return;
                }
                flyClone.style.transform = `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px)) rotate(0deg) scale(0.14)`;
                flyClone.style.opacity = '0.15';
            });
        });

        flyClone.addEventListener('transitionend', finishFly, { once: true });
        _flyCleanupTimer = setTimeout(finishFly, 620);
    }

    function openLetterModal(sem, semInfo, record, mainCard, opts) {
        const options = opts || {};
        const data = getData();
        if (!data) return;

        const tier = getTierById(record.tierId) || resolveTier(parseFloat(record.sgpa));
        if (!tier) return;

        const palette = data.SEMESTER_PALETTES[record.paletteIndex % data.SEMESTER_PALETTES.length] || data.SEMESTER_PALETTES[0];
        const salutation = tier.salutations[record.salutationIndex % tier.salutations.length] || tier.salutations[0];
        const messageText = tier.messages[record.messageIndex % tier.messages.length] || tier.messages[0];
        const summerPs = semInfo.term === 'Summer' && Number.isInteger(record.summerPsIndex)
            ? data.SUMMER_POSTSCRIPTS[record.summerPsIndex % data.SUMMER_POSTSCRIPTS.length]
            : '';
        const sealSvg = data.REFLEX_SEAL_SVG || (data.SEAL_SVGS && data.SEAL_SVGS[tier.sealType]) || '';
        const firstName = getStudentFirstName();
        const sgpaDisplay = record.sgpa || sem.sgpa || '—';

        if (!record.opened) {
            record.opened = true;
            if (!options.isPreview && _memoryStore) {
                saveAllRecords(_memoryStore);
            }
        }

        ensureLetterFontsInjected();
        const prevActive = (document.activeElement && document.activeElement !== document.body) ? document.activeElement : null;
        clearModalArtifacts();
        _lastTriggerEl = prevActive;

        const backdrop = document.createElement('div');
        backdrop.id = 'ff-letter-modal-backdrop';
        backdrop.className = 'ff-letter-modal-backdrop';
        backdrop.setAttribute('role', 'dialog');
        backdrop.setAttribute('aria-modal', 'true');
        backdrop.setAttribute('aria-labelledby', 'ff-letter-modal-heading');

        const confettiHtml = (options.isFirstOpen && !prefersReducedMotion())
            ? `<div class="ff-letter-confetti-layer" aria-hidden="true">${Array.from({ length: 14 }, (_, idx) => `<span class="ff-letter-confetti ff-cf-${idx + 1}"></span>`).join('')}</div>`
            : '';

        backdrop.innerHTML = `
            <div class="ff-letter-modal" tabindex="-1" style="--ff-modal-banner: ${palette.bannerBg}; --ff-modal-ink-accent: ${palette.inkAccent || tier.accentLight}; --ff-modal-accent-light: ${tier.accentLight}; --ff-modal-accent-dark: ${tier.accentDark}; --ff-modal-seal-bg: ${palette.sealBg}; --ff-modal-seal-border: ${palette.sealBorder};">
                ${confettiHtml}
                <div class="ff-letter-modal-banner">
                    <div class="ff-letter-modal-banner-left">
                        <span class="ff-letter-modal-seal" aria-hidden="true">${sealSvg}</span>
                        <div class="ff-letter-modal-meta">
                            <span class="ff-letter-modal-tier-badge">${escHtml(tier.badge)}</span>
                            <span class="ff-letter-modal-sem-pill">${escHtml(semInfo.displayName)} &bull; SGPA ${escHtml(sgpaDisplay)}</span>
                        </div>
                    </div>
                    <button type="button" class="ff-letter-modal-close" aria-label="Close letter" title="Close">&times;</button>
                </div>
                <div class="ff-letter-modal-paper">
                    <div class="ff-letter-paper-frame">
                        <div class="ff-letter-paper-toprow">
                            <span class="ff-letter-paper-date">${escHtml(semInfo.displayName)}</span>
                        </div>
                        <h3 id="ff-letter-modal-heading" class="ff-letter-modal-heading">${escHtml(salutation)}</h3>
                        <div class="ff-letter-writing-area">
                            <p class="ff-letter-modal-greeting">Dear ${escHtml(firstName)},</p>
                            <p class="ff-letter-modal-body">${escHtml(messageText)}</p>
                        </div>
                        ${summerPs ? `<p class="ff-letter-modal-ps">${escHtml(summerPs)}</p>` : ''}
                        <div class="ff-letter-paper-bottom">
                            <div class="ff-letter-modal-signoff">Warmly,<br><span>ReFlex</span></div>
                            <button type="button" class="ff-letter-modal-btn">Fold &amp; Keep</button>
                        </div>
                    </div>
                </div>
            </div>
        `;

        let closed = false;
        const closeModal = () => {
            if (closed) return;
            closed = true;
            const restoreTarget = _lastTriggerEl;
            _lastTriggerEl = null;
            clearModalArtifacts();
            if (options.isFirstOpen && options.sourceEnvelope) {
                animateEnvelopeToDock(options.sourceEnvelope, mainCard, sem, semInfo, record, tier, palette, Boolean(options.isPreview), true);
            } else {
                let dock = mainCard.querySelector('.ff-letter-dock-btn');
                if (!dock) {
                    dock = mountDockedIcon(mainCard, sem, semInfo, record, { animatePop: false, isPreview: Boolean(options.isPreview) });
                }
                const target = (restoreTarget && restoreTarget.isConnected) ? restoreTarget : dock;
                if (target && typeof target.focus === 'function') {
                    try { target.focus({ preventScroll: true }); } catch (e) {}
                }
            }
        };

        const modalEl = backdrop.querySelector('.ff-letter-modal');
        const closeX = backdrop.querySelector('.ff-letter-modal-close');
        const closeAction = backdrop.querySelector('.ff-letter-modal-btn');
        if (closeX) closeX.addEventListener('click', closeModal);
        if (closeAction) closeAction.addEventListener('click', closeModal);
        backdrop.addEventListener('click', (e) => {
            if (e.target === backdrop) closeModal();
        });

        _modalKeyHandler = (e) => {
            if (e.key === 'Escape') closeModal();
        };
        document.addEventListener('keydown', _modalKeyHandler);

        document.body.appendChild(backdrop);

        const shell = document.querySelector('.m-page');
        if (shell && !shell.contains(backdrop)) {
            try {
                shell.inert = true;
                _inertShell = shell;
            } catch (e) {}
        }

        if (options.isFirstOpen && !prefersReducedMotion()) {
            _sparkleCleanupTimer = setTimeout(() => {
                const layer = backdrop.querySelector('.ff-letter-confetti-layer');
                if (layer) layer.remove();
            }, 1700);
        }

        if (modalEl && typeof modalEl.focus === 'function') {
            try { modalEl.focus({ preventScroll: true }); } catch (e) {}
        }
    }

    function mountUnopenedEnvelope(mainCard, sem, semInfo, record, opts) {
        const data = getData();
        if (!data || !mainCard) return null;
        const options = opts || {};

        ensureLetterFontsInjected();

        const prevEnv = mainCard.querySelector('.ff-letter-envelope-wrap');
        if (prevEnv) prevEnv.remove();
        const prevDock = mainCard.querySelector('.ff-letter-dock-btn');
        if (prevDock) prevDock.remove();

        const tier = getTierById(record.tierId) || resolveTier(parseFloat(record.sgpa));
        if (!tier) return null;
        const palette = data.SEMESTER_PALETTES[record.paletteIndex % data.SEMESTER_PALETTES.length] || data.SEMESTER_PALETTES[0];

        const wrap = document.createElement('div');
        wrap.className = 'ff-letter-envelope-wrap';

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ff-letter-envelope-btn';
        btn.setAttribute('aria-label', `Open ${semInfo.displayName} Transcript Letter`);
        btn.title = `Open your ${semInfo.displayName} letter!`;
        btn.innerHTML = buildEnvelopeCardHtml(semInfo, tier, palette);

        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            openLetterModal(sem, semInfo, record, mainCard, {
                isFirstOpen: true,
                sourceEnvelope: wrap,
                isPreview: Boolean(options.isPreview)
            });
        });

        wrap.appendChild(btn);
        mainCard.appendChild(wrap);
        return wrap;
    }

    function clearCardLetterDecorations(mainCard) {
        if (!mainCard) return;
        mainCard.querySelectorAll('.ff-letter-envelope-wrap, .ff-letter-dock-btn').forEach(el => el.remove());
    }

    function attachTranscriptLetter(mainCard, sem) {
        const token = ++_renderToken;
        clearFlyArtifacts();
        clearCardLetterDecorations(mainCard);

        if (!mainCard || !sem) return;
        if (!isSemesterEligible(sem.name)) return;
        if (!isSemesterFinalized(sem)) return;

        const semInfo = parseSemesterInfo(sem.name);
        if (!semInfo) return;

        loadLetterData().then((data) => {
            if (!data || token !== _renderToken || !mainCard.isConnected) return;
            loadAllRecords((allRecords) => {
                if (token !== _renderToken || !mainCard.isConnected) return;
                const { record } = getOrCreateRecord(semInfo, String(sem.sgpa), allRecords);
                if (!record) return;

                if (record.opened) {
                    mountDockedIcon(mainCard, sem, semInfo, record, { animatePop: false });
                } else {
                    mountUnopenedEnvelope(mainCard, sem, semInfo, record);
                }
            });
        });
    }

    function tearDownTranscriptLetter() {
        _renderToken++;
        clearModalArtifacts();
        clearFlyArtifacts();
    }

    // Console QA helper for previewing any SGPA tier or semester without mutating real records
    function previewTranscriptLetter(opts) {
        const options = opts || {};
        const card = document.querySelector('.ff-transcript-card');
        if (!card) {
            console.warn('ReFlex Letter Preview: Open the Transcript page first so .ff-transcript-card exists.');
            return null;
        }
        if (!getData()) {
            loadLetterData().then((d) => {
                if (d) previewTranscriptLetter(opts);
            });
            return null;
        }
        const semName = options.semName || 'Fall 2026';
        const sgpaNum = options.sgpa !== undefined ? Number(options.sgpa) : 4.0;
        const sgpaStr = Number.isFinite(sgpaNum) ? sgpaNum.toFixed(2) : '4.00';
        const semInfo = parseSemesterInfo(semName) || {
            term: 'Fall',
            year: 2026,
            rank: 20263,
            key: 'fall_2026',
            displayName: semName
        };
        const tier = resolveTier(parseFloat(sgpaStr));
        const data = getData();
        if (!tier || !data) return null;

        const mockSem = {
            name: semInfo.displayName,
            sgpa: sgpaStr,
            gpaCrHrs: 15,
            courses: [{ code: 'CS1001', name: 'Preview Course', grade: 'A', points: sgpaStr, crhrs: '3' }]
        };
        const previewRecord = {
            tierId: tier.id,
            messageIndex: Number.isInteger(options.messageIndex) ? options.messageIndex : secureRandomInt(tier.messages.length),
            salutationIndex: Number.isInteger(options.salutationIndex) ? options.salutationIndex : secureRandomInt(tier.salutations.length),
            summerPsIndex: semInfo.term === 'Summer' ? secureRandomInt(data.SUMMER_POSTSCRIPTS.length) : null,
            paletteIndex: Number.isInteger(options.paletteIndex) ? options.paletteIndex : computePaletteIndex(semInfo),
            sgpa: sgpaStr,
            opened: Boolean(options.opened && !options.reset)
        };

        clearFlyArtifacts();
        clearModalArtifacts();
        clearCardLetterDecorations(card);

        if (previewRecord.opened) {
            mountDockedIcon(card, mockSem, semInfo, previewRecord, { animatePop: false, isPreview: true });
        } else {
            mountUnopenedEnvelope(card, mockSem, semInfo, previewRecord, { isPreview: true });
        }
        return { semInfo, tier: tier.name, record: previewRecord };
    }

    window.ffAttachTranscriptLetter = attachTranscriptLetter;
    window.ffTearDownTranscriptLetter = tearDownTranscriptLetter;
    window.__ffPreviewTranscriptLetter = previewTranscriptLetter;
    window._ffTranscriptLetterInternal = {
        parseSemesterInfo,
        isSemesterEligible,
        isCourseNonCredit,
        isSemesterFinalized,
        resolveTier,
        pickNonRepeatingIndex,
        getStudentFirstName,
        computePaletteIndex,
        getOrCreateRecord,
        openLetterModal,
        mountUnopenedEnvelope,
        mountDockedIcon,
        loadAllRecords,
        saveAllRecords,
        loadLetterData,
        ensureLetterFontsInjected,
        resetMemoryStoreForTest: () => { _memoryStore = null; _letterDataPromise = null; }
    };
})();
