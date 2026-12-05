// Zero-dependency ReFlex regression suite. Run with: node tests/run.js
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');

function readRootFile(relPath) {
    return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function approxEqual(actual, expected, eps = 1e-6, msg = '') {
    if (Math.abs(actual - expected) > eps) {
        throw new assert.AssertionError({
            message: `${msg}: expected ${expected} +/- ${eps}, got ${actual}`,
            actual,
            expected
        });
    }
}

const suites = [];
function suite(group, name, fn) {
    suites.push({ group, name, fn });
}

// ── 1. Syntax, JSON & Manifest Asset Checks ──────────────────────────────
suite('Build', 'All root JS files pass node --check', () => {
    const jsFiles = fs.readdirSync(ROOT).filter(f => f.endsWith('.js'));
    assert.ok(jsFiles.length > 0, 'expected JS files in root');
    for (const file of jsFiles) {
        execFileSync(process.execPath, ['--check', path.join(ROOT, file)], { stdio: 'pipe' });
    }
});

suite('Build', 'manifest.json & ff-letter-messages.json are valid and assets exist', () => {
    const manifest = JSON.parse(readRootFile('manifest.json'));
    assert.strictEqual(manifest.manifest_version, 3);
    for (const entry of manifest.content_scripts || []) {
        for (const f of [...(entry.js || []), ...(entry.css || [])]) {
            assert.ok(fs.existsSync(path.join(ROOT, f)), `missing content_script asset: ${f}`);
        }
    }
    for (const entry of manifest.web_accessible_resources || []) {
        for (const r of entry.resources || []) {
            if (!r.includes('*')) {
                assert.ok(fs.existsSync(path.join(ROOT, r)), `missing web_accessible_resource: ${r}`);
            }
        }
    }
    const letterData = JSON.parse(readRootFile('ff-letter-messages.json'));
    assert.ok(Array.isArray(letterData.TIERS) && letterData.TIERS.length > 0, 'TIERS must be non-empty');
});

suite('Build', 'styles.css @font-face URLs use extension prefix and files exist', () => {
    const css = readRootFile('styles.css');
    const blocks = css.match(/@font-face\s*\{[^}]*\}/g) || [];
    assert.ok(blocks.length >= 6, `expected at least 6 @font-face blocks, found ${blocks.length}`);
    for (const block of blocks) {
        const urls = [...block.matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g)].map(m => m[1]);
        assert.ok(urls.length > 0, '@font-face block missing url()');
        for (const u of urls) {
            const prefix = 'chrome-extension://__MSG_@@extension_id__/';
            assert.ok(u.startsWith(prefix), `@font-face URL must use extension prefix, got: ${u}`);
            const rel = u.slice(prefix.length);
            assert.ok(fs.existsSync(path.join(ROOT, rel)), `missing font asset referenced by styles.css: ${rel}`);
        }
    }
});

suite('Build', 'styles.css defines --danger-color in light and dark mode', () => {
    const css = readRootFile('styles.css');
    assert.ok(css.includes('--danger-color: #dc2626'), 'styles.css must define light --danger-color');
    assert.ok(css.includes('--danger-color: #F87171'), 'styles.css must define dark --danger-color');
});

// ── 2. Marks & Weightage Reconciliation Tests ────────────────────────────
const contentJs = readRootFile('content.js');

function loadWeightHelpers() {
    const startIdx = contentJs.indexOf('function applyBestOfNPreprocessing(marksData)');
    const endIdx = contentJs.indexOf('function renderMarksDashboard(');
    if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) {
        throw new Error('Could not locate weight helper block in content.js');
    }
    const sandbox = { Math, Map, Set, Array, Number, console };
    vm.createContext(sandbox);
    vm.runInContext(contentJs.slice(startIdx, endIdx), sandbox);
    return sandbox;
}

const wHelpers = loadWeightHelpers();
function runMarksPipeline(marksData) {
    wHelpers.applyBestOfNPreprocessing(marksData);
    wHelpers.reconcileCategoryWeights(marksData);
    return marksData.map(c => wHelpers.computeCourseStats(c));
}

