// ff-wrapped-stats.js — Pure analytics, attendance parser & persona engine for ReFlex Wrapped
(function (root) {
    'use strict';

    const GRADE_POINTS = {
        'A+': 4.0, 'A': 4.0, 'A-': 3.67,
        'B+': 3.33, 'B': 3.0, 'B-': 2.67,
        'C+': 2.33, 'C': 2.0, 'C-': 1.67,
        'D+': 1.33, 'D': 1.0,
        'F': 0.0, 'FA': 0.0
    };
    const GRADE_GROUP_ORDER = ['A+/A', 'A-', 'B+', 'B', 'B-', 'C+', 'C', 'C-', 'D+', 'D', 'F', 'Non-GPA'];
    const NON_GPA_GRADES = new Set(['', '-', '—', '–', 'I', 'IP', 'W', 'S', 'U', 'NC', 'P', 'PENDING', 'TBA', 'N/A']);
    const PENDING_GRADES = new Set(['', '-', '—', '–', 'I', 'IP', 'PENDING', 'TBA', 'N/A']);

    function normCode(raw) {
        const s = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
        const m = s.match(/([A-Z]{2,4}\d{4})/);
        return m ? m[1] : '';
    }

    function cleanCourseTitle(raw, code) {
        let s = String(raw || '').replace(/\s+/g, ' ').trim();
        if (code) {
            s = s.replace(new RegExp(`^${code.slice(0, 2)}\\s*[-_]?\\s*${code.slice(2)}\\s*[-–—:]?\\s*`, 'i'), '');
        }
        s = s.replace(/^[A-Z]{2,4}\s*-?\s*\d{4}\s*[-–—:]\s*/i, '').trim();
        return s || code || 'Course';
    }

    function toNum(val) {
        if (val === null || val === undefined || val === '') return null;
        const n = typeof val === 'number' ? val : parseFloat(String(val).trim());
        return Number.isFinite(n) ? n : null;
    }

    function round2(n) {
        return Math.round(n * 100) / 100;
    }

    function round1(n) {
        return Math.round(n * 10) / 10;
    }

    function isNonCreditCourse(c) {
        if (!c) return false;
        const type = String(c.type || '').toUpperCase();
        const remarks = String(c.remarks || '').toUpperCase();
        const grade = String(c.grade || '').trim().toUpperCase();
        const cr = toNum(c.crhrs ?? c.cr);
        if (type.includes('NON CREDIT') || type === 'NC' || type === 'AUDIT') return true;
        if (remarks.includes('NON CREDIT') || remarks === 'NC') return true;
        if (grade === 'NC' || grade === 'S' || grade === 'U') return true;
        if (cr !== null && cr <= 0) return true;
        return false;
    }

    function isGpaGradeValue(grade, course) {
        const g = String(grade || '').trim().toUpperCase();
        if (!g || NON_GPA_GRADES.has(g)) return false;
        if (isNonCreditCourse(course)) return false;
        return Object.prototype.hasOwnProperty.call(GRADE_POINTS, g);
    }

    function resolvePoints(course) {
        const parsed = toNum(course && course.points);
        if (parsed !== null && parsed >= 0 && parsed <= 4.01) return parsed;
        const g = String(course && course.grade || '').trim().toUpperCase();
        return Object.prototype.hasOwnProperty.call(GRADE_POINTS, g) ? GRADE_POINTS[g] : null;
    }

    function shortSemLabel(name, totalCount) {
        const raw = String(name || '').trim();
        const m = raw.match(/\b(Spring|Summer|Fall)\s+(\d{4})\b/i);
        if (!m) return raw.length > 9 ? raw.slice(0, 8) + '…' : raw;
        const term = m[1].toLowerCase();
        const yr = m[2].slice(-2);
        if (totalCount >= 6) {
            return (term === 'spring' ? 'Sp' : term === 'summer' ? 'Su' : 'Fa') + yr;
        }
        return m[1].charAt(0).toUpperCase() + m[1].slice(1).toLowerCase() + ' ' + yr;
    }

    function gradeGroup(grade) {
        const g = String(grade || '').trim().toUpperCase();
        if (!g || NON_GPA_GRADES.has(g)) return 'Non-GPA';
        if (g === 'A+' || g === 'A') return 'A+/A';
        if (g === 'FA') return 'F';
        return Object.prototype.hasOwnProperty.call(GRADE_POINTS, g) ? g : 'Non-GPA';
    }

    function isWithdrawnCourse(c) {
        if (!c) return false;
        const g = String(c.grade || '').trim().toUpperCase();
        return g === 'W' || /\bWITHDRAWN?\b/i.test(String(c.remarks || ''));
    }

    function buildGradeBreakdown(courses) {
        const buckets = new Map();
        GRADE_GROUP_ORDER.forEach(label => buckets.set(label, []));
        (courses || []).forEach(c => {
            if (!c || isWithdrawnCourse(c)) return;
            const g = String(c.grade || '').trim().toUpperCase();
            const grp = gradeGroup(g);
            const code = normCode(c.code || c.name);
            buckets.get(grp).push({
                code: code || '',
                name: cleanCourseTitle(c.name || c.courseName, code),
                grade: g || 'IP',
                crhrs: toNum(c.crhrs ?? c.cr) || 0,
                points: resolvePoints(c)
            });
        });
        const out = [];
        GRADE_GROUP_ORDER.forEach(label => {
            const list = buckets.get(label);
            if (list && list.length > 0) {
                out.push({ label, count: list.length, courses: list });
            }
        });
        return out;
    }

    function dedupeLatestCourses(courses) {
        const latestByKey = new Map();
        (courses || []).forEach(c => {
            if (!c || isWithdrawnCourse(c)) return;
            const grade = String(c.grade || '').trim().toUpperCase();
            const code = normCode(c.code || c.name);
            const key = code || `${c.name}_${c.semName || ''}`;
            const prev = latestByKey.get(key);
            // Keep newer attempt unconditionally when finalized; never let pending overwrite a finalized GPA grade
            if (prev && PENDING_GRADES.has(grade) && !PENDING_GRADES.has(String(prev.grade || '').trim().toUpperCase())) {
                return;
            }
            latestByKey.set(key, c);
        });
        return Array.from(latestByKey.values());
    }

    function rankTopCourses(courses, marksByCode) {
        const latestByKey = new Map();
        (courses || []).forEach(c => {
            if (!c) return;
            const grade = String(c.grade || '').trim().toUpperCase();
            if (!isGpaGradeValue(grade, c)) return;
            const code = normCode(c.code || c.name);
            const pts = resolvePoints(c);
            if (pts === null) return;
            const cr = toNum(c.crhrs ?? c.cr) || 0;
            const marksInfo = (marksByCode && code) ? marksByCode.get(code) : null;
            const pct = marksInfo ? marksInfo.pct : null;
            const key = code || `${c.name}_${c.semName || ''}`;
            // Latest finalized attempt always replaces earlier attempt (whether higher or lower)
            latestByKey.set(key, {
                code: code || '',
                name: cleanCourseTitle(c.name || c.courseName, code),
                grade,
                points: pts,
                crhrs: cr,
                pct: pct !== null ? round1(pct) : null,
                semName: c.semName || ''
            });
        });
        const candidates = Array.from(latestByKey.values());
        candidates.sort((a, b) => {
            if (b.points !== a.points) return b.points - a.points;
            if ((b.pct ?? -1) !== (a.pct ?? -1)) return (b.pct ?? -1) - (a.pct ?? -1);
            if (b.crhrs !== a.crhrs) return b.crhrs - a.crhrs;
            return a.name.localeCompare(b.name);
        });
        return candidates.slice(0, 3);
    }

    function ensureSemesterComputed(semesters) {
        const arr = Array.isArray(semesters) ? semesters : [];
        const latestGpa = new Map();
        const attemptCount = new Map();
        const lastAttempt = new Map();
        let cumAtt = 0;

        return arr.map((sem, idx) => {
            const courses = Array.isArray(sem && sem.courses) ? sem.courses : [];
            let semPts = 0;
            let semGpaCr = 0;
            let semAttCr = 0;
            let semErnCr = 0;
            let fCount = 0;
            let pendingCount = 0;
            const redemptions = [];
            let repeatCount = 0;

            const enrichedCourses = courses.map(c => {
                const grade = String(c && c.grade || '').trim().toUpperCase();
                const cr = toNum(c && (c.crhrs ?? c.cr)) || 0;
                const nc = isNonCreditCourse(c);
                const withdrawn = isWithdrawnCourse(c);
                const code = normCode(c && (c.code || c.name));
                const pts = resolvePoints(c);

                const prev = code ? lastAttempt.get(code) : null;
                const isRepeat = Boolean(c && c._isRepeat) || Boolean(prev && !withdrawn);
                const prevGrade = (c && c._prevGrade) || (prev && !withdrawn ? prev.grade : null);

                if (isRepeat && !withdrawn) repeatCount++;

                if (isRepeat && prevGrade && isGpaGradeValue(grade, c) && pts !== null) {
                    const prevPts = Object.prototype.hasOwnProperty.call(GRADE_POINTS, String(prevGrade).toUpperCase())
                        ? GRADE_POINTS[String(prevGrade).toUpperCase()]
                        : null;
                    if (prevPts !== null && pts > prevPts) {
                        redemptions.push({
                            code: code || '',
                            name: cleanCourseTitle(c.name, code),
                            fromGrade: String(prevGrade).toUpperCase(),
                            toGrade: grade,
                            gain: round2(pts - prevPts)
                        });
                    }
                }

                if (code && !withdrawn) {
                    attemptCount.set(code, (attemptCount.get(code) || 0) + 1);
                    lastAttempt.set(code, { grade, pts: pts ?? 0 });
                }

                if (cr > 0 && !nc && !withdrawn) {
                    semAttCr += cr;
                    if (PENDING_GRADES.has(grade)) pendingCount++;
                }
                const passed = cr > 0 && !nc && !withdrawn && !NON_GPA_GRADES.has(grade) && grade !== 'F' && grade !== 'FA';
                if (passed) semErnCr += cr;
                if (grade === 'F' || grade === 'FA') fCount++;

                if (cr > 0 && isGpaGradeValue(grade, c) && pts !== null) {
                    semPts += pts * cr;
                    semGpaCr += cr;
                    latestGpa.set(code || `${c.name}_${idx}`, { cr, pts });
                }

                return { ...c, semName: sem.name || `Semester ${idx + 1}` };
            });

            cumAtt += semAttCr;
            let runPts = 0;
            let runCr = 0;
            latestGpa.forEach(v => {
                runPts += v.pts * v.cr;
                runCr += v.cr;
            });

            const computedSgpa = semGpaCr > 0 ? round2(semPts / semGpaCr) : null;
            const computedCgpa = runCr > 0 ? round2(runPts / runCr) : null;
            const preSgpa = toNum(sem && sem.sgpa);
            const preCgpa = toNum(sem && sem.cgpa);
            const finalSgpa = preSgpa !== null ? round2(preSgpa) : computedSgpa;

            return {
                name: (sem && sem.name) || `Semester ${idx + 1}`,
                courses: enrichedCourses,
                sgpa: finalSgpa,
                cgpa: preCgpa !== null ? round2(preCgpa) : computedCgpa,
                semCredits: toNum(sem && sem.semCrHrs) ?? round1(semAttCr),
                semEarnedCredits: toNum(sem && sem.semEarnedCrHrs) ?? round1(semErnCr),
                cumCredits: toNum(sem && sem.cumCrHrs) ?? round1(cumAtt),
                gpaCoursesCount: enrichedCourses.filter(c => isGpaGradeValue(c.grade, c)).length,
                pendingCount,
                isOngoing: finalSgpa === null || pendingCount > 0,
                fCount,
                repeatCount,
                redemptions
            };
        });
    }

    function computeMarksEnrichment(marksData) {
        if (!Array.isArray(marksData) || marksData.length === 0) return null;
        let totalAssessments = 0;
        let beatClassAvgCount = 0;
        let comparableAvgCount = 0;
        let highestAssessment = null;
        let biggestWinVsClass = null;
        let hardestCourseSurvived = null;
        const byCode = new Map();
        const courseTotals = [];

        marksData.forEach(course => {
            if (!course || !Array.isArray(course.categories)) return;
            const rawName = String(course.courseName || course.name || '').trim();
            const code = normCode(course.code || rawName);
            const cleanName = cleanCourseTitle(rawName, code);
            let obtWtSum = 0;
            let avgWtSum = 0;
            let avgWtDenom = 0;
            let gradedWtSum = 0;

            course.categories.forEach(cat => {
                if (!cat || !Array.isArray(cat.items)) return;
                cat.items.forEach(item => {
                    if (!item) return;
                    if (item.isDropped || item.dropped) return; // Respect Best-of-N dropped items
                    const obt = toNum(item.obtained);
                    const tot = toNum(item.total);
                    const wt = toNum(item.weight);
                    if (obt === null || tot === null || tot <= 0) return;

                    totalAssessments++;
                    const pct = Math.max(0, Math.min(100, (obt / tot) * 100));
                    if (!highestAssessment || pct > highestAssessment.pct || (pct === highestAssessment.pct && (wt || 0) > (highestAssessment.weight || 0))) {
                        highestAssessment = {
                            courseName: cleanName,
                            courseCode: code,
                            itemName: String(item.label || item.name || cat.name || 'Assessment').trim(),
                            catName: String(cat.name || '').trim(),
                            obtained: round2(obt),
                            total: round2(tot),
                            pct: round1(pct),
                            weight: wt || 0
                        };
                    }

                    const avg = toNum(item.avg ?? item.classAvg ?? item.classAverage);
                    if (avg !== null && avg >= 0) {
                        comparableAvgCount++;
                        if (obt > avg) beatClassAvgCount++;
                        const classAvgPct = Math.max(0, Math.min(100, (avg / tot) * 100));
                        if (wt !== null && wt > 0) {
                            avgWtSum += classAvgPct * wt;
                            avgWtDenom += wt;
                        }
                    }

                    if (wt !== null && wt > 0) {
                        obtWtSum += (obt / tot) * wt;
                        gradedWtSum += wt;
                    }
                });
            });

            let coursePct = null;
            let courseClassAvgPct = null;
            if (course.grandTotal && toNum(course.grandTotal.totalMarks) > 0 && toNum(course.grandTotal.obtainedMarks) !== null) {
                coursePct = (toNum(course.grandTotal.obtainedMarks) / toNum(course.grandTotal.totalMarks)) * 100;
                const gtAvg = toNum(course.grandTotal.classAverage);
                if (gtAvg !== null && gtAvg > 0) {
                    courseClassAvgPct = Math.max(0, Math.min(100, (gtAvg / toNum(course.grandTotal.totalMarks)) * 100));
                }
            } else if (gradedWtSum > 0) {
                coursePct = (obtWtSum / gradedWtSum) * 100;
            }
            if (courseClassAvgPct === null && avgWtDenom > 0) {
                courseClassAvgPct = Math.max(0, Math.min(100, avgWtSum / avgWtDenom));
            }
            if (coursePct !== null) {
                const rounded = round1(Math.max(0, Math.min(100, coursePct)));
                const roundedAvg = courseClassAvgPct !== null ? round1(courseClassAvgPct) : null;
                const info = { code, name: cleanName, pct: rounded, classAvgPct: roundedAvg, gradedWeight: round1(gradedWtSum) };
                if (code) byCode.set(code, info);
                courseTotals.push(info);
                if (roundedAvg !== null && roundedAvg > 0) {
                    const marginPct = round1(rounded - roundedAvg);
                    if (
                        !biggestWinVsClass ||
                        rounded > biggestWinVsClass.yourPct ||
                        (rounded === biggestWinVsClass.yourPct && marginPct > biggestWinVsClass.marginPct)
                    ) {
                        biggestWinVsClass = {
                            code,
                            name: cleanName,
                            yourPct: rounded,
                            classAvgPct: roundedAvg,
                            marginPct
                        };
                    }
                    if (!hardestCourseSurvived || roundedAvg < hardestCourseSurvived.classAvgPct) {
                        hardestCourseSurvived = {
                            code,
                            name: cleanName,
                            classAvgPct: roundedAvg,
                            yourPct: rounded
                        };
                    }
                }
            }
        });

        courseTotals.sort((a, b) => b.pct - a.pct);
        const beatClassAvgPct = comparableAvgCount > 0
            ? Math.round((beatClassAvgCount / comparableAvgCount) * 100)
            : null;

        return {
            totalAssessments,
            beatClassAvgCount,
            comparableAvgCount,
            beatClassAvgPct,
            highestAssessment,
            biggestWinVsClass,
            hardestCourseSurvived,
            topMarksCourse: courseTotals.length > 0 ? courseTotals[0] : null,
            courseTotals,
            byCode
        };
    }

    function stripHtmlTags(s) {
        return String(s || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/\s+/g, ' ').trim();
    }

    function parseAttendanceHtml(html) {
        if (!html || typeof html !== 'string') return [];
        const courses = [];

        // Browser DOMParser path (most accurate with Flex tab panes & headings)
        if (typeof DOMParser !== 'undefined') {
            try {
                const doc = new DOMParser().parseFromString(html, 'text/html');
                const tables = Array.from(doc.querySelectorAll('table'));
                tables.forEach((tbl, tIdx) => {
                    const headerCells = Array.from(tbl.querySelectorAll('thead th, thead td, tr:first-child th, tr:first-child td'))
                        .map(el => el.textContent.trim().toLowerCase());
                    const presIdx = headerCells.findIndex(h => h.includes('presence') || h === 'status');
                    if (presIdx === -1) return;
                    const durIdx = headerCells.findIndex(h => h.includes('duration') || h.includes('hour'));

                    const tbody = tbl.querySelector('tbody');
                    const rows = tbody ? Array.from(tbody.querySelectorAll('tr')) : Array.from(tbl.querySelectorAll('tr')).slice(1);
                    let presentHours = 0;
                    let absentHours = 0;
                    let totalHours = 0;
                    let markedCount = 0;

                    rows.forEach(tr => {
                        const tds = tr.querySelectorAll('td');
                        if (tds.length <= presIdx) return;
                        const status = (tds[presIdx].textContent || '').trim().toUpperCase();
                        if (!status || status === '-') return;
                        const parsedDur = durIdx >= 0 && tds[durIdx] ? parseFloat(tds[durIdx].textContent) : NaN;
                        const dur = Number.isFinite(parsedDur) && parsedDur >= 0 ? parsedDur : 1;
                        if (status === 'P' || status === 'PRESENT') {
                            presentHours += dur;
                            totalHours += dur;
                            markedCount++;
                        } else if (status === 'A' || status === 'ABSENT') {
                            absentHours += dur;
                            totalHours += dur;
                            markedCount++;
                        }
                    });

                    if (totalHours <= 0 || markedCount === 0) return;

                    let heading = '';
                    let node = tbl.parentElement;
                    for (let up = 0; up < 5 && node && !heading; up++) {
                        const hs = node.querySelectorAll('h2,h3,h4,h5,h6,[class*="title"],[class*="heading"]');
                        for (const h of hs) {
                            const txt = h.textContent.replace(/\s+/g, ' ').trim();
                            if (/[A-Z]{2,4}[\s-]?\d{4}/i.test(txt)) { heading = txt; break; }
                        }
                        if (!heading && node.previousElementSibling) {
                            const prevTxt = node.previousElementSibling.textContent.replace(/\s+/g, ' ').trim();
                            if (/[A-Z]{2,4}[\s-]?\d{4}/i.test(prevTxt) && prevTxt.length < 140) heading = prevTxt;
                        }
                        node = node.parentElement;
                    }
                    if (!heading) {
                        const pane = tbl.closest('.tab-pane');
                        if (pane && pane.id) {
                            const link = doc.querySelector(`a[href="#${pane.id}"], [data-target="#${pane.id}"]`);
                            if (link) heading = link.textContent.replace(/\s+/g, ' ').trim();
                        }
                    }

                    const code = normCode(heading);
                    const pct = round1((presentHours / totalHours) * 100);
                    courses.push({
                        code: code || `CRS${tIdx + 1}`,
                        name: cleanCourseTitle(heading, code) || `Course ${tIdx + 1}`,
                        presentHours: round1(presentHours),
                        absentHours: round1(absentHours),
                        totalHours: round1(totalHours),
                        pct
                    });
                });
                return courses;
            } catch (e) {
                // Fall through to regex parser below
            }
        }

        // Pure regex fallback (used in Node unit tests & edge runtimes)
        const tableMatches = html.match(/<table[\s\S]*?<\/table>/gi) || [];
        let searchFrom = 0;
        tableMatches.forEach((tblHtml, tIdx) => {
            const trMatches = tblHtml.match(/<tr[\s\S]*?<\/tr>/gi) || [];
            if (trMatches.length < 2) return;
            const headerCells = (trMatches[0].match(/<(?:th|td)[^>]*>[\s\S]*?<\/(?:th|td)>/gi) || [])
                .map(c => stripHtmlTags(c).toLowerCase());
            const presIdx = headerCells.findIndex(h => h.includes('presence') || h === 'status');
            if (presIdx === -1) return;
            const durIdx = headerCells.findIndex(h => h.includes('duration') || h.includes('hour'));

            let presentHours = 0;
            let absentHours = 0;
            let totalHours = 0;
            for (let i = 1; i < trMatches.length; i++) {
                const cells = (trMatches[i].match(/<td[^>]*>[\s\S]*?<\/td>/gi) || []).map(stripHtmlTags);
                if (cells.length <= presIdx) continue;
                const status = (cells[presIdx] || '').toUpperCase();
                if (!status || status === '-') continue;
                const parsedDur = durIdx >= 0 ? parseFloat(cells[durIdx]) : NaN;
                const dur = Number.isFinite(parsedDur) && parsedDur >= 0 ? parsedDur : 1;
                if (status === 'P' || status === 'PRESENT') {
                    presentHours += dur;
                    totalHours += dur;
                } else if (status === 'A' || status === 'ABSENT') {
                    absentHours += dur;
                    totalHours += dur;
                }
            }
            if (totalHours <= 0) return;

            const idx = html.indexOf(tblHtml, searchFrom);
            if (idx >= 0) searchFrom = idx + tblHtml.length;
            const before = idx >= 0 ? html.slice(Math.max(0, idx - 400), idx) : '';
            const headMatches = before.match(/<(?:h[2-6]|a|div)[^>]*>[^<]*[A-Z]{2,4}[\s-]?\d{4}[^<]*<\/(?:h[2-6]|a|div)>/gi) || [];
            const heading = headMatches.length ? stripHtmlTags(headMatches[headMatches.length - 1]) : '';
            const code = normCode(heading);

            courses.push({
                code: code || `CRS${tIdx + 1}`,
                name: cleanCourseTitle(heading, code) || `Course ${tIdx + 1}`,
                presentHours: round1(presentHours),
                absentHours: round1(absentHours),
                totalHours: round1(totalHours),
                pct: round1((presentHours / totalHours) * 100)
            });
        });

        return courses;
    }

    function computeAttendanceEnrichment(courses) {
        if (!Array.isArray(courses) || courses.length === 0) return null;
        const valid = courses.filter(c => c && toNum(c.totalHours) > 0).map(c => ({
            code: String(c.code || '').trim(),
            name: String(c.name || c.code || 'Course').trim(),
            presentHours: round1(toNum(c.presentHours) || 0),
            absentHours: round1(toNum(c.absentHours) || 0),
            totalHours: round1(toNum(c.totalHours) || 0),
            pct: round1(toNum(c.pct) !== null ? toNum(c.pct) : (((toNum(c.presentHours) || 0) / toNum(c.totalHours)) * 100))
        }));
        if (valid.length === 0) return null;

        let totalPresentHours = 0;
        let totalAbsentHours = 0;
        let totalConductedHours = 0;
        valid.forEach(c => {
            totalPresentHours += c.presentHours;
            totalAbsentHours += c.absentHours;
            totalConductedHours += c.totalHours;
        });

        const sorted = [...valid].sort((a, b) => a.pct - b.pct);
        const perfectCourses = valid.filter(c => c.pct >= 99.9 && c.totalHours > 0);
        const safeAbove80 = sorted.filter(c => c.pct >= 80);
        const closestCall = safeAbove80.length > 0 ? safeAbove80[0] : sorted[0];

        return {
            overallPct: totalConductedHours > 0 ? round1((totalPresentHours / totalConductedHours) * 100) : 0,
            totalPresentHours: round1(totalPresentHours),
            totalAbsentHours: round1(totalAbsentHours),
            totalConductedHours: round1(totalConductedHours),
            perfectCourses,
            closestCall,
            courses: sorted
        };
    }

    function selectAcademicPersona(stats) {
        if (!stats) {
            return {
                id: 'semester_survivor',
                title: 'The Semester Survivor',
                subtitle: 'Every semester writes its own plot twist. Keep showing up.',
                emblemType: 'compass',
                paletteKey: 'plum',
                evidence: ['Active FAST student record']
            };
        }

        const isJourney = stats.mode === 'journey';
        const mainGpa = isJourney ? stats.cgpa : stats.sgpa;
        const att = stats.attendance || null;
        const marks = stats.marks || null;
        const delta = isJourney
            ? (stats.biggestComeback ? stats.biggestComeback.delta : null)
            : stats.sgpaDelta;

        const evidence = [];
        if (mainGpa !== null && mainGpa !== undefined) {
            evidence.push(`${isJourney ? 'CGPA' : 'SGPA'} ${mainGpa.toFixed(2)}`);
        }
        if (stats.aCount > 0) evidence.push(`${stats.aCount} A+/A grade${stats.aCount === 1 ? '' : 's'}`);
        if (delta !== null && delta !== undefined && delta > 0) {
            evidence.push(`+${delta.toFixed(2)} GPA surge`);
        }
        if (att) evidence.push(`${att.overallPct.toFixed(1)}% attendance`);
        if (marks && marks.beatClassAvgPct !== null) {
            evidence.push(`Beat class avg ${marks.beatClassAvgPct}%`);
        }

        // ── Full Journey Archetypes (separate titles from Semester mode) ──
        if (isJourney) {
            // 1. Rector's Legacy (CGPA = 4.00)
            if (mainGpa !== null && mainGpa >= 3.995) {
                return {
                    id: 'journey_immortal',
                    title: 'The 4.00 Immortal',
                    subtitle: 'Unbroken perfection across every semester. Not a single dropped standard on the entire transcript.',
                    emblemType: 'crown',
                    paletteKey: 'saffron',
                    evidence: [
                        `CGPA ${mainGpa.toFixed(2)}`,
                        `${stats.totalSemesters} semesters logged`,
                        stats.aCount > 0 ? `${stats.aCount} A+/A finishes` : `${stats.totalCredits} credits conquered`
                    ]
                };
            }
            // 2. Dean's Honor Veteran (CGPA >= 3.50)
            if (mainGpa !== null && mainGpa >= 3.50) {
                return {
                    id: 'journey_deans_veteran',
                    title: "Dean's Honor Veteran",
                    subtitle: 'Sustained Dean\'s List caliber across the degree. Long-game excellence, semester after semester.',
                    emblemType: 'crown',
                    paletteKey: 'saffron',
                    evidence: [
                        `CGPA ${mainGpa.toFixed(2)}`,
                        stats.aCount > 0 ? `${stats.aCount} A+/A finishes` : `${stats.totalCredits} credits conquered`,
                        stats.bestSemester ? `Peak ${stats.bestSemester.sgpa.toFixed(2)} in ${stats.bestSemester.name}` : `${stats.totalSemesters} semesters logged`
                    ]
                };
            }
            // 3. The Phoenix Arc (biggest term-to-term comeback >= +0.50)
            if (stats.biggestComeback && stats.biggestComeback.delta >= 0.50) {
                return {
                    id: 'journey_phoenix',
                    title: 'The Phoenix Arc',
                    subtitle: 'The biggest turnaround story on your record. You turned pressure into momentum and never looked back.',
                    emblemType: 'bolt',
                    paletteKey: 'plum',
                    evidence: [
                        `+${stats.biggestComeback.delta.toFixed(2)} SGPA surge`,
                        `${stats.biggestComeback.fromName} to ${stats.biggestComeback.toName}`,
                        mainGpa !== null ? `Cumulative CGPA ${mainGpa.toFixed(2)}` : `${stats.totalSemesters} semesters logged`
                    ]
                };
            }
            // 4. The Redemption Arc (redeemed >= 1 repeated course)
            if (Array.isArray(stats.repeatRedemptions) && stats.repeatRedemptions.length > 0) {
                const best = stats.repeatRedemptions[0];
                return {
                    id: 'journey_redemption',
                    title: 'The Redemption Arc',
                    subtitle: 'Took the rematch, rewrote the ending. Every repeat course turned into proof of grit.',
                    emblemType: 'shield',
                    paletteKey: 'plum',
                    evidence: [
                        `${stats.repeatRedemptions.length} course${stats.repeatRedemptions.length === 1 ? '' : 's'} redeemed`,
                        `${best.code || best.name}: ${best.fromGrade} to ${best.toGrade}`,
                        mainGpa !== null ? `Now at CGPA ${mainGpa.toFixed(2)}` : `${stats.totalCredits} credits carried`
                    ]
                };
            }
            // 5. The Degree Marathoner (>= 96 cumulative credits)
            if (stats.totalCredits >= 96) {
                return {
                    id: 'journey_marathoner',
                    title: 'The Degree Marathoner',
                    subtitle: 'Deep into the final stretch with massive mileage on your transcript. Endurance earned every credit.',
                    emblemType: 'blocks',
                    paletteKey: 'saffron',
                    evidence: [
                        `${stats.totalCredits} total credits earned`,
                        `${stats.totalCourses} unique courses tackled`,
                        mainGpa !== null ? `Holding CGPA ${mainGpa.toFixed(2)}` : `${stats.totalSemesters} semesters strong`
                    ]
                };
            }
            // 6. The Iron Consistent (CGPA >= 3.00 & zero F's)
            if (mainGpa !== null && mainGpa >= 3.00 && (stats.fCount || 0) === 0) {
                return {
                    id: 'journey_consistent',
                    title: 'The Iron Consistent',
                    subtitle: 'Clean sheet, zero F grades, steady rhythm from day one. Quiet reliability wins the degree.',
                    emblemType: 'stairs',
                    paletteKey: 'plum',
                    evidence: [
                        `CGPA ${mainGpa.toFixed(2)}`,
                        'Zero F grades across record',
                        `${stats.totalCredits} credits tracked`
                    ]
                };
            }
            // 7. The FAST Voyager (warm fallback)
            return {
                id: 'journey_voyager',
                title: 'The FAST Voyager',
                subtitle: stats.isPending
                    ? 'The map is still unfolding. Every semester adds a new chapter to your record.'
                    : 'Still writing the story across lectures, labs, and late-night submissions. Keep moving forward.',
                emblemType: 'compass',
                paletteKey: 'plum',
                evidence: evidence.length > 0 ? evidence.slice(0, 3) : [
                    `${stats.totalSemesters} semesters logged`,
                    `${stats.totalCourses} courses taken`
                ]
            };
        }

        // ── This Semester Archetypes ───────────────────────────────────────
        // 1. Rector's List Legend (SGPA = 4.00)
        if (mainGpa !== null && mainGpa >= 3.995) {
            return {
                id: 'rectors_legend',
                title: "Rector's List Legend",
                subtitle: 'Flawless 4.00 execution. Every quiz, lab, and final aligned into pure academic precision.',
                emblemType: 'crown',
                paletteKey: 'saffron',
                evidence: [
                    `SGPA ${mainGpa.toFixed(2)} (Rector's List)`,
                    stats.aCount > 0 ? `${stats.aCount} perfect A+/A finishes` : 'Unbeaten semester sweep',
                    marks && marks.beatClassAvgPct !== null ? `Beat class avg ${marks.beatClassAvgPct}% of the time` : `${stats.semCredits} credits conquered`
                ]
            };
        }

        // 2. Dean's List Architect (SGPA >= 3.50)
        if (mainGpa !== null && mainGpa >= 3.50) {
            return {
                id: 'deans_architect',
                title: "Dean's List Architect",
                subtitle: 'Blueprints drawn in top-tier ink. You did not wait for the curve — you built it.',
                emblemType: 'crown',
                paletteKey: 'saffron',
                evidence: [
                    `SGPA ${mainGpa.toFixed(2)} (Dean's List)`,
                    stats.aCount > 0 ? `${stats.aCount} top-tier A+/A finishes` : `${stats.topGrade ? 'Top grade ' + stats.topGrade : 'Elite academic precision'}`,
                    marks && marks.beatClassAvgPct !== null ? `Beat class avg ${marks.beatClassAvgPct}% of the time` : `${stats.semCredits} credits handled`
                ]
            };
        }

        // 3. Comeback Kid
        if (stats.sgpaDelta !== null && stats.sgpaDelta >= 0.45) {
            return {
                id: 'comeback_kid',
                title: 'The Comeback Kid',
                subtitle: 'Plot twist of the year. When it mattered most, you shifted straight into top gear.',
                emblemType: 'bolt',
                paletteKey: 'plum',
                evidence: [`+${stats.sgpaDelta.toFixed(2)} SGPA jump`, 'Up from previous semester', mainGpa !== null ? `Landed at ${mainGpa.toFixed(2)}` : 'Strong upward trajectory']
            };
        }

        // 4. 80% Tightrope Walker
        if (att && att.closestCall && att.closestCall.pct >= 80.0 && att.closestCall.pct <= 83.5) {
            return {
                id: 'tightrope_walker',
                title: '80% Tightrope Walker',
                subtitle: 'Precision engineering applied directly to your bunk quota. Not a single spare hour wasted.',
                emblemType: 'balance',
                paletteKey: 'plum',
                evidence: [
                    `${att.closestCall.code || att.closestCall.name} at ${att.closestCall.pct.toFixed(1)}%`,
                    `${att.totalAbsentHours}h missed across courses`,
                    `${att.totalPresentHours}h still locked in`
                ]
            };
        }

        // 5. Attendance Legend
        if (att && (att.perfectCourses.length >= 2 || att.overallPct >= 95)) {
            return {
                id: 'attendance_ghostbuster',
                title: 'Attendance Legend',
                subtitle: '8:30 AM classes feared your alarm clock. You treated the front row like home.',
                emblemType: 'shield',
                paletteKey: 'saffron',
                evidence: [
                    `${att.overallPct.toFixed(1)}% overall attendance`,
                    att.perfectCourses.length > 0 ? `${att.perfectCourses.length} perfect 100% course${att.perfectCourses.length === 1 ? '' : 's'}` : `${att.totalPresentHours} lecture hours attended`,
                    `${att.totalAbsentHours}h absent total`
                ]
            };
        }

        // 6. Curve Breaker
        if (marks && marks.comparableAvgCount >= 5 && marks.beatClassAvgPct !== null && marks.beatClassAvgPct >= 70) {
            return {
                id: 'curve_breaker',
                title: 'The Curve Breaker',
                subtitle: 'Consistently above the class line. Every quiz and midterm moved the bar higher.',
                emblemType: 'target',
                paletteKey: 'plum',
                evidence: [
                    `Beat avg in ${marks.beatClassAvgCount}/${marks.comparableAvgCount} items`,
                    `${marks.beatClassAvgPct}% win rate vs class`,
                    marks.highestAssessment ? `Peak ${marks.highestAssessment.pct}% in ${marks.highestAssessment.itemName}` : `${marks.totalAssessments} items graded`
                ]
            };
        }

        // 7. Heavy Lifter
        if (stats.semCredits >= 18) {
            return {
                id: 'heavy_lifter',
                title: 'The Heavy Lifter',
                subtitle: 'Stacked timetable, heavy labs, zero flinching. You carried a massive credit load.',
                emblemType: 'blocks',
                paletteKey: 'saffron',
                evidence: [
                    `${stats.semCredits} credits in one term`,
                    `${stats.totalCourses} courses tackled`,
                    mainGpa !== null ? `Held ${mainGpa.toFixed(2)} SGPA` : 'Still pushing forward'
                ]
            };
        }

        // 8. Steady Climber
        if (mainGpa !== null && mainGpa >= 3.00 && (stats.fCount || 0) === 0) {
            return {
                id: 'steady_climber',
                title: 'The Steady Climber',
                subtitle: 'Zero chaos, clean fundamentals, reliable output. Consistency wins the long degree.',
                emblemType: 'stairs',
                paletteKey: 'plum',
                evidence: [
                    `SGPA ${mainGpa.toFixed(2)}`,
                    'Zero F grades on record',
                    evidence[1] || `${stats.semCredits} credits tracked`
                ]
            };
        }

        // 9. Semester Survivor (warm, encouraging fallback)
        return {
            id: 'semester_survivor',
            title: 'The Semester Survivor',
            subtitle: stats.isPending
                ? 'Scores are still rolling in, and the story is far from finished. Eyes on the final stretch.'
                : 'FAST tests everybody differently. You stayed standing, gained experience, and kept moving.',
            emblemType: 'compass',
            paletteKey: 'plum',
            evidence: evidence.length > 0 ? evidence.slice(0, 3) : [
                `${stats.totalCourses} courses on deck`,
                'Still in the game'
            ]
        };
    }

    function computeSemesterWrappedStats(semesters, semIdx, opts) {
        const options = opts || {};
        const computed = ensureSemesterComputed(semesters);
        if (computed.length === 0) return null;
        const safeIdx = Math.max(0, Math.min(computed.length - 1, Number.isInteger(semIdx) ? semIdx : computed.length - 1));
        const sem = computed[safeIdx];

        let prevSgpa = null;
        let prevSemName = null;
        for (let i = safeIdx - 1; i >= 0; i--) {
            if (computed[i].sgpa !== null) {
                prevSgpa = computed[i].sgpa;
                prevSemName = computed[i].name;
                break;
            }
        }
        const sgpaDelta = (sem.sgpa !== null && prevSgpa !== null) ? round2(sem.sgpa - prevSgpa) : null;
        const marks = options.marks || (options.marksData ? computeMarksEnrichment(options.marksData) : null);
        const attendance = options.attendance || (options.attendanceCourses ? computeAttendanceEnrichment(options.attendanceCourses) : null);
        const gradeBreakdown = buildGradeBreakdown(sem.courses);
        const aBucket = gradeBreakdown.find(b => b.label === 'A+/A');
        const aCount = aBucket ? aBucket.count : 0;
        const topCourses = rankTopCourses(sem.courses, marks ? marks.byCode : null);

        let lastCompletedSemIdx = -1;
        let lastCompletedSemName = null;
        for (let i = computed.length - 1; i >= 0; i--) {
            if (!computed[i].isOngoing && computed[i].sgpa !== null) {
                lastCompletedSemIdx = i;
                lastCompletedSemName = computed[i].name;
                break;
            }
        }

        const stats = {
            mode: 'semester',
            title: sem.name,
            spanLabel: sem.name,
            sgpa: sem.sgpa,
            cgpa: sem.cgpa,
            prevSgpa,
            prevSemName,
            sgpaDelta,
            totalCourses: sem.courses.filter(c => !isWithdrawnCourse(c)).length,
            gpaCourses: sem.gpaCoursesCount,
            pendingCount: sem.pendingCount,
            isOngoing: sem.isOngoing,
            lastCompletedSemIdx,
            lastCompletedSemName,
            semCredits: sem.semCredits,
            cumCredits: sem.cumCredits,
            totalCredits: sem.cumCredits,
            aCount,
            topGrade: topCourses.length > 0 ? topCourses[0].grade : null,
            fCount: sem.fCount,
            isPending: sem.sgpa === null,
            gradeBreakdown,
            topCourses,
            repeatCount: sem.repeatCount || 0,
            repeatRedemptions: sem.redemptions,
            marks,
            attendance
        };
        stats.persona = selectAcademicPersona(stats);
        return stats;
    }

    function computeJourneyWrappedStats(semesters, opts) {
        const options = opts || {};
        const computed = ensureSemesterComputed(semesters);
        if (computed.length === 0) return null;

        const allCourses = [];
        let totalF = 0;
        let totalRepeats = 0;
        let allRedemptions = [];
        let bestSemester = null;
        let biggestComeback = null;
        let prevGraded = null;
        const trendPoints = [];

        computed.forEach(sem => {
            sem.courses.forEach(c => allCourses.push(c));
            totalF += sem.fCount;
            totalRepeats += sem.repeatCount || 0;
            if (sem.redemptions.length) allRedemptions = allRedemptions.concat(sem.redemptions);
            if (sem.sgpa !== null) {
                trendPoints.push({
                    name: sem.name,
                    shortName: shortSemLabel(sem.name, computed.length),
                    sgpa: sem.sgpa,
                    cgpa: sem.cgpa,
                    credits: sem.semCredits
                });
                if (!bestSemester || sem.sgpa > bestSemester.sgpa) {
                    bestSemester = { name: sem.name, sgpa: sem.sgpa };
                }
                if (prevGraded) {
                    const delta = round2(sem.sgpa - prevGraded.sgpa);
                    if (delta > 0 && (!biggestComeback || delta > biggestComeback.delta)) {
                        biggestComeback = { fromName: prevGraded.name, toName: sem.name, delta };
                    }
                }
                prevGraded = sem;
            }
        });

        const last = computed[computed.length - 1];
        const first = computed[0];
        const marks = options.marks || (options.marksData ? computeMarksEnrichment(options.marksData) : null);
        const attendance = options.attendance || (options.attendanceCourses ? computeAttendanceEnrichment(options.attendanceCourses) : null);
        const gradeBreakdown = buildGradeBreakdown(dedupeLatestCourses(allCourses));
        const aBucket = gradeBreakdown.find(b => b.label === 'A+/A');
        const aCount = aBucket ? aBucket.count : 0;

        // Unique non-withdrawn courses across degree
        const uniqueCodes = new Set();
        allCourses.forEach(c => {
            if (isWithdrawnCourse(c)) return;
            const code = normCode(c.code || c.name);
            uniqueCodes.add(code || `${c.name}_${c.semName}`);
        });

        const spanLabel = computed.length > 1 ? `${first.name} – ${last.name}` : first.name;
        const journeyTopCourses = rankTopCourses(allCourses, marks ? marks.byCode : null);
        const stats = {
            mode: 'journey',
            title: 'Your FAST Journey',
            spanLabel,
            sgpa: bestSemester ? bestSemester.sgpa : null,
            cgpa: last.cgpa,
            sgpaDelta: biggestComeback ? biggestComeback.delta : null,
            totalSemesters: computed.length,
            gradedSemesters: trendPoints.length,
            totalCourses: uniqueCodes.size,
            totalCredits: last.cumCredits,
            semCredits: last.semCredits,
            aCount,
            topGrade: journeyTopCourses.length > 0 ? journeyTopCourses[0].grade : null,
            fCount: totalF,
            isPending: trendPoints.length === 0,
            isOngoing: trendPoints.length === 0,
            pendingCount: trendPoints.length === 0 ? allCourses.length : 0,
            lastCompletedSemIdx: -1,
            lastCompletedSemName: null,
            bestSemester,
            biggestComeback,
            trendPoints,
            gradeBreakdown,
            topCourses: journeyTopCourses,
            repeatCount: totalRepeats,
            repeatRedemptions: allRedemptions,
            marks,
            attendance
        };
        stats.persona = selectAcademicPersona(stats);
        return stats;
    }

    const api = {
        computeSemesterWrappedStats,
        computeJourneyWrappedStats,
        computeMarksEnrichment,
        parseAttendanceHtml,
        computeAttendanceEnrichment,
        selectAcademicPersona
    };

    root.FFWrappedStats = api;
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
})(typeof window !== 'undefined' ? window : globalThis);
