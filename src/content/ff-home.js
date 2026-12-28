// ff-home.js — Home page Semester Week tracker, Academic Calendar countdowns, and Needs Attention card
(function () {
    'use strict';

    const OVERVIEW_ID = 'ff-home-overview';
    const BADGE_EXPIRY_MS = 3 * 24 * 60 * 60 * 1000;
    const HOME_SYNC_COOLDOWN_MS = 2 * 60 * 1000;
    const MONTHS = {
        jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
        jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11
    };
    const MONTH_RE = '(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?';
    let _homeRetryTimer = null;
    let _homeRunSeq = 0;
    let _homeStorageListener = null;

    function extractRollCanonical(raw) {
        const s = String(raw || '').trim().toLowerCase();
        let m = s.match(/^(\d{2})([a-z])-?(\d{4})$/);
        if (m) return `${m[2]}${m[1]}${m[3]}`;
        m = s.match(/^([a-z])(\d{2})(\d{4})@/);
        return m ? `${m[1]}${m[2]}${m[3]}` : null;
    }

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

    function makeValidDate(y, mo, day) {
        if (mo === undefined || !Number.isFinite(y) || !Number.isFinite(day)) return null;
        const d = new Date(y, mo, day);
        return (d.getFullYear() === y && d.getMonth() === mo && d.getDate() === day) ? d : null;
    }

    function parseCalendarDates(str) {
        const s = String(str || '');
        const dates = [];
        const dmyRe = new RegExp(`\\b(\\d{1,2})[\\s\\-/.,]+${MONTH_RE}[\\s\\-/.,]+(\\d{4})\\b`, 'gi');
        const mdyRe = new RegExp(`\\b${MONTH_RE}\\s+(\\d{1,2}),?\\s+(\\d{4})\\b`, 'gi');
        const isoRe = /\b(\d{4})-(\d{1,2})-(\d{1,2})\b/g;

        const collect = (re, extract) => {
            let m;
            while ((m = re.exec(s)) !== null) {
                const d = extract(m);
                if (d) dates.push({ index: m.index, date: d });
            }
        };
        collect(dmyRe, (m) => makeValidDate(Number(m[3]), MONTHS[m[2].toLowerCase().slice(0, 3)], Number(m[1])));
        collect(mdyRe, (m) => makeValidDate(Number(m[3]), MONTHS[m[1].toLowerCase().slice(0, 3)], Number(m[2])));
        collect(isoRe, (m) => makeValidDate(Number(m[1]), Number(m[2]) - 1, Number(m[3])));

        dates.sort((a, b) => a.index - b.index);
        return dates.map((x) => x.date);
    }

    function startOfDay(d) {
        return new Date(d.getFullYear(), d.getMonth(), d.getDate());
    }

    function dayDiff(fromDate, toDate) {
        return Math.round((startOfDay(toDate) - startOfDay(fromDate)) / 86400000);
    }

    function mapEventRoute(name) {
        const n = String(name || '').toLowerCase();
        if (n.includes('withdraw')) return '/Student/CourseWithdraw';
        if (n.includes('regist')) return '/Student/CourseRegistration';
        if (n.includes('feedback')) return '/Student/CourseFeedback';
        if (n.includes('retake')) return '/Student/RetakeRequest';
        if (n.includes('grade') && n.includes('change')) return '/Student/GradeChangeRequest';
        return null;
    }

    function evaluateCalendarEvents(pairs, nowDate) {
        const today = startOfDay(nowDate || new Date());
        let weekInfo = null;
        let bestClassesSpan = -1;
        const deadlines = [];

        (pairs || []).forEach(({ label, value }) => {
            const dates = parseCalendarDates(value);
            if (dates.length === 0) return;
            let start = startOfDay(dates[0]);
            let end = startOfDay(dates[1] || dates[0]);
            if (end < start) [start, end] = [end, start];

            let state = 'upcoming';
            let statusText = '';
            let daysAway = dayDiff(today, start);

            if (today < start) {
                state = 'upcoming';
                statusText = daysAway === 1 ? 'Opens tomorrow' : `Opens in ${daysAway} days`;
            } else if (today > end) {
                state = 'past';
                statusText = 'Ended';
                daysAway = dayDiff(today, end);
            } else {
                state = 'active';
                const left = dayDiff(today, end);
                statusText = left === 0 ? 'Ends today' : left === 1 ? '1 day left' : `${left} days left`;
                daysAway = left;
            }

            if (/\bclasses\b/i.test(label) && end > start) {
                const totalDays = Math.max(1, dayDiff(start, end));
                if (totalDays <= bestClassesSpan) return;
                bestClassesSpan = totalDays;
                const totalWeeks = Math.max(1, Math.ceil(totalDays / 7));
                if (state === 'active') {
                    const elapsed = dayDiff(start, today);
                    const currentWeek = Math.min(totalWeeks, Math.max(1, Math.floor(elapsed / 7) + 1));
                    const pct = Math.min(100, Math.max(0, (elapsed / totalDays) * 100));
                    weekInfo = { currentWeek, totalWeeks, pct, state: 'active', label: `Week ${currentWeek} of ${totalWeeks}`, sub: statusText };
                } else if (state === 'upcoming') {
                    weekInfo = { currentWeek: 0, totalWeeks, pct: 0, state: 'upcoming', label: 'Before Classes', sub: statusText };
                } else {
                    weekInfo = { currentWeek: totalWeeks, totalWeeks, pct: 100, state: 'past', label: 'Semester Ended', sub: statusText };
                }
                return;
            }

            deadlines.push({
                label,
                value,
                state,
                statusText,
                daysAway,
                href: mapEventRoute(label)
            });
        });

        deadlines.sort((a, b) => {
            const rank = (s) => (s === 'active' ? 0 : s === 'upcoming' ? 1 : 2);
            const rd = rank(a.state) - rank(b.state);
            return rd !== 0 ? rd : a.daysAway - b.daysAway;
        });

        return { weekInfo, deadlines };
    }

    function buildAttentionItems(calResult, storageData, studentId, nowMs) {
        const items = [];
        const sid = studentId ? String(studentId).trim() : '';
        const now = Number.isFinite(nowMs) ? nowMs : Date.now();

        (calResult.deadlines || []).forEach((ev) => {
            if (ev.state === 'active' && ev.daysAway <= 5 && ev.href) {
                items.push({
                    tone: ev.daysAway <= 2 ? 'urgent' : 'warn',
                    rank: ev.daysAway <= 2 ? 0 : 1,
                    text: `${ev.label}: ${ev.statusText}`,
                    href: ev.href
                });
            } else if (ev.state === 'upcoming' && ev.daysAway >= 0 && ev.daysAway <= 7 && ev.href) {
                items.push({
                    tone: 'info',
                    rank: 3,
                    text: `${ev.label}: ${ev.statusText}`,
                    href: ev.href
                });
            }
        });

        // Unread Marks update badges strictly scoped to the active student (with roll<->email alias) and 3-day TTL
        const data = storageData && typeof storageData === 'object' ? storageData : {};
        const effectiveSid = sid || (data.ff_active_student_id ? String(data.ff_active_student_id).trim() : '');
        const targetScope = effectiveSid ? effectiveSid.toLowerCase() : 'default';
        const targetCanon = effectiveSid ? extractRollCanonical(effectiveSid) : null;
        let unreadCount = 0;
        if (data.ff_badge_timestamps && typeof data.ff_badge_timestamps === 'object') {
            unreadCount = Object.entries(data.ff_badge_timestamps).filter(([k, entry]) => {
                const sep = k.indexOf('::');
                if (sep === -1) return false;
                const keyScope = k.slice(0, sep).toLowerCase();
                const matchesStudent = keyScope === targetScope ||
                    Boolean(targetCanon && extractRollCanonical(keyScope) === targetCanon);
                if (!matchesStudent) return false;
                return Boolean(entry && typeof entry.timestamp === 'number' && (now - entry.timestamp) <= BADGE_EXPIRY_MS);
            }).length;
        }
        if (unreadCount > 0) {
            items.push({
                tone: 'new',
                rank: 0,
                text: `${unreadCount} unread mark update${unreadCount === 1 ? '' : 's'} on Marks`,
                href: '/Student/Marks'
            });
        }

        items.sort((a, b) => a.rank - b.rank);
        return items;
    }

    function readUniversityInfoFromDom() {
        const portlets = Array.from(document.querySelectorAll('.m-portlet'));
        const infoPortlet = portlets.find((p) => /university\s*information/i.test((p.querySelector('.m-portlet__head-text')?.textContent || '')));
        if (!infoPortlet) return null;

        let roll = '';
        let section = '';
        infoPortlet.querySelectorAll('p, tr, .col-md-3, .col-md-4, .col-md-6').forEach((el) => {
            if (el.tagName === 'TR') {
                const cells = el.querySelectorAll('td, th');
                if (cells.length >= 2) {
                    const label = cells[0].textContent.replace(/\s+/g, ' ').trim();
                    const value = cells[1].textContent.replace(/\s+/g, ' ').trim();
                    if (!roll && /^roll\s*no\.?:?$/i.test(label) && value) roll = value;
                    if (!section && /^section:?$/i.test(label) && value) section = value;
                }
                return;
            }
            if (typeof el.querySelector === 'function' && el.querySelector('p')) return;
            const txt = String(el.textContent || '');
            if (!roll) {
                const rm = /\broll\s*no\.?\s*:\s*([A-Z0-9-]+)/i.exec(txt);
                if (rm) roll = rm[1].trim();
            }
            if (!section) {
                const sm = /\bsection\s*:\s*([^\n\r]+)/i.exec(txt);
                if (sm) section = sm[1].replace(/\s+/g, ' ').trim();
            }
        });
        return (roll || section) ? { roll, section } : null;
    }

    function readCalendarPairsFromDom() {
        const pairs = [];
        const portlets = Array.from(document.querySelectorAll('.m-portlet'));
        const calPortlet = portlets.find((p) => /academic\s*calendar/i.test((p.querySelector('.m-portlet__head-text')?.textContent || '')));
        if (!calPortlet) return pairs;

        calPortlet.querySelectorAll('p, tr, .col-md-3, .col-md-4, .col-md-6').forEach((el) => {
            if (el.tagName === 'TR') {
                const cells = el.querySelectorAll('td, th');
                if (cells.length >= 2) {
                    const label = cells[0].textContent.replace(/\s+/g, ' ').trim();
                    const value = cells[1].textContent.replace(/\s+/g, ' ').trim();
                    if (label && value && parseCalendarDates(value).length > 0) pairs.push({ label, value });
                }
                return;
            }
            const bold = el.querySelector('.m--font-boldest, strong, b');
            if (bold && !el.querySelector('p')) {
                const label = bold.textContent.replace(/[:\s]+$/, '').trim();
                const full = el.textContent.replace(/\s+/g, ' ').trim();
                const value = full.replace(bold.textContent, '').replace(/^[:\s-]+/, '').trim();
                if (label && value && parseCalendarDates(value).length > 0) pairs.push({ label, value });
            }
        });

        const seen = new Set();
        return pairs.filter((p) => {
            const k = `${p.label}|${p.value}`.toLowerCase();
            if (seen.has(k)) return false;
            seen.add(k);
            return true;
        });
    }

    function renderHomeOverview(calResult, attentionItems) {
        const content = document.querySelector('.m-content');
        if (!content || !isUiEnabled() || !isHomeRoute()) return;

        document.getElementById(OVERVIEW_ID)?.remove();

        const wrap = document.createElement('section');
        wrap.id = OVERVIEW_ID;
        wrap.className = 'ff-home-overview';
        wrap.setAttribute('aria-label', 'Semester overview');

        // Card 1: Semester Progress & Calendar
        const calCard = document.createElement('div');
        calCard.className = 'ff-home-card';
        const calHead = document.createElement('div');
        calHead.className = 'ff-home-head';
        const calTitle = document.createElement('h3');
        calTitle.className = 'ff-home-card-title';
        calTitle.textContent = calResult.weekInfo ? calResult.weekInfo.label : 'Academic Calendar';
        calHead.appendChild(calTitle);

        if (calResult.weekInfo) {
            const sub = document.createElement('span');
            sub.className = 'ff-home-week-sub';
            sub.textContent = calResult.weekInfo.sub;
            calHead.appendChild(sub);
            calCard.appendChild(calHead);
            const track = document.createElement('div');
            track.className = 'ff-home-week-track';
            const fill = document.createElement('div');
            fill.className = 'ff-home-week-fill';
            fill.style.width = `${calResult.weekInfo.pct.toFixed(1)}%`;
            track.appendChild(fill);
            calCard.appendChild(track);
        } else {
            calCard.appendChild(calHead);
        }

        const dlList = document.createElement('div');
        dlList.className = 'ff-home-list';
        const shownDeadlines = calResult.deadlines.filter((d) => d.state !== 'past').slice(0, 4);
        if (shownDeadlines.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'ff-home-empty';
            empty.textContent = calResult.deadlines.length > 0 ? 'All listed calendar windows have ended.' : 'No calendar dates found on this page.';
            dlList.appendChild(empty);
        } else {
            shownDeadlines.forEach((d) => {
                const row = document.createElement(d.href ? 'a' : 'div');
                row.className = 'ff-home-row';
                if (d.href) row.href = d.href;
                const name = document.createElement('span');
                name.className = 'ff-home-row-label';
                name.textContent = d.label;
                name.title = d.label;
                const pill = document.createElement('span');
                pill.className = `ff-home-pill is-${d.state === 'active' && d.daysAway <= 3 ? 'urgent' : d.state}`;
                pill.textContent = d.statusText;
                row.append(name, pill);
                dlList.appendChild(row);
            });
        }
        calCard.appendChild(dlList);

        // Card 2: Needs Attention
        const attCard = document.createElement('div');
        attCard.className = 'ff-home-card';
        const attHead = document.createElement('div');
        attHead.className = 'ff-home-head';
        const attTitle = document.createElement('h3');
        attTitle.className = 'ff-home-card-title';
        attTitle.textContent = attentionItems.length > 0 ? 'Needs Attention' : 'All Caught Up';
        attHead.appendChild(attTitle);
        attCard.appendChild(attHead);

        const makeChevron = () => {
            const ns = 'http://www.w3.org/2000/svg';
            const svg = document.createElementNS(ns, 'svg');
            svg.setAttribute('class', 'ff-home-row-arrow');
            svg.setAttribute('width', '14');
            svg.setAttribute('height', '14');
            svg.setAttribute('viewBox', '0 0 24 24');
            svg.setAttribute('fill', 'none');
            svg.setAttribute('stroke', 'currentColor');
            svg.setAttribute('stroke-width', '2');
            svg.setAttribute('stroke-linecap', 'round');
            svg.setAttribute('stroke-linejoin', 'round');
            svg.setAttribute('aria-hidden', 'true');
            const path = document.createElementNS(ns, 'path');
            path.setAttribute('d', 'm9 18 6-6-6-6');
            svg.appendChild(path);
            return svg;
        };

        const attList = document.createElement('div');
        attList.className = 'ff-home-list';
        if (attentionItems.length === 0) {
            const ok = document.createElement('div');
            ok.className = 'ff-home-row is-good';
            const dot = document.createElement('span');
            dot.className = 'ff-home-dot is-good';
            const txt = document.createElement('span');
            txt.className = 'ff-home-row-label';
            txt.textContent = 'No urgent deadlines or unread mark updates right now.';
            ok.append(dot, txt);
            attList.appendChild(ok);
        } else {
            attentionItems.slice(0, 5).forEach((item) => {
                const row = document.createElement('a');
                row.className = 'ff-home-row';
                row.href = item.href;
                const dot = document.createElement('span');
                dot.className = `ff-home-dot is-${item.tone}`;
                const txt = document.createElement('span');
                txt.className = 'ff-home-row-label';
                txt.textContent = item.text;
                txt.title = item.text;
                row.append(dot, txt, makeChevron());
                attList.appendChild(row);
            });
        }
        attCard.appendChild(attList);

        wrap.append(calCard, attCard);
        content.prepend(wrap);
    }

    function removeHomeStorageListener() {
        if (_homeStorageListener && typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
            try { chrome.storage.onChanged.removeListener(_homeStorageListener); } catch (e) {}
        }
        _homeStorageListener = null;
    }

    function runHome(isRetry) {
        clearTimeout(_homeRetryTimer);
        _homeRetryTimer = null;
        if (!isUiEnabled() || !isHomeRoute()) return;
        const pairs = readCalendarPairsFromDom();
        // shortcut: single 400ms retry, upgrade to MutationObserver if /Home portlets load slower
        if (!isRetry && (pairs.length === 0 || !document.querySelector('.m-content'))) {
            _homeRetryTimer = setTimeout(() => {
                _homeRetryTimer = null;
                runHome(true);
            }, 400);
            return;
        }
        const seq = ++_homeRunSeq;
        const calResult = evaluateCalendarEvents(pairs, new Date());
        const profile = readUniversityInfoFromDom();
        const sid = typeof window.ffGetCurrentStudentId === 'function' ? window.ffGetCurrentStudentId() : null;

        const paintFromStorage = (expectedSeq, saveProfile) => {
            try {
                chrome.storage.local.get(['ff_badge_timestamps', 'ff_active_student_id', 'ff_student_profile_v1'], (data) => {
                    if (expectedSeq !== _homeRunSeq || !isUiEnabled() || !isHomeRoute()) return;
                    if (saveProfile && profile) {
                        const profileScope = (sid || (data && data.ff_active_student_id) || 'default').toLowerCase();
                        const existingMap = (data && data.ff_student_profile_v1 && typeof data.ff_student_profile_v1 === 'object')
                            ? data.ff_student_profile_v1
                            : {};
                        const prev = existingMap[profileScope];
                        if (!prev || prev.roll !== profile.roll || prev.section !== profile.section) {
                            const nextMap = { ...existingMap, [profileScope]: profile };
                            try { chrome.storage.local.set({ ff_student_profile_v1: nextMap }); } catch (e) {}
                        }
                    }
                    renderHomeOverview(calResult, buildAttentionItems(calResult, data, sid, Date.now()));
                });
            } catch (e) {
                if (expectedSeq !== _homeRunSeq || !isUiEnabled() || !isHomeRoute()) return;
                renderHomeOverview(calResult, buildAttentionItems(calResult, {}, sid, Date.now()));
            }
        };

        paintFromStorage(seq, true);

        removeHomeStorageListener();
        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
            _homeStorageListener = (changes, area) => {
                if (area !== 'local' || !changes || !changes.ff_badge_timestamps) return;
                if (seq !== _homeRunSeq || !isUiEnabled() || !isHomeRoute()) return;
                paintFromStorage(seq);
            };
            try { chrome.storage.onChanged.addListener(_homeStorageListener); } catch (e) { _homeStorageListener = null; }
        }

        // Trigger one throttled silent background Marks sync per student on /Home (e.g. right after login)
        const syncKey = `ff_home_sync_ts::${(sid || 'default').toLowerCase()}`;
        let lastTs = 0;
        try { lastTs = parseInt(sessionStorage.getItem(syncKey) || '0', 10) || 0; } catch (e) {}
        if ((Date.now() - lastTs) >= HOME_SYNC_COOLDOWN_MS && typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
            try { sessionStorage.setItem(syncKey, String(Date.now())); } catch (e) {}
            try {
                chrome.runtime.sendMessage({ action: 'silentBackgroundSync' }, (res) => {
                    if (chrome.runtime && chrome.runtime.lastError) return;
                    if (seq !== _homeRunSeq || !isUiEnabled() || !isHomeRoute()) return;
                    if (res && res.status === 'completed') paintFromStorage(seq);
                });
            } catch (e) {}
        }
    }

    function tearDownHome() {
        _homeRunSeq++;
        clearTimeout(_homeRetryTimer);
        _homeRetryTimer = null;
        removeHomeStorageListener();
        document.getElementById(OVERVIEW_ID)?.remove();
    }

    window.ffReadUniversityInfo = readUniversityInfoFromDom;
    window.ffParseCalendarDates = parseCalendarDates;
    window.ffEvaluateCalendarEvents = evaluateCalendarEvents;
    window.ffBuildAttentionItems = buildAttentionItems;
    window.ffRunHome = runHome;
    window.ffTearDownHome = tearDownHome;
})();