suite('Marks', '1a. Exact 49.94 course reconciles to 50.00 (Tier 1 givenWeightage=15)', () => {
    const course = {
        courseName: 'SS1001 Understanding of Holy Quran',
        categories: [
            { name: 'Assignment', givenWeightage: 5, items: [{ label: '1', weight: 5, obtained: 20, total: 20, avg: 19.95 }] },
            { name: 'Quiz', givenWeightage: 5, items: [{ label: '1', weight: 5, obtained: 18, total: 18, avg: 17.78 }] },
            { name: 'Home Work', givenWeightage: 10, items: [{ label: '1', weight: 10, obtained: 20, total: 20, avg: 19.3 }] },
            {
                name: 'Sessional-I',
                givenWeightage: 15,
                items: [
                    { label: '1', weight: 1.87, obtained: 24, total: 24, avg: 22.7 },
                    { label: '2', weight: 1.87, obtained: 20, total: 20, avg: 15.8 },
                    { label: '3', weight: 1.87, obtained: 20, total: 20, avg: 14.1 },
                    { label: '4', weight: 1.87, obtained: 10, total: 10, avg: 8.9 },
                    { label: '5', weight: 1.87, obtained: 6, total: 6, avg: 5.5 },
                    { label: '6', weight: 1.87, obtained: 10, total: 10, avg: 7.1 },
                    { label: '7', weight: 1.87, obtained: 20, total: 20, avg: 15.2 },
                    { label: '8', weight: 1.87, obtained: 10, total: 10, avg: 8.3 }
                ]
            },
            {
                name: 'Sessional-II',
                givenWeightage: 15,
                items: Array.from({ length: 7 }, (_, i) => ({
                    label: String(i + 1), weight: 2.14, obtained: 10, total: 10, avg: 8
                }))
            }
        ]
    };
    const [stats] = runMarksPipeline([course]);
    approxEqual(stats.gradedWeight, 50, 1e-9, 'gradedWeight');
    approxEqual(stats.avgGradedWeight, 50, 1e-9, 'avgGradedWeight');
    approxEqual(stats.ungradedWeight, 50, 1e-9, 'ungradedWeight');
    approxEqual(stats.totalObtained, 50, 1e-9, 'totalObtained');
    approxEqual(stats.overallPct, 100, 1e-9, 'overallPct');
    assert.strictEqual(stats.isFullyGraded, false);

    course.categories.push({
        name: 'Final Exam',
        givenWeightage: 50,
        items: [{ label: '1', weight: 50, obtained: 90, total: 100, avg: 75 }]
    });
    const [fullStats] = runMarksPipeline([course]);
    approxEqual(fullStats.gradedWeight, 100, 1e-9, 'full gradedWeight');
    approxEqual(fullStats.ungradedWeight, 0, 1e-9, 'full ungradedWeight');
    assert.strictEqual(fullStats.isFullyGraded, true);
});

suite('Marks', '1b. Exact 49.94 course reconciles to 50.00 (Tier 2 truncated/missing Total)', () => {
    const course = {
        courseName: 'SS1001 Understanding of Holy Quran',
        categories: [
            { name: 'Assignment', items: [{ label: '1', weight: 5, obtained: 20, total: 20, avg: 19 }] },
            { name: 'Quiz', items: [{ label: '1', weight: 5, obtained: 18, total: 18, avg: 17 }] },
            { name: 'Home Work', items: [{ label: '1', weight: 10, obtained: 20, total: 20, avg: 19 }] },
            {
                name: 'Sessional-I',
                givenWeightage: 14.96,
                items: Array.from({ length: 8 }, (_, i) => ({
                    label: String(i + 1), weight: 1.87, obtained: 10, total: 10, avg: 8
                }))
            },
            {
                name: 'Sessional-II',
                items: Array.from({ length: 7 }, (_, i) => ({
                    label: String(i + 1), weight: 2.14, obtained: 10, total: 10, avg: 8
                }))
            }
        ]
    };
    const [stats] = runMarksPipeline([course]);
    approxEqual(stats.gradedWeight, 50, 1e-9, 'Tier 2 gradedWeight');
    approxEqual(stats.avgGradedWeight, 50, 1e-9, 'Tier 2 avgGradedWeight');
    approxEqual(stats.ungradedWeight, 50, 1e-9, 'Tier 2 ungradedWeight');
    approxEqual(stats.overallPct, 100, 1e-9, 'Tier 2 overallPct');
});

