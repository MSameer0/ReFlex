function stripInlineHandlers(html) {
    if (typeof html !== 'string') return '';
    return html
        .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
        .replace(/<([a-z][a-z0-9:-]*)(\s[^>]*?)>/gi, (match, tag, attrs) => {
            const cleaned = attrs.replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
            return `<${tag}${cleaned}>`;
        });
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

function parseMarksHtml(html) {
    // Parse raw HTML string into a DOM Document
    const parser = new DOMParser();
    const doc = parser.parseFromString(stripInlineHandlers(html), 'text/html');

    // ── Extract student identity from topbar (when full portal document) ──
    const studentId = extractStudentIdFromDoc(doc);

    // ── Extract semester info from native dropdown ──
    let semesterInfo = null;
    const semSelect = doc.querySelector('select#SemId');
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

    const tables = doc.querySelectorAll('table, .m-datatable');
    let marksData = [];
    let lastCourseData = null;

    tables.forEach(table => {
        if (table.querySelector('tr.GrandtotalColumn')) return;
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
        if (courseData.categories.length > 0) {
            lastCourseData = courseData;
        }
    });

    marksData = marksData.filter(c => c.categories.length > 0);

    // ── Grand Total extraction (same logic as runMarks.js) ──
    const gtRows = doc.querySelectorAll('tr.GrandtotalColumn');
    gtRows.forEach(gtRow => {
        if (!gtRow.textContent.trim().match(/\d/)) return;
        let targetCourse = lastCourseData || (marksData.length > 0 ? marksData[marksData.length - 1] : null);
        const gtContainer = gtRow.closest('[id$="-Grand_Total_Marks"]') ||
                            gtRow.closest('table')?.closest('[id$="-Grand_Total_Marks"]');
        if (gtContainer) {
            const code = gtContainer.id.split('-')[0].trim();
            targetCourse = marksData.find(c => c.courseName.includes(code)) || targetCourse;
        }
        if (!targetCourse) return;

        const tds = Array.from(gtRow.querySelectorAll('td'));
        const extractVal = (className, idx) => {
            const el = gtRow.querySelector('.' + className);
            const text = (el || tds[idx])?.textContent.trim() || '';
            const match = text.match(/[-+]?[0-9]*\.?[0-9]+/);
            return match ? parseFloat(match[0]) : null;
        };
        targetCourse.grandTotal = {
            totalMarks:    extractVal('GrandtotalColMarks', 0),
            obtainedMarks: extractVal('GrandtotalObtMarks', 1),
            classAverage:  extractVal('GrandtotalClassAvg', 2),
            min:           extractVal('GrandtotalClassMin', 3),
            max:           extractVal('GrandtotalClassMax', 4),
            stdDev:        extractVal('GrandtotalClassStdDev', 5) || extractVal('GrandtotalClassStd', 5)
        };
    });

    return { marksData, semesterInfo, studentId };
}

if (typeof globalThis !== 'undefined') {
    globalThis.ffParseMarksHtml = parseMarksHtml;
}

const _isOffscreenContext = typeof location === 'undefined' || !location.pathname || location.pathname.endsWith('offscreen.html');

// Register offscreen message listener (uses chrome.runtime.onMessage.addListener only inside offscreen.html)
if (_isOffscreenContext && typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
        if (sender && sender.id && sender.id !== chrome.runtime.id) return;
        if (request.type === 'GENERATE_TRANSCRIPT_PDF') {
            try {
                if (typeof window.ffGenerateTranscriptPdf !== 'function') {
                    throw new Error('Lightweight PDF generator not loaded.');
                }
                const out = window.ffGenerateTranscriptPdf(request.payload);
                sendResponse(out);
            } catch (e) {
                sendResponse({ success: false, error: e.message || String(e) });
            }
            return true;
        }
        if (request.type === 'PARSE_MARKS') {
            try {
                const parsed = parseMarksHtml(request.html);
                sendResponse({ success: true, ...parsed });
            } catch (e) {
                sendResponse({ success: false, error: e.toString() });
            }
            return true; // Keep channel open for async
        }
    });
}
