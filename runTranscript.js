(function() {
    'use strict';
    function runTranscript() {
    const tables = document.querySelectorAll('table');
    let semesters = [];

    tables.forEach(table => {
        const rows = Array.from(table.querySelectorAll('tr'));
        
        // Find header row
        let headerRowIdx = -1;
        let hCells = [];
        for (let i = 0; i < rows.length; i++) {
            const cells = Array.from(rows[i].querySelectorAll('th, td')).map(c => c.textContent.trim().toLowerCase());
            if (cells.some(c => c === 'code' || c === 'course code') && (cells.includes('course name') || cells.includes('course'))) {
                headerRowIdx = i;
                hCells = cells;
                break;
            }
        }

        if (headerRowIdx === -1) return;

                // Find semester name — try multiple strategies
        let semName = '';
        const semPattern = /\b(Fall|Spring|Summer)\s+\d{4}\b/i;

        // Strategy 1: look at rows before header in the same table
        for (let i = 0; i < headerRowIdx; i++) {
            const text = rows[i].textContent || '';
            const m = text.match(semPattern);
            if (m) { semName = m[0].replace(/\s+/g, ' ').trim(); break; }
            else {
                const cleaned = text.split(/Cr\.?\s*Att/i)[0].trim().split('\n')[0].trim();
                if (cleaned && cleaned.length > 3 && cleaned.length < 30) {
                    semName = cleaned;
                }
            }
        }

        // Strategy 2: Look at previous sibling elements in the DOM
        if (!semName) {
            let curr = table;
            for (let up = 0; up < 3 && curr && curr !== document.body && !semName; up++) {
                let sibling = curr.previousElementSibling;
                while (sibling && !semName) {
                    const text = sibling.textContent || '';
                    const m = text.match(semPattern);
                    if (m) { semName = m[0].replace(/\s+/g, ' ').trim(); break; }
                    if (sibling.tagName === 'TABLE' || sibling.querySelector('table')) break;
                    sibling = sibling.previousElementSibling;
                }
                curr = curr.parentElement;
            }
        }

        if (!semName) semName = 'Semester ' + (semesters.length + 1);

        // Extract portal summary stats (Cr. Att, Cr. Ernd) if present in DOM
        let portalCrAtt = null;
        let portalCrErnd = null;
        let statsText = '';
        for (let i = 0; i < headerRowIdx; i++) {
            statsText += ' ' + (rows[i].textContent || '');
        }
        if (table.previousElementSibling) {
            statsText += ' ' + (table.previousElementSibling.textContent || '');
        }
        const colParent = table.closest('.col-md-6, .col-lg-6, [class*="col-"]') || table.parentElement;
        if (colParent) {
            const pullRight = colParent.querySelector('.pull-right, [class*="pull-"]');
            if (pullRight) {
                statsText += ' ' + (pullRight.textContent || '');
            }
        }
        const attM = statsText.match(/Cr\.?\s*Att\s*:\s*([\d.]+)/i);
        const erndM = statsText.match(/Cr\.?\s*Ernd\s*:\s*([\d.]+)/i);
        if (attM) portalCrAtt = parseFloat(attM[1]);
        if (erndM) portalCrErnd = parseFloat(erndM[1]);

        const sem = { name: semName, courses: [], portalCrAtt, portalCrErnd };

        // Resolve column indices once per semester table instead of per row
        const resolveColIdx = (name) => {
            let idx = name === 'code'
                ? hCells.findIndex(h => h === 'code' || h === 'course code')
                : hCells.indexOf(name);
            if (idx === -1) {
                // Fallbacks if exactly "course name", "crdhrs", "type", or "remarks" aren't found
                if (name === 'course name') {
                    idx = hCells.findIndex(h => h.includes('course'));
                } else if (name === 'crdhrs') {
                    idx = hCells.findIndex(h => h.includes('cr.') || h.includes('crd') || h.includes('credit') || /\bcr\b/.test(h));
                } else if (name === 'type') {
                    idx = hCells.findIndex(h => h.includes('type'));
                } else if (name === 'remarks') {
                    idx = hCells.findIndex(h => h.includes('remark'));
                }
            }
            return idx;
        };
        const colIdx = {
            code: resolveColIdx('code'),
            name: resolveColIdx('course name'),
            grade: resolveColIdx('grade'),
            points: resolveColIdx('points'),
            crhrs: resolveColIdx('crdhrs'),
            remarks: resolveColIdx('remarks'),
            type: resolveColIdx('type')
        };
        const readCell = (cells, idx) =>
            idx === -1 ? '' : (cells[idx]?.textContent.replace(/\s+/g, ' ').trim() || '');
        
        for (let i = headerRowIdx + 1; i < rows.length; i++) {
            const cells = rows[i].querySelectorAll('td');
            if (cells.length < 3) continue;

            const code = readCell(cells, colIdx.code);
            const name = readCell(cells, colIdx.name);
            const grade = readCell(cells, colIdx.grade);
            const points = readCell(cells, colIdx.points);
            const crhrs = readCell(cells, colIdx.crhrs);
            const remarks = readCell(cells, colIdx.remarks);
            const type = readCell(cells, colIdx.type);

            if (code && name) {
                sem.courses.push({ code, name, grade, points, crhrs, remarks, type });
            }
        }
        
        if (sem.courses.length > 0) {
            semesters.push(sem);
        }
    });

    if (window.renderTranscriptDashboard) window.renderTranscriptDashboard(semesters);
    }
    
    window.runTranscript = runTranscript;
})();