suite('Marks', '2. FLEX Total.Obtained Marks 5dp roll-up (11.42833 + 14.33333)', () => {
    const course = {
        courseName: 'CS2001 Data Structures',
        categories: [
            {
                name: 'Sessional-I',
                givenWeightage: 15,
                givenObtained: 11.42833,
                items: [
                    { label: '1', weight: 3.7, obtained: 9, total: 10, avg: 7.01 },
                    { label: '2', weight: 5.65, obtained: 10.5, total: 15, avg: 8.36 },
                    { label: '3', weight: 5.65, obtained: 11, total: 15, avg: 7.1 }
                ]
            },
            {
                name: 'Sessional-II',
                givenWeightage: 15,
                givenObtained: 14.33333,
                items: [
                    { label: '1', weight: 5, obtained: 15, total: 15, avg: 12.24 },
                    { label: '2', weight: 5, obtained: 15, total: 15, avg: 9.96 },
                    { label: '3', weight: 5, obtained: 13, total: 15, avg: 9.42 }
                ]
            }
        ]
    };
    const [stats] = runMarksPipeline([course]);
    approxEqual(stats.gradedWeight, 30, 1e-9);
    approxEqual(stats.totalObtained, 11.42833 + 14.33333, 1e-9);
});

suite('Marks', '3. Overshoot equal weights (6 x 1.67 = 10.02 -> 10.00)', () => {
    const course = {
        courseName: 'CS1001',
        categories: [{
            name: 'Quiz',
            items: Array.from({ length: 6 }, (_, i) => ({
                label: String(i + 1), weight: 1.67, obtained: 10, total: 10, avg: 5
            }))
        }]
    };
    const [stats] = runMarksPipeline([course]);
    approxEqual(stats.gradedWeight, 10, 1e-9);
    approxEqual(stats.totalObtained, 10, 1e-9);
});

suite('Marks', '4. Unequal weights with givenWeightage=15 (3.33 + 5 + 6.66 = 14.99)', () => {
    const course = {
        courseName: 'CS1002',
        categories: [{
            name: 'Sessional-I',
            givenWeightage: 15,
            items: [
                { label: '1', weight: 3.33, obtained: 10, total: 10, avg: 7 },
                { label: '2', weight: 5, obtained: 15, total: 15, avg: 10 },
                { label: '3', weight: 6.66, obtained: 20, total: 20, avg: 14 }
            ]
        }]
    };
    const [stats] = runMarksPipeline([course]);
    const items = course.categories[0].items;
    assert.strictEqual(items[1]._effectiveWeight, undefined);
    approxEqual(wHelpers.getItemWeight(items[0]), 10 / 3, 1e-9);
    approxEqual(wHelpers.getItemWeight(items[2]), 20 / 3, 1e-9);
    approxEqual(stats.gradedWeight, 15, 1e-9);
    approxEqual(stats.totalObtained, 15, 1e-9);
});

suite('Marks', '5. Unequal weights without givenWeightage (3.33 + 5 + 6.66 = 14.99)', () => {
    const course = {
        courseName: 'CS1003',
        categories: [{
            name: 'Sessional-I',
            items: [
                { label: '1', weight: 3.33, obtained: 10, total: 10, avg: 7 },
                { label: '2', weight: 5, obtained: 15, total: 15, avg: 10 },
                { label: '3', weight: 6.66, obtained: 20, total: 20, avg: 14 }
            ]
        }]
    };
    const [stats] = runMarksPipeline([course]);
    assert.strictEqual(course.categories[0].items[1]._effectiveWeight, undefined);
    approxEqual(stats.gradedWeight, 15, 1e-9);
});

