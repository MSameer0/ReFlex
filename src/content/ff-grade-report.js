// ff-grade-report.js — Preserves FLEX Grade Report status colors in Dark/Light mode and adds legend
(function () {
    'use strict';

    const FAIL_GRADES = new Set(['F', 'F/R', 'FA', 'U', 'W']);
    const PASS_GRADES = new Set(['A+', 'A', 'A-', 'B+', 'B', 'B-', 'C+', 'C', 'C-', 'D+', 'D', 'S', 'P']);
    const TERM_NAMES = { '1': 'Spring', '2': 'Summer', '3': 'Fall' };
    const LEGEND_ITEMS = [
        ['ff-gr-now', 'I', 'In progress'],
        ['ff-gr-next', 'R', 'Registered next term'],
        ['ff-gr-fail', 'F', 'Failed / Withdrawn'],
        ['ff-gr-blocked', 'N', 'Prerequisite not met'],
        ['ff-gr-open', '–', 'Not taken yet'],
        ['ff-gr-tr', 'Tr', 'Transferred'],
        ['ff-gr-pass', 'A', 'Passed']
    ];
    const STATUS_TITLES = {
        'ff-gr-now': 'In progress',
        'ff-gr-next': 'Registered for next term',
        'ff-gr-fail': 'Failed / Withdrawn',
        'ff-gr-blocked': 'Prerequisite not met',
        'ff-gr-open': 'Not taken yet',
        'ff-gr-tr': 'Transferred',
        'ff-gr-pass': 'Passed'
    };

    let _grObserver = null;
    let _grObservedNode = null;
    let _grTimer = null;

    function normalizeColor(value) {
        const s = String(value || '').replace(/\s+/g, '').toLowerCase();
        const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/.exec(s);
        if (hex) {
            return `rgb(${parseInt(hex[1], 16)},${parseInt(hex[2], 16)},${parseInt(hex[3], 16)})`;
        }
        return s;
    }

    function classifyGradeReportCell(rawText, rawBg, rawFg) {
        const g = String(rawText || '').trim();
        if (!g) return [];
        const gUpper = g.toUpperCase();
        const bg = normalizeColor(rawBg);
        const fg = normalizeColor(rawFg);
        const isFail = FAIL_GRADES.has(gUpper) || fg === 'rgb(156,0,6)';
        if (bg === 'rgb(0,209,178)') {
            return isFail ? ['ff-gr-fail', 'ff-gr-next'] : ['ff-gr-next'];
        }
        if (isFail) return ['ff-gr-fail'];
        if (gUpper === 'R') return ['ff-gr-next'];
        if (gUpper === 'I' || bg === 'rgb(0,191,255)') return ['ff-gr-now'];
        if (gUpper === 'N' || bg === 'rgb(231,105,83)') return ['ff-gr-blocked'];
        if (g === '-' || g === '–' || bg === 'rgb(239,178,215)') return ['ff-gr-open'];
        if (gUpper === 'TR' || bg === 'rgb(0,255,255)') return ['ff-gr-tr'];
        if (PASS_GRADES.has(gUpper)) return ['ff-gr-pass'];
        return [];
    }

    function decodeTermFromAttpId(attpId) {
        const semId = String(attpId || '').replace(/^TotAttp_/, '').trim();
        if (!/^\d{5}$/.test(semId)) return '';
        const term = TERM_NAMES[semId.slice(-1)];
        return term ? `${term} 20${semId.slice(2, 4)}` : '';
    }

    function isGradeReportRoute() {
        return location.pathname.toLowerCase().includes('gradereport') ||
            location.hash.toLowerCase().includes('gradereport');
    }

    function isUiEnabled() {
        try { return localStorage.getItem('ff_ui_enabled') !== 'false'; }
        catch (e) { return true; }
    }

    function isSelfMutation(mutations) {
        if (!mutations || !mutations.length) return false;
        for (const m of mutations) {
            const t = m && m.target;
            if (t && typeof t.closest === 'function' && t.closest('#ff-gr-legend, .ff-gr-term')) {
                continue;
            }
            return false;
        }
        return true;
    }

    function enhanceGradeReport() {
        if (!isUiEnabled() || !isGradeReportRoute()) return;
        const root = document.getElementById('TranscriptDivision');
        if (!root) return;

        if (_grObserver && _grObservedNode !== root) {
            _grObserver.disconnect();
            _grObservedNode = root;
            _grObserver.observe(root, { childList: true, subtree: true });
        }

        root.querySelectorAll('th[style*="204px"]').forEach((th) => {
            if (th.dataset.ffGrHadWidth !== '1' && th.style.width) {
                th.dataset.ffGrOrigWidth = th.style.width;
                th.dataset.ffGrHadWidth = '1';
                th.style.removeProperty('width');
            }
        });

        root.querySelectorAll('.row > .col-md-3').forEach((col) => {
            const head = col.querySelector(':scope > table.tbl23');
            if (head) {
                const ths = head.querySelectorAll('th');
                const termText = ths[1] ? decodeTermFromAttpId(ths[1].id) : '';
                if (ths[0] && termText && !ths[0].querySelector('.ff-gr-term')) {
                    const sub = document.createElement('small');
                    sub.className = 'ff-gr-term';
                    sub.textContent = termText;
                    ths[0].appendChild(sub);
                }
            }

            const body = col.querySelector(':scope > .portlet-body');
            const table = body ? body.querySelector('table') : null;
            if (!table) return;

            table.querySelectorAll('tbody tr').forEach((tr) => {
                const tds = tr.children;
                if (tds.length < 2) return;
                if (!tds[0].textContent.trim() && /^(Pass|Tot|Total)/i.test(tds[1].id || '')) return;

                for (const td of [tds[1], tds[2]]) {
                    if (!td || (td.tagName && td.tagName.toUpperCase() !== 'TD') || td.dataset.ffGrProcessed === '1') continue;
                    const origBg = td.style.backgroundColor || (typeof td.getAttribute === 'function' ? td.getAttribute('bgcolor') : '') || '';
                    const origFg = td.style.color || '';
                    const origText = td.textContent;
                    const origTitle = td.getAttribute('title');
                    const classes = classifyGradeReportCell(origText, origBg, origFg);
                    if (classes.length === 0) continue;

                    td.dataset.ffGrProcessed = '1';
                    td.dataset.ffGrOrigStyle = td.getAttribute('style') || '';
                    td.dataset.ffGrOrigText = origText;
                    if (origTitle !== null) td.dataset.ffGrOrigTitle = origTitle;
                    td.dataset.ffGrClasses = classes.join(' ');
                    td.classList.add(...classes);
                    td.setAttribute('title', classes.map((c) => STATUS_TITLES[c]).filter(Boolean).join(', '));
                    if (origText.trim() === '-') td.textContent = '–';
                }
            });
        });

        const presentLegend = LEGEND_ITEMS.filter(([cls]) => root.querySelector(`td.${cls}`));
        let legend = document.getElementById('ff-gr-legend');
        if (presentLegend.length === 0) {
            if (legend) legend.remove();
            return;
        }
        if (!root.parentNode) return;
        if (!legend) {
            legend = document.createElement('div');
            legend.id = 'ff-gr-legend';
            legend.className = 'ff-gr-legend';
            legend.setAttribute('aria-label', 'Grade Report status legend');
            root.parentNode.insertBefore(legend, root);
        }
        const sig = presentLegend.map(([cls]) => cls).join(',');
        if (legend.dataset && legend.dataset.ffGrSig === sig) return;
        if (legend.dataset) legend.dataset.ffGrSig = sig;
        legend.replaceChildren();
        presentLegend.forEach(([cls, symbol, label]) => {
            const item = document.createElement('span');
            item.className = 'ff-gr-legend-item';
            const badge = document.createElement('b');
            badge.className = `ff-gr-swatch ${cls}`;
            badge.textContent = symbol;
            item.append(badge, document.createTextNode(` ${label}`));
            legend.appendChild(item);
        });
    }

    function runGradeReport() {
        if (!isUiEnabled() || !isGradeReportRoute()) return;
        enhanceGradeReport();
        const target = document.getElementById('TranscriptDivision') || document.body;
        if (!target) return;
        if (_grObserver) _grObserver.disconnect();
        _grObserver = new MutationObserver((mutations) => {
            if (isSelfMutation(mutations)) return;
            clearTimeout(_grTimer);
            _grTimer = setTimeout(() => {
                if (isUiEnabled() && isGradeReportRoute()) enhanceGradeReport();
            }, 80);
        });
        _grObservedNode = target;
        _grObserver.observe(target, { childList: true, subtree: true });
    }

    function tearDownGradeReport() {
        clearTimeout(_grTimer);
        _grTimer = null;
        if (_grObserver) {
            _grObserver.disconnect();
            _grObserver = null;
        }
        _grObservedNode = null;
        document.getElementById('ff-gr-legend')?.remove();
        document.querySelectorAll('.ff-gr-term').forEach((el) => el.remove());
        document.querySelectorAll('th[data-ff-gr-had-width="1"]').forEach((th) => {
            if (th.dataset.ffGrOrigWidth) th.style.width = th.dataset.ffGrOrigWidth;
            delete th.dataset.ffGrOrigWidth;
            delete th.dataset.ffGrHadWidth;
        });
        document.querySelectorAll('td[data-ff-gr-processed="1"]').forEach((td) => {
            const classes = (td.dataset.ffGrClasses || '').split(/\s+/).filter(Boolean);
            if (classes.length) td.classList.remove(...classes);
            if (td.dataset.ffGrOrigStyle !== undefined) {
                if (td.dataset.ffGrOrigStyle) td.setAttribute('style', td.dataset.ffGrOrigStyle);
                else td.removeAttribute('style');
            }
            if (td.dataset.ffGrOrigText !== undefined) td.textContent = td.dataset.ffGrOrigText;
            if (td.dataset.ffGrOrigTitle !== undefined) td.setAttribute('title', td.dataset.ffGrOrigTitle);
            else td.removeAttribute('title');
            delete td.dataset.ffGrProcessed;
            delete td.dataset.ffGrOrigStyle;
            delete td.dataset.ffGrOrigText;
            delete td.dataset.ffGrOrigTitle;
            delete td.dataset.ffGrClasses;
        });
    }

    window.ffClassifyGradeReportCell = classifyGradeReportCell;
    window.ffDecodeGradeReportTerm = decodeTermFromAttpId;
    window.ffRunGradeReport = runGradeReport;
    window.ffTearDownGradeReport = tearDownGradeReport;
})();
