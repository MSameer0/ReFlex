// ff-command-palette.js — Ctrl+K / "/" command palette, 1-click Admit Card PDF, and hover prerendering
(function () {
    'use strict';

    const DIALOG_ID = 'ff-cmd-palette';
    const SPEC_ID = 'ff-speculation-rules';
    const AUTO_GPA_KEY = 'ff_open_gpa_on_marks';
    const FALLBACK_PAGES = [
        { label: 'Home', href: '/Home' },
        { label: 'Marks', href: '/Student/Marks' },
        { label: 'Attendance', href: '/Student/StudentAttendance' },
        { label: 'Transcript', href: '/Student/Transcript' },
        { label: 'Grade Report', href: '/Student/GradeReport' },
        { label: 'Study Plan', href: '/Student/TentativeStudyPlan' },
        { label: 'Fee Challan', href: '/Student/Challan' },
        { label: 'Course Feedback', href: '/Student/CourseFeedback' },
        { label: 'Course Registration', href: '/Student/CourseRegistration' }
    ];
    const READ_ONLY_ROUTES = [
        '/Home',
        '/Home/Index',
        '/Student/Marks',
        '/Student/StudentMarks',
        '/Student/Attendance',
        '/Student/StudentAttendance',
        '/Student/Transcript',
        '/Student/GradeReport',
        '/Student/TentativeStudyPlan',
        '/Student/StudentPloRpt',
        '/Student/Challan',
        '/ConsolidatedFeeReport'
    ];

    let _keyHandler = null;
    let _dialogEl = null;
    let _statusEl = null;
    let _commands = [];
    let _filtered = [];
    let _activeIdx = 0;

    function isUiEnabled() {
        try { return localStorage.getItem('ff_ui_enabled') !== 'false'; }
        catch (e) { return true; }
    }

    function isLoginRoute() {
        return location.pathname.toLowerCase().includes('/login') ||
            location.hash.toLowerCase().includes('/login');
    }

    function buildSpeculationRulesObject() {
        return {
            tag: 'reflex-readonly-nav',
            prerender: [
                {
                    eagerness: 'moderate',
                    where: {
                        and: [
                            {
                                or: READ_ONLY_ROUTES.map((p) => ({ href_matches: p }))
                            },
                            { not: { href_matches: '/Login' } },
                            { not: { href_matches: '/Login/*' } },
                            { not: { href_matches: '/Login/logout' } },
                            { not: { href_matches: '/Login/logout/*' } },
                            { not: { href_matches: '/*\\?*' } },
                            { not: { selector_matches: '.do-not-prerender' } }
                        ]
                    }
                }
            ]
        };
    }

    function injectSpeculationRules() {
        if (isLoginRoute() || !isUiEnabled()) return;
        if (document.getElementById(SPEC_ID)) return;
        if (typeof HTMLScriptElement === 'undefined' ||
            typeof HTMLScriptElement.supports !== 'function' ||
            !HTMLScriptElement.supports('speculationrules')) {
            return;
        }
        const s = document.createElement('script');
        s.type = 'speculationrules';
        s.id = SPEC_ID;
        s.textContent = JSON.stringify(buildSpeculationRulesObject());
        (document.head || document.documentElement).appendChild(s);
    }

    function filterCommands(commands, query) {
        const q = String(query || '').trim().toLowerCase();
        if (!q) return commands.slice();
        return commands.filter((cmd) => {
            const hay = `${cmd.group || ''} ${cmd.label || ''} ${cmd.keywords || ''}`.toLowerCase();
            return hay.includes(q);
        });
    }

    function shouldIgnoreSlashShortcut(target) {
        if (!target) return false;
        const tag = String(target.tagName || '').toUpperCase();
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
        if (target.isContentEditable) return true;
        if (typeof target.closest === 'function' && target.closest('#ff-tutorial-overlay, .ff-ee-game-shell')) {
            return true;
        }
        return false;
    }

    function isValidPdfResponse(res) {
        if (!res || !res.ok) return false;
        const ct = res.headers && typeof res.headers.get === 'function'
            ? String(res.headers.get('content-type') || '')
            : '';
        return /application\/pdf/i.test(ct);
    }

    async function downloadAdmitCard(cardType) {
        const allowed = new Set(['Sessional-I', 'Sessional-II', 'Final']);
        if (!allowed.has(cardType)) return false;
        setStatus(`Downloading ${cardType} Admit Card…`);
        try {
            const url = `/Student/AdmitCardByRollNo?cardtype=${encodeURIComponent(cardType)}&type=pdf`;
            const res = await fetch(url, { method: 'POST', credentials: 'include' });
            if (!isValidPdfResponse(res)) {
                setStatus(`Could not download ${cardType} Admit Card (not available or session expired).`, true);
                return false;
            }
            const blob = await res.blob();
            const blobUrl = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = blobUrl;
            a.download = `Admit_Card_${cardType}.pdf`;
            a.style.display = 'none';
            document.body.appendChild(a);
            a.click();
            setTimeout(() => {
                a.remove();
                URL.revokeObjectURL(blobUrl);
            }, 5000);
            setStatus(`Downloaded Admit_Card_${cardType}.pdf.`);
            return true;
        } catch (e) {
            setStatus(`Network error while downloading ${cardType} Admit Card.`, true);
            return false;
        }
    }

    function setStatus(msg, isError) {
        if (!_statusEl) return;
        _statusEl.textContent = msg || '';
        _statusEl.classList.toggle('is-error', Boolean(isError));
    }

    function collectCommands() {
        const list = [];
        const seenHrefs = new Set();

        // Active page course tabs
        const tabs = Array.from(document.querySelectorAll('.ff-course-tabs .ff-tab, .nav-tabs a.nav-link'));
        tabs.forEach((tab) => {
            const label = (tab.textContent || '').replace(/\s+/g, ' ').trim();
            if (!label) return;
            list.push({
                group: 'Current Courses',
                label,
                keywords: 'course tab switch',
                run: () => {
                    closePalette();
                    tab.click();
                }
            });
        });

        // Quick actions
        list.push({
            group: 'Actions',
            label: 'Toggle Dark / Light Theme',
            keywords: 'theme dark light mode color',
            run: () => {
                closePalette();
                const isDark = document.documentElement.classList.contains('ff-dark');
                const next = !isDark;
                document.documentElement.classList.toggle('ff-dark', next);
                try { localStorage.setItem('ff_theme', next ? 'dark' : 'light'); } catch (e) {}
                try { chrome.storage.local.set({ ff_theme: next ? 'dark' : 'light' }); } catch (e) {}
                window.dispatchEvent(new CustomEvent('ff-theme-changed', { detail: { isDark: next } }));
            }
        });
        list.push({
            group: 'Actions',
            label: 'Toggle ReFlex / Original Portal UI',
            keywords: 'disable enable original classic flex ui',
            run: () => {
                closePalette();
                const next = !isUiEnabled();
                try { localStorage.setItem('ff_ui_enabled', String(next)); } catch (e) {}
                if (typeof window.ffSetUiEnabled === 'function') window.ffSetUiEnabled(next);
            }
        });
        list.push({
            group: 'Actions',
            label: 'Open GPA Planner',
            keywords: 'sgpa cgpa target calculator planner',
            run: () => {
                closePalette();
                const btn = document.getElementById('ff-gpa-planner-btn');
                if (btn) {
                    btn.click();
                } else {
                    try { sessionStorage.setItem(AUTO_GPA_KEY, '1'); } catch (e) {}
                    location.href = '/Student/Marks';
                }
            }
        });

        ['Sessional-I', 'Sessional-II', 'Final'].forEach((term) => {
            list.push({
                group: 'Admit Card',
                label: `Download ${term} Admit Card (PDF)`,
                keywords: `admit card roll no pdf exam ${term.toLowerCase()}`,
                run: () => { downloadAdmitCard(term); }
            });
        });

        // Sidebar pages (fallback to standard routes)
        document.querySelectorAll('.m-menu__item a[href]').forEach((a) => {
            const href = a.getAttribute('href') || '';
            if (!href || href === '#' || /^javascript:/i.test(href) || /logout/i.test(href)) return;
            const label = (a.textContent || '').replace(/\s+/g, ' ').trim();
            if (!label || seenHrefs.has(a.href)) return;
            seenHrefs.add(a.href);
            list.push({
                group: 'Pages',
                label,
                keywords: 'page go open navigate',
                run: () => {
                    closePalette();
                    location.href = a.href;
                }
            });
        });
        if (seenHrefs.size === 0) {
            FALLBACK_PAGES.forEach((p) => {
                list.push({
                    group: 'Pages',
                    label: p.label,
                    keywords: 'page go open navigate',
                    run: () => {
                        closePalette();
                        location.href = p.href;
                    }
                });
            });
        }

        return list;
    }

    function ensureDialog() {
        if (_dialogEl && _dialogEl.isConnected) return _dialogEl;
        const existing = document.getElementById(DIALOG_ID);
        if (existing) existing.remove();

        const dialog = document.createElement('dialog');
        dialog.id = DIALOG_ID;
        dialog.className = 'ff-cmd-palette';
        dialog.setAttribute('closedby', 'any');
        dialog.setAttribute('aria-label', 'ReFlex Command Palette');

        const header = document.createElement('div');
        header.className = 'ff-cmd-head';
        const input = document.createElement('input');
        input.type = 'search';
        input.className = 'ff-cmd-input';
        input.placeholder = 'Jump to a page, course, or action…';
        input.setAttribute('aria-label', 'Search commands');
        input.autocomplete = 'off';
        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'ff-cmd-close';
        closeBtn.setAttribute('aria-label', 'Close command palette');
        closeBtn.textContent = '×';
        closeBtn.addEventListener('click', closePalette);
        header.append(input, closeBtn);

        const list = document.createElement('div');
        list.className = 'ff-cmd-list';
        list.setAttribute('role', 'listbox');

        const status = document.createElement('div');
        status.className = 'ff-cmd-status';
        status.setAttribute('role', 'status');
        status.setAttribute('aria-live', 'polite');
        _statusEl = status;

        const footer = document.createElement('div');
        footer.className = 'ff-cmd-foot';
        footer.textContent = '↑↓ navigate · Enter run · Esc close';

        dialog.append(header, list, status, footer);

        // Mandatory fallback for browsers without <dialog closedby="any">
        if (typeof HTMLDialogElement !== 'undefined' && !('closedBy' in HTMLDialogElement.prototype)) {
            dialog.addEventListener('click', (event) => {
                if (event.target !== dialog) return;
                const rect = dialog.getBoundingClientRect();
                const isInside = (
                    rect.top <= event.clientY &&
                    event.clientY <= rect.top + rect.height &&
                    rect.left <= event.clientX &&
                    event.clientX <= rect.left + rect.width
                );
                if (!isInside) dialog.close();
            });
        }

        const renderList = () => {
            list.replaceChildren();
            if (_filtered.length === 0) {
                const empty = document.createElement('div');
                empty.className = 'ff-cmd-empty';
                empty.textContent = 'No matching pages or actions.';
                list.appendChild(empty);
                return;
            }
            if (_activeIdx >= _filtered.length) _activeIdx = 0;
            let lastGroup = '';
            _filtered.forEach((cmd, idx) => {
                if (cmd.group !== lastGroup) {
                    lastGroup = cmd.group;
                    const g = document.createElement('div');
                    g.className = 'ff-cmd-group';
                    g.textContent = lastGroup;
                    list.appendChild(g);
                }
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'ff-cmd-item' + (idx === _activeIdx ? ' is-active' : '');
                btn.setAttribute('role', 'option');
                btn.setAttribute('aria-selected', String(idx === _activeIdx));
                btn.textContent = cmd.label;
                btn.addEventListener('mouseenter', () => {
                    _activeIdx = idx;
                    syncActive(list);
                });
                btn.addEventListener('click', () => cmd.run());
                list.appendChild(btn);
            });
        };

        const syncActive = (container) => {
            const btns = Array.from(container.querySelectorAll('.ff-cmd-item'));
            btns.forEach((b, i) => {
                const active = i === _activeIdx;
                b.classList.toggle('is-active', active);
                b.setAttribute('aria-selected', String(active));
                if (active && typeof b.scrollIntoView === 'function') b.scrollIntoView({ block: 'nearest' });
            });
        };

        input.addEventListener('input', () => {
            _filtered = filterCommands(_commands, input.value);
            _activeIdx = 0;
            renderList();
        });

        input.addEventListener('keydown', (e) => {
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                if (_filtered.length === 0) return;
                _activeIdx = (_activeIdx + 1) % _filtered.length;
                syncActive(list);
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                if (_filtered.length === 0) return;
                _activeIdx = (_activeIdx - 1 + _filtered.length) % _filtered.length;
                syncActive(list);
            } else if (e.key === 'Home') {
                e.preventDefault();
                _activeIdx = 0;
                syncActive(list);
            } else if (e.key === 'End') {
                e.preventDefault();
                _activeIdx = Math.max(0, _filtered.length - 1);
                syncActive(list);
            } else if (e.key === 'Enter') {
                e.preventDefault();
                const cmd = _filtered[_activeIdx];
                if (cmd && typeof cmd.run === 'function') cmd.run();
            }
        });

        dialog._ffRender = () => {
            _commands = collectCommands();
            input.value = '';
            _filtered = _commands.slice();
            _activeIdx = 0;
            setStatus('');
            renderList();
        };
        dialog._ffInput = input;
        document.body.appendChild(dialog);
        _dialogEl = dialog;
        return dialog;
    }

    function openPalette() {
        if (!isUiEnabled() || isLoginRoute()) return;
        const dialog = ensureDialog();
        dialog._ffRender();
        if (!dialog.open) {
            if (typeof dialog.showModal === 'function') dialog.showModal();
            else dialog.setAttribute('open', '');
        }
        dialog._ffInput.focus();
    }

    function closePalette() {
        if (!_dialogEl || !_dialogEl.open) return;
        if (typeof _dialogEl.close === 'function') _dialogEl.close();
        else _dialogEl.removeAttribute('open');
    }

    function checkAutoOpenGpaPlanner() {
        try {
            if (sessionStorage.getItem(AUTO_GPA_KEY) === '1' && location.pathname.toLowerCase().includes('marks')) {
                let tries = 0;
                const tick = () => {
                    const btn = document.getElementById('ff-gpa-planner-btn');
                    if (btn) {
                        sessionStorage.removeItem(AUTO_GPA_KEY);
                        btn.click();
                    } else if (++tries < 20) {
                        setTimeout(tick, 250);
                    }
                };
                setTimeout(tick, 200);
            }
        } catch (e) {}
    }

    function initCommandPalette() {
        if (!isUiEnabled() || isLoginRoute()) return;
        injectSpeculationRules();
        checkAutoOpenGpaPlanner();
        if (_keyHandler) return;
        _keyHandler = (e) => {
            if (!isUiEnabled() || isLoginRoute()) return;
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
                e.preventDefault();
                if (_dialogEl && _dialogEl.open) closePalette();
                else openPalette();
                return;
            }
            if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && !shouldIgnoreSlashShortcut(e.target)) {
                if (_dialogEl && _dialogEl.open) return;
                if (document.getElementById('ff-tutorial-overlay') || document.querySelector('.ff-ee-game-shell')) return;
                e.preventDefault();
                openPalette();
            }
        };
        document.addEventListener('keydown', _keyHandler);
    }

    function tearDownCommandPalette() {
        if (_keyHandler) {
            document.removeEventListener('keydown', _keyHandler);
            _keyHandler = null;
        }
        closePalette();
        if (_dialogEl) {
            _dialogEl.remove();
            _dialogEl = null;
        }
        document.getElementById(SPEC_ID)?.remove();
        _statusEl = null;
    }

    window.ffFilterPaletteCommands = filterCommands;
    window.ffShouldIgnoreSlashShortcut = shouldIgnoreSlashShortcut;
    window.ffIsValidPdfResponse = isValidPdfResponse;
    window.ffBuildSpeculationRules = buildSpeculationRulesObject;
    window.ffInitCommandPalette = initCommandPalette;
    window.ffTearDownCommandPalette = tearDownCommandPalette;
})();