suite('Marks', '6. Exact fractional weights remain untouched', () => {
    const course = {
        courseName: 'CS1004',
        categories: [
            {
                name: 'Quiz',
                items: [
                    { label: '1', weight: 1.25, obtained: 10, total: 10, avg: 8 },
                    { label: '2', weight: 1.25, obtained: 10, total: 10, avg: 8 }
                ]
            },
            {
                name: 'Assignment',
                items: [
                    { label: '1', weight: 1.25, obtained: 10, total: 10, avg: 8 },
                    { label: '2', weight: 3.7, obtained: 10, total: 10, avg: 8 }
                ]
            }
        ]
    };
    const [stats] = runMarksPipeline([course]);
    course.categories.forEach(cat => cat.items.forEach(i => assert.strictEqual(i._effectiveWeight, undefined)));
    approxEqual(stats.gradedWeight, 7.45, 1e-9);
});

suite('Marks', '7. Negative false-positive guards (1.99x2, 2+2.99, incomplete uploads)', () => {
    const course = {
        courseName: 'CS1005',
        categories: [
            { name: 'CatA', items: [{ label: '1', weight: 1.99, obtained: 5, total: 10 }, { label: '2', weight: 1.99, obtained: 5, total: 10 }] },
            { name: 'CatB', items: [{ label: '1', weight: 2, obtained: 5, total: 10 }, { label: '2', weight: 2.99, obtained: 5, total: 10 }] },
            { name: 'CatC', givenWeightage: 15, items: Array.from({ length: 5 }, (_, i) => ({ label: String(i + 1), weight: 2.14, obtained: 10, total: 10 })) },
            { name: 'CatD', givenWeightage: 15, items: [{ label: '1', weight: 3.33, obtained: 10, total: 10 }, { label: '2', weight: 5, obtained: 10, total: 10 }] }
        ]
    };
    const [stats] = runMarksPipeline([course]);
    course.categories.forEach(cat => cat.items.forEach(i => assert.strictEqual(i._effectiveWeight, undefined)));
    approxEqual(stats.gradedWeight, 3.98 + 4.99 + 10.70 + 8.33, 1e-9);
});

suite('Marks', '8. Partial grading (5 of 7 graded in Sessional-II)', () => {
    const course = {
        courseName: 'CS1006',
        categories: [{
            name: 'Sessional-II',
            givenWeightage: 15,
            items: Array.from({ length: 7 }, (_, i) => ({
                label: String(i + 1), weight: 2.14, obtained: i < 5 ? 10 : null, total: 10, avg: i < 5 ? 8 : null
            }))
        }]
    };
    const [stats] = runMarksPipeline([course]);
    approxEqual(stats.gradedWeight, 5 * (15 / 7), 1e-9);
    approxEqual(stats.categoryStats.get(course.categories[0]).catTotalWeight, 15, 1e-9);
});

suite('Marks', '9a. Best-of-N fractional weights (4 graded -> lowest dropped, sum=10)', () => {
    const course = {
        courseName: 'CS1007',
        categories: [{
            name: 'Quiz',
            givenWeightage: 10,
            items: [
                { label: '1', weight: 3.33, obtained: 10, total: 10, avg: 8 },
                { label: '2', weight: 3.33, obtained: 2, total: 10, avg: 8 },
                { label: '3', weight: 3.33, obtained: 8, total: 10, avg: 8 },
                { label: '4', weight: 3.33, obtained: 9, total: 10, avg: 8 }
            ]
        }]
    };
    const [stats] = runMarksPipeline([course]);
    assert.strictEqual(course.categories[0].items[1]._isDropped, true);
    approxEqual(stats.gradedWeight, 10, 1e-9);
    approxEqual(stats.totalObtained, (1 + 0.8 + 0.9) * (10 / 3), 1e-9);
});

suite('Marks', '9b. Best-of-N fractional weights (3 graded, 1 ungraded -> sum=10)', () => {
    const course = {
        courseName: 'CS1007B',
        categories: [{
            name: 'Quiz',
            givenWeightage: 10,
            items: [
                { label: '1', weight: 3.33, obtained: 10, total: 10 },
                { label: '2', weight: 3.33, obtained: 10, total: 10 },
                { label: '3', weight: 3.33, obtained: 10, total: 10 },
                { label: '4', weight: 3.33, obtained: null, total: 10 }
            ]
        }]
    };
    const [stats] = runMarksPipeline([course]);
    approxEqual(stats.gradedWeight, 10, 1e-9);
});

