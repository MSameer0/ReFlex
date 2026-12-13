// ff-pdf.js — Lightweight zero-dependency PDF 1.4 generator for ReFlex transcripts
// Uses built-in PDF Standard 14 Type 1 fonts (Helvetica & Helvetica-Bold) with exact AFM glyph widths.
(function (root) {
    'use strict';

    // Standard Adobe AFM character widths (in 1/1000 em) for ASCII 32..126
    const HELVETICA_WIDTHS = [
        278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
        556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
        1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
        667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
        333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
        556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584
    ];

    const HELVETICA_BOLD_WIDTHS = [
        278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278,
        556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611,
        975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778,
        667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556,
        333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611,
        611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584
    ];

    function sanitizeWinAnsi(str) {
        return String(str)
            .replace(/[\u2013\u2014]/g, '-')
            .replace(/[\u2018\u2019]/g, "'")
            .replace(/[\u201C\u201D]/g, '"')
            .replace(/\u2022/g, '*')
            .replace(/\u2026/g, '...')
            .replace(/\u20AC/g, 'EUR')
            .replace(/\u2122/g, '(TM)')
            .replace(/[\t\u00A0]/g, ' ')
            .replace(/[^\x20-\x7E\xA0-\xFF\r\n]/g, '?');
    }

    function fitSingleLine(str, maxWidth, fontSize, bold) {
        const clean = sanitizeWinAnsi(str).replace(/[\r\n]+/g, ' ').trim();
        if (measureText(clean, fontSize, bold) <= maxWidth) return clean;
        let out = '';
        for (let i = 0; i < clean.length; i++) {
            if (measureText(out + clean[i] + '...', fontSize, bold) > maxWidth) break;
            out += clean[i];
        }
        return (out.trimEnd() || clean.slice(0, 1)) + '...';
    }

    function escapePdfString(str) {
        let out = '';
        for (let i = 0; i < str.length; i++) {
            const ch = str[i];
            if (ch === '\\' || ch === '(' || ch === ')') {
                out += '\\' + ch;
            } else {
                out += ch;
            }
        }
        return out;
    }

    function fmt(n) {
        return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/\.?0+$/, '');
    }

    function rgbOp(r, g, b, op) {
        // Match jsPDF's exact color serialization (3-decimal gray g/G for neutral tones, 2-decimal rg/RG for RGB)
        if (r === g && g === b) {
            const grayOp = op === 'rg' ? 'g' : 'G';
            return `${Number((r / 255).toFixed(3))} ${grayOp}`;
        }
        return `${(r / 255).toFixed(2)} ${(g / 255).toFixed(2)} ${(b / 255).toFixed(2)} ${op}`;
    }

    function measureText(str, fontSize, bold) {
        const widths = bold ? HELVETICA_BOLD_WIDTHS : HELVETICA_WIDTHS;
        let total = 0;
        for (let i = 0; i < str.length; i++) {
            const code = str.charCodeAt(i);
            total += (code >= 32 && code <= 126) ? widths[code - 32] : 556;
        }
        return (total * fontSize) / 1000;
    }

    function wrapText(text, maxWidth, fontSize, bold) {
        const clean = sanitizeWinAnsi(text);
        const paragraphs = clean.split(/\r?\n/);
        const lines = [];

        for (const para of paragraphs) {
            const words = para.trim().split(/\s+/).filter(Boolean);
            if (words.length === 0) {
                lines.push('');
                continue;
            }
            let current = '';
            for (const word of words) {
                const candidate = current ? current + ' ' + word : word;
                if (measureText(candidate, fontSize, bold) <= maxWidth) {
                    current = candidate;
                } else {
                    if (current) lines.push(current);
                    // Break single word only if it exceeds the full column width
                    if (measureText(word, fontSize, bold) > maxWidth) {
                        let chunk = '';
                        for (let i = 0; i < word.length; i++) {
                            if (measureText(chunk + word[i], fontSize, bold) > maxWidth && chunk) {
                                lines.push(chunk);
                                chunk = word[i];
                            } else {
                                chunk += word[i];
                            }
                        }
                        current = chunk;
                    } else {
                        current = word;
                    }
                }
            }
            if (current) lines.push(current);
        }

        return lines.length > 0 ? lines : [''];
    }

    class MiniPdf {
        constructor(width = 612, height = 792) {
            this.width = width;
            this.height = height;
            this.pages = [[]];
            this.pageIndex = 0;
        }

        addPage() {
            this.pages.push([]);
            this.pageIndex = this.pages.length - 1;
        }

        setPage(oneBasedIndex) {
            this.pageIndex = Math.max(0, Math.min(this.pages.length - 1, oneBasedIndex - 1));
        }

        get pageCount() {
            return this.pages.length;
        }

        _push(cmd) {
            this.pages[this.pageIndex].push(cmd);
        }

        _pdfY(y) {
            return this.height - y;
        }

        rectFill(x, y, w, h, rgb) {
            this._push(rgbOp(rgb[0], rgb[1], rgb[2], 'rg'));
            this._push(`${fmt(x)} ${fmt(this._pdfY(y + h))} ${fmt(w)} ${fmt(h)} re f`);
        }

        line(x1, y1, x2, y2, { width = 1, rgb = [0, 0, 0], dash = null } = {}) {
            this._push(rgbOp(rgb[0], rgb[1], rgb[2], 'RG'));
            this._push(`${fmt(width)} w`);
            if (dash && dash.length > 0) {
                this._push(`[${dash.map(fmt).join(' ')}] 0 d`);
            }
            this._push(`${fmt(x1)} ${fmt(this._pdfY(y1))} m ${fmt(x2)} ${fmt(this._pdfY(y2))} l S`);
            if (dash && dash.length > 0) {
                this._push('[] 0 d');
            }
        }

        text(str, x, y, { fontSize = 10, bold = false, rgb = [0, 0, 0], align = 'left' } = {}) {
            const clean = sanitizeWinAnsi(str).replace(/[\r\n]+/g, ' ');
            let drawX = x;
            if (align === 'center') {
                drawX = x - measureText(clean, fontSize, bold) / 2;
            } else if (align === 'right') {
                drawX = x - measureText(clean, fontSize, bold);
            }
            const fontKey = bold ? '/F2' : '/F1';
            this._push('BT');
            this._push(rgbOp(rgb[0], rgb[1], rgb[2], 'rg'));
            this._push(`${fontKey} ${fmt(fontSize)} Tf`);
            this._push(`1 0 0 1 ${fmt(drawX)} ${fmt(this._pdfY(y))} Tm`);
            this._push(`(${escapePdfString(clean)}) Tj`);
            this._push('ET');
        }

        toDataUri() {
            const objects = [];
            const addObj = (body) => {
                objects.push(body);
                return objects.length;
            };

            const catalogId = addObj(''); // 1
            const pagesId = addObj('');   // 2
            const fontRegId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
            const fontBoldId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');

            const pageIds = [];
            for (const ops of this.pages) {
                const stream = ops.join('\n') + '\n';
                const streamId = addObj(`<< /Length ${stream.length} >>\nstream\n${stream}endstream`);
                const pageId = addObj(
                    `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${fmt(this.width)} ${fmt(this.height)}] ` +
                    `/Resources << /Font << /F1 ${fontRegId} 0 R /F2 ${fontBoldId} 0 R >> >> /Contents ${streamId} 0 R >>`
                );
                pageIds.push(pageId);
            }

            objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
            objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;

            let pdf = '%PDF-1.4\n';
            const offsets = [0];
            for (let i = 0; i < objects.length; i++) {
                offsets.push(pdf.length);
                pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
            }

            const xrefStart = pdf.length;
            pdf += `xref\n0 ${objects.length + 1}\n`;
            pdf += '0000000000 65535 f \r\n';
            for (let i = 1; i < offsets.length; i++) {
                pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \r\n`;
            }
            pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefStart}\n%%EOF`;

            return 'data:application/pdf;base64,' + btoa(pdf);
        }
    }

    function normalizePdfText(val, fallback = '') {
        const str = (val === undefined || val === null || val === '') ? fallback : String(val);
        return str.replace(/[\u2013\u2014]/g, '-');
    }

    function buildTranscriptPdf(payload) {
        const sems = Array.isArray(payload?.sems) ? payload.sems : [];
        const userName = normalizePdfText(payload?.userName, 'Student');

        let filename = 'transcript';
        const validSems = sems.filter(s => s && s.name);
        if (validSems.length === 1) {
            const safeName = validSems[0].name.toString().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
            filename = 'transcript' + (safeName ? '_' + safeName : '');
        } else if (validSems.length > 1) {
            filename = 'transcript_all_semesters';
        }

        const doc = new MiniPdf(612, 792); // US Letter in pt
        const margin = 40;
        const contentWidth = doc.width - margin * 2; // 532pt
        const pageBottomLimit = doc.height - 55;     // keep clear of footer disclaimer
        let currentY = margin + 20;

        // ── Document Title ───────────────────────────────────────────────
        doc.text('Transcript Report', doc.width / 2, currentY, {
            fontSize: 26, bold: true, rgb: [0, 0, 0], align: 'center'
        });
        currentY += 20;

        doc.text(fitSingleLine(`Student: ${userName} | Generated by ReFlex`, contentWidth, 11, false), doc.width / 2, currentY, {
            fontSize: 11, bold: false, rgb: [120, 120, 120], align: 'center'
        });
        currentY += 25;

        doc.line(margin, currentY, doc.width - margin, currentY, {
            width: 1, rgb: [220, 220, 220]
        });
        currentY += 35;

        // ── Table Column Specs (matches jsPDF-AutoTable layout) ──────────
        const HEADERS = ['COURSE CODE', 'COURSE NAME', 'CR. HRS', 'POINTS', 'GRADE', 'GPA'];
        const fixedWidths = [80, null, 55, 55, 55, 55];
        const autoWidth = contentWidth - fixedWidths.reduce((sum, w) => sum + (w || 0), 0); // 232pt
        const colWidths = fixedWidths.map(w => (w === null ? autoWidth : w));
        const colXs = [];
        let accX = margin;
        for (const w of colWidths) {
            colXs.push(accX);
            accX += w;
        }

        const FONT_SIZE = 9;
        const LINE_HEIGHT = FONT_SIZE * 1.15; // matches jsPDF default lineHeightFactor
        const PAD_X = 5;

        const drawTableHeader = (y) => {
            const padY = 6;
            const rowH = LINE_HEIGHT + padY * 2;
            const baselineY = y + padY + FONT_SIZE * 0.85;
            for (let c = 0; c < HEADERS.length; c++) {
                const centered = c >= 2;
                const tx = centered ? colXs[c] + colWidths[c] / 2 : colXs[c] + PAD_X;
                doc.text(HEADERS[c], tx, baselineY, {
                    fontSize: FONT_SIZE,
                    bold: true,
                    rgb: [120, 120, 120],
                    align: centered ? 'center' : 'left'
                });
            }
            doc.line(margin, y + rowH, doc.width - margin, y + rowH, {
                width: 1, rgb: [220, 220, 220]
            });
            return y + rowH;
        };

        let renderedCount = 0;
        let runningFallbackCr = 0;
        for (const sem of sems) {
            if (!sem) continue;

            const validCourses = Array.isArray(sem.courses) ? sem.courses.filter(Boolean) : [];
            const body = validCourses.map(c => {
                const cr = parseFloat(c.crhrs) || 0;
                const pts = parseFloat(c.points) || 0;
                return [
                    normalizePdfText(c.code, ''),
                    normalizePdfText(c.name, ''),
                    cr.toString(),
                    (cr * pts).toFixed(2),
                    normalizePdfText(c.grade, '-'),
                    normalizePdfText(c.gpaText, 'N/A')
                ];
            });

            if (body.length === 0) continue;

            const fallbackSemCr = validCourses.reduce((sum, c) => sum + (parseFloat(c.crhrs) || 0), 0);
            runningFallbackCr += fallbackSemCr;
            const formatCrVal = (val, fallback) => {
                const raw = (val !== undefined && val !== null && val !== '') ? val : fallback;
                const num = Number(raw);
                return Number.isFinite(num) ? fmt(num) : normalizePdfText(raw, '0');
            };
            const semCrText = formatCrVal(sem.semCrHrs, fallbackSemCr);
            const cumCrText = formatCrVal(sem.cumCrHrs, runningFallbackCr);

            if (renderedCount > 0) {
                doc.addPage();
                currentY = margin + 30;
            }
            renderedCount++;

            // Semester Header
            doc.text(fitSingleLine(normalizePdfText(sem.name, 'Unknown Semester'), contentWidth - 190, 16, true), margin, currentY, {
                fontSize: 16, bold: true, rgb: [0, 0, 0], align: 'left'
            });

            const sgpa = normalizePdfText(sem.sgpa, 'N/A');
            const cgpa = normalizePdfText(sem.cgpa, 'N/A');
            doc.text(`SGPA: ${sgpa}    CGPA: ${cgpa}`, doc.width - margin, currentY, {
                fontSize: 12, bold: true, rgb: [0, 0, 0], align: 'right'
            });
            currentY += 14;

            doc.text(`Semester Cr: ${semCrText}    Total Cr: ${cumCrText}`, doc.width - margin, currentY, {
                fontSize: 9.5, bold: false, rgb: [90, 90, 90], align: 'right'
            });
            currentY += 8;

            doc.line(margin, currentY, doc.width - margin, currentY, {
                width: 1.5, rgb: [0, 0, 0]
            });
            currentY += 10;

            currentY = drawTableHeader(currentY);

            // Body Rows
            const padY = 8;
            for (let r = 0; r < body.length; r++) {
                const row = body[r];
                const wrappedCells = row.map((cell, c) =>
                    wrapText(cell, colWidths[c] - PAD_X * 2, FONT_SIZE, c === 4)
                );
                const maxLines = Math.max(...wrappedCells.map(lines => lines.length));
                const rowH = maxLines * LINE_HEIGHT + padY * 2;

                if (currentY + rowH > pageBottomLimit) {
                    doc.addPage();
                    currentY = margin + 10;
                    currentY = drawTableHeader(currentY);
                }

                // Alternating row background
                const fillRgb = (r % 2 !== 0) ? [241, 243, 246] : [255, 255, 255];
                doc.rectFill(margin, currentY, contentWidth, rowH, fillRgb);

                for (let c = 0; c < row.length; c++) {
                    const lines = wrappedCells[c];
                    const bold = c === 4;
                    const centered = c >= 2;
                    const tx = centered ? colXs[c] + colWidths[c] / 2 : colXs[c] + PAD_X;
                    const startY = currentY + padY + FONT_SIZE * 0.85;
                    for (let li = 0; li < lines.length; li++) {
                        doc.text(lines[li], tx, startY + li * LINE_HEIGHT, {
                            fontSize: FONT_SIZE,
                            bold,
                            rgb: [50, 50, 50],
                            align: centered ? 'center' : 'left'
                        });
                    }
                }

                currentY += rowH;
            }

            currentY += 30;
        }

        // ── Per-Page Disclaimer Footer ───────────────────────────────────
        const disclaimer = 'Disclaimer: This document is generated by ReFlex for informational purposes only and is not for official use. Official transcripts are strictly issued by the FAST-NUCES administration.';
        const disclaimerLines = wrapText(disclaimer, contentWidth, 7, false);

        for (let p = 1; p <= doc.pageCount; p++) {
            doc.setPage(p);
            doc.line(margin, doc.height - 40, doc.width - margin, doc.height - 40, {
                width: 0.5, rgb: [210, 210, 210], dash: [2, 2]
            });
            for (let i = 0; i < disclaimerLines.length; i++) {
                doc.text(disclaimerLines[i], doc.width / 2, doc.height - 30 + i * 10, {
                    fontSize: 7, bold: false, rgb: [150, 150, 150], align: 'center'
                });
            }
        }

        return { success: true, dataUri: doc.toDataUri(), filename };
    }

    root.ffGenerateTranscriptPdf = buildTranscriptPdf;
})(typeof window !== 'undefined' ? window : globalThis);
