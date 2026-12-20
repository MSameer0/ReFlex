(function() {
    'use strict';
    function isMarksPage() {
        if (typeof window.ffIsMarksRoute === 'function') {
            return window.ffIsMarksRoute(location.href);
        }
        const url = location.href.toLowerCase();
        return url.includes('marks') && !url.includes('plo');
    }

    function runMarks(isSilent = false) {
        try {
            // Never let late native Grand Total mutations overwrite an open archived semester view
            if (isSilent && window._ffViewingArchivedSemId) return;
            if (!isSilent && window._ffViewingArchivedSemId && !window._ffBackgroundMarksCache) {
                window._ffViewingArchivedSemId = null;
            }
            if (!isSilent && window._ffBackgroundMarksCache && !location.search.includes('ff_sync=1')) {
                const marksData = window._ffBackgroundMarksCache;
                window._ffBackgroundMarksCache = null;
                const semId = window._ffCurrentSemesterId || 'unknown';
                if (window.ffDiffAndSave) {
                    window.ffDiffAndSave(marksData, semId, (changedKeys, allUpdates, archivedSemesters) => {
                        try {
                            window._ffLastAllUpdates = allUpdates || [];
                            let mergedSemInfo = window._ffSemesterInfo;
                            if (window.ffMergeSemesterInfoWithArchive) {
                                mergedSemInfo = window.ffMergeSemesterInfoWithArchive(mergedSemInfo, archivedSemesters);
                                window._ffSemesterInfo = mergedSemInfo;
                            }
                            if (window.renderMarksDashboard) window.renderMarksDashboard(marksData, changedKeys, { semesterInfo: mergedSemInfo, allUpdates });
                        } catch (err) {
                            console.error('ReFlex Marks Render Error:', err);
                            document.documentElement.classList.remove('ff-veil-native');
                        }
                    });
                } else {
                    if (window.renderMarksDashboard) window.renderMarksDashboard(marksData, new Set(), { semesterInfo: window._ffSemesterInfo });
                }
                startGtPoller();
                if (window.ffStartVisibilityAwarePolling) window.ffStartVisibilityAwarePolling();
                return;
            }
    // ── Extract semester info from native dropdown ──
    let semesterInfo = null;
    const semSelect = document.querySelector('select#SemId');
    if (semSelect) {
        const options = Array.from(semSelect.querySelectorAll('option')).map(opt => ({
            id: opt.value,
            name: opt.textContent.trim()
        }));
        const selectedOpt = semSelect.querySelector('option[selected]') || semSelect.options[semSelect.selectedIndex];
        semesterInfo = {
            options,
            selectedId: selectedOpt ? selectedOpt.value : (options[0]?.id || null),
            selectedName: selectedOpt ? selectedOpt.textContent.trim() : (options[0]?.name || null)
        };
    }
    // Store live options separately so archived semesters can be merged without losing native reference
    window._ffLiveSemesterOptions = semesterInfo ? semesterInfo.options.slice() : [];
    window._ffSemesterInfo = semesterInfo;
    window._ffCurrentSemesterId = semesterInfo?.selectedId || 'unknown';

    const tables = document.querySelectorAll('table, .m-datatable');
    let marksData = [];
    let lastCourseData = null;

    tables.forEach(table => {
        // ── FAST PATH: Grand Final Marks via explicit class names ──
        // Responsive tables often have duplicate hidden rows that are empty. Find the one with text.
        const gtRows = Array.from(table.querySelectorAll('tr.GrandtotalColumn'));
        const gtRow = gtRows.find(r => r.textContent.trim().match(/\d/)) || gtRows[0];
        
        if (gtRow) {
            // Stamp all populated responsive rows so staggered loading or duplicates don't re-trigger inspectGrandTotalRows()
            gtRows.forEach(r => {
                const txt = r.textContent.trim();
                if (txt.match(/\d/)) {
                    r.dataset.ffLastText = txt;
                }
            });

            let targetCourse = lastCourseData || (marksData.length > 0 ? marksData[marksData.length - 1] : null);
            
            // Try to precisely match course using the container ID (e.g., "SL1014-Grand_Total_Marks")
            const gtContainer = table.closest('[id$="-Grand_Total_Marks"]');
            if (gtContainer) {
                const code = gtContainer.id.split('-')[0].trim();
                const matchedCourse = marksData.find(c => c.courseName.includes(code));
                if (matchedCourse) targetCourse = matchedCourse;
            }

            if (targetCourse) {
                const tds = Array.from(gtRow.querySelectorAll('td'));
                const extractVal = (className, idx) => {
                    const el = gtRow.querySelector(`.${className}`);
                    const text = (el || tds[idx])?.textContent.trim() || '';
                    const match = text.match(/[-+]?[0-9]*\.?[0-9]+/);
                    return match ? parseFloat(match[0]) : null;
                };

                const newGt = {
                    totalMarks: extractVal('GrandtotalColMarks', 0),
                    obtainedMarks: extractVal('GrandtotalObtMarks', 1),
                    classAverage: extractVal('GrandtotalClassAvg', 2),
                    min: extractVal('GrandtotalClassMin', 3),
                    max: extractVal('GrandtotalClassMax', 4),
                    stdDev: extractVal('GrandtotalClassStdDev', 5) || extractVal('GrandtotalClassStd', 5) // Handle both class names
                };

                // Protect against duplicate empty responsive tables overwriting valid data
                if (!targetCourse.grandTotal || Object.values(newGt).some(v => v !== null)) {
                    targetCourse.grandTotal = newGt;
                }
            }
            return; // Move to the next table!
        }

        const rows = Array.from(table.querySelectorAll('tr, .m-datatable__row'));

        // Find the header row (must have weightage + obtained)
        let headerRowIdx = -1;
        let hCells = [];
        let hCellsOrig = [];
        let isGrandTotalTable = false;
        
        for (let i = 0; i < rows.length; i++) {
            const cellsOrig = Array.from(rows[i].querySelectorAll('th, td, .m-datatable__cell'))
                .map(c => c.textContent.trim());
            // Remove punctuation and normalize spaces
            const cells = cellsOrig.map(c => c.toLowerCase().replace(/[.,/#!$%^&*;:{}=\-_`~()]/g, '').replace(/\s+/g, ' '));
            if (cells.some(c => c.includes('weightage')) &&
                cells.some(c => c.includes('obtained'))) {
                headerRowIdx = i;
                hCells = cells;
                hCellsOrig = cellsOrig;
                break;
            } else if (cells.some(c => c.includes('class average') || c.includes('class avg')) && 
                       cells.some(c => (c.includes('std') && c.includes('dev')) || c.includes('standard deviation'))) {
                headerRowIdx = i;
                hCells = cells;
                hCellsOrig = cellsOrig;
                isGrandTotalTable = true;
                break;
            }
        }
        if (headerRowIdx === -1 || isGrandTotalTable) return;

        // ── Course name: walk UP the DOM looking for a heading with a course code ──
        let courseName = '';
        let node = table.parentElement;
        for (let i = 0; i < 10 && node && !courseName; i++) {
            // Check previous siblings of each ancestor for a heading with course code
            let sib = node.previousElementSibling;
            for (let j = 0; j < 5 && sib && !courseName; j++) {
                const txt = sib.textContent.trim();
                if (txt.length < 200 && /[A-Z]{2,4}\d{4}/i.test(txt)) {
                    courseName = txt.replace(/Cr\.?\s*Att.*/i, '').trim();
                }
                sib = sib.previousElementSibling;
            }
            // Check headings within parent
            if (!courseName) {
                const headings = node.querySelectorAll('h1,h2,h3,h4,h5');
                for (const h of headings) {
                    const txt = h.textContent.trim();
                    if (txt.length < 200 && /[A-Z]{2,4}\d{4}/i.test(txt)) {
                        courseName = txt.replace(/Cr\.?\s*Att.*/i, '').trim();
                        break;
                    }
                }
            }
            node = node.parentElement;
        }
        // Last resort: portlet head text
        if (!courseName) {
            const portlet = table.closest('.m-portlet');
            const headEl = portlet && portlet.querySelector('.m-portlet__head-text');
            courseName = headEl ? headEl.textContent.trim() : `Unknown Course ${marksData.length + 1}`;
        }

        let courseData = marksData.find(c => c.courseName === courseName);
        if (!courseData) {
            courseData = { courseName, categories: [] };
            marksData.push(courseData);
        }
        let currentCat = null;
        let nameCounts = {};

        // Pre-compute column indices once per table instead of scanning hCells on every row
        const findColIdx = (names) => {
            const list = Array.isArray(names) ? names : [names];
            return hCells.findIndex(c => list.some(n => c.includes(n)));
        };
        const colWeight   = findColIdx('weightage');
        const colObtained = findColIdx(['obtained marks', 'obtained']);
        const colTotal    = findColIdx(['total marks', 'total']);
        const colAverage  = findColIdx('average');
        const colMin      = findColIdx(['min', 'minimum']);
        const colMax      = findColIdx(['max', 'maximum']);

        const getNumAt = (idx, cells) => {
            if (idx === -1) return null;
            const text = cells[idx]?.textContent.trim();
            if (!text || text === '-') return null;
            const match = text.match(/[-+]?[0-9]*\.?[0-9]+/);
            if (!match) return null;
            const val = parseFloat(match[0]);
            return isNaN(val) ? null : val;
        };
        const getTextAt = (idx, cells) =>
            idx !== -1 ? (cells[idx]?.textContent.trim() || null) : null;

        // (The legacy text-based fallback for isGrandTotalTable is removed since we now use the explicit class match above)


        lastCourseData = courseData;

        for (let i = headerRowIdx + 1; i < rows.length; i++) {
            const row = rows[i];
            const cells = row.querySelectorAll('td, th, .m-datatable__cell');
            if (cells.length === 0) continue;

            const rowText = row.textContent.trim().toLowerCase();
            if (rowText.includes('grand total')) continue;

            // Category header row (colspan or very few cells with no numbers)
            if (cells.length === 1 ||
                (cells[0].hasAttribute('colspan') && cells.length < 4) ||
                !/\d/.test(rowText)) {
                const catName = cells[0].textContent.trim();
                if (catName.toLowerCase() !== 'total') {
                    let existing = courseData.categories.find(c => c.name.toLowerCase() === catName.toLowerCase());
                    if (existing) {
                        currentCat = existing;
                    } else {
                        currentCat = { name: catName, items: [] };
                        courseData.categories.push(currentCat);
                    }
                    
                    // Try to extract weightage from category name, e.g., "Quizzes (10%)" or "Assignments (15 Marks)"
                    const wtMatch = catName.match(/\(\s*(\d+(?:\.\d+)?)\s*(?:%|weightage|wt|marks)?\s*\)/i);
                    if (wtMatch) {
                        currentCat.givenWeightage = parseFloat(wtMatch[1]);
                    }
                }
                continue;
            }

            if (!currentCat) {
                // Determine category name from the first column header of this specific table
                let fallbackName = 'Assessments';
                if (hCellsOrig.length > 0 && hCellsOrig[0]) {
                    // E.g. "Assignment #", "Quiz No.", "Project Title" -> "Assignment", "Quiz", "Project"
                    fallbackName = hCellsOrig[0].replace(/\s*(#|No\.?|Title)$/i, '').trim() || 'Assessments';
                }

                let existing = courseData.categories.find(c => c.name.toLowerCase() === fallbackName.toLowerCase());
                if (existing) {
                    currentCat = existing;
                } else {
                    currentCat = { name: fallbackName, items: [] };
                    courseData.categories.push(currentCat);
                }
            }

            let label = cells[0]?.textContent.trim() || 'Item';
            
            // Check for category Total row to extract given weightage and obtained marks
            if (label.toLowerCase() === 'total' || rowText === 'total') {
                if (currentCat) {
                    const totalWt = getNumAt(colWeight, cells);
                    if (totalWt > 0 && !currentCat.givenWeightage) {
                        currentCat.givenWeightage = totalWt;
                    }
                    const totalObt = getNumAt(colObtained, cells);
                    if (totalObt !== null && totalObt >= 0 && currentCat.givenObtained === undefined) {
                        currentCat.givenObtained = totalObt;
                    }
                }
                continue;
            }

            // Handle duplicate names
            if (nameCounts[label]) {
                nameCounts[label]++;
                label = `${label} #${nameCounts[label]}`;
            } else {
                nameCounts[label] = 1;
            }

            const weight   = getNumAt(colWeight, cells) || 0;
            const obtained = getNumAt(colObtained, cells);
            const total    = getNumAt(colTotal, cells);
            const avg      = getNumAt(colAverage, cells);
            const minMarks = getTextAt(colMin, cells);
            const maxMarks = getTextAt(colMax, cells);

            currentCat.items.push({ label, weight, obtained, total, avg, min: minMarks, max: maxMarks });
        }

        // Clean up empty categories if any
        courseData.categories = courseData.categories.filter(c => c.items.length > 0);
    });

    // Remove courses with no valid categories
    marksData = marksData.filter(c => c.categories.length > 0);

    const semId = window._ffCurrentSemesterId || 'unknown';

    // If no data at all, we still proceed to call ffDiffAndSave 
    // to fetch cross-semester updates for the drawer.
    // marksData is empty ([]), which is safely handled by the diffing engine.

    if (window.ffDiffAndSave) {
        window.ffDiffAndSave(marksData, semId, (changedKeys, allUpdates, archivedSemesters) => {
            try {
                window._ffLastAllUpdates = allUpdates || [];
                if (window.ffMergeSemesterInfoWithArchive) {
                    semesterInfo = window.ffMergeSemesterInfoWithArchive(semesterInfo, archivedSemesters);
                    window._ffSemesterInfo = semesterInfo;
                }
                if (isSilent && window.updateGrandTotalCardsInDOM) {
                    window.updateGrandTotalCardsInDOM(marksData);
                } else {
                    if (window.renderMarksDashboard) window.renderMarksDashboard(marksData, changedKeys, { semesterInfo, allUpdates });
                }
            } catch (err) {
                console.error('ReFlex Marks Render Error:', err);
                document.documentElement.classList.remove('ff-veil-native');
            }
        });
    } else {
        if (isSilent && window.updateGrandTotalCardsInDOM) {
            window.updateGrandTotalCardsInDOM(marksData);
        } else {
            if (window.renderMarksDashboard) window.renderMarksDashboard(marksData, new Set(), { semesterInfo });
        }
    }

    // ── START GRAND TOTAL LAZY-LOADER POLLER ──
    // Must be inside runMarks() so it's re-created after each SPA navigation
    // (tearDown() in ff-observer.js clears the poller on every nav change)
    startGtPoller();
    // ── RESTART FOREGROUND SYNC POLLER ──
    // Also cleared by tearDown() — must be restarted here for the same reason.
    if (window.ffStartVisibilityAwarePolling) window.ffStartVisibilityAwarePolling();
    
    // Trigger a silent background sync for older semesters or when viewing a non-default semester
    if (!isSilent) {
        const firstOptId = window._ffLiveSemesterOptions?.[0]?.id || semesterInfo?.options?.[0]?.id;
        const isViewingDefaultSem = !firstOptId || semId === firstOptId;
        if (marksData.length === 0 || !isViewingDefaultSem) {
            try {
                chrome.runtime.sendMessage({ action: 'silentBackgroundSync' }).catch(() => {});
            } catch (e) {}
        }
        if (window.ffTriggerSemesterArchiveBackfill && window._ffLiveSemesterOptions && window._ffLiveSemesterOptions.length > 0) {
            window.ffTriggerSemesterArchiveBackfill(window._ffLiveSemesterOptions, semId);
        }
    }

        } catch (e) {
            if (e.message && e.message.includes('Extension context invalidated')) {
                console.warn('ReFlex updated in the background. Auto-refreshing to restore context.');
                return location.reload();
            }
            console.error('ReFlex Marks Error:', e);
            document.documentElement.classList.remove('ff-veil-native');
            if (window.ffShowToast) {
                window.ffShowToast('Could not render Marks dashboard. Showing original portal.', 'error');
            }
        }
    }
    
    window.ffRunMarks = runMarks;
    window.runMarks = runMarks;
    // --- END OF runMarks FUNCTION ---

    // ── SCOPED OBSERVER + BOUNDED FALLBACK FOR ANGULAR'S GRAND TOTAL LAZY LOADING ──
    // Watches native Flex content outside #ff-root so late-loaded Grand Total rows
    // are always detected without endlessly polling the entire document DOM.
    const GT_SKIP_SELECTOR = '#ff-root, #m_aside_left, #m_header, #m_header_topbar, #ff-update-note, #ff-topbar-controls';
    const GT_POLL_MAX_MS = 45000;
    let gtDebounceTimer = null;
    let pendingNewGtContainer = false;

    function isIgnoredGtNode(node) {
        const el = node && node.nodeType === 1 ? node : node?.parentElement;
        return Boolean(el && el.closest && el.closest(GT_SKIP_SELECTOR));
    }

    function getNativeGtContainers() {
        const contentRoot = document.querySelector('.m-content, #m-content, .m-body');
        if (contentRoot) {
            const children = Array.from(contentRoot.children).filter(ch => !isIgnoredGtNode(ch));
            if (children.length > 0) return children;
            return [contentRoot];
        }
        return document.body ? [document.body] : [];
    }

    function clickNativeGrandTotalToggles() {
        const containers = getNativeGtContainers();

        // STRATEGY 1: Text-based heuristic scoped strictly to native containers outside #ff-root
        containers.forEach(container => {
            const possibleToggles = container.querySelectorAll('a, button, h3, h4, h5, span, div.m-portlet__head-text, .m-portlet__head, .accordion-toggle');
            possibleToggles.forEach(el => {
                if (isIgnoredGtNode(el)) return;
                if (el.dataset.ffAutoClicked) return;
                const text = el.textContent.trim().toLowerCase();
                if (text.includes('grand total') && text.length < 40) {
                    el.dataset.ffAutoClicked = 'true';
                    try {
                        el.click();
                        el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window }));
                        el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, view: window }));
                        if (typeof window.$ !== 'undefined') window.$(el).trigger('click');
                    } catch(e) {}
                }
            });
        });

        // STRATEGY 2: Container-based DOM traversal (fallback)
        document.querySelectorAll('[id$="-Grand_Total_Marks"]').forEach(container => {
            if (isIgnoredGtNode(container)) return;
            const hasPopulatedGt = Array.from(container.querySelectorAll('tr.GrandtotalColumn'))
                .some(r => /\d/.test(r.textContent));
            if (hasPopulatedGt) return;
            const portlet = container.closest('.m-portlet') || container;
            if (portlet && portlet.dataset && !portlet.dataset.ffAutoClickedFallback) {
                portlet.dataset.ffAutoClickedFallback = 'true';

                const toggles = [
                    portlet.querySelector('[data-portlet-tool="toggle"]'),
                    portlet.querySelector('a.m-portlet__nav-link'),
                    portlet.previousElementSibling
                ];

                toggles.forEach(t => {
                    if (t && !isIgnoredGtNode(t)) {
                        try {
                            t.click();
                            t.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window }));
                            t.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, view: window }));
                            if (typeof window.$ !== 'undefined') window.$(t).trigger('click');
                        } catch(e) {}
                    }
                });
            }
        });
    }

    function inspectGrandTotalRows() {
        if (!isMarksPage()) return false;

        const gtRows = document.querySelectorAll('tr.GrandtotalColumn');
        let foundNewData = false;

        gtRows.forEach(row => {
            if (isIgnoredGtNode(row)) return;
            const currentText = row.textContent.trim();
            if (currentText.match(/\d/) && row.dataset.ffLastText !== currentText) {
                foundNewData = true;
            }
        });

        if (foundNewData && window.ffRunMarks) {
            window.ffRunMarks(true);
        }

        // In sync mode, forcibly run after 4.5 seconds to guarantee transmission even if no data changed
        if (location.search.includes('ff_sync=1') && !window.ffSyncSent && window.ffStartTime) {
            if (Date.now() - window.ffStartTime > 4500) {
                window.ffSyncSent = true;
                if (window.ffRunMarks) window.ffRunMarks(true);
            }
        }

        const gtContainers = Array.from(document.querySelectorAll('[id$="-Grand_Total_Marks"]')).filter(c => !isIgnoredGtNode(c));
        if (gtContainers.length === 0 || foundNewData) return false;

        return gtContainers.every(c =>
            Array.from(c.querySelectorAll('tr.GrandtotalColumn')).some(r => /\d/.test(r.textContent))
        );
    }

    function stopGtPoller() {
        clearTimeout(gtDebounceTimer);
        gtDebounceTimer = null;
        pendingNewGtContainer = false;
        if (window.ffGtPoller) {
            clearInterval(window.ffGtPoller);
            window.ffGtPoller = null;
        }
        if (window.ffGtObserver) {
            window.ffGtObserver.disconnect();
            window.ffGtObserver = null;
        }
        window.ffGtActive = false;
        window.ffAngularReady = false;
        window.ffStartTime = null;
    }
    window.ffStopGtPoller = stopGtPoller;

    function startGtPoller() {
        try { if (localStorage.getItem('ff_ui_enabled') === 'false') return; } catch (e) {}
        if (window.ffGtActive) return; // already active for this Marks view
        if (!isMarksPage()) return;

        window.ffGtActive = true;
        window.ffAngularReady = false;
        window.ffStartTime = Date.now();
        let initialTogglesClicked = false;

        // Long-lived native-only MutationObserver catches ultra-late Flex Grand Total uploads
        // without polling or firing on #ff-root interactions.
        const observeRoot = document.querySelector('.m-content, #m-content, .m-body') || document.body;
        if (observeRoot && !window.ffGtObserver) {
            window.ffGtObserver = new MutationObserver((mutations) => {
                if (!isMarksPage()) return;
                let hasNativeMutation = false;
                for (const m of mutations) {
                    if (isIgnoredGtNode(m.target)) continue;
                    hasNativeMutation = true;
                    if (m.addedNodes) {
                        for (const n of m.addedNodes) {
                            if (n.nodeType === 1 && !isIgnoredGtNode(n)) {
                                if ((n.id && n.id.endsWith('-Grand_Total_Marks')) || (n.querySelector && n.querySelector('[id$="-Grand_Total_Marks"]'))) {
                                    pendingNewGtContainer = true;
                                }
                            }
                        }
                    }
                }
                if (!hasNativeMutation) return;
                clearTimeout(gtDebounceTimer);
                gtDebounceTimer = setTimeout(() => {
                    const shouldClickToggles = window.ffAngularReady && pendingNewGtContainer;
                    pendingNewGtContainer = false;
                    if (shouldClickToggles) {
                        clickNativeGrandTotalToggles();
                    }
                    inspectGrandTotalRows();
                }, 150);
            });
            window.ffGtObserver.observe(observeRoot, { childList: true, subtree: true, characterData: true });
        }

        // Bounded 800ms fallback interval for the initial 2.5s Angular settle & slow initial responses
        window.ffGtPoller = setInterval(() => {
            if (!isMarksPage()) return;
            if (document.visibilityState !== 'visible') return;

            if (!window.ffAngularReady) {
                if (Date.now() - window.ffStartTime > 2500) {
                    window.ffAngularReady = true;
                } else {
                    return; // Wait for Angular click bindings to settle
                }
            }

            if (!initialTogglesClicked) {
                clickNativeGrandTotalToggles();
                initialTogglesClicked = true;
            }

            const allPopulated = inspectGrandTotalRows();
            const elapsed = Date.now() - window.ffStartTime;
            const syncPending = location.search.includes('ff_sync=1') && !window.ffSyncSent;

            if ((allPopulated || elapsed > GT_POLL_MAX_MS) && !syncPending) {
                clearInterval(window.ffGtPoller);
                window.ffGtPoller = null;
            }
        }, 800);
    }

})();