suite('Marks', '10. Bonus marks (11/10 on 5 wt with givenObtained=5.5)', () => {
    const course = {
        courseName: 'CS1008',
        categories: [{
            name: 'Assignment',
            givenWeightage: 5,
            givenObtained: 5.5,
            items: [{ label: '1', weight: 5, obtained: 11, total: 10, avg: 8 }]
        }]
    };
    const [stats] = runMarksPipeline([course]);
    approxEqual(stats.totalObtained, 5.5, 1e-9);
    approxEqual(stats.gradedWeight, 5, 1e-9);
    approxEqual(stats.overallPct, 110, 1e-9);
});

suite('Marks', '11. Placeholder 0/0 row skipped consistently', () => {
    const course = {
        courseName: 'CS1009',
        categories: [{
            name: 'Assignment',
            items: [
                { label: '1', weight: 5, obtained: 10, total: 10 },
                { label: '2', weight: 5, obtained: 0, total: 0 }
            ]
        }]
    };
    const [stats] = runMarksPipeline([course]);
    approxEqual(stats.gradedWeight, 5, 1e-9);
    approxEqual(stats.totalObtained, 5, 1e-9);
    approxEqual(stats.overallPct, 100, 1e-9);
});

suite('Marks', '12. Large item count (35 x 0.28 = 9.80 -> 10.00)', () => {
    const makeCourse = (withGiven) => ({
        courseName: 'CS1010',
        categories: [{
            name: 'Labs',
            ...(withGiven ? { givenWeightage: 10 } : {}),
            items: Array.from({ length: 35 }, (_, i) => ({
                label: String(i + 1), weight: 0.28, obtained: 10, total: 10
            }))
        }]
    });
    approxEqual(runMarksPipeline([makeCourse(true)])[0].gradedWeight, 10, 1e-9);
    approxEqual(runMarksPipeline([makeCourse(false)])[0].gradedWeight, 10, 1e-9);
});

suite('Marks', '13. Partial Class Average availability (7 of 8 items have avg)', () => {
    const course = {
        courseName: 'CS1011',
        categories: [{
            name: 'Sessional-I',
            givenWeightage: 15,
            items: Array.from({ length: 8 }, (_, i) => ({
                label: String(i + 1), weight: 1.87, obtained: 10, total: 10, avg: i < 7 ? 8 : null
            }))
        }]
    };
    const [stats] = runMarksPipeline([course]);
    approxEqual(stats.gradedWeight, 15, 1e-9);
    approxEqual(stats.avgGradedWeight, 7 * 1.875, 1e-9);
});

suite('Marks', '14. givenObtained conflict guard preserves 100.00% for full marks', () => {
    const course = {
        courseName: 'CS1012',
        categories: [{
            name: 'Sessional-I',
            givenWeightage: 15,
            givenObtained: 14.96,
            items: Array.from({ length: 8 }, (_, i) => ({
                label: String(i + 1), weight: 1.87, obtained: 10, total: 10
            }))
        }]
    };
    const [stats] = runMarksPipeline([course]);
    approxEqual(stats.totalObtained, 15, 1e-9);
    approxEqual(stats.overallPct, 100, 1e-9);
});

suite('Marks', '15. Merged duplicate tables mismatch safely rejected', () => {
    const course = {
        courseName: 'CS1013',
        categories: [{
            name: 'Quiz',
            givenWeightage: 10,
            givenObtained: 8.5,
            items: [
                { label: '1', weight: 3, obtained: 10, total: 10 },
                { label: '2', weight: 7, obtained: 10, total: 10 },
                { label: '3', weight: 5, obtained: 8, total: 10 }
            ]
        }]
    };
    const [stats] = runMarksPipeline([course]);
    approxEqual(stats.gradedWeight, 15, 1e-9);
    approxEqual(stats.totalObtained, 14, 1e-9);
});

