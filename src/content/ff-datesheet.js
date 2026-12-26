// ff-datesheet.js — Personalized Exam Datesheet parser (zero extra permissions) and Home countdown card
(function () {
    'use strict';

    const CARD_ID = 'ff-exams-card';
    const DIALOG_ID = 'ff-datesheet-dialog';
    const STORAGE_KEY = 'ff_exam_datesheet_v1';
    const MONTHS = {
        jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
        jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12
    };
    const MON_RE = '(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?';

    function isHomeRoute() {
        const p = location.pathname.toLowerCase().replace(/\/+$/, '');
        const h = location.hash.toLowerCase().replace(/#/g, '').replace(/\/+$/, '');
        return p === '' || p === '/' || p === '/home' || p === '/home/index' || p === '/student' ||
            h === '/home' || h === '/student/home';
    }

    function isUiEnabled() {
        try { return localStorage.getItem('ff_ui_enabled') !== 'false'; }
        catch (e) { return true; }
    }

    function decodeHtmlText(s) {
        return String(s || '')
            .replace(/<br\s*\/?>/gi, ' ')
            .replace(/<[^>]*>/g, ' ')
            .replace(/&nbsp;/gi, ' ')
            .replace(/&lt;/gi, '<')
            .replace(/&gt;/gi, '>')
            .replace(/&quot;/gi, '"')
            .replace(/&#39;|&#x27;/gi, "'")
            .replace(/&amp;/gi, '&')
            .replace(/\s+/g, ' ')
            .trim();
    }

    // Expands rowspan/colspan merged cells from Google Sheets / Excel HTML exports
    function parseHtmlTableToGrid(tableHtml) {
        const grid = [];
        const src = String(tableHtml || '').replace(/<thead[\s\S]*?<\/thead>/gi, '');
        const rows = src.match(/<tr[\s\S]*?<\/tr>/gi) || [];
        rows.forEach((tr, r) => {
            grid[r] = grid[r] || [];
            let c = 0;
            const cellRe = /<(?:td|th)([^>]*)>([\s\S]*?)<\/(?:td|th)>/gi;
            let m;
            while ((m = cellRe.exec(tr)) !== null) {
                const attrs = m[1] || '';
                if (/freezebar/i.test(attrs)) continue;
                while (grid[r][c] !== undefined) c++;
                const rs = Number((attrs.match(/rowspan=["']?(\d+)/i) || [])[1] || 1);
                const cs = Number((attrs.match(/colspan=["']?(\d+)/i) || [])[1] || 1);
                const text = decodeHtmlText(m[2]);
                for (let i = 0; i < rs; i++) {
                    for (let j = 0; j < cs; j++) {
                        grid[r + i] = grid[r + i] || [];
                        grid[r + i][c + j] = text;
                    }
                }
                c += cs;
            }
        });
        return grid.map((row) => Array.from(row, (v) => v || ''));
    }

    function parseDelimitedToGrid(rawText) {
        const text = String(rawText || '');
        if (!text.trim()) return [];
        const firstLine = text.split(/\r?\n/)[0] || '';
        const sep = (firstLine.match(/\t/g) || []).length >= (firstLine.match(/,/g) || []).length && firstLine.includes('\t')
            ? '\t'
            : ',';
        const rows = [[]];
        let cell = '';
        let inQuotes = false;
        for (let i = 0; i < text.length; i++) {
            const ch = text[i];
            if (inQuotes) {
                if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
                else if (ch === '"') inQuotes = false;
                else cell += ch;
            } else if (ch === '"') {
                inQuotes = true;
            } else if (ch === sep) {
                rows[rows.length - 1].push(cell.trim());
                cell = '';
            } else if (ch === '\n') {
                rows[rows.length - 1].push(cell.trim());
                cell = '';
                rows.push([]);
            } else if (ch !== '\r') {
                cell += ch;
            }
        }
        rows[rows.length - 1].push(cell.trim());
        return rows.filter((r) => r.some((v) => v !== ''));
    }

    function parseFlexExamDate(s, nowDate) {
        const str = String(s || '');
        const now = nowDate || new Date();
        let d, mo, y, m;
        if ((m = str.match(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/))) {
            y = Number(m[1]); mo = Number(m[2]); d = Number(m[3]);
        } else if ((m = str.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?[\\s\\-/.,]*${MON_RE}(?:[\\s\\-/.,]*(\\d{4}|\\d{2})\\b)?`, 'i')))) {
            d = Number(m[1]); mo = MONTHS[m[2].toLowerCase().slice(0, 3)]; y = m[3] ? Number(m[3]) : null;
        } else if ((m = str.match(new RegExp(`\\b${MON_RE}\\s*(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s*(\\d{4}))?`, 'i')))) {
            mo = MONTHS[m[1].toLowerCase().slice(0, 3)]; d = Number(m[2]); y = m[3] ? Number(m[3]) : null;
        } else if ((m = str.match(/\b(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4}|\d{2})\b/))) {
            d = Number(m[1]); mo = Number(m[2]); y = Number(m[3]);
        } else {
            return null;
        }
        if (!(d >= 1 && d <= 31 && mo >= 1 && mo <= 12)) return null;
        if (y !== null) {
            if (y < 100) y += 2000;
        } else {
            const curYear = now.getFullYear();
            y = [curYear - 1, curYear, curYear + 1].sort(
                (a, b) => Math.abs(new Date(a, mo - 1, d) - now) - Math.abs(new Date(b, mo - 1, d) - now)
            )[0];
        }
        return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }

    function parseFlexExamTime(s) {
        const cleaned = String(s || '').replace(/\b\d{1,2}[/\-.]\d{1,2}[/\-.]\d{2,4}\b/g, ' ');
        const m = cleaned.match(/\b(\d{1,2})(?::|\.)(\d{2})\s*([ap]\.?m\.?)?(?:\s*(?:-|–|to)\s*(\d{1,2})(?::|\.)(\d{2})\s*([ap]\.?m\.?)?)?|\b(\d{1,2})\s*([ap]\.?m\.?)(?=\W|$)/i);
        if (!m) return null;
        let h = Number(m[1] || m[7]);
        if (h > 23) return null;
        const ap = String(m[3] || m[6] || m[8] || '').toLowerCase();
        if (ap.includes('p') && h < 12) h += 12;
        if (ap.includes('a') && h === 12) h = 0;
        return { text: m[0].replace(/\s+/g, ' ').trim(), mins: h * 60 + Number(m[2] || 0) };
    }

    function buildCourseCodeRegex(code) {
        const normalized = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
        const m = normalized.match(/^([A-Z]{2,4})(\d{3,4})([A-Z]?)$/);
        if (!m) return null;
        return new RegExp(`(^|[^A-Z0-9])${m[1]}\\s*-?\\s*${m[2]}${m[3]}(?![0-9])`, 'i');
    }

    function matchStudentExams(grids, enrolledCourses, nowDate) {
        const matchers = (enrolledCourses || [])
            .map((raw) => {
                const code = typeof raw === 'string' ? raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '') : String(raw.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
                const title = typeof raw === 'string' ? code : (raw.title || raw.name || code);
                const re = buildCourseCodeRegex(code);
                return re ? { code, title, re } : null;
            })
            .filter(Boolean);
        if (matchers.length === 0) return [];

        const found = new Map();
        const searchUp = (g, r, c, fn) => {
            for (let i = r - 1; i >= 0; i--) {
                const val = fn((g[i] || [])[c]);
                if (val) return val;
            }
            return null;
        };
        const searchRow = (row, fn, skipIdx) => {
            for (let j = 0; j < row.length; j++) {
                if (j === skipIdx) continue;
                const val = fn(row[j]);
                if (val) return val;
            }
            return null;
        };

        (grids || []).forEach((g) => {
            g.forEach((row, r) => {
                row.forEach((cell, c) => {
                    if (!cell) return;
                    matchers.forEach((course) => {
                        if (!course.re.test(cell)) return;
                        let date = parseFlexExamDate(cell, nowDate)
                            || searchRow(row, (v) => parseFlexExamDate(v, nowDate), c)
                            || searchUp(g, r, c, (v) => parseFlexExamDate(v, nowDate));
                        if (!date) {
                            for (let i = r - 1; i >= 0 && !date; i--) {
                                date = searchRow(g[i] || [], (v) => parseFlexExamDate(v, nowDate), -1);
                            }
                        }
                        if (!date) return;
                        const time = parseFlexExamTime(cell)
                            || searchRow(row, parseFlexExamTime, c)
                            || searchUp(g, r, c, parseFlexExamTime);
                        const key = `${course.code}|${date}`;
                        if (!found.has(key)) {
                            found.set(key, {
                                code: course.code,
                                title: course.title,
                                date,
                                time: time ? time.text : '',
                                mins: time ? time.mins : null
                            });
                        }
                    });
                });
            });
        });

        return Array.from(found.values()).sort(
            (a, b) => a.date.localeCompare(b.date) || (a.mins ?? 0) - (b.mins ?? 0)
        );
    }

    function getStudentScope() {
        const sid = typeof window.ffGetCurrentStudentId === 'function' ? window.ffGetCurrentStudentId() : '';
        return (sid ? String(sid).trim().toLowerCase() : '') || 'default';
    }

    function extractDefaultEnrolledCourses(storageData, scope) {
        const caches = storageData && storageData.ff_student_caches;
        const bucket = (caches && caches[scope]) || (caches && caches['default']) || null;
        if (!bucket) return [];
        const tSems = bucket.transcriptSemesters;
        if (tSems && typeof tSems === 'object') {
            const keys = Object.keys(tSems).sort();
            const latestKey = keys[keys.length - 1];
            if (latestKey && Array.isArray(tSems[latestKey])) {
                return tSems[latestKey].map((c) => c.code).filter(Boolean);
            }
        }
        return [];
    }

    function loadDatesheetState(cb) {
        try {
            chrome.storage.local.get([STORAGE_KEY, 'ff_student_caches', 'ff_active_student_id'], (res) => {
                const sid = getStudentScope() !== 'default'
                    ? getStudentScope()
                    : ((res && res.ff_active_student_id) ? String(res.ff_active_student_id).toLowerCase() : 'default');
                const all = (res && res[STORAGE_KEY] && typeof res[STORAGE_KEY] === 'object') ? res[STORAGE_KEY] : {};
                const saved = all[sid] || null;
                const defaultCourses = extractDefaultEnrolledCourses(res, sid);
                cb({ scope: sid, all, saved, defaultCourses });
            });
        } catch (e) {
            cb({ scope: 'default', all: {}, saved: null, defaultCourses: [] });
        }
    }

    function openImportDialog(state) {
        document.getElementById(DIALOG_ID)?.remove();
        const dialog = document.createElement('dialog');
        dialog.id = DIALOG_ID;
        dialog.className = 'ff-ds-dialog';
        dialog.setAttribute('closedby', 'any');
        dialog.setAttribute('aria-labelledby', 'ff-ds-title');

        const courses = new Set((state.saved && Array.isArray(state.saved.courses) && state.saved.courses.length > 0)
            ? state.saved.courses
            : state.defaultCourses);

        dialog.innerHTML = `
            <div class="ff-ds-head">
                <h3 id="ff-ds-title">Import Exam Datesheet</h3>
                <button type="button" class="ff-ds-close" aria-label="Close">×</button>
            </div>
            <div class="ff-ds-body">
                <div class="ff-ds-section">
                    <label>Your Course Codes</label>
                    <div class="ff-ds-chips"></div>
                    <div class="ff-ds-add-row">
                        <input type="text" class="ff-ds-course-in" placeholder="Add code (e.g. CS2001)">
                        <button type="button" class="ff-ds-add-btn">Add</button>
                    </div>
                </div>
                <div class="ff-ds-section">
                    <label>Paste Google Sheet / Excel table or CSV/TSV</label>
                    <textarea class="ff-ds-paste" rows="5" placeholder="Copy cells straight from the datesheet and press Ctrl+V here…"></textarea>
                    <label class="ff-ds-file-label">Or upload .csv / .tsv / .html file <input type="file" class="ff-ds-file" accept=".csv,.tsv,.html,.htm,text/csv,text/tab-separated-values,text/html"></label>
                </div>
                <div class="ff-ds-status" role="status" aria-live="polite"></div>
            </div>
            <div class="ff-ds-foot">
                <button type="button" class="ff-ds-clear-btn">Clear Saved</button>
                <button type="button" class="ff-ds-save-btn">Parse &amp; Save</button>
            </div>
        `;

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

        const chipsWrap = dialog.querySelector('.ff-ds-chips');
        const courseIn = dialog.querySelector('.ff-ds-course-in');
        const addBtn = dialog.querySelector('.ff-ds-add-btn');
        const pasteEl = dialog.querySelector('.ff-ds-paste');
        const fileEl = dialog.querySelector('.ff-ds-file');
        const statusEl = dialog.querySelector('.ff-ds-status');
        const saveBtn = dialog.querySelector('.ff-ds-save-btn');
        const clearBtn = dialog.querySelector('.ff-ds-clear-btn');
        const closeBtn = dialog.querySelector('.ff-ds-close');

        let lastPastedHtml = '';

        const renderChips = () => {
            chipsWrap.replaceChildren();
            if (courses.size === 0) {
                const hint = document.createElement('span');
                hint.className = 'ff-ds-hint';
                hint.textContent = 'Add your enrolled course codes above.';
                chipsWrap.appendChild(hint);
                return;
            }
            courses.forEach((code) => {
                const chip = document.createElement('span');
                chip.className = 'ff-ds-chip';
                chip.append(document.createTextNode(code));
                const rm = document.createElement('button');
                rm.type = 'button';
                rm.setAttribute('aria-label', `Remove ${code}`);
                rm.textContent = '×';
                rm.addEventListener('click', () => {
                    courses.delete(code);
                    renderChips();
                });
                chip.appendChild(rm);
                chipsWrap.appendChild(chip);
            });
        };
        renderChips();

        const addCourse = () => {
            const norm = courseIn.value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
            if (!buildCourseCodeRegex(norm)) {
                statusEl.textContent = 'Enter a valid course code like CS2001.';
                return;
            }
            courses.add(norm);
            courseIn.value = '';
            statusEl.textContent = '';
            renderChips();
        };
        addBtn.addEventListener('click', addCourse);
        courseIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addCourse(); } });

        pasteEl.addEventListener('paste', (e) => {
            const html = e.clipboardData && e.clipboardData.getData('text/html');
            if (html && /<table/i.test(html)) {
                lastPastedHtml = html;
                statusEl.textContent = 'Detected rich spreadsheet table (merged cells preserved).';
            } else {
                lastPastedHtml = '';
            }
        });

        fileEl.addEventListener('change', () => {
            const file = fileEl.files && fileEl.files[0];
            if (!file) return;
            const reader = new FileReader();
            reader.onload = () => {
                const content = String(reader.result || '');
                if (/\.html?$/i.test(file.name) || /<table/i.test(content)) {
                    lastPastedHtml = content;
                    pasteEl.value = `[Loaded HTML file: ${file.name}]`;
                } else {
                    lastPastedHtml = '';
                    pasteEl.value = content;
                }
                statusEl.textContent = `Loaded ${file.name}. Click Parse & Save.`;
            };
            reader.readAsText(file);
        });

        saveBtn.addEventListener('click', () => {
            const codeList = Array.from(courses);
            if (codeList.length === 0) {
                statusEl.textContent = 'Add at least one course code first.';
                return;
            }
            const grids = lastPastedHtml
                ? (lastPastedHtml.match(/<table[\s\S]*?<\/table>/gi) || [lastPastedHtml]).map(parseHtmlTableToGrid)
                : [parseDelimitedToGrid(pasteEl.value)];
            const exams = matchStudentExams(grids, codeList, new Date());
            if (exams.length === 0) {
                statusEl.textContent = 'No matching exams found. Check your course codes and make sure dates are included.';
                return;
            }
            const nextAll = { ...state.all, [state.scope]: { courses: codeList, exams, updatedAt: Date.now() } };
            try {
                chrome.storage.local.set({ [STORAGE_KEY]: nextAll }, () => {
                    dialog.close();
                    runDatesheet();
                });
            } catch (e) {
                dialog.close();
            }
        });

        clearBtn.addEventListener('click', () => {
            const nextAll = { ...state.all };
            delete nextAll[state.scope];
            try {
                chrome.storage.local.set({ [STORAGE_KEY]: nextAll }, () => {
                    dialog.close();
                    runDatesheet();
                });
            } catch (e) {
                dialog.close();
            }
        });

        closeBtn.addEventListener('click', () => dialog.close());
        dialog.addEventListener('close', () => dialog.remove());
        document.body.appendChild(dialog);
        if (typeof dialog.showModal === 'function') dialog.showModal();
        else dialog.setAttribute('open', '');
    }

    function renderExamsCard(state) {
        if (!isUiEnabled() || !isHomeRoute()) return;
        const content = document.querySelector('.m-content');
        if (!content) return;
        document.getElementById(CARD_ID)?.remove();

        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const exams = (state.saved && Array.isArray(state.saved.exams)) ? state.saved.exams : [];
        const upcoming = exams.filter((e) => {
            const d = new Date(`${e.date}T00:00:00`);
            return !Number.isNaN(d.getTime()) && d >= today;
        });

        const card = document.createElement('section');
        card.id = CARD_ID;
        card.className = 'ff-exams-card';
        card.setAttribute('aria-label', 'Exam datesheet');

        const head = document.createElement('div');
        head.className = 'ff-exams-head';
        const title = document.createElement('h3');
        title.className = 'ff-exams-title';
        title.textContent = upcoming.length > 0 ? 'Upcoming Exams' : 'Exam Datesheet';
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ff-exams-import-btn';
        btn.textContent = upcoming.length > 0 ? 'Update Datesheet' : 'Import Exam Datesheet';
        btn.addEventListener('click', () => openImportDialog(state));
        head.append(title, btn);
        card.appendChild(head);

        if (upcoming.length > 0) {
            const list = document.createElement('div');
            list.className = 'ff-exams-list';
            upcoming.forEach((e) => {
                const d = new Date(`${e.date}T00:00:00`);
                const days = Math.round((d - today) / 86400000);
                const row = document.createElement('div');
                row.className = 'ff-exam-row' + (days <= 1 ? ' is-soon' : '');
                const dateEl = document.createElement('span');
                dateEl.className = 'ff-exam-date';
                dateEl.textContent = d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
                const timeEl = document.createElement('span');
                timeEl.className = 'ff-exam-time';
                timeEl.textContent = e.time || '—';
                const courseEl = document.createElement('span');
                courseEl.className = 'ff-exam-course';
                courseEl.textContent = e.title && e.title !== e.code ? `${e.code} · ${e.title}` : e.code;
                const pill = document.createElement('span');
                pill.className = 'ff-exam-pill' + (days <= 1 ? ' is-soon' : '');
                pill.textContent = days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : `${days} days`;
                row.append(dateEl, timeEl, courseEl, pill);
                list.appendChild(row);
            });
            card.appendChild(list);
        } else {
            const note = document.createElement('p');
            note.className = 'ff-exams-note';
            note.textContent = 'Paste your semester datesheet (Google Sheets / Excel) or upload CSV/HTML to see a personal exam countdown here.';
            card.appendChild(note);
        }

        const homeOverview = document.getElementById('ff-home-overview');
        if (homeOverview && homeOverview.parentNode === content) {
            homeOverview.insertAdjacentElement('afterend', card);
        } else {
            content.prepend(card);
        }
    }

    function runDatesheet() {
        if (!isUiEnabled() || !isHomeRoute()) return;
        loadDatesheetState(renderExamsCard);
    }

    function tearDownDatesheet() {
        document.getElementById(CARD_ID)?.remove();
        document.getElementById(DIALOG_ID)?.remove();
    }

    window.ffParseHtmlTableToGrid = parseHtmlTableToGrid;
    window.ffParseDelimitedToGrid = parseDelimitedToGrid;
    window.ffParseFlexExamDate = parseFlexExamDate;
    window.ffParseFlexExamTime = parseFlexExamTime;
    window.ffMatchStudentExams = matchStudentExams;
    window.ffRunDatesheet = runDatesheet;
    window.ffTearDownDatesheet = tearDownDatesheet;
})();
