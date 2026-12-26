// ff-secondary-pages.js — Study Plan tuition estimator, Fee Challan formatting, and PLO Report cleanup
(function () {
    'use strict';

    const DEFAULT_FEE_PER_CREDIT = 11000;
    const NF = new Intl.NumberFormat('en-PK');
    let _feeObserver = null;
    let _rateDebounce = null;

    function isUiEnabled() {
        try { return localStorage.getItem('ff_ui_enabled') !== 'false'; }
        catch (e) { return true; }
    }

    function formatPkrAmount(rawText) {
        const s = String(rawText || '').trim();
        const m = /^(\(?)(\s*\d{4,})(\)?\s*Rs\.?|\))?$/i.exec(s);
        if (!m) return s;
        const formatted = m[2].trim().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
        const ws = (m[2].match(/^\s*/) || [''])[0];
        const tailMatch = s.slice((m[1] || '').length + m[2].length);
        return `${m[1] || ''}${ws}${formatted}${tailMatch}`;
    }

    function computeStudyPlanCredits(rows) {
        let credits = 0;
        (rows || []).forEach((row) => {
            const cells = Array.isArray(row) ? row : [];
            if (cells.length < 3) return;
            const crText = String(cells[2] || '').trim();
            const typeText = String(cells[3] || '').trim();
            if (/non[\s-]*credit/i.test(typeText)) return;
            const n = parseFloat(crText);
            if (Number.isFinite(n) && n > 0) credits += n;
        });
        return Math.round(credits * 100) / 100;
    }

    function classifyPloRow(cellTexts, firstRowSpan, firstColSpan) {
        if (cellTexts.length === 1 && firstRowSpan > 1) return ['ff-plo-semrow'];
        if (cellTexts.length === 2 && firstRowSpan > 1) return ['ff-plo-course'];
        if (firstColSpan > 1) return ['ff-plo-total'];
        if (cellTexts.length >= 14) {
            return /^LLO/i.test(String(cellTexts[0] || '').trim()) ? ['ff-plo-item', 'ff-plo-lab'] : ['ff-plo-item'];
        }
        return [];
    }

    // ── 1. Tentative Study Plan (/Student/TentativeStudyPlan) ──────────────
    function findSemesterTable(heading) {
        let el = heading.nextElementSibling;
        while (el && el.tagName !== 'TABLE' && !el.querySelector('table')) el = el.nextElementSibling;
        if (el) return el.tagName === 'TABLE' ? el : el.querySelector('table');
        const col = heading.closest('.col-md-6, .col-lg-6, [class*="col-"]');
        return col ? col.querySelector('table') : null;
    }

    function renderStudyPlanFees(rate) {
        document.querySelectorAll('.ff-sp-sem-summary').forEach((el) => el.remove());
        const heads = Array.from(document.querySelectorAll('.m-section__content h4, h4'))
            .filter((h) => /semester/i.test(h.textContent || ''));
        if (heads.length === 0) return;

        let bar = document.getElementById('ff-sp-rate-bar');
        if (!bar) {
            bar = document.createElement('label');
            bar.id = 'ff-sp-rate-bar';
            bar.className = 'ff-sp-rate-bar';
            const lbl = document.createElement('span');
            lbl.textContent = 'Fee per credit hour';
            const rs = document.createElement('span');
            rs.className = 'ff-sp-rs';
            rs.textContent = 'Rs';
            const input = document.createElement('input');
            input.type = 'number';
            input.min = '0';
            input.step = '500';
            input.value = String(rate);
            input.setAttribute('aria-label', 'Fee per credit hour in PKR');
            input.addEventListener('input', () => {
                clearTimeout(_rateDebounce);
                _rateDebounce = setTimeout(() => {
                    const nextRate = Math.max(0, Math.round(Number(input.value) || 0));
                    try { chrome.storage.local.set({ ff_fee_per_credit: nextRate }); } catch (e) {}
                    renderStudyPlanFees(nextRate);
                }, 250);
            });
            bar.append(lbl, rs, input);
            const anchor = heads[0].closest('.row') || heads[0];
            anchor.insertAdjacentElement('beforebegin', bar);
        } else {
            const input = bar.querySelector('input');
            if (input && document.activeElement !== input) input.value = String(rate);
        }

        if (!rate) return;
        heads.forEach((h) => {
            const table = findSemesterTable(h);
            if (!table) return;
            const headCells = Array.from(table.querySelectorAll('thead th, tr:first-child th'))
                .map((th) => th.textContent.trim().toLowerCase());
            let crIdx = headCells.findIndex((t) => /\bcr\b|credit|\bch\b/.test(t));
            let typeIdx = headCells.findIndex((t) => /\btype\b/.test(t));
            if (crIdx < 0) crIdx = 2;
            if (typeIdx < 0) typeIdx = 3;

            const rows = Array.from(table.querySelectorAll('tbody tr')).map((tr) => {
                const tds = tr.querySelectorAll('td');
                return ['', '', tds[crIdx]?.textContent || '', tds[typeIdx]?.textContent || ''];
            });
            const cr = computeStudyPlanCredits(rows);
            if (!cr) return;

            const summary = document.createElement('div');
            summary.className = 'ff-sp-sem-summary';
            summary.textContent = `${cr} Credit Hours · Est. Tuition Rs ${NF.format(Math.round(cr * rate))}`;
            summary.title = `${cr} credit hours × Rs ${NF.format(rate)} (tuition estimate only)`;
            h.insertAdjacentElement('afterend', summary);
        });
    }

    function runStudyPlan() {
        try {
            chrome.storage.local.get(['ff_fee_per_credit'], (st) => {
                const rate = st && st.ff_fee_per_credit !== undefined
                    ? Math.max(0, Number(st.ff_fee_per_credit) || 0)
                    : DEFAULT_FEE_PER_CREDIT;
                if (isUiEnabled()) renderStudyPlanFees(rate);
            });
        } catch (e) {
            renderStudyPlanFees(DEFAULT_FEE_PER_CREDIT);
        }
    }

    // ── 2. Fee Challan & Fee Details (/Student/Challan, /ConsolidatedFeeReport)
    function enhanceChallanTable() {
        const inner = document.querySelector('.m-portlet__body .m-section__content > table td > table');
        if (!inner) return;
        inner.classList.add('ff-fee-table');
        const cols = inner.querySelectorAll('thead th').length;
        inner.querySelectorAll('tbody tr').forEach((tr) => {
            const cells = Array.from(tr.children);
            const amt = cells[1];
            if (amt && !amt.dataset.ffOrigText) {
                const orig = amt.textContent;
                const formatted = formatPkrAmount(orig);
                if (formatted !== orig.trim()) {
                    amt.dataset.ffOrigText = orig;
                    amt.textContent = formatted;
                }
            }
            const status = cells[4];
            if (status && !status.dataset.ffStatusTagged) {
                const txt = status.textContent.trim().toLowerCase();
                if (txt === 'paid' || txt === 'unpaid' || /pending|due/.test(txt)) {
                    status.dataset.ffStatusTagged = '1';
                    status.classList.add('ff-fee-status', txt === 'paid' ? 'is-paid' : 'is-unpaid');
                }
            }
            for (let i = cells.length; i < cols; i++) {
                const pad = document.createElement('td');
                pad.className = 'ff-fee-pad';
                pad.dataset.ffFeePad = '1';
                tr.appendChild(pad);
            }
        });
    }

    function enhanceFeeDetails() {
        const box = document.getElementById('sample_StdFeeDetail');
        if (!box) return;
        const fmt = () => {
            box.querySelectorAll('[id^="rowStdDetailHeader_"] p').forEach((p) => {
                const orig = p.textContent;
                const formatted = formatPkrAmount(orig);
                if (!p.dataset.ffOrigText && formatted !== orig.trim()) {
                    p.dataset.ffOrigText = orig;
                    p.textContent = formatted;
                }
                p.classList.toggle('ff-fee-zero', orig.trim() === '0');
            });
        };
        fmt();
        if (_feeObserver) _feeObserver.disconnect();
        _feeObserver = new MutationObserver(() => {
            if (isUiEnabled()) fmt();
        });
        _feeObserver.observe(box, { childList: true, subtree: true });
    }

    // ── 3. Marks PLO Report (/Student/StudentPloRpt) ───────────────────────
    function enhancePloReport() {
        const table = document.querySelector('#GridHtmlp table.sum_table');
        if (!table || table.classList.contains('ff-plo-table')) return;
        table.classList.add('ff-plo-table');
        table.querySelectorAll('tr, th, td').forEach((node) => {
            if (!node.dataset.ffOrigStyle && node.hasAttribute('style')) {
                node.dataset.ffOrigStyle = node.getAttribute('style') || '';
                node.removeAttribute('style');
            }
        });
        const bodyRows = table.tBodies && table.tBodies[0] ? Array.from(table.tBodies[0].rows) : [];
        bodyRows.forEach((tr) => {
            const cells = Array.from(tr.cells);
            if (cells.length === 0) return;
            const classes = classifyPloRow(
                cells.map((c) => c.textContent.trim()),
                cells[0].rowSpan || 1,
                cells[0].colSpan || 1
            );
            if (classes.length) tr.classList.add(...classes);
        });
    }

    function runSecondaryPages() {
        if (!isUiEnabled()) return;
        const url = `${location.pathname}${location.hash}`.toLowerCase();
        if (url.includes('tentativestudyplan')) runStudyPlan();
        else if (url.includes('challan')) enhanceChallanTable();
        else if (url.includes('consolidatedfeereport')) enhanceFeeDetails();
        else if (url.includes('studentplorpt') || url.includes('marksploreport')) enhancePloReport();
    }

    function tearDownSecondaryPages() {
        clearTimeout(_rateDebounce);
        _rateDebounce = null;
        if (_feeObserver) {
            _feeObserver.disconnect();
            _feeObserver = null;
        }
        document.getElementById('ff-sp-rate-bar')?.remove();
        document.querySelectorAll('.ff-sp-sem-summary').forEach((el) => el.remove());
        document.querySelectorAll('[data-ff-fee-pad="1"]').forEach((el) => el.remove());
        document.querySelectorAll('[data-ff-orig-text]').forEach((el) => {
            el.textContent = el.dataset.ffOrigText;
            delete el.dataset.ffOrigText;
        });
        document.querySelectorAll('[data-ff-status-tagged="1"]').forEach((el) => {
            el.classList.remove('ff-fee-status', 'is-paid', 'is-unpaid');
            delete el.dataset.ffStatusTagged;
        });
        document.querySelectorAll('.ff-fee-zero').forEach((el) => el.classList.remove('ff-fee-zero'));
        document.querySelectorAll('.ff-fee-table').forEach((el) => el.classList.remove('ff-fee-table'));
        document.querySelectorAll('[data-ff-orig-style]').forEach((node) => {
            node.setAttribute('style', node.dataset.ffOrigStyle);
            delete node.dataset.ffOrigStyle;
        });
        document.querySelectorAll('.ff-plo-table').forEach((tbl) => {
            tbl.classList.remove('ff-plo-table');
            tbl.querySelectorAll('.ff-plo-semrow, .ff-plo-course, .ff-plo-total, .ff-plo-item, .ff-plo-lab')
                .forEach((tr) => tr.classList.remove('ff-plo-semrow', 'ff-plo-course', 'ff-plo-total', 'ff-plo-item', 'ff-plo-lab'));
        });
    }

    window.ffFormatPkrAmount = formatPkrAmount;
    window.ffComputeStudyPlanCredits = computeStudyPlanCredits;
    window.ffClassifyPloRow = classifyPloRow;
    window.ffRunSecondaryPages = runSecondaryPages;
    window.ffTearDownSecondaryPages = tearDownSecondaryPages;
})();