suite('Marks', '16. Idempotency across repeated calls & Best-of-N score updates', () => {
    const course = {
        courseName: 'CS1014',
        categories: [{
            name: 'Quiz',
            givenWeightage: 10,
            items: [
                { label: '1', weight: 3.33, obtained: 10, total: 10 },
                { label: '2', weight: 3.33, obtained: 2, total: 10 },
                { label: '3', weight: 3.33, obtained: 8, total: 10 },
                { label: '4', weight: 3.33, obtained: 9, total: 10 }
            ]
        }]
    };
    const [s1] = runMarksPipeline([course]);
    const [s2] = runMarksPipeline([course]);
    approxEqual(s1.gradedWeight, s2.gradedWeight, 1e-9);
    approxEqual(s1.totalObtained, s2.totalObtained, 1e-9);

    course.categories[0].items[1].obtained = 10;
    const [s3] = runMarksPipeline([course]);
    assert.strictEqual(course.categories[0].items[1]._isDropped, undefined);
    assert.strictEqual(course.categories[0].items[2]._isDropped, true);
    approxEqual(s3.totalObtained, (1 + 1 + 0.9) * (10 / 3), 1e-9);
    course.categories[0].items.forEach(i => assert.strictEqual(i.weight, 3.33));
});

// ── 3. CGPA Planner & Color Scale Tests ──────────────────────────────────
function loadCgpaHelpers() {
    const s1a = contentJs.indexOf('const NON_GPA_GRADES =');
    const s1b = contentJs.indexOf('function mountRoot()');
    const s2a = contentJs.indexOf('function normalizeCourseCode(raw)');
    const s2b = contentJs.indexOf('function extractCreditHoursFromDoc(doc)');
    const s3a = contentJs.indexOf('function getGpaTierStyle(gpa)');
    const s3b = contentJs.indexOf('function recalculateSemesterGpa(');
    if ([s1a, s1b, s2a, s2b, s3a, s3b].some(i => i === -1)) {
        throw new Error('Could not locate CGPA helper slices in content.js');
    }
    const sandbox = {
        Math, Set, Map, Array, Object, Number, String, Boolean, Date, console,
        chrome: { storage: { local: { set: () => {}, get: () => {} } } },
        window: { dispatchEvent: () => {} },
        document: { documentElement: { classList: { contains: () => true } } },
        CustomEvent: function () {}
    };
    vm.createContext(sandbox);
    vm.runInContext([
        contentJs.slice(s1a, s1b),
        contentJs.slice(s2a, s2b),
        contentJs.slice(s3a, s3b)
    ].join('\n'), sandbox);
    return sandbox;
}

const cgpa = loadCgpaHelpers();

suite('CGPA', '1. Mid-degree projection (45 Cr @ 3.54 + 15 Cr sem)', () => {
    const prior = [];
    for (let i = 1; i <= 5; i++) prior.push({ code: `CS100${i}`, grade: 'A', points: '4.00', crhrs: '3' });
    for (let i = 1; i <= 5; i++) prior.push({ code: `CS110${i}`, grade: 'B+', points: '3.33', crhrs: '3' });
    for (let i = 1; i <= 5; i++) prior.push({ code: `CS120${i}`, grade: 'B+', points: '3.29', crhrs: '3' });
    const baseline = cgpa.buildCgpaBaselineFromCourseList(prior);
    approxEqual(baseline.totalCrHrs, 45, 1e-9);

    const sem = [
        { code: 'CS2001', cr: 3, selectedGpa: 4.00 },
        { code: 'CS2002', cr: 3, selectedGpa: 3.00 },
        { code: 'CS2003', cr: 3, selectedGpa: 3.33 },
        { code: 'CS2004', cr: 3, selectedGpa: 3.67 },
        { code: 'CS2005', cr: 3, selectedGpa: 3.33 }
    ];
    const proj = cgpa.computeCgpaProjection(sem, baseline);
    approxEqual(proj.semGpa, 3.466, 1e-6);
    approxEqual(proj.projectedCgpa, (159.3 + 51.99) / 60, 1e-6);
    assert.strictEqual(proj.delta, -0.02);
});

suite('CGPA', '2. Repeat course replaces prior attempt instead of double-counting', () => {
    const baseline = cgpa.buildCgpaBaselineFromCourseList([
        { code: 'CS1001', grade: 'A', points: '4.00', crhrs: '3' },
        { code: 'CS1005', grade: 'D', points: '1.00', crhrs: '3' }
    ]);
    const proj = cgpa.computeCgpaProjection([
        { code: 'CS1005', cr: 3, selectedGpa: 3.00 },
        { code: 'CS2001', cr: 3, selectedGpa: 4.00 }
    ], baseline);
    approxEqual(proj.projectedCgpa, 33 / 9, 1e-6);
    assert.strictEqual(proj.delta, 1.17);
});

suite('CGPA', '3. Past finalized semester gives exact unchanged CGPA', () => {
    const baseline = cgpa.buildCgpaBaselineFromCourseList([
        { code: 'CS1001', grade: 'A', points: '4.00', crhrs: '3' },
        { code: 'CS1002', grade: 'B', points: '3.00', crhrs: '3' },
        { code: 'CS2001', grade: 'A-', points: '3.67', crhrs: '3' }
    ]);
    const proj = cgpa.computeCgpaProjection([
        { code: 'CS1001', cr: 3, selectedGpa: 4.00 },
        { code: 'CS1002', cr: 3, selectedGpa: 3.00 }
    ], baseline);
    approxEqual(proj.projectedCgpa, proj.priorCgpa, 1e-9);
    assert.strictEqual(proj.delta, 0);
});

suite('CGPA', '4. First-semester freshman (0 prior credits)', () => {
    const baseline = cgpa.buildCgpaBaselineFromCourseList([{ code: 'CS1001', grade: '-', points: '0', crhrs: '3' }]);
    assert.strictEqual(baseline.totalCrHrs, 0);
    const proj = cgpa.computeCgpaProjection([
        { code: 'CS1001', cr: 3, selectedGpa: 3.67 },
        { code: 'MT1001', cr: 3, selectedGpa: 3.33 }
    ], baseline);
    assert.strictEqual(proj.isFirstSem, true);
    approxEqual(proj.projectedCgpa, proj.semGpa, 1e-9);
    assert.strictEqual(proj.delta, null);
});

suite('CGPA', '5. Missing baseline returns hasBaseline=false gracefully', () => {
    const proj = cgpa.computeCgpaProjection([{ code: 'CS1001', cr: 3, selectedGpa: 4.00 }], null);
    assert.strictEqual(proj.hasBaseline, false);
    approxEqual(proj.semGpa, 4.00, 1e-9);
});

suite('CGPA', '6. Non-GPA exclusions (NC/S/U/W/I/-) & gradeToPoints fallback', () => {
    const baseline = cgpa.buildCgpaBaselineFromCourseList([
        { code: 'SS1001', grade: 'S', points: '', crhrs: '2', type: 'Non-Credit' },
        { code: 'CS1002', grade: 'W', points: '0', crhrs: '3' },
        { code: 'CS1003', grade: 'I', points: '', crhrs: '3' },
        { code: 'CS1004', grade: '-', points: '', crhrs: '3' },
        { code: 'CS1005', grade: 'A-', points: '', crhrs: '3' },
        { code: 'CS1006', grade: 'F', points: '0', crhrs: '3' }
    ]);
    assert.strictEqual(baseline.totalCrHrs, 6);
    approxEqual(baseline.totalPoints / baseline.totalCrHrs, (3.67 * 3) / 6, 1e-9);
});

suite('CGPA', '7. Repeated course across past semesters keeps latest attempt', () => {
    const baseline = cgpa.buildCgpaBaselineFromCourseList([
        { code: 'CS1001', grade: 'F', points: '0.00', crhrs: '3' },
        { code: 'CS1001', grade: 'B+', points: '3.33', crhrs: '3' }
    ]);
    assert.strictEqual(baseline.totalCrHrs, 3);
    approxEqual(baseline.totalPoints, 3.33 * 3, 1e-9);
});

suite('CGPA', '8. 8-tier color & glow scale across dark and light mode', () => {
    cgpa.document.documentElement.classList.contains = () => true;
    assert.strictEqual(cgpa.getGpaTierStyle(4.00).color, '#FFD700');
    assert.ok(cgpa.getGpaTierStyle(4.00).shadow.length > 0);
    assert.strictEqual(cgpa.getGpaTierStyle(3.70).color, '#F59E0B');
    assert.strictEqual(cgpa.getGpaTierStyle(3.50).color, '#059669');
    assert.strictEqual(cgpa.getGpaTierStyle(3.00).color, '#34D399');
    assert.strictEqual(cgpa.getGpaTierStyle(2.50).color, '#3B82F6');
    assert.strictEqual(cgpa.getGpaTierStyle(2.00).color, '#EAB308');
    assert.strictEqual(cgpa.getGpaTierStyle(1.99).color, '#EF4444');

    cgpa.document.documentElement.classList.contains = () => false;
    assert.strictEqual(cgpa.getGpaTierStyle(4.00).color, '#B45309');
    assert.strictEqual(cgpa.getGpaTierStyle(3.70).color, '#D97706');
    assert.strictEqual(cgpa.getGpaTierStyle(3.50).color, '#047857');
    assert.strictEqual(cgpa.getGpaTierStyle(3.00).color, '#16A34A');
    assert.strictEqual(cgpa.getGpaTierStyle(2.50).color, '#2563EB');
    assert.strictEqual(cgpa.getGpaTierStyle(2.00).color, '#CA8A04');
    assert.strictEqual(cgpa.getGpaTierStyle(1.99).color, '#DC2626');
});

// ── 4. Attendance Tier & 100% Green Messages Tests ───────────────────────
function loadAttendanceHelpers() {
    const attJs = readRootFile('ff-attendance.js');
    const start = attJs.indexOf('const DESI_WARNS');
    const end = attJs.indexOf('// ── Build and inject');
    if (start === -1 || end === -1 || end <= start) {
        throw new Error('Could not locate attendance helper block in ff-attendance.js');
    }
    const sandbox = { Math, console };
    vm.createContext(sandbox);
    vm.runInContext(attJs.slice(start, end), sandbox);
    return sandbox;
}

const att = loadAttendanceHelpers();

suite('Attendance', '1. 100% attendance green tier & non-repeating click-to-roll', () => {
    const tDark = att.getAttendanceTier(0, 6, 9, true, true);
    assert.strictEqual(tDark.tierKey, 'perfect');
    assert.strictEqual(tDark.danger, false);
    assert.strictEqual(tDark.activeColor, '#34d399');

    const tLight = att.getAttendanceTier(0, 6, 9, false, true);
    assert.strictEqual(tLight.activeColor, '#059669');

    const tbl = {};
    const m1 = att.getWarningMessage(tbl, 0, 6, 9, false, true);
    const m2 = att.getWarningMessage(tbl, 0, 6, 9, true, true);
    assert.notStrictEqual(m1, m2);
    assert.ok(!m1.includes('{maxAbsents}') && !m2.includes('{maxAbsents}'));
});

suite('Attendance', '2. Unstarted course & shortage warning tiers behave correctly', () => {
    const tUnstarted = att.getAttendanceTier(0, 6, 9, true, false);
    assert.strictEqual(tUnstarted.danger, false);
    assert.strictEqual(tUnstarted.activeColor, '#94a3b8');

    const tWarn = att.getAttendanceTier(8, 6, 9, true, false);
    assert.strictEqual(tWarn.tierKey, 1);
    assert.strictEqual(tWarn.danger, true);

    const tDrop = att.getAttendanceTier(10, 6, 9, true, false);
    assert.strictEqual(tDrop.tierKey, 'drop');
    assert.strictEqual(tDrop.danger, true);
});

// ── Runner ───────────────────────────────────────────────────────────────
let passed = 0;
let failed = 0;
for (const s of suites) {
    try {
        s.fn();
        passed++;
        console.log(`PASS [${s.group}] ${s.name}`);
    } catch (err) {
        failed++;
        console.error(`FAIL [${s.group}] ${s.name}`);
        console.error('  ', err && err.message ? err.message : err);
    }
}

console.log(`\nSummary: ${passed}/${suites.length} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);
