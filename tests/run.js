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
function collectJsFiles(dir) {
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...collectJsFiles(full));
        else if (entry.isFile() && entry.name.endsWith('.js')) out.push(full);
    }
    return out;
}

suite('Build', 'All extension JS files in src/ pass node --check', () => {
    const jsFiles = collectJsFiles(path.join(ROOT, 'src'));
    assert.ok(jsFiles.length > 0, 'expected JS files in src/');
    for (const file of jsFiles) {
        execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
    }
});

suite('Build', 'manifest.json & ff-letter-messages.json are valid and assets exist', () => {
    const manifest = JSON.parse(readRootFile('manifest.json'));
    assert.strictEqual(manifest.manifest_version, 3);
    if (manifest.action && manifest.action.default_popup) {
        assert.ok(fs.existsSync(path.join(ROOT, manifest.action.default_popup)), `missing popup: ${manifest.action.default_popup}`);
    }
    if (manifest.background && manifest.background.service_worker) {
        assert.ok(fs.existsSync(path.join(ROOT, manifest.background.service_worker)), `missing service_worker: ${manifest.background.service_worker}`);
    }
    for (const iconPath of Object.values(manifest.icons || {})) {
        assert.ok(fs.existsSync(path.join(ROOT, iconPath)), `missing icon: ${iconPath}`);
    }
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
    const letterData = JSON.parse(readRootFile('assets/data/ff-letter-messages.json'));
    assert.ok(Array.isArray(letterData.TIERS) && letterData.TIERS.length > 0, 'TIERS must be non-empty');
});

suite('Build', 'styles.css @font-face URLs use extension prefix and files exist', () => {
    const css = readRootFile('src/content/styles.css');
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
    const css = readRootFile('src/content/styles.css');
    assert.ok(css.includes('--danger-color: #dc2626'), 'styles.css must define light --danger-color');
    assert.ok(css.includes('--danger-color: #F87171'), 'styles.css must define dark --danger-color');
});

// ── 2. Marks & Weightage Reconciliation Tests ────────────────────────────
const contentJs = readRootFile('src/content/content.js');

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

suite('Marks', '17. Missed item (obtained=null, avg present) counts as 0 in totals & weights', () => {
    const course = {
        courseName: 'CS1015',
        categories: [{
            name: 'Assignment',
            items: [
                { label: '1', weight: 5, obtained: 8, total: 10, avg: 7 },
                { label: '2', weight: 5, obtained: null, total: 10, avg: 6 }
            ]
        }]
    };
    const [stats] = runMarksPipeline([course]);
    const catStats = stats.categoryStats.get(course.categories[0]);
    assert.strictEqual(wHelpers.isImplicitZeroItem(course.categories[0].items[1]), true);
    assert.strictEqual(wHelpers.getEffectiveObtained(course.categories[0].items[1]), 0);
    approxEqual(stats.gradedWeight, 10, 1e-9, 'gradedWeight');
    approxEqual(stats.ungradedWeight, 90, 1e-9, 'ungradedWeight');
    approxEqual(stats.totalObtained, 4, 1e-9, 'totalObtained');
    approxEqual(stats.overallPct, 40, 1e-9, 'overallPct');
    approxEqual(catStats.catObtained, 8, 1e-9, 'catObtained');
    approxEqual(catStats.catTotal, 20, 1e-9, 'catTotal');
    approxEqual(catStats.comparableObtained, 8, 1e-9, 'comparableObtained');
    approxEqual(catStats.comparableAvg, 13, 1e-9, 'comparableAvg');

    // avg === 0 with obtained === null and total > 0 also counts as implicit zero
    const zeroAvgCourse = {
        courseName: 'CS1015B',
        categories: [{
            name: 'Quiz',
            items: [{ label: '1', weight: 5, obtained: null, total: 10, avg: 0 }]
        }]
    };
    const [zeroAvgStats] = runMarksPipeline([zeroAvgCourse]);
    assert.strictEqual(wHelpers.isImplicitZeroItem(zeroAvgCourse.categories[0].items[0]), true);
    assert.strictEqual(wHelpers.getEffectiveObtained(zeroAvgCourse.categories[0].items[0]), 0);
    approxEqual(zeroAvgStats.gradedWeight, 5, 1e-9, 'zeroAvg gradedWeight');
    approxEqual(zeroAvgStats.totalObtained, 0, 1e-9, 'zeroAvg totalObtained');

    // Adding remaining 90 wt marks course as fully graded
    course.categories.push({
        name: 'Final',
        items: [{ label: '1', weight: 90, obtained: 72, total: 100, avg: 65 }]
    });
    const [fullStats] = runMarksPipeline([course]);
    approxEqual(fullStats.ungradedWeight, 0, 1e-9, 'full ungradedWeight');
    assert.strictEqual(fullStats.isFullyGraded, true);
});

suite('Marks', '18. Truly ungraded items (no avg) & 0/0 placeholder with avg stay excluded', () => {
    const course = {
        courseName: 'CS1016',
        categories: [{
            name: 'Assignment',
            items: [
                { label: '1', weight: 5, obtained: 8, total: 10, avg: 7 },
                { label: '2', weight: 5, obtained: null, total: 10, avg: null },
                { label: '3', weight: 5, obtained: null, total: 10, avg: undefined },
                { label: '4', weight: 5, obtained: null, total: 0, avg: 5 }
            ]
        }]
    };
    const [stats] = runMarksPipeline([course]);
    const items = course.categories[0].items;
    assert.strictEqual(wHelpers.isImplicitZeroItem(items[1]), false);
    assert.strictEqual(wHelpers.isImplicitZeroItem(items[2]), false);
    assert.strictEqual(wHelpers.isImplicitZeroItem(items[3]), false);
    assert.strictEqual(wHelpers.getEffectiveObtained(items[1]), null);
    assert.strictEqual(wHelpers.getEffectiveObtained(items[2]), null);
    assert.strictEqual(wHelpers.getEffectiveObtained(items[3]), null);
    approxEqual(stats.gradedWeight, 5, 1e-9, 'gradedWeight excludes truly ungraded & 0-total');
    approxEqual(stats.totalObtained, 4, 1e-9, 'totalObtained');
    approxEqual(stats.overallPct, 80, 1e-9, 'overallPct');
});

suite('Marks', '19. Best-of-N with missed item (obtained=null, avg present) & late-entry idempotency', () => {
    // Case A: 4 graded (3 explicit + 1 missed with avg) -> missed quiz is dropped
    const courseA = {
        courseName: 'CS1017A',
        categories: [{
            name: 'Quiz',
            givenWeightage: 10,
            items: [
                { label: '1', weight: 3.33, obtained: 10, total: 10, avg: 7 },
                { label: '2', weight: 3.33, obtained: 8, total: 10, avg: 7 },
                { label: '3', weight: 3.33, obtained: null, total: 10, avg: 6.5 },
                { label: '4', weight: 3.33, obtained: 9, total: 10, avg: 7 }
            ]
        }]
    };
    const [statsA] = runMarksPipeline([courseA]);
    assert.strictEqual(courseA.categories[0].items[2]._isDropped, true);
    approxEqual(statsA.gradedWeight, 10, 1e-9, 'Case A gradedWeight');
    approxEqual(statsA.totalObtained, (1 + 0.8 + 0.9) * (10 / 3), 1e-9, 'Case A totalObtained');

    // Case B: 3 graded (2 explicit + 1 missed with avg) + 1 truly ungraded -> missed counts as 0, not dropped
    const courseB = {
        courseName: 'CS1017B',
        categories: [{
            name: 'Quiz',
            givenWeightage: 10,
            items: [
                { label: '1', weight: 3.33, obtained: 10, total: 10, avg: 7 },
                { label: '2', weight: 3.33, obtained: 8, total: 10, avg: 7 },
                { label: '3', weight: 3.33, obtained: null, total: 10, avg: 6.5 },
                { label: '4', weight: 3.33, obtained: null, total: 10, avg: null }
            ]
        }]
    };
    const [statsB] = runMarksPipeline([courseB]);
    assert.strictEqual(courseB.categories[0].items[2]._isDropped, undefined);
    approxEqual(statsB.gradedWeight, 10, 1e-9, 'Case B gradedWeight');
    approxEqual(statsB.totalObtained, (1 + 0.8 + 0) * (10 / 3), 1e-9, 'Case B totalObtained');

    // Case C: Late grade entry on missed item in Case A recomputes idempotently
    courseA.categories[0].items[2].obtained = 10;
    const [statsC] = runMarksPipeline([courseA]);
    assert.strictEqual(courseA.categories[0].items[2]._isDropped, undefined);
    assert.strictEqual(courseA.categories[0].items[1]._isDropped, true);
    approxEqual(statsC.gradedWeight, 10, 1e-9, 'Case C gradedWeight');
    approxEqual(statsC.totalObtained, (1 + 1 + 0.9) * (10 / 3), 1e-9, 'Case C totalObtained');
});

suite('Marks', '20. Course-level >=99.8 weight snap completes Grand Total without hiding >0.2 ungraded', () => {
    const course9980 = {
        courseName: 'CS1020A',
        categories: [{
            name: 'Final',
            items: [{ label: '1', weight: 99.8, obtained: 10, total: 10, avg: 8 }]
        }]
    };
    const [stats9980] = runMarksPipeline([course9980]);
    approxEqual(stats9980.gradedWeight, 100, 1e-9, '99.80 gradedWeight snaps to 100');
    approxEqual(stats9980.ungradedWeight, 0, 1e-9, '99.80 ungradedWeight snaps to 0');
    assert.strictEqual(stats9980.isFullyGraded, true, '99.80 must be marked fully graded');
    approxEqual(stats9980.overallPct, 100, 1e-9, '99.80 overallPct remains 100');
    approxEqual(stats9980.totalObtained, 100, 1e-9, '99.80 totalObtained scales to 100');
    approxEqual(stats9980.avgGradedWeight, 100, 1e-9, '99.80 avgGradedWeight snaps to 100');
    approxEqual(stats9980.totalAvgObtained, 80, 1e-9, '99.80 totalAvgObtained scales to 80');

    const course9979 = {
        courseName: 'CS1020B',
        categories: [{
            name: 'Final',
            items: [{ label: '1', weight: 99.79, obtained: 10, total: 10, avg: 8 }]
        }]
    };
    const [stats9979] = runMarksPipeline([course9979]);
    assert.strictEqual(stats9979.isFullyGraded, false, '99.79 must NOT snap (> 0.2 ungraded)');
    approxEqual(stats9979.gradedWeight, 99.79, 1e-9, '99.79 gradedWeight stays 99.79');
    approxEqual(stats9979.ungradedWeight, 0.21, 1e-9, '99.79 ungradedWeight stays 0.21');

    const course9950 = {
        courseName: 'CS1020C',
        categories: [{
            name: 'Final',
            items: [{ label: '1', weight: 99.5, obtained: 10, total: 10, avg: 8 }]
        }]
    };
    const [stats9950] = runMarksPipeline([course9950]);
    assert.strictEqual(stats9950.isFullyGraded, false, '99.50 must NOT snap');
    approxEqual(stats9950.gradedWeight, 99.5, 1e-9, '99.50 gradedWeight stays 99.5');
    approxEqual(stats9950.ungradedWeight, 0.5, 1e-9, '99.50 ungradedWeight stays 0.5');
});

suite('Marks', "21. Category weighted vs-avg comparison catches Simpson's Paradox (equal weights on unequal totals)", () => {
    const course = {
        courseName: 'CS1021',
        categories: [{
            name: 'Sessional-I',
            items: [
                { label: '1', weight: 5, obtained: 0, total: 2, avg: 1.2 },
                { label: '2', weight: 5, obtained: 6, total: 14, avg: 1.8 },
                { label: '3', weight: 5, obtained: 10, total: 10, avg: null }
            ]
        }]
    };
    const [stats] = runMarksPipeline([course]);
    const catStats = stats.categoryStats.get(course.categories[0]);
    assert.strictEqual(catStats.hasComparableWt, true, 'hasComparableWt must be true');
    approxEqual(catStats.comparableObtained, 6, 1e-9, 'raw comparableObtained');
    approxEqual(catStats.comparableAvg, 3, 1e-9, 'raw comparableAvg');
    assert.ok(catStats.comparableObtained > catStats.comparableAvg, 'raw marks appear above average');
    approxEqual(catStats.comparableWtObtained, (6 / 14) * 5, 1e-9, 'weighted comparableWtObtained excludes avg:null item');
    approxEqual(catStats.comparableAvgWt, (1.2 / 2 + 1.8 / 14) * 5, 1e-9, 'weighted comparableAvgWt');
    assert.ok(catStats.comparableWtObtained < catStats.comparableAvgWt, 'weighted comparison detects below-average');
    approxEqual(catStats.comparableWtObtained - catStats.comparableAvgWt, -1.5, 1e-9, 'weighted delta is -1.5 wt');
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
    const attJs = readRootFile('src/content/ff-attendance.js');
    const start = attJs.indexOf('const DESI_WARNS');
    const end = attJs.indexOf('// ── Build and inject');
    if (start === -1 || end === -1 || end <= start) {
        throw new Error('Could not locate attendance helper block in ff-attendance.js');
    }
    const sandbox = { Math, Number, console };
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

suite('Attendance', '3. Dynamic allowed absent hours scale in 0.5h steps above 15h/cr baseline (>=80% rule)', () => {
    // Mid-semester & standard baseline preserved
    assert.strictEqual(att.computeAllowedAbsentHours(3, 0), 9);
    assert.strictEqual(att.computeAllowedAbsentHours(3, 30), 9);
    assert.strictEqual(att.computeAllowedAbsentHours(3, 45), 9);
    assert.strictEqual(att.computeAllowedAbsentHours(2, 20), 6);
    assert.strictEqual(att.computeAllowedAbsentHours(1, 10), 3);
    assert.strictEqual(att.computeAllowedAbsentHours(3, NaN), 9);
    assert.strictEqual(att.computeAllowedAbsentHours(3, -5), 9);

    // Strict 80% guard: 46.5h -> 9.3h max, so 9.5h would be 79.57% (< 80%) -> stays 9h
    assert.strictEqual(att.computeAllowedAbsentHours(3, 46.5), 9);

    // Exact n * 0.5h increments (uncapped)
    assert.strictEqual(att.computeAllowedAbsentHours(3, 47.5), 9.5);
    assert.strictEqual(att.computeAllowedAbsentHours(3, 48), 9.5);
    assert.strictEqual(att.computeAllowedAbsentHours(3, 50), 10);
    assert.strictEqual(att.computeAllowedAbsentHours(3, 52.5), 10.5);
    assert.strictEqual(att.computeAllowedAbsentHours(3, 55.5), 11);
    assert.strictEqual(att.computeAllowedAbsentHours(3, 57.5), 11.5);

    // 1cr & 2cr courses exceeding baseline
    assert.strictEqual(att.computeAllowedAbsentHours(1, 17.5), 3.5);
    assert.strictEqual(att.computeAllowedAbsentHours(1, 45), 9);
    assert.strictEqual(att.computeAllowedAbsentHours(2, 32.5), 6.5);

    // Reported screenshot cases (CS3012 @ 80.00% = 52.5h conducted, CS3002 @ 81.00% = 55.5h conducted)
    const max3012 = att.computeAllowedAbsentHours(3, 52.5);
    const warn3012 = Math.max(6, Math.round((max3012 - 3) * 100) / 100);
    const tier3012 = att.getAttendanceTier(10.5, warn3012, max3012, true, false);
    assert.strictEqual(tier3012.tierKey, 0);
    assert.strictEqual(tier3012.remaining, 0);
    assert.strictEqual(tier3012.danger, true);

    const max3002 = att.computeAllowedAbsentHours(3, 55.5);
    const warn3002 = Math.max(6, Math.round((max3002 - 3) * 100) / 100);
    const tier3002 = att.getAttendanceTier(10.5, warn3002, max3002, true, false);
    assert.strictEqual(tier3002.tierKey, 1);
    assert.strictEqual(tier3002.remaining, 0.5);
    assert.strictEqual(tier3002.danger, true);

    // Scaled warnAt avoids premature warning when plenty of offs remain
    const tierSafe = att.getAttendanceTier(7, warn3002, max3002, true, false);
    assert.strictEqual(tierSafe.danger, false);

    // getWarningMessage invalidates cached message when maxAbsents changes
    const tbl = {};
    att.getWarningMessage(tbl, 9, 6, 9, false, false);
    assert.strictEqual(tbl._ffCachedMaxAbsents, 9);
    assert.strictEqual(tbl._ffCachedWarnKey, 0);
    const msgAfterExtraClass = att.getWarningMessage(tbl, 9, 6.5, 9.5, false, false);
    assert.strictEqual(tbl._ffCachedMaxAbsents, 9.5);
    assert.strictEqual(tbl._ffCachedWarnKey, 1);
    assert.ok(msgAfterExtraClass.length > 0);
});

// ── 5. v3.0 Hardening Regression Tests ───────────────────────────────────
suite('Build', 'Manifest uses https-only patterns, min Chrome 109, no unused oauth2, and worker parses cleanly', () => {
    const manifest = JSON.parse(readRootFile('manifest.json'));
    assert.strictEqual(manifest.minimum_chrome_version, '109');
    assert.strictEqual(manifest.oauth2, undefined, 'unused oauth2 block should be removed');
    for (const p of manifest.host_permissions || []) {
        assert.ok(p.startsWith('https://'), `host_permission must use https://, got ${p}`);
    }
    for (const cs of manifest.content_scripts || []) {
        for (const m of [...(cs.matches || []), ...(cs.exclude_matches || [])]) {
            assert.ok(m.startsWith('https://'), `content_script pattern must use https://, got ${m}`);
        }
    }
    for (const war of manifest.web_accessible_resources || []) {
        for (const m of war.matches || []) {
            assert.ok(m.startsWith('https://'), `WAR match must use https://, got ${m}`);
        }
    }
    execFileSync(process.execPath, ['--check', path.join(ROOT, 'cloudflare-worker', 'src', 'worker.js')], { stdio: 'pipe' });
});

suite('Build', 'scripts/pack.js uses explicit allowlist excluding dev & secret files', () => {
    const packPath = path.join(ROOT, 'scripts', 'pack.js');
    if (!fs.existsSync(packPath)) {
        console.log('SKIP [Build] scripts/pack.js is gitignored and absent in this checkout');
        return;
    }
    const packSrc = readRootFile('scripts/pack.js');
    const fnStart = packSrc.indexOf('const ALLOWED_TOP_LEVEL');
    const fnEnd = packSrc.indexOf('function collectFiles');
    assert.ok(fnStart >= 0 && fnEnd > fnStart, 'expected allowlist & collectFiles in scripts/pack.js');
    const sandbox = { Set, Boolean, console };
    vm.createContext(sandbox);
    vm.runInContext(packSrc.slice(fnStart, fnEnd) + '\nfunction testExclude(rel, name, isTop) { return shouldExclude(rel, name, isTop); }', sandbox);

    assert.strictEqual(sandbox.testExclude('manifest.json', 'manifest.json', true), false);
    assert.strictEqual(sandbox.testExclude('src', 'src', true), false);
    assert.strictEqual(sandbox.testExclude('assets', 'assets', true), false);
    assert.strictEqual(sandbox.testExclude('tests', 'tests', true), true);
    assert.strictEqual(sandbox.testExclude('scripts', 'scripts', true), true);
    assert.strictEqual(sandbox.testExclude('cloudflare-worker', 'cloudflare-worker', true), true);
    assert.strictEqual(sandbox.testExclude('.vscode', '.vscode', true), true);
    assert.strictEqual(sandbox.testExclude('PRIVACY.md', 'PRIVACY.md', true), true);
    assert.strictEqual(sandbox.testExclude('src/.env.local', '.env.local', false), true);
    assert.strictEqual(sandbox.testExclude('src/key.pem', 'key.pem', false), true);
});

suite('CGPA', '9. Transcript dashboard deduplicates repeated courses for CGPA matching GPA Planner', () => {
    const semesters = [
        {
            name: 'Fall 2024',
            courses: [
                { code: 'CS1001', name: 'PF', grade: 'F', points: '0.00', crhrs: '3' },
                { code: 'MT1001', name: 'Calc', grade: 'A', points: '4.00', crhrs: '3' }
            ]
        },
        {
            name: 'Spring 2025',
            courses: [
                { code: 'CS1001', name: 'PF', grade: 'B+', points: '3.33', crhrs: '3' },
                { code: 'CS1002', name: 'OOP', grade: 'A-', points: '3.67', crhrs: '3' }
            ]
        }
    ];
    cgpa.computeTranscriptSemesterMetrics(semesters);
    assert.strictEqual(semesters[0].sgpa, '2.00');
    assert.strictEqual(semesters[0].cgpa, '2.00');
    assert.strictEqual(semesters[1].sgpa, '3.50');
    const expectedCgpa = ((4.00 * 3 + 3.33 * 3 + 3.67 * 3) / 9).toFixed(2);
    assert.strictEqual(semesters[1].cgpa, expectedCgpa);
    assert.strictEqual(semesters[1].cumEarnedCrHrs, 9);
    assert.strictEqual(semesters[0].courses[0]._isRepeat, false);
    assert.strictEqual(semesters[0].courses[0]._repeatCount, 0);
    assert.strictEqual(semesters[1].courses[0]._isRepeat, true);
    assert.strictEqual(semesters[1].courses[0]._repeatCount, 1);
    assert.strictEqual(semesters[1].courses[1]._isRepeat, false);
});

suite('CGPA', '10. GPA Planner achievability uses FAST .5 rounding parity', () => {
    const roundedA = Math.round(85.6);
    const roundedJustBelowA = Math.round(85.4);
    assert.ok(roundedA >= 86, '85.6 should round to 86 (A)');
    assert.ok(roundedJustBelowA < 86, '85.4 should round to 85 (below A)');
    assert.strictEqual(cgpa.pctToGrade(85.6).label, 'A');
    assert.strictEqual(cgpa.pctToGrade(85.4).label, 'A-');
});

suite('CGPA', '11. normalizeSemesterKey normalizes semester name formats', () => {
    assert.strictEqual(cgpa.normalizeSemesterKey('Fall 2025'), 'fall 2025');
    assert.strictEqual(cgpa.normalizeSemesterKey('Spring-2026'), 'spring 2026');
    assert.strictEqual(cgpa.normalizeSemesterKey('2026  Spring'), 'spring 2026');
    assert.strictEqual(cgpa.normalizeSemesterKey('Summer 2025 - Regular'), 'summer 2025');
    assert.strictEqual(cgpa.normalizeSemesterKey(''), '');
});

suite('CGPA', '12. Transcript-only ungraded credit courses included; non-credit & withdrawn excluded', () => {
    const semesters = [
        {
            name: 'Fall 2025',
            courses: [
                { code: 'CS1001', name: 'Programming Fundamentals', grade: 'A', points: '4.00', crhrs: '3', type: 'Core', remarks: '' },
                { code: 'CL1009', name: 'Prior Semester Ungraded', grade: '-', points: '', crhrs: '1', type: 'Core', remarks: '' }
            ]
        },
        {
            name: 'Spring 2026',
            courses: [
                { code: 'CS2001', name: 'Data Structures', grade: '-', points: '', crhrs: '3', type: 'Core', remarks: '' },
                { code: 'CL2001', name: 'Data Structures Lab', grade: '-', points: '', crhrs: '1', type: 'Core', remarks: '' },
                { code: 'SE3001', name: 'Research Seminar', grade: 'I', points: '', crhrs: '1', type: 'Elective', remarks: '' },
                { code: 'CS4091', name: 'Final Year Project I', grade: '', points: '', crhrs: '3', type: 'Core', remarks: '' },
                // Non-credit variants that MUST be excluded
                { code: 'SS1012', name: 'Community Service', grade: 'S', points: '', crhrs: '2', type: 'Non-Credit', remarks: '' },
                { code: 'SS1013', name: 'Ethics Seminar', grade: 'NC', points: '', crhrs: '1', type: 'Core', remarks: 'NC' },
                { code: 'SS1014', name: 'Orientation', grade: '-', points: '', crhrs: '0', type: 'Core', remarks: '' },
                { code: 'SS1015', name: 'Audit Workshop', grade: '-', points: '', crhrs: '1', type: 'Audit', remarks: '' },
                { code: 'SS1016', name: 'Sports (NC)', grade: '-', points: '', crhrs: '1', type: 'Core', remarks: '' },
                { code: 'SS1017', name: 'Cached Non-Credit', grade: '-', points: '', crhrs: '1', type: 'Core', remarks: '' },
                // Withdrawn course that MUST be excluded
                { code: 'MT2005', name: 'Differential Equations', grade: 'W', points: '', crhrs: '3', type: 'Core', remarks: '' }
            ]
        }
    ];

    const map = cgpa.buildTranscriptSemestersMap(semesters);
    const marksData = [{ courseName: 'CS2001 - Data Structures', categories: [] }];
    const ncCache = { SS1017: true };
    const extra = cgpa.getTranscriptOnlyPlannerCourses(marksData, map, 'Spring 2026', ncCache);

    assert.deepStrictEqual(extra.map(c => c.code), ['CL2001', 'SE3001', 'CS4091']);
    assert.strictEqual(extra[0].cr, 1);
    assert.strictEqual(extra[0].grade, 'I');
    assert.strictEqual(extra[0].ungraded, true);
    assert.strictEqual(extra[1].ungraded, true);
    assert.strictEqual(extra[2].ungraded, true);
    // Must not leak courses from Fall 2025
    assert.ok(!extra.some(c => c.code === 'CL1009'));
    // Must not duplicate CS2001 from marksData
    assert.ok(!extra.some(c => c.code === 'CS2001'));
});

suite('CGPA', '13. Grade I (Ungraded) excluded from SGPA/CGPA until user picks a grade, including repeats', () => {
    const baseline = cgpa.buildCgpaBaselineFromCourseList([
        { code: 'CS1001', grade: 'A', points: '4.00', crhrs: '3' },
        { code: 'CS1005', grade: 'D', points: '1.00', crhrs: '3' }
    ]); // prior: 15 pts / 6 cr = 2.50

    // With CS2001 (B=3.00, 3cr) + CL2001 (I=null, 1cr) + repeat CS1005 (I=null, 3cr)
    const projInitial = cgpa.computeCgpaProjection([
        { code: 'CS2001', cr: 3, selectedGpa: 3.00 },
        { code: 'CL2001', cr: 1, selectedGpa: null },
        { code: 'CS1005', cr: 3, selectedGpa: null }
    ], baseline);
    approxEqual(projInitial.semGpa, 3.00, 1e-9, 'semGpa ignores I courses');
    assert.strictEqual(projInitial.semCr, 3);
    assert.strictEqual(projInitial.ungradedCr, 4);
    // CS1005 was I so prior D (1.00*3) stays in baseline: (15 + 9) / 9 = 2.6667
    approxEqual(projInitial.projectedCgpa, 24 / 9, 1e-6);

    // User changes CL2001 from I -> A (4.00) and CS1005 from I -> B+ (3.33)
    const projUpdated = cgpa.computeCgpaProjection([
        { code: 'CS2001', cr: 3, selectedGpa: 3.00 },
        { code: 'CL2001', cr: 1, selectedGpa: 4.00 },
        { code: 'CS1005', cr: 3, selectedGpa: 3.33 }
    ], baseline);
    assert.strictEqual(projUpdated.semCr, 7);
    assert.strictEqual(projUpdated.ungradedCr, 0);
    approxEqual(projUpdated.semGpa, (9 + 4 + 9.99) / 7, 1e-6);
    // Prior CS1005 (D) replaced: base (CS1001 12 pts / 3 cr) + sem (22.99 / 7 cr) = 34.99 / 10
    approxEqual(projUpdated.projectedCgpa, 34.99 / 10, 1e-6);

    // Semester with ONLY I courses produces no NaN
    const projAllI = cgpa.computeCgpaProjection([
        { code: 'CL2001', cr: 1, selectedGpa: null }
    ], baseline);
    assert.strictEqual(projAllI.semCr, 0);
    assert.strictEqual(projAllI.ungradedCr, 1);
    assert.strictEqual(projAllI.semGpa, 0);
    approxEqual(projAllI.projectedCgpa, 2.50, 1e-9);
    assert.strictEqual(projAllI.delta, 0);
});

suite('Routing', 'Strict Marks/Transcript/Attendance routing excludes MarksPLOReport', () => {
    const obsJs = readRootFile('src/content/ff-observer.js');
    const start = obsJs.indexOf('function extractRoute(url)');
    const end = obsJs.indexOf('function syncSidebar()');
    const s2Start = obsJs.indexOf('function isMarksRoute(url)');
    const s2End = obsJs.indexOf('function startScanWatcher()');
    assert.ok(start > 0 && end > start && s2Start > 0 && s2End > s2Start, 'observer route helpers not found');

    const sandbox = { URL };
    vm.createContext(sandbox);
    vm.runInContext([obsJs.slice(start, end), obsJs.slice(s2Start, s2End)].join('\n'), sandbox);

    assert.strictEqual(sandbox.isMarksRoute('https://flexstudent.nu.edu.pk/Student/Marks'), true);
    assert.strictEqual(sandbox.isMarksRoute('https://flexstudent.nu.edu.pk/#/Student/StudentMarks?SemId=20263'), true);
    assert.strictEqual(sandbox.isMarksRoute('https://flexstudent.nu.edu.pk/Student/MarksPLOReport'), false);
    assert.strictEqual(sandbox.isTranscriptRoute('https://flexstudent.nu.edu.pk/Student/Transcript'), true);
    assert.strictEqual(sandbox.isAttendanceRoute('https://flexstudent.nu.edu.pk/Student/Attendance'), true);
});

suite('Parser', 'Offscreen Grand Total skip guard & Transcript Course-Code collision guard', () => {
    const offscreenJs = readRootFile('src/offscreen/offscreen.js');
    assert.ok(offscreenJs.includes("table.querySelector('tr.GrandtotalColumn')"), 'offscreen.js must skip GrandtotalColumn tables');
    assert.ok(offscreenJs.includes('if (headerRowIdx === -1 || isGrandTotalTable) return;'), 'offscreen.js must skip isGrandTotalTable');

    const trJs = readRootFile('src/content/runTranscript.js');
    assert.ok(trJs.includes("i !== codeColIdx && h.includes('course')"), 'runTranscript.js must exclude code column when resolving course name');
    assert.ok(trJs.includes("colParent.querySelectorAll('table').length === 1"), 'runTranscript.js must scope pull-right summary lookup to single-table containers');
});

suite('Attendance', 'Headerless-thead 0-class table, 0-duration row, and fractional hour rounding', () => {
    const attJs = readRootFile('src/content/ff-attendance.js');
    const getRowsStart = attJs.indexOf('function getDataRows(table)');
    const getRowsEnd = attJs.indexOf('function extractCourseCode(');
    assert.ok(getRowsStart > 0 && getRowsEnd > getRowsStart, 'getDataRows not found in ff-attendance.js');

    const sandbox = { Array };
    vm.createContext(sandbox);
    vm.runInContext(attJs.slice(getRowsStart, getRowsEnd), sandbox);

    const headerRow = { querySelector: () => ({ tagName: 'TH' }), textContent: 'Lecture Date Presence Duration' };
    const fakeHeaderlessTable = {
        querySelector: (sel) => sel === 'thead' ? null : (sel === 'tbody' ? { querySelectorAll: () => [headerRow] } : null),
        querySelectorAll: () => [headerRow]
    };
    const rows = sandbox.getDataRows(fakeHeaderlessTable);
    assert.strictEqual(rows.length, 0, '0-class headerless table must return 0 data rows');

    assert.ok(attJs.includes('Number.isFinite(parsedDur) && parsedDur >= 0 ? parsedDur : 1'), '0-duration row must stay 0 instead of defaulting to 1');
    assert.ok(attJs.includes('Math.round(absentHours * 100) / 100'), 'absentHours must round fractional hours cleanly');
});

suite('Letter', 'FA grade finalized, per-student isolation, and grade recheck updates opened letter', () => {
    const letterJs = readRootFile('src/content/ff-transcript-letter.js');
    let currentStudent = '24K-0001';
    let fakeLocal = {};
    const sandbox = {
        window: {
            FF_LETTER_DATA: JSON.parse(readRootFile('assets/data/ff-letter-messages.json')),
            ffGetCurrentStudentId: () => currentStudent
        },
        document: { querySelector: () => null },
        sessionStorage: { getItem: () => null, setItem: () => {} },
        chrome: {
            runtime: { getURL: (p) => p, lastError: null },
            storage: {
                local: {
                    get: (keys, cb) => cb({ ff_transcript_letters: fakeLocal.ff_transcript_letters || {} }),
                    set: (obj, cb) => { Object.assign(fakeLocal, obj); if (cb) cb(); }
                }
            }
        },
        Set, Map, Math, Number, String, Boolean, Array, Object, Date, JSON, Uint32Array, console,
        crypto: require('crypto').webcrypto
    };
    vm.createContext(sandbox);
    vm.runInContext(letterJs, sandbox);

    const L = sandbox.window._ffTranscriptLetterInternal;
    // 1. FA grade is accepted as finalized
    const semWithFa = {
        name: 'Fall 2026',
        sgpa: '2.40',
        gpaCrHrs: 12,
        courses: [
            { code: 'CS1001', grade: 'FA', crhrs: '3' },
            { code: 'CS1002', grade: 'B', crhrs: '3' }
        ]
    };
    assert.strictEqual(L.isSemesterFinalized(semWithFa), true);

    // 2. Per-student isolation & recheck update on opened letter
    const semInfo = L.parseSemesterInfo('Fall 2026');
    const store = {};
    const r1 = L.getOrCreateRecord(semInfo, '3.45', store);
    assert.strictEqual(r1.record.tierId, 'high');
    r1.record.opened = true;

    // Recheck bumps 3.45 -> 3.62 (Dean's List) even after opened
    const r1Updated = L.getOrCreateRecord(semInfo, '3.62', store);
    assert.strictEqual(r1Updated.record.tierId, 'dean');
    assert.strictEqual(r1Updated.record.sgpa, '3.62');
    assert.strictEqual(r1Updated.record.opened, true);

    // Switch to Student 2 on same Chrome profile -> fresh unopened letter with Student 2's SGPA
    currentStudent = '24K-0002';
    const r2 = L.getOrCreateRecord(semInfo, '2.30', store);
    assert.strictEqual(r2.record.tierId, 'resilient');
    assert.strictEqual(r2.record.sgpa, '2.30');
    assert.strictEqual(r2.record.opened, false);
});

// ── 9. Marks Diff, Migration & Student Isolation Tests ──────────────────
function createBgSandbox(initialLocal = {}, initialSync = {}) {
    const clone = (v) => v === undefined ? undefined : JSON.parse(JSON.stringify(v));
    const localStore = clone(initialLocal);
    const syncStore = clone(initialSync);
    let writeBadgesCount = 0;

    function makeStorageArea(store, isSync = false) {
        return {
            get(keys, cb) {
                let out = {};
                if (keys === null || keys === undefined) {
                    Object.entries(store).forEach(([k, v]) => { out[k] = clone(v); });
                } else if (Array.isArray(keys)) {
                    keys.forEach(k => { if (k in store) out[k] = clone(store[k]); });
                } else if (typeof keys === 'string') {
                    if (keys in store) out[keys] = clone(store[keys]);
                } else if (typeof keys === 'object') {
                    Object.entries(keys).forEach(([k, def]) => {
                        out[k] = k in store ? clone(store[k]) : clone(def);
                    });
                }
                Promise.resolve().then(() => cb(out));
            },
            set(obj, cb) {
                Object.entries(obj || {}).forEach(([k, v]) => { store[k] = clone(v); });
                if (!isSync && obj && 'ff_badge_timestamps' in obj) writeBadgesCount++;
                Promise.resolve().then(() => { if (cb) cb(); });
            },
            remove(keys, cb) {
                const list = Array.isArray(keys) ? keys : [keys];
                list.forEach(k => { delete store[k]; });
                Promise.resolve().then(() => { if (cb) cb(); });
            }
        };
    }

    const noopEvent = { addListener: () => {} };
    const sandbox = {
        chrome: {
            runtime: {
                id: 'test-ext-id',
                lastError: null,
                onInstalled: noopEvent,
                onStartup: noopEvent,
                onMessage: noopEvent,
                setUninstallURL: () => {},
                getURL: (p) => p
            },
            alarms: { create: () => {}, clear: () => {}, onAlarm: noopEvent },
            notifications: { create: () => {} },
            tabs: { query: (_q, cb) => cb && cb([]), sendMessage: () => Promise.resolve() },
            storage: {
                local: makeStorageArea(localStore, false),
                sync: makeStorageArea(syncStore, true)
            }
        },
        TextEncoder,
        URL,
        URLSearchParams,
        Promise,
        Set,
        Map,
        Array,
        Object,
        Date,
        JSON,
        Number,
        String,
        Boolean,
        Math,
        Error,
        AbortController,
        setTimeout,
        clearTimeout,
        console,
        fetch: () => Promise.resolve({ ok: true, text: async () => '' })
    };
    sandbox.self = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(readRootFile('src/background/background.js'), sandbox);

    const diffAsync = (marksData, semId, semName, studentId) => new Promise((resolve) => {
        sandbox._robustDiffAndSave(marksData, semId, semName, studentId, (changed, allUpdates, hasRealChanges) => {
            resolve({ changed, allUpdates, hasRealChanges });
        });
    });

    return {
        sandbox,
        localStore,
        syncStore,
        getWriteBadgesCount: () => writeBadgesCount,
        diffAsync
    };
}

function makeCourse(courseName, items) {
    return [{ courseName, categories: [{ name: 'Quiz', items }] }];
}

suite('Diff', '1. v3 -> v4 upgrade persists migrated badges even when marks are unchanged', async () => {
    const now = Date.now();
    const marks = makeCourse('CS2001-Data Structures', [{ label: '1', obtained: 9, total: 10 }]);
    const h = createBgSandbox({
        ff_schema_version: 3,
        'ff_snap_20263__CS2001-Data Structures': { 'Quiz||1': '9|10' },
        ff_badge_timestamps: {
            '20263::CS2001-Data Structures||Quiz||1': { type: 'NEW', timestamp: now, semName: 'Fall 2026' }
        }
    });

    const r1 = await h.diffAsync(marks, '20263', 'Fall 2026', 'k250557@nu.edu.pk');
    assert.strictEqual(h.getWriteBadgesCount(), 1, 'Migrated v3 badges must trigger writeBadges()');
    assert.strictEqual(h.localStore.ff_schema_version, 4);
    assert.ok(h.localStore.ff_badge_timestamps['k250557@nu.edu.pk::20263::CS2001-Data Structures||Quiz||1'], 'Scoped badge must be persisted in local');
    assert.ok(h.syncStore.ff_badge_timestamps['k250557@nu.edu.pk::20263::CS2001-Data Structures||Quiz||1'], 'Scoped badge must be persisted in sync');
    assert.strictEqual(r1.allUpdates.length, 1);

    // Reload / second visit must still show the badge
    const r2 = await h.diffAsync(marks, '20263', 'Fall 2026', 'k250557@nu.edu.pk');
    assert.strictEqual(r2.allUpdates.length, 1);
    assert.ok(r2.changed.has('CS2001-Data Structures||Quiz||1|NEW'));
});

suite('Diff', '2. Self-heals already-upgraded v3.0.0 storage with stranded unscoped v3 badges', async () => {
    const now = Date.now();
    const marks = makeCourse('CS2001-Data Structures', [{ label: '1', obtained: 9, total: 10 }]);
    const h = createBgSandbox({
        ff_schema_version: 4,
        ff_active_student_id: 'k250557@nu.edu.pk',
        'ff_snap_k250557@nu.edu.pk__20263__CS2001-Data Structures': { 'Quiz||1': '9|10' },
        ff_badge_timestamps: {
            '20263::CS2001-Data Structures||Quiz||1': { type: 'NEW', timestamp: now, semName: 'Fall 2026' }
        }
    });

    const r = await h.diffAsync(marks, '20263', 'Fall 2026', 'k250557@nu.edu.pk');
    assert.strictEqual(h.getWriteBadgesCount(), 1, 'Self-healed badges must persist');
    assert.strictEqual(r.allUpdates.length, 1);
    assert.ok(r.changed.has('CS2001-Data Structures||Quiz||1|NEW'));
    assert.strictEqual(h.localStore.ff_badge_timestamps['20263::CS2001-Data Structures||Quiz||1'], undefined);
});

suite('Diff', '3. Adopts default-scope snapshots when real studentId resolves (no silent isFirstRun)', async () => {
    const h = createBgSandbox({
        ff_schema_version: 4,
        'ff_snap_default__20263__CS2001-Data Structures': { 'Quiz||1': '8|10' },
        ff_badge_timestamps: {}
    });

    const newMarks = makeCourse('CS2001-Data Structures', [
        { label: '1', obtained: 8, total: 10 },
        { label: '2', obtained: 10, total: 10 }
    ]);
    const r = await h.diffAsync(newMarks, '20263', 'Fall 2026', 'k250557@nu.edu.pk');
    assert.strictEqual(r.hasRealChanges, true, 'New mark must be detected after adopting default scope');
    assert.ok(r.changed.has('CS2001-Data Structures||Quiz||2|NEW'));
    assert.strictEqual(r.allUpdates.length, 1);
    assert.strictEqual(h.localStore['ff_snap_default__20263__CS2001-Data Structures'], undefined, 'Old default snapshot must be removed');
    assert.ok(h.localStore['ff_snap_k250557@nu.edu.pk__20263__CS2001-Data Structures'], 'Adopted snapshot must live under email scope');
});

suite('Diff', '4. Roll-number (25K-0557) <-> email (k250557@nu.edu.pk) alias adoption triggers UPD', async () => {
    const h = createBgSandbox({
        ff_schema_version: 4,
        ff_active_student_id: '25K-0557',
        'ff_snap_25K-0557__20263__CS2001-Data Structures': { 'Quiz||1': '7|10' },
        ff_badge_timestamps: {}
    });

    const updatedMarks = makeCourse('CS2001-Data Structures', [{ label: '1', obtained: 9, total: 10 }]);
    const r = await h.diffAsync(updatedMarks, '20263', 'Fall 2026', 'k250557@nu.edu.pk');
    assert.strictEqual(r.hasRealChanges, true);
    assert.ok(r.changed.has('CS2001-Data Structures||Quiz||1|UPDATED'));
    assert.strictEqual(h.localStore['ff_snap_25K-0557__20263__CS2001-Data Structures'], undefined);
});

suite('Diff', '5. Empty marksData=[] preserves existing snapshots and active badges', async () => {
    const now = Date.now();
    const h = createBgSandbox({
        ff_schema_version: 4,
        ff_active_student_id: 'k250557@nu.edu.pk',
        'ff_snap_k250557@nu.edu.pk__20263__CS2001-Data Structures': { 'Quiz||1': '8|10' },
        ff_badge_timestamps: {
            'k250557@nu.edu.pk::20263::CS2001-Data Structures||Quiz||1': { type: 'NEW', timestamp: now, semName: 'Fall 2026' }
        }
    });

    const emptyRes = await h.diffAsync([], '20263', 'Fall 2026', 'k250557@nu.edu.pk');
    assert.strictEqual(emptyRes.allUpdates.length, 1, 'Existing badge must survive empty parse');
    assert.ok(h.localStore['ff_snap_k250557@nu.edu.pk__20263__CS2001-Data Structures'], 'Existing snapshot must survive empty parse');

    // Subsequent valid parse with a new Quiz 2 must still diff against preserved Quiz 1 snapshot
    const r2 = await h.diffAsync(
        makeCourse('CS2001-Data Structures', [
            { label: '1', obtained: 8, total: 10 },
            { label: '2', obtained: 9, total: 10 }
        ]),
        '20263',
        'Fall 2026',
        'k250557@nu.edu.pk'
    );
    assert.ok(r2.changed.has('CS2001-Data Structures||Quiz||2|NEW'));
});

suite('Diff', '6. _readStorage preserves fuller local badges on equal timestamps and adopts newer sync', async () => {
    const t1 = 10000;
    const h = createBgSandbox(
        {
            ff_badge_timestamps: { 'a': { timestamp: t1 }, 'b': { timestamp: t1 } },
            ff_badge_timestamps_updated_at: t1
        },
        {
            ff_badge_timestamps: { 'a': { timestamp: t1 } },
            ff_badge_timestamps_updated_at: t1
        }
    );

    const equalRes = await new Promise(resolve => h.sandbox._readStorage(resolve));
    assert.strictEqual(Object.keys(equalRes.ff_badge_timestamps).length, 2, 'Equal timestamps must keep local copy');

    h.syncStore.ff_badge_timestamps_updated_at = t1 + 5000;
    h.syncStore.ff_badge_timestamps = { 'c': { timestamp: t1 + 5000 } };
    const newerRes = await new Promise(resolve => h.sandbox._readStorage(resolve));
    assert.deepStrictEqual(Object.keys(newerRes.ff_badge_timestamps), ['c'], 'Strictly newer sync must be adopted');
});

suite('Identity', '7. content.js & offscreen.js extractStudentIdFromDoc agree across Home, Marks & partial HTML', () => {
    const contentJs = readRootFile('src/content/content.js');
    const cStart = contentJs.indexOf('function extractStudentIdFromDoc(doc)');
    const cEnd = contentJs.indexOf('function getCurrentStudentId()');
    const offJs = readRootFile('src/offscreen/offscreen.js');
    const oStart = offJs.indexOf('function extractStudentIdFromDoc(doc)');
    const oEnd = offJs.indexOf('chrome.runtime.onMessage.addListener');

    assert.ok(cStart > 0 && cEnd > cStart && oStart > 0 && oEnd > oStart);
    const cSandbox = {};
    const oSandbox = {};
    vm.createContext(cSandbox);
    vm.createContext(oSandbox);
    vm.runInContext(contentJs.slice(cStart, cEnd), cSandbox);
    vm.runInContext(offJs.slice(oStart, oEnd), oSandbox);

    const makeMockDoc = (map) => ({
        querySelector: (sel) => {
            for (const part of sel.split(',').map(s => s.trim())) {
                if (part in map) return map[part];
            }
            return null;
        }
    });

    const homeDoc = makeMockDoc({
        '.m-topbar__user-profile': { textContent: '25K-0557 Hello Mr, Muhammad Shayan Asim' },
        '.m-card-user__email': { textContent: '  K250557@nu.edu.pk  ' },
        '.m-topbar__username': { textContent: 'Hello Mr, Muhammad Shayan Asim' }
    });
    const marksDoc = makeMockDoc({
        '.m-topbar__user-profile': { textContent: 'Hello Mr, Muhammad Shayan Asim' },
        '.m-card-user__email': { textContent: 'k250557@nu.edu.pk' },
        '.m-topbar__username': { textContent: 'Hello Mr, Muhammad Shayan Asim' }
    });
    const nameOnlyDoc = makeMockDoc({
        '.m-topbar__username': { textContent: 'Hello Mr, Muhammad Shayan Asim' }
    });
    const partialPostDoc = makeMockDoc({});

    assert.strictEqual(cSandbox.extractStudentIdFromDoc(homeDoc), 'k250557@nu.edu.pk');
    assert.strictEqual(oSandbox.extractStudentIdFromDoc(homeDoc), 'k250557@nu.edu.pk');
    assert.strictEqual(cSandbox.extractStudentIdFromDoc(marksDoc), 'k250557@nu.edu.pk');
    assert.strictEqual(oSandbox.extractStudentIdFromDoc(marksDoc), 'k250557@nu.edu.pk');
    assert.strictEqual(cSandbox.extractStudentIdFromDoc(nameOnlyDoc), 'mr_muhammad_shayan_asim');
    assert.strictEqual(oSandbox.extractStudentIdFromDoc(nameOnlyDoc), 'mr_muhammad_shayan_asim');
    assert.strictEqual(cSandbox.extractStudentIdFromDoc(partialPostDoc), null);
    assert.strictEqual(oSandbox.extractStudentIdFromDoc(partialPostDoc), null);
});

suite('Diff', '8. Multi-student isolation: Student B never adopts or sees Student A data', async () => {
    const now = Date.now();
    const marks = makeCourse('CS2001-Data Structures', [{ label: '1', obtained: 9, total: 10 }]);
    const h = createBgSandbox({
        ff_schema_version: 4,
        ff_active_student_id: 'k250557@nu.edu.pk',
        'ff_snap_k250557@nu.edu.pk__20263__CS2001-Data Structures': { 'Quiz||1': '9|10' },
        ff_badge_timestamps: {
            'k250557@nu.edu.pk::20263::CS2001-Data Structures||Quiz||1': { type: 'NEW', timestamp: now, semName: 'Fall 2026' },
            '20263::CS2001-Data Structures||Quiz||2': { type: 'NEW', timestamp: now, semName: 'Fall 2026' }
        }
    });

    const rB = await h.diffAsync(marks, '20263', 'Fall 2026', 'k250999@nu.edu.pk');
    assert.strictEqual(rB.allUpdates.length, 0, 'Student B must not see Student A badges or adopt Student A unscoped keys');
    assert.strictEqual(rB.hasRealChanges, false, 'Student B first visit must treat Quiz 1 as baseline');
    assert.ok(h.localStore['ff_snap_k250557@nu.edu.pk__20263__CS2001-Data Structures'], 'Student A snapshot must stay intact');
    assert.ok(h.localStore['ff_snap_k250999@nu.edu.pk__20263__CS2001-Data Structures'], 'Student B gets isolated snapshot');
});

suite('UI', 'Slim single-line Marks item rows use proportional fr tracks and 370px container fallback', () => {
    const css = readRootFile('src/content/styles.css');
    const contentJs = readRootFile('src/content/content.js');

    const rowStart = css.indexOf('.ff-item-row {');
    const containerStart = css.indexOf('@container ff-card (max-width: 370px)');
    assert.ok(rowStart > 0 && containerStart > rowStart, 'Expected .ff-item-row and 370px @container ff-card rule in styles.css');

    const desktopRowCss = css.slice(rowStart, containerStart);
    assert.ok(
        desktopRowCss.includes('minmax(0, 1.35fr) minmax(44px, 0.55fr) minmax(58px, 0.8fr) minmax(54px, 0.75fr) minmax(98px, 1.15fr)'),
        'Desktop .ff-item-row must use proportional fr tracks'
    );
    assert.ok(!/\bauto\b/.test(desktopRowCss), 'Desktop .ff-item-row must not use auto tracks that zig-zag columns');
    assert.ok(!css.includes('@container ff-card (max-width: 440px)'), 'Old 440px 2-line laptop trigger must be removed');
    assert.ok(
        css.includes('.ff-item-label-text') && css.includes('text-overflow: ellipsis'),
        'styles.css must define .ff-item-label-text with ellipsis truncation'
    );
    assert.ok(
        contentJs.includes('<span class="ff-item-label-text"'),
        'content.js must render .ff-item-label-text span inside Marks item rows'
    );
});

suite('Edge', 'ff-observer.js diffAndSave() falls back cleanly when sendMessage throws, sets lastError, or times out', () => {
    const obsJs = readRootFile('src/content/ff-observer.js');
    const start = obsJs.indexOf('function diffAndSave(marksData, semesterId, callback)');
    const end = obsJs.indexOf('window.ffDiffAndSave');
    assert.ok(start > 0 && end > start, 'diffAndSave block not found in ff-observer.js');
    const fnSrc = obsJs.slice(start, end);

    const runScenario = (mode) => {
        let timerCb = null;
        let cleared = false;
        let calls = [];
        const sandbox = {
            Set,
            Array,
            document: { querySelector: () => ({ textContent: 'Fall 2026' }) },
            window: { ffGetCurrentStudentId: () => 'k250557@nu.edu.pk' },
            setTimeout: (fn) => { timerCb = fn; return 42; },
            clearTimeout: (id) => { if (id === 42) cleared = true; },
            chrome: {
                runtime: {
                    lastError: null,
                    sendMessage: (msg, cb) => {
                        if (mode === 'throw') throw new Error('Receiving end does not exist');
                        if (mode === 'lastError') {
                            sandbox.chrome.runtime.lastError = { message: 'Message port closed' };
                            cb(undefined);
                            return;
                        }
                        if (mode === 'timeout') {
                            if (timerCb) timerCb();
                            // Late response after timeout must not re-fire callback
                            cb({ changedKeys: ['CS1001||Quiz||1|NEW'], allUpdates: [{ id: 1 }] });
                            return;
                        }
                        cb({ changedKeys: ['CS1001||Quiz||1|NEW'], allUpdates: [{ id: 1 }] });
                    }
                }
            }
        };
        vm.createContext(sandbox);
        vm.runInContext(fnSrc, sandbox);
        sandbox.diffAndSave([], '20263', (changed, updates) => {
            calls.push(JSON.parse(JSON.stringify({ changed: Array.from(changed), updates })));
        });
        return { calls, cleared };
    };

    const sThrow = runScenario('throw');
    assert.strictEqual(sThrow.calls.length, 1, 'throw scenario must invoke callback once');
    assert.deepStrictEqual(sThrow.calls[0], { changed: [], updates: [] });

    const sErr = runScenario('lastError');
    assert.strictEqual(sErr.calls.length, 1, 'lastError scenario must invoke callback once');
    assert.deepStrictEqual(sErr.calls[0], { changed: [], updates: [] });

    const sTimeout = runScenario('timeout');
    assert.strictEqual(sTimeout.calls.length, 1, 'timeout scenario must invoke callback once even if late response arrives');
    assert.deepStrictEqual(sTimeout.calls[0], { changed: [], updates: [] });

    const sOk = runScenario('ok');
    assert.strictEqual(sOk.calls.length, 1, 'normal scenario must invoke callback once');
    assert.strictEqual(sOk.cleared, true, 'normal scenario must clear fallback timer');
    assert.deepStrictEqual(sOk.calls[0], { changed: ['CS1001||Quiz||1|NEW'], updates: [{ id: 1 }] });
});

suite('Edge', 'background.js uses credentials:include on Flex fetches and handles LOGIN_OAUTH', () => {
    const bgJs = readRootFile('src/background/background.js');
    assert.ok(bgJs.includes("request.action === 'LOGIN_OAUTH'"), 'background.js must handle LOGIN_OAUTH');
    assert.ok(
        bgJs.includes("fetchWithTimeout('https://flexstudent.nu.edu.pk/Student/Marks', { credentials: 'include' })"),
        'checkGradesInBackground Marks fetch must include credentials with timeout'
    );
    const credMatches = bgJs.match(/credentials:\s*'include'/g) || [];
    assert.ok(credMatches.length >= 3, `expected at least 3 Flex fetch credentials:include calls, got ${credMatches.length}`);
});

suite('Edge', 'popup.js delegates LOGIN_OAUTH to background across all browsers and content.js injects #ff-edge-fonts only on Edge/Firefox', () => {
    const popupJs = readRootFile('src/popup/popup.js');
    assert.ok(popupJs.includes("action: 'LOGIN_OAUTH'"), 'popup.js must delegate LOGIN_OAUTH to background');
    assert.ok(!popupJs.includes('runInlineOAuthFlow'), 'popup.js must not duplicate inline OAuth flow');
    assert.ok(!popupJs.includes('/api/auth'), 'popup.js must not exchange OAuth tokens in the ephemeral popup');

    const contentSource = readRootFile('src/content/content.js');
    const start = contentSource.indexOf('function ensureEdgeFontsInjected()');
    const end = contentSource.indexOf('function initReFlex()');
    assert.ok(start > 0 && end > start, 'ensureEdgeFontsInjected not found in content.js');
    const fnSrc = contentSource.slice(start, end);

    const testFontInjection = (ua) => {
        const appended = [];
        const sandbox = {
            navigator: { userAgent: ua },
            document: {
                getElementById: () => null,
                createElement: (tag) => ({ tagName: tag, id: '', textContent: '' }),
                head: { appendChild: (el) => appended.push(el) }
            },
            chrome: { runtime: { getURL: (p) => `extension://test-id/${p}` } }
        };
        vm.createContext(sandbox);
        vm.runInContext(fnSrc, sandbox);
        sandbox.ensureEdgeFontsInjected();
        return appended;
    };

    assert.strictEqual(testFontInjection('Mozilla/5.0 Chrome/130.0.0.0 Safari/537.36').length, 0, 'Chrome must not inject #ff-edge-fonts');
    const edgeAppended = testFontInjection('Mozilla/5.0 Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0');
    assert.strictEqual(edgeAppended.length, 1, 'Edge must inject #ff-edge-fonts');
    assert.strictEqual(edgeAppended[0].id, 'ff-edge-fonts');
    assert.ok(edgeAppended[0].textContent.includes('extension://test-id/assets/fonts/Inter-Regular.woff2'));

    const fxAppended = testFontInjection('Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:132.0) Gecko/20100101 Firefox/132.0');
    assert.strictEqual(fxAppended.length, 1, 'Firefox must inject #ff-edge-fonts');
    assert.strictEqual(fxAppended[0].id, 'ff-edge-fonts');
});

suite('Firefox', 'offscreen.js exposes ffParseMarksHtml and guards listener outside offscreen.html', () => {
    const offJs = readRootFile('src/offscreen/offscreen.js');

    const runOffscreen = (pathname) => {
        let listeners = 0;
        const sandbox = {
            globalThis: {},
            location: { pathname },
            chrome: { runtime: { onMessage: { addListener: () => { listeners++; } } } }
        };
        sandbox.globalThis = sandbox;
        vm.createContext(sandbox);
        vm.runInContext(offJs, sandbox);
        return { listeners, hasParser: typeof sandbox.ffParseMarksHtml === 'function' };
    };

    const bgContext = runOffscreen('/_generated_background_page.html');
    assert.strictEqual(bgContext.hasParser, true, 'offscreen.js must export globalThis.ffParseMarksHtml');
    assert.strictEqual(bgContext.listeners, 0, 'offscreen.js must NOT register onMessage listener in Firefox background context');

    const offContext = runOffscreen('/src/offscreen/offscreen.html');
    assert.strictEqual(offContext.hasParser, true);
    assert.strictEqual(offContext.listeners, 1, 'offscreen.js must register onMessage listener inside offscreen.html');
});

suite('Firefox', 'background.js falls back directly to ffParseMarksHtml and ffGenerateTranscriptPdf when chrome.offscreen is undefined', async () => {
    const bgSrc = readRootFile('src/background/background.js');
    let onMessageCb = null;
    let pdfCalls = 0;
    let parseCalls = 0;
    let fetchMarksCalls = 0;
    const sandbox = {
        console, URL, URLSearchParams, TextEncoder, Uint8Array, Array, Number, Object, Promise, Set, Date, Math, JSON, String, Error, Boolean, AbortController,
        setTimeout, clearTimeout,
        self: {},
        ffParseMarksHtml: (html) => {
            parseCalls++;
            assert.ok(html.includes('Marks'));
            return { marksData: [], semesterInfo: { selectedId: '20263', selectedName: 'Fall 2026', options: [] }, studentId: 'k250557@nu.edu.pk' };
        },
        ffGenerateTranscriptPdf: (payload) => {
            pdfCalls++;
            return { success: true, dataUri: 'data:application/pdf;base64,JVBERi0=', filename: payload.userName || 'transcript' };
        },
        fetch: async () => {
            fetchMarksCalls++;
            return { ok: true, url: 'https://flexstudent.nu.edu.pk/Student/Marks', text: async () => '<html><body>Marks</body></html>' };
        },
        chrome: {
            runtime: {
                id: 'hljpjnkdjelocgcgocknamkjafgbfkfg',
                lastError: null,
                getURL: (p) => `moz-extension://uuid/${p}`,
                onInstalled: { addListener: () => {} },
                onStartup: { addListener: () => {} },
                onMessage: { addListener: (cb) => { onMessageCb = cb; } },
                setUninstallURL: () => {}
            },
            alarms: { create: () => {}, clear: () => {}, onAlarm: { addListener: () => {} } },
            storage: {
                local: { get: (k, cb) => cb({}), set: (v, cb) => cb && cb(), remove: (k, cb) => cb && cb() },
                sync: { get: (k, cb) => cb({}), set: (v, cb) => cb && cb(), remove: (k, cb) => cb && cb() }
            }
        }
    };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(bgSrc, sandbox);

    const parsed = await sandbox.parseHtmlOffscreen('<html>Marks</html>');
    assert.strictEqual(parseCalls, 1, 'parseHtmlOffscreen must invoke ffParseMarksHtml directly without chrome.offscreen');
    assert.strictEqual(parsed.studentId, 'k250557@nu.edu.pk');

    await sandbox.checkGradesInBackground();
    assert.strictEqual(fetchMarksCalls, 1);
    assert.strictEqual(parseCalls, 2);

    const pdfResp = await new Promise((resolve) => {
        onMessageCb({ action: 'GENERATE_TRANSCRIPT_PDF', payload: { sems: [], userName: 'Test' } }, { id: 'hljpjnkdjelocgcgocknamkjafgbfkfg' }, resolve);
    });
    assert.strictEqual(pdfCalls, 1, 'GENERATE_TRANSCRIPT_PDF must invoke ffGenerateTranscriptPdf directly without chrome.offscreen');
    assert.strictEqual(pdfResp.success, true);
});

suite('Firefox', 'recaptcha-themer.js handles Firefox Xray Vision cross-compartment event detail', () => {
    const recaptchaSrc = readRootFile('src/content/recaptcha-themer.js');
    const listeners = {};
    const widgetAttrs = {};
    const widget = {
        dataset: {},
        childElementCount: 0,
        setAttribute: (k, v) => { widgetAttrs[k] = v; }
    };
    const sandbox = {
        console,
        document: {
            documentElement: { classList: { contains: (c) => c === 'ff-dark' } },
            querySelectorAll: (sel) => (sel === '.g-recaptcha' ? [widget] : [])
        },
        window: {
            addEventListener: (ev, fn) => { listeners[ev] = fn; }
        }
    };
    sandbox.window.document = sandbox.document;
    vm.createContext(sandbox);
    vm.runInContext(recaptchaSrc, sandbox);

    // Simulate Firefox Xray Vision throwing when main-world script accesses e.detail
    const xrayEvent = {};
    Object.defineProperty(xrayEvent, 'detail', {
        get() { throw new Error('Permission denied to access property "isDark"'); }
    });
    listeners['ff-theme-changed'](xrayEvent);
    assert.strictEqual(widgetAttrs['data-theme'], 'dark', 'Must fall back to documentElement.classList ff-dark on Xray throw');
});

suite('RecaptchaThemer', 'Does not tear down mounted widgets on initial load and calls turnstile.remove on manual theme toggle', () => {
    const recaptchaSrc = readRootFile('src/content/recaptcha-themer.js');
    const listeners = {};
    let replaceCalls = 0;
    let removeCalls = 0;
    let renderCalls = 0;
    const widget = {
        dataset: {},
        childElementCount: 1,
        attrs: { 'data-sitekey': 'test-sitekey' },
        hasAttribute(k) { return k in this.attrs; },
        getAttribute(k) { return this.attrs[k] ?? null; },
        setAttribute(k, v) { this.attrs[k] = v; },
        cloneNode() {
            return {
                dataset: {},
                attrs: {},
                setAttribute(k, v) { this.attrs[k] = v; }
            };
        },
        parentNode: {
            replaceChild() { replaceCalls++; }
        }
    };
    const sandbox = {
        console,
        document: {
            documentElement: { classList: { contains: (c) => c === 'ff-dark' } },
            querySelectorAll: (sel) => (sel === '.g-recaptcha' ? [widget] : [])
        },
        window: {
            addEventListener: (ev, fn) => { listeners[ev] = fn; },
            grecaptcha: { render: () => { renderCalls++; return 1; } },
            turnstile: { remove: () => { removeCalls++; } }
        }
    };
    sandbox.window.document = sandbox.document;
    vm.createContext(sandbox);
    vm.runInContext(recaptchaSrc, sandbox);

    // Initial load must NOT clone/replace or double-render an already-mounted widget
    assert.strictEqual(replaceCalls, 0, 'Initial load must not replace an already-mounted widget');
    assert.strictEqual(renderCalls, 0, 'Initial load must not double-render an already-mounted widget');
    assert.strictEqual(widget.getAttribute('data-theme'), 'dark', 'Initial load should stamp data-theme="dark"');

    // Manual theme toggle MUST call turnstile.remove() before replacing/re-rendering
    listeners['ff-theme-changed']({ detail: { isDark: true } });
    assert.strictEqual(removeCalls, 1, 'Manual theme toggle must call turnstile.remove before remounting');
    assert.strictEqual(replaceCalls, 1, 'Manual theme toggle should replace widget once');
    assert.strictEqual(renderCalls, 1, 'Manual theme toggle should re-render widget once');

    // Fresh load without turnstile/grecaptcha must NOT pre-define either global on window
    const freshSandbox = {
        console,
        document: {
            documentElement: { classList: { contains: () => true } },
            querySelectorAll: () => []
        },
        window: {
            addEventListener: () => {}
        }
    };
    freshSandbox.window.document = freshSandbox.document;
    vm.createContext(freshSandbox);
    vm.runInContext(recaptchaSrc, freshSandbox);
    assert.strictEqual('turnstile' in freshSandbox.window, false, 'Must NOT pre-define window.turnstile before api.js loads');
    assert.strictEqual('grecaptcha' in freshSandbox.window, false, 'Must NOT pre-define window.grecaptcha before api.js loads');
});

suite('Firefox', 'scripts/pack.js buildFirefoxManifest produces valid Firefox MV3 manifest without modifying root', () => {
    const packPath = path.join(ROOT, 'scripts', 'pack.js');
    if (!fs.existsSync(packPath)) {
        console.log('SKIP [Firefox] scripts/pack.js is gitignored and absent in this checkout');
        return;
    }
    const { buildFirefoxManifest } = require(packPath);
    const chromeManifest = JSON.parse(readRootFile('manifest.json'));
    const fx = buildFirefoxManifest(chromeManifest);

    assert.strictEqual(fx.manifest_version, 3);
    assert.strictEqual('key' in fx, false, 'Firefox manifest must strip Chrome key');
    assert.strictEqual('minimum_chrome_version' in fx, false, 'Firefox manifest must strip minimum_chrome_version');
    assert.strictEqual(fx.permissions.includes('offscreen'), false, 'Firefox manifest must strip offscreen permission');
    assert.strictEqual('service_worker' in fx.background, false, 'Firefox manifest must not use service_worker');
    assert.deepStrictEqual(fx.background.scripts, [
        'src/offscreen/ff-pdf.js',
        'src/offscreen/offscreen.js',
        'src/background/background.js'
    ]);
    assert.strictEqual(fx.browser_specific_settings.gecko.id, 'reflex@shayanasim.dev');
    assert.strictEqual(fx.browser_specific_settings.gecko.strict_min_version, '127.0');
    assert.ok(Array.isArray(fx.browser_specific_settings.gecko.data_collection_permissions.required));
});

suite('Firefox', 'cloudflare-worker/src/worker.js allows moz-extension:// origins and Firefox allizom.org redirect URI', () => {
    const workerSrc = readRootFile('cloudflare-worker/src/worker.js');
    assert.ok(workerSrc.includes('moz-extension:\\/\\/'), 'worker.js must allow moz-extension:// origin');
    assert.ok(
        workerSrc.includes('https://4c7fd20e541415917e775a2bc5b1dd192b4d1bea.extensions.allizom.org/'),
        'worker.js must allow deterministic Firefox redirect URI for reflex@shayanasim.dev'
    );
    assert.ok(workerSrc.includes('allowedRedirectUris.has(redirect_uri)'), 'worker.js /api/auth must validate against allowedRedirectUris');
});

suite('PDF', 'Transcript PDF renders Semester Cr and Total Cr from metrics and fallback sums', () => {
    const pdfSrc = readRootFile('src/offscreen/ff-pdf.js');
    const sandbox = {
        Array, Number, Math, String, Object, RegExp, parseFloat, isNaN,
        btoa: (str) => Buffer.from(str, 'binary').toString('base64')
    };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(pdfSrc, sandbox);

    const out = sandbox.ffGenerateTranscriptPdf({
        userName: 'Test Student',
        sems: [
            {
                name: 'Fall 2025',
                sgpa: '3.69',
                cgpa: '3.69',
                semCrHrs: 18,
                cumCrHrs: 18,
                courses: [{ code: 'CS1002', name: 'PF', crhrs: '3', points: '3.00', grade: 'B', gpaText: '3.00' }]
            },
            {
                name: 'Spring 2026',
                sgpa: '3.80',
                cgpa: '3.74',
                semCrHrs: 16,
                cumCrHrs: 34,
                courses: [{ code: 'CS1004', name: 'OOP', crhrs: '3', points: '4.00', grade: 'A', gpaText: '4.00' }]
            }
        ]
    });
    assert.ok(out && out.dataUri && out.dataUri.startsWith('data:application/pdf;base64,'));
    const rawPdf = Buffer.from(out.dataUri.split(',')[1], 'base64').toString('latin1');
    assert.ok(rawPdf.includes('(Semester Cr: 18    Total Cr: 18)'), 'PDF must render Semester Cr and Total Cr for sem 1');
    assert.ok(rawPdf.includes('(Semester Cr: 16    Total Cr: 34)'), 'PDF must render Semester Cr and Total Cr for sem 2');

    // Fallback test when semCrHrs / cumCrHrs are omitted
    const fbOut = sandbox.ffGenerateTranscriptPdf({
        userName: 'Fallback Student',
        sems: [
            {
                name: 'Fall 2025',
                sgpa: '3.50',
                cgpa: '3.50',
                courses: [
                    { code: 'CS1002', name: 'PF', crhrs: '3', points: '3.50', grade: 'B+', gpaText: '3.50' },
                    { code: 'CL1002', name: 'PF Lab', crhrs: '1', points: '4.00', grade: 'A', gpaText: '4.00' }
                ]
            }
        ]
    });
    const fbRaw = Buffer.from(fbOut.dataUri.split(',')[1], 'base64').toString('latin1');
    assert.ok(fbRaw.includes('(Semester Cr: 4    Total Cr: 4)'), 'PDF must fall back to summing course credit hours');
});

suite('UI', 'Login page enables native browser autofill and styles :-webkit-autofill / :-moz-autofill', () => {
    const contentSource = readRootFile('src/content/content.js');
    const start = contentSource.indexOf('function ffEnhanceLoginAutofill()');
    const end = contentSource.indexOf('function ffInjectLoginToggle()');
    assert.ok(start > 0 && end > start, 'ffEnhanceLoginAutofill not found in content.js');

    const makeEl = (attrs = {}) => ({
        attrs: { ...attrs },
        getAttribute(k) { return this.attrs[k] ?? null; },
        setAttribute(k, v) { this.attrs[k] = String(v); }
    });
    const rollInput = makeEl({ autocomplete: 'off' });
    const passInput = makeEl({ autocomplete: 'off' });
    const form = makeEl({ autocomplete: 'off' });
    form.querySelector = (sel) => {
        if (sel.includes('type="password"')) return passInput;
        if (sel.includes('inputmask') || sel.includes('type="text"')) return rollInput;
        return null;
    };

    const sandbox = {
        Array,
        window: { location: { pathname: '/Login' } },
        document: {
            querySelectorAll: (sel) => (sel === 'form' ? [form] : [])
        }
    };
    vm.createContext(sandbox);
    vm.runInContext(contentSource.slice(start, end), sandbox);
    sandbox.ffEnhanceLoginAutofill();

    assert.strictEqual(form.getAttribute('autocomplete'), 'on');
    assert.strictEqual(rollInput.getAttribute('autocomplete'), 'username');
    assert.strictEqual(passInput.getAttribute('autocomplete'), 'current-password');

    const css = readRootFile('src/content/styles.css');
    assert.ok(css.includes('.m-login input:-webkit-autofill'), 'styles.css must style -webkit-autofill');
    assert.ok(css.includes('.m-login input:-moz-autofill'), 'styles.css must style -moz-autofill');
    assert.ok(css.includes('filter: none !important'), 'styles.css must neutralize browser autofill filter');
});

suite('LoginVault', 'background.js encrypts credentials with non-extractable AES-256-GCM key, enforces sender guards, and wipes on clear', async () => {
    const bgSrc = readRootFile('src/background/background.js');
    const storageData = {};
    const idbStores = new Map();
    const generatedKeyCalls = [];

    const makeIdbRequest = (fn) => {
        const req = { result: undefined, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
        setImmediate(() => {
            try {
                fn(req);
            } catch (e) {
                req.error = e;
                if (req.onerror) req.onerror();
            }
        });
        return req;
    };

    const mockIndexedDB = {
        open: (dbName) => {
            const req = { result: null, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
            setImmediate(() => {
                if (!idbStores.has(dbName)) idbStores.set(dbName, new Map());
                const dbMap = idbStores.get(dbName);
                const db = {
                    objectStoreNames: { contains: (n) => dbMap.has(n) },
                    createObjectStore: (n) => { if (!dbMap.has(n)) dbMap.set(n, new Map()); },
                    close: () => {},
                    transaction: (storeName) => {
                        const tx = { oncomplete: null, onerror: null, onabort: null, error: null };
                        if (!dbMap.has(storeName)) dbMap.set(storeName, new Map());
                        const storeMap = dbMap.get(storeName);
                        let ops = 0;
                        const finishCheck = () => {
                            if (ops === 0 && tx.oncomplete) tx.oncomplete();
                        };
                        tx.objectStore = () => ({
                            get: (k) => {
                                ops++;
                                return makeIdbRequest((r) => {
                                    r.result = storeMap.get(k);
                                    if (r.onsuccess) r.onsuccess();
                                    ops--;
                                    finishCheck();
                                });
                            },
                            put: (v, k) => {
                                ops++;
                                return makeIdbRequest((r) => {
                                    storeMap.set(k, v);
                                    r.result = k;
                                    if (r.onsuccess) r.onsuccess();
                                    ops--;
                                    finishCheck();
                                });
                            },
                            delete: (k) => {
                                ops++;
                                return makeIdbRequest((r) => {
                                    storeMap.delete(k);
                                    if (r.onsuccess) r.onsuccess();
                                    ops--;
                                    finishCheck();
                                });
                            }
                        });
                        return tx;
                    }
                };
                req.result = db;
                if (req.onupgradeneeded) req.onupgradeneeded();
                if (req.onsuccess) req.onsuccess();
            });
            return req;
        }
    };

    const nodeCrypto = require('crypto').webcrypto;
    const wrappedSubtle = {
        generateKey: async (algo, extractable, usages) => {
            generatedKeyCalls.push({ algo, extractable, usages });
            return nodeCrypto.subtle.generateKey(algo, extractable, usages);
        },
        encrypt: (...args) => nodeCrypto.subtle.encrypt(...args),
        decrypt: (...args) => nodeCrypto.subtle.decrypt(...args)
    };
    const mockCrypto = {
        subtle: wrappedSubtle,
        getRandomValues: (arr) => nodeCrypto.getRandomValues(arr)
    };

    let msgListener = null;
    const noop = () => {};
    const sandbox = {
        console: { log: noop, warn: noop, error: noop },
        URL,
        URLSearchParams,
        TextEncoder,
        TextDecoder,
        Uint8Array,
        Date,
        Promise,
        setTimeout,
        clearTimeout,
        btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
        atob: (s) => Buffer.from(s, 'base64').toString('binary'),
        crypto: mockCrypto,
        indexedDB: mockIndexedDB,
        self: {},
        fetch: async () => ({ ok: false }),
        chrome: {
            runtime: {
                id: 'test-ext-id',
                lastError: null,
                onInstalled: { addListener: noop },
                onStartup: { addListener: noop },
                onMessage: { addListener: (fn) => { msgListener = fn; } },
                setUninstallURL: noop,
                sendMessage: noop
            },
            alarms: { create: noop, onAlarm: { addListener: noop } },
            notifications: { create: noop },
            storage: {
                local: {
                    get: (keys, cb) => {
                        const out = {};
                        const arr = Array.isArray(keys) ? keys : (keys ? [keys] : Object.keys(storageData));
                        for (const k of arr) if (k in storageData) out[k] = storageData[k];
                        cb(out);
                    },
                    set: (obj, cb) => { Object.assign(storageData, obj); if (cb) cb(); },
                    remove: (keys, cb) => {
                        const arr = Array.isArray(keys) ? keys : [keys];
                        for (const k of arr) delete storageData[k];
                        if (cb) cb();
                    }
                },
                sync: { get: (_, cb) => cb({}), set: (_, cb) => { if (cb) cb(); } }
            }
        }
    };

    vm.createContext(sandbox);
    vm.runInContext(bgSrc, sandbox);
    assert.ok(typeof msgListener === 'function', 'background.js must register onMessage listener');

    const callBg = (request, sender) => new Promise((resolve) => {
        const ret = msgListener(request, sender, resolve);
        if (ret !== true) {
            // sync response already fired
        }
    });

    const loginSender = { id: 'test-ext-id', tab: { url: 'https://flexstudent.nu.edu.pk/Login', incognito: false } };
    const marksSender = { id: 'test-ext-id', tab: { url: 'https://flexstudent.nu.edu.pk/Student/Marks', incognito: false } };
    const incognitoLoginSender = { id: 'test-ext-id', tab: { url: 'https://flexstudent.nu.edu.pk/Login', incognito: true } };
    const popupSender = { id: 'test-ext-id', url: 'chrome-extension://test-ext-id/src/popup/popup.html' };

    // 1. Stage pending secret from /Login
    const secretPw = 'SuperSecret!2026';
    const stageRes = await callBg({ action: 'FF_LOGIN_STAGE_PENDING', roll: '25K-0557', password: secretPw }, loginSender);
    assert.strictEqual(stageRes.ok, true);
    assert.ok(storageData.ff_login_vault_pending_v1, 'Pending vault record must be created');
    assert.strictEqual(JSON.stringify(storageData).includes(secretPw), false, 'Plaintext password must NEVER appear in chrome.storage.local');
    assert.strictEqual(generatedKeyCalls.length, 1);
    assert.strictEqual(generatedKeyCalls[0].extractable, false, 'Vault CryptoKey must be non-extractable');
    assert.strictEqual(generatedKeyCalls[0].algo.name, 'AES-GCM');

    // 2. Reject stage from non-login or incognito
    const badStage = await callBg({ action: 'FF_LOGIN_STAGE_PENDING', roll: '25K-0557', password: 'abc' }, marksSender);
    assert.strictEqual(badStage.ok, false);
    const incStage = await callBg({ action: 'FF_LOGIN_STAGE_PENDING', roll: '25K-0557', password: 'abc' }, incognitoLoginSender);
    assert.strictEqual(incStage.ok, false);

    // 3. Reject commit from /Login, succeed from /Student/Marks
    const badCommit = await callBg({ action: 'FF_LOGIN_COMMIT_PENDING' }, loginSender);
    assert.strictEqual(badCommit.committed, false);
    const goodCommit = await callBg({ action: 'FF_LOGIN_COMMIT_PENDING' }, marksSender);
    assert.strictEqual(goodCommit.ok, true);
    assert.strictEqual(goodCommit.committed, true);
    assert.strictEqual(goodCommit.roll, '25K-0557');
    assert.strictEqual(storageData.ff_login_vault_pending_v1, undefined, 'Pending record must be removed after commit');
    assert.deepStrictEqual({ ...storageData.ff_remember_meta }, { enabled: true, roll: '25K-0557' });
    assert.strictEqual(JSON.stringify(storageData).includes(secretPw), false, 'Plaintext password must NEVER appear after commit');

    // 4. Get saved allowed ONLY on non-incognito /Login
    const deniedMarks = await callBg({ action: 'FF_LOGIN_GET_SAVED' }, marksSender);
    assert.strictEqual(deniedMarks.ok, false);
    assert.strictEqual(deniedMarks.hasSaved, false);
    const deniedPopup = await callBg({ action: 'FF_LOGIN_GET_SAVED' }, popupSender);
    assert.strictEqual(deniedPopup.ok, false);
    const deniedInc = await callBg({ action: 'FF_LOGIN_GET_SAVED' }, incognitoLoginSender);
    assert.strictEqual(deniedInc.ok, false);

    const allowedLogin = await callBg({ action: 'FF_LOGIN_GET_SAVED' }, loginSender);
    assert.strictEqual(allowedLogin.ok, true);
    assert.strictEqual(allowedLogin.hasSaved, true);
    assert.strictEqual(allowedLogin.roll, '25K-0557');
    assert.strictEqual(allowedLogin.password, secretPw);

    // 4b. Prefer sender.url over empty / about:blank / stale sender.tab.url (Firefox Android cold tab restore)
    for (const staleTabUrl of ['', 'about:blank', 'https://flexstudent.nu.edu.pk/Student/Marks']) {
        const androidSender = {
            id: 'test-ext-id',
            url: 'https://flexstudent.nu.edu.pk/Login',
            tab: { url: staleTabUrl, incognito: false }
        };
        const res = await callBg({ action: 'FF_LOGIN_GET_SAVED' }, androidSender);
        assert.strictEqual(res.ok, true, `sender.url /Login must succeed even when sender.tab.url is ${JSON.stringify(staleTabUrl)}`);
        assert.strictEqual(res.hasSaved, true);
        assert.strictEqual(res.roll, '25K-0557');
    }

    // 4c. Transient IndexedDB open failure must return retryable:true WITHOUT wiping saved vault
    const realOpen = mockIndexedDB.open;
    const savedVaultBeforeTransient = storageData.ff_login_vault_v1;
    mockIndexedDB.open = () => {
        const req = { result: null, error: new Error('Transient cold-start IDB error'), onupgradeneeded: null, onsuccess: null, onerror: null };
        queueMicrotask(() => req.onerror && req.onerror());
        return req;
    };
    const transientRes = await callBg({ action: 'FF_LOGIN_GET_SAVED' }, loginSender);
    mockIndexedDB.open = realOpen;
    assert.strictEqual(transientRes.ok, false);
    assert.strictEqual(transientRes.hasSaved, false);
    assert.strictEqual(transientRes.retryable, true, 'Transient IDB error must be marked retryable');
    assert.deepStrictEqual(storageData.ff_login_vault_v1, savedVaultBeforeTransient, 'Transient IDB error must NEVER wipe saved vault');
    assert.ok(storageData.ff_remember_meta && storageData.ff_remember_meta.enabled, 'Meta must survive transient IDB error');

    // Recovery after transient IDB error succeeds cleanly
    const recoveredRes = await callBg({ action: 'FF_LOGIN_GET_SAVED' }, loginSender);
    assert.strictEqual(recoveredRes.ok, true);
    assert.strictEqual(recoveredRes.hasSaved, true);
    assert.strictEqual(recoveredRes.password, secretPw);

    // 5. Clear from popup wipes storage AND IndexedDB CryptoKey
    const clearRes = await callBg({ action: 'FF_LOGIN_CLEAR_SAVED' }, popupSender);
    assert.strictEqual(clearRes.ok, true);
    assert.strictEqual(storageData.ff_login_vault_v1, undefined);
    assert.strictEqual(storageData.ff_login_vault_pending_v1, undefined);
    assert.strictEqual(storageData.ff_remember_meta, undefined);
    assert.strictEqual(idbStores.get('ff_login_vault_db').get('keys').get('aes_gcm_v1'), undefined, 'CryptoKey must be deleted on clear');

    // 6. Genuine decrypt corruption (tampered ciphertext) MUST still wipe the vault cleanly
    const badStage2 = await callBg({ action: 'FF_LOGIN_STAGE_PENDING', roll: '25K-0557', password: secretPw }, loginSender);
    assert.strictEqual(badStage2.ok, true);
    const badCommit2 = await callBg({ action: 'FF_LOGIN_COMMIT_PENDING' }, marksSender);
    assert.strictEqual(badCommit2.committed, true);
    storageData.ff_login_vault_v1 = { ...storageData.ff_login_vault_v1, ciphertext: 'AAAA' };
    const corruptRes = await callBg({ action: 'FF_LOGIN_GET_SAVED' }, loginSender);
    assert.strictEqual(corruptRes.ok, true);
    assert.strictEqual(corruptRes.hasSaved, false);
    assert.strictEqual(storageData.ff_login_vault_v1, undefined, 'Corrupt ciphertext must still wipe vault');
    assert.strictEqual(storageData.ff_remember_meta, undefined, 'Corrupt ciphertext must still clear meta');
});

suite('LoginAutoSignIn', 'Turnstile-gated 0-click auto sign-in, Inputmask recovery, loop breakers, logout wipe, and cancel guards', async () => {
    const contentSource = readRootFile('src/content/content.js');
    const start = contentSource.indexOf('// 2.55. LOGIN REMEMBER ME AUTO SIGN-IN & LOGOUT GUARD');
    const end = contentSource.indexOf('// 2.6. POST-LOGIN UPDATE ANNOUNCEMENT NOTE');
    assert.ok(start > 0 && end > start, 'Login Auto Sign-In section not found in content.js');
    const sectionSrc = contentSource.slice(start, end);

    const makeClassList = (initial = []) => {
        const s = new Set(initial);
        return {
            add: (c) => s.add(c),
            remove: (c) => s.delete(c),
            contains: (c) => s.has(c)
        };
    };

    const makeEmitter = () => {
        const listeners = new Map();
        return {
            _listeners: listeners,
            addEventListener(type, fn) {
                if (!listeners.has(type)) listeners.set(type, []);
                listeners.get(type).push(fn);
            },
            removeEventListener(type, fn) {
                const arr = listeners.get(type);
                if (!arr) return;
                const idx = arr.indexOf(fn);
                if (idx >= 0) arr.splice(idx, 1);
            },
            dispatchEvent(ev) {
                const arr = (listeners.get(ev.type) || []).slice();
                arr.forEach(fn => fn(ev));
            }
        };
    };

    const makeEl = (tag, props = {}) => {
        const em = makeEmitter();
        const el = {
            tagName: tag.toUpperCase(),
            value: '',
            checked: false,
            disabled: false,
            hidden: false,
            textContent: '',
            className: '',
            id: '',
            style: {},
            offsetParent: {},
            children: [],
            parentNode: null,
            parentElement: null,
            classList: makeClassList(props.classes || []),
            attrs: { ...(props.attrs || {}) },
            setAttribute(k, v) { this.attrs[k] = String(v); },
            getAttribute(k) { return this.attrs[k] ?? null; },
            appendChild(child) {
                child.parentNode = this;
                child.parentElement = this;
                this.children.push(child);
                return child;
            },
            insertBefore(node, ref) {
                node.parentNode = this;
                node.parentElement = this;
                const idx = this.children.indexOf(ref);
                if (idx >= 0) this.children.splice(idx, 0, node);
                else this.children.push(node);
                return node;
            },
            remove() {
                if (this.parentNode && Array.isArray(this.parentNode.children)) {
                    const idx = this.parentNode.children.indexOf(this);
                    if (idx >= 0) this.parentNode.children.splice(idx, 1);
                }
                this.parentNode = null;
            },
            closest(sel) {
                if (sel === 'label' && this._label) return this._label;
                if (sel === '.m-login__form-action' && this._actionWrap) return this._actionWrap;
                return null;
            },
            click() {
                this._clicked = (this._clicked || 0) + 1;
                this.dispatchEvent({ type: 'click', target: this, preventDefault() {} });
            },
            ...em,
            ...props
        };
        return el;
    };

    const buildHarness = ({
        pathname = '/Login',
        incognito = false,
        cloudflare = false,
        saved = { ok: true, hasSaved: true, roll: '25K-0557', password: 'pw123' },
        turnstileToken = '',
        hasErrorBanner = false,
        forgetPasswordMode = false,
        sessionInit = {},
        localInit = {}
    } = {}) => {
        const sentMessages = [];
        const sessionMap = new Map(Object.entries(sessionInit));
        const localMap = new Map(Object.entries(localInit));
        let nowMs = 1_700_000_000_000;
        let nextTimerId = 1;
        const timers = new Map();

        const formWrap = makeEl('div');
        const label = makeEl('label', { textContent: 'Remember me' });
        const rememberCb = makeEl('input', { attrs: { type: 'checkbox', name: 'RememberMe' }, _label: label });
        label.appendChild(rememberCb);
        const rollInput = makeEl('input', { value: '-', attrs: { type: 'text', id: 'm_inputmask_1' } });
        const passInput = makeEl('input', { value: '', attrs: { type: 'password' } });
        const submitBtn = makeEl('button', { id: 'm_login_signin_submit', textContent: 'Sign In', _actionWrap: formWrap });
        const turnstileInput = makeEl('input', { value: turnstileToken, attrs: { name: 'cf-turnstile-response' } });
        const errorBanner = makeEl('div', { textContent: hasErrorBanner ? 'Invalid credentials' : '' });
        const mLogin = makeEl('div', { classes: forgetPasswordMode ? ['m-login', 'm-login--forget-password'] : ['m-login'] });
        const form = makeEl('form');
        const forgetLink = makeEl('a', { id: 'm_login_forget_password', textContent: 'Forget Password ?' });
        formWrap.appendChild(submitBtn);
        form.appendChild(formWrap);

        form.querySelector = (sel) => {
            if (sel.includes('type="password"')) return passInput;
            if (sel.includes('inputmask') || sel.includes('type="text"')) return rollInput;
            if (sel.includes('remember')) return rememberCb;
            if (sel.includes('m_login_signin_submit')) return submitBtn;
            return null;
        };
        form.querySelectorAll = (sel) => {
            if (sel.includes('cf-turnstile-response')) return [turnstileInput];
            if (sel.includes('type="checkbox"')) return [rememberCb];
            return [];
        };

        const docEmitter = makeEmitter();
        const document = {
            visibilityState: 'visible',
            body: makeEl('body'),
            createElement: (tag) => makeEl(tag),
            querySelector: (sel) => {
                if (sel === '.m-login') return mLogin;
                if (sel.includes('m_login_forget_password')) return forgetLink;
                if (sel.includes('#m_aside_left')) return pathname.includes('/Login') ? null : makeEl('div');
                return null;
            },
            querySelectorAll: (sel) => {
                if (sel === 'form') return [form];
                if (sel.includes('cf-turnstile-response')) return [turnstileInput];
                if (sel.includes('.alert-danger')) return hasErrorBanner ? [errorBanner] : [];
                return [];
            },
            ...docEmitter
        };

        const sandbox = {
            Array, Object, String, Number, Boolean, Set, Map, RegExp, parseInt, isNaN,
            Date: { now: () => nowMs },
            Event: function(type) { this.type = type; },
            MutationObserver: function() { this.observe = () => {}; this.disconnect = () => {}; },
            setTimeout: (fn, ms) => { const id = nextTimerId++; timers.set(id, { fn, at: nowMs + ms, interval: 0 }); return id; },
            clearTimeout: (id) => timers.delete(id),
            setInterval: (fn, ms) => { const id = nextTimerId++; timers.set(id, { fn, at: nowMs + ms, interval: ms }); return id; },
            clearInterval: (id) => timers.delete(id),
            sessionStorage: {
                getItem: (k) => (sessionMap.has(k) ? sessionMap.get(k) : null),
                setItem: (k, v) => sessionMap.set(k, String(v)),
                removeItem: (k) => sessionMap.delete(k)
            },
            localStorage: {
                getItem: (k) => (localMap.has(k) ? localMap.get(k) : null),
                setItem: (k, v) => localMap.set(k, String(v)),
                removeItem: (k) => localMap.delete(k)
            },
            document,
            isLoginOrLoggedOutPage: () => pathname.toLowerCase().includes('/login'),
            window: {
                location: { pathname },
                ffIsCloudflareChallenge: () => cloudflare
            },
            chrome: {
                extension: { inIncognitoContext: incognito },
                runtime: {
                    lastError: null,
                    sendMessage: (payload, cb) => {
                        sentMessages.push(payload);
                        if (!cb) return;
                        if (payload.action === 'FF_LOGIN_GET_SAVED') cb(saved);
                        else cb({ ok: true });
                    }
                }
            }
        };

        vm.createContext(sandbox);
        vm.runInContext(sectionSrc, sandbox);

        const advance = (ms) => {
            const target = nowMs + ms;
            let guard = 0;
            while (guard++ < 500) {
                let soonestId = null;
                let soonest = null;
                for (const [id, t] of timers.entries()) {
                    if (t.at <= target && (!soonest || t.at < soonest.at)) {
                        soonestId = id;
                        soonest = t;
                    }
                }
                if (!soonest) break;
                nowMs = soonest.at;
                if (soonest.interval) soonest.at = nowMs + soonest.interval;
                else timers.delete(soonestId);
                soonest.fn();
            }
            nowMs = target;
        };

        return {
            sandbox, formWrap, label, rememberCb, rollInput, passInput, submitBtn,
            turnstileInput, mLogin, forgetLink, document, sentMessages, sessionMap, localMap, advance
        };
    };

    // Case 1: Waits while Turnstile token is empty, recovers from '-' mask reset, submits after token + 650ms
    {
        const h = buildHarness({ turnstileToken: '' });
        h.sandbox.window.ffInitLoginAutoSignIn();
        assert.strictEqual(h.rollInput.value, '25K-0557');
        assert.strictEqual(h.passInput.value, 'pw123');
        assert.strictEqual(h.rememberCb.checked, true);

        // Even after 2s with no Turnstile token, must NOT submit
        h.advance(2000);
        assert.strictEqual(h.submitBtn._clicked || 0, 0, 'Must never submit while Turnstile token is empty');

        // Simulate late jQuery Inputmask wiping Roll No. back to '-'
        h.rollInput.value = '-';
        h.turnstileInput.value = '0.turnstile_verified_token_1234567890';
        h.advance(300);
        assert.strictEqual(h.rollInput.value, '25K-0557', 'Must recover if Inputmask resets Roll No. to "-"');
        assert.strictEqual(h.submitBtn._clicked || 0, 0, 'Must respect 650ms countdown before clicking Sign In');

        h.advance(700);
        assert.strictEqual(h.submitBtn._clicked, 1, 'Must click Sign In once Turnstile completes and countdown finishes');
        assert.ok(h.sessionMap.has('ff_autologin_attempt'), 'Must set single-attempt latch before submit');
    }

    // Case 2: Error banner blocks auto-submit (no lockout loop)
    {
        const h = buildHarness({ hasErrorBanner: true, turnstileToken: '0.turnstile_verified_token_1234567890' });
        h.sandbox.window.ffInitLoginAutoSignIn();
        h.advance(3000);
        assert.strictEqual(h.submitBtn._clicked || 0, 0, 'Must never auto-submit when error banner is visible');
        assert.ok(h.sentMessages.some(m => m.action === 'FF_LOGIN_DISCARD_PENDING'));
    }

    // Case 3: Recent attempt latch blocks infinite reload loop
    {
        const h = buildHarness({
            turnstileToken: '0.turnstile_verified_token_1234567890',
            sessionInit: { ff_autologin_attempt: String(1_700_000_000_000 - 1000) }
        });
        h.sandbox.window.ffInitLoginAutoSignIn();
        h.advance(3000);
        assert.strictEqual(h.submitBtn._clicked || 0, 0, 'Must never auto-submit twice within attempt latch window');
    }

    // Case 4: Manual logout flag clears saved creds and unchecks Remember me
    {
        const h = buildHarness({
            turnstileToken: '0.turnstile_verified_token_1234567890',
            sessionInit: { ff_manual_logout_ts: String(1_700_000_000_000 - 1000) }
        });
        h.sandbox.window.ffInitLoginAutoSignIn();
        h.advance(3000);
        assert.strictEqual(h.rememberCb.checked, false);
        assert.strictEqual(h.submitBtn._clicked || 0, 0);
        assert.ok(h.sentMessages.some(m => m.action === 'FF_LOGIN_CLEAR_SAVED'), 'Must clear vault after manual logout');
    }

    // Case 5: User typing / Cancel / Forget Password / Unchecking Remember me cancel auto-submit
    {
        const h1 = buildHarness({ turnstileToken: '0.turnstile_verified_token_1234567890' });
        h1.sandbox.window.ffInitLoginAutoSignIn();
        h1.rollInput.dispatchEvent({ type: 'keydown' });
        h1.advance(2000);
        assert.strictEqual(h1.submitBtn._clicked || 0, 0, 'Typing must cancel auto-submit');

        const h2 = buildHarness({ turnstileToken: '0.turnstile_verified_token_1234567890' });
        h2.sandbox.window.ffInitLoginAutoSignIn();
        h2.rememberCb.checked = false;
        h2.rememberCb.dispatchEvent({ type: 'change' });
        h2.advance(2000);
        assert.strictEqual(h2.submitBtn._clicked || 0, 0, 'Unchecking Remember me must cancel auto-submit');
        assert.ok(h2.sentMessages.some(m => m.action === 'FF_LOGIN_CLEAR_SAVED'));

        const h3 = buildHarness({ turnstileToken: '0.turnstile_verified_token_1234567890', forgetPasswordMode: true });
        h3.sandbox.window.ffInitLoginAutoSignIn();
        h3.advance(2000);
        assert.strictEqual(h3.submitBtn._clicked || 0, 0, 'Forget Password view must never auto-submit');
    }

    // Case 6: Incognito and Cloudflare challenge skip completely
    {
        const hInc = buildHarness({ incognito: true, turnstileToken: '0.turnstile_verified_token_1234567890' });
        hInc.sandbox.window.ffInitLoginAutoSignIn();
        hInc.advance(2000);
        assert.strictEqual(hInc.sentMessages.length, 0, 'Incognito must never query vault');

        const hCf = buildHarness({ cloudflare: true, turnstileToken: '0.turnstile_verified_token_1234567890' });
        hCf.sandbox.window.ffInitLoginAutoSignIn();
        hCf.advance(2000);
        assert.strictEqual(hCf.sentMessages.length, 0, 'Cloudflare challenge must never query vault');
    }

    // Case 7: Authenticated portal commits pending login and clears vault on Logout click
    {
        const hAuth = buildHarness({
            pathname: '/Student/Marks',
            sessionInit: { ff_autologin_attempt: '12345' }
        });
        hAuth.sandbox.window.ffInitAuthenticatedAuthGuard();
        assert.strictEqual(hAuth.sessionMap.has('ff_autologin_attempt'), false, 'Authenticated page must clear attempt latch');
        assert.ok(hAuth.sentMessages.some(m => m.action === 'FF_LOGIN_COMMIT_PENDING'), 'Authenticated page must commit pending login');

        const logoutLink = makeEl('a', { textContent: 'Logout', attrs: { href: '/Login/Logout' } });
        logoutLink.closest = () => logoutLink;
        hAuth.document.dispatchEvent({ type: 'click', target: logoutLink });
        assert.ok(hAuth.sessionMap.has('ff_manual_logout_ts'), 'Clicking Logout must stamp ff_manual_logout_ts synchronously');
        assert.ok(hAuth.sentMessages.some(m => m.action === 'FF_LOGIN_CLEAR_SAVED'), 'Clicking Logout must clear saved vault');
    }

    // Case 8: CSS & PRIVACY.md checks
    const css = readRootFile('src/content/styles.css');
    assert.ok(css.includes('.ff-autologin-status'), 'styles.css must style .ff-autologin-status');
    assert.ok(css.includes('.ff-remember-hint'), 'styles.css must style .ff-remember-hint');
    assert.ok(css.includes('#ff-autologin-status'), 'styles.css must suppress #ff-autologin-status in print');
    const privacy = readRootFile('PRIVACY.md');
    assert.ok(privacy.includes('AES-256-GCM') && privacy.includes('non-extractable'), 'PRIVACY.md must disclose local AES-256-GCM Auto Sign-In vault');

    // Case 9: MutationObserver self-mutation non-loop & idempotent showStatus()
    {
        const h = buildHarness({ turnstileToken: '' });
        let moCallback = null;
        let moOptions = null;
        let statusBuilds = 0;
        let observerCalls = 0;

        const origCreate = h.document.createElement;
        h.document.createElement = (tag) => {
            const el = origCreate(tag);
            const origAppend = el.appendChild.bind(el);
            el.appendChild = (child) => {
                const res = origAppend(child);
                if (el.id === 'ff-autologin-status' && child.className === 'ff-autologin-dot') {
                    statusBuilds++;
                }
                if (moCallback) {
                    observerCalls++;
                    if (observerCalls > 50) throw new Error('Runaway MutationObserver loop detected');
                    const targetNode = {
                        nodeType: 1,
                        id: el.id,
                        closest: (sel) => (el.id === 'ff-autologin-status' && sel.includes('#ff-autologin-status') ? el : null)
                    };
                    moCallback([{ target: targetNode, addedNodes: [{ nodeType: 1, id: child.id || '' }], removedNodes: [] }]);
                }
                return res;
            };
            return el;
        };

        h.sandbox.MutationObserver = function(cb) {
            this.observe = (_target, opts) => { moCallback = cb; moOptions = opts; };
            this.disconnect = () => { moCallback = null; };
        };

        h.sandbox.window.ffInitLoginAutoSignIn();
        assert.ok(moOptions && !moOptions.attributes, 'MutationObserver must NOT observe attributes');
        assert.strictEqual(statusBuilds, 1, 'Status pill must be built exactly once initially');

        // Advance 2s while Turnstile is still waiting — status pill must NOT rebuild repeatedly
        h.advance(2000);
        assert.strictEqual(statusBuilds, 1, 'Status pill must stay idempotent while Turnstile is waiting');
        assert.strictEqual(h.submitBtn._clicked || 0, 0, 'Must still wait for Turnstile token');

        // Once Turnstile populates, status updates once to "Signing in..." and submits after 650ms
        h.turnstileInput.value = '0.turnstile_verified_token_1234567890';
        h.advance(300);
        assert.strictEqual(statusBuilds, 2, 'Status pill should update once when transitioning to Signing in');
        h.advance(700);
        assert.strictEqual(h.submitBtn._clicked, 1, 'Must click Sign In cleanly after Turnstile completes');
    }

    // Case 10: isAutoSubmitting resets in finally, prechecked Remember me unchecks on different Roll No., and hidden->visible resets 90s timer
    {
        // 10a: AJAX failure recovery (isAutoSubmitting reset)
        const h1 = buildHarness({ turnstileToken: '0.turnstile_verified_token_1234567890' });
        h1.sandbox.window.ffInitLoginAutoSignIn();
        h1.advance(700);
        assert.strictEqual(h1.submitBtn._clicked, 1);

        // User stays on /Login (AJAX error), updates password for same Roll No., clicks Sign In manually
        h1.passInput.value = 'newPw456';
        h1.passInput.dispatchEvent({ type: 'input', target: h1.passInput });
        assert.strictEqual(h1.rememberCb.checked, true, 'Same Roll No. password edit must keep Remember me checked');
        h1.submitBtn.click();
        const staged = h1.sentMessages.find(m => m.action === 'FF_LOGIN_STAGE_PENDING');
        assert.ok(staged, 'Manual Sign In after auto-submit AJAX error must stage pending credentials');
        assert.strictEqual(staged.roll, '25K-0557');
        assert.strictEqual(staged.password, 'newPw456');

        // 10b: Different Roll No. unchecks ReFlex-prechecked Remember me so friend's password isn't captured
        const h2 = buildHarness({ turnstileToken: '' });
        h2.sandbox.window.ffInitLoginAutoSignIn();
        assert.strictEqual(h2.rememberCb.checked, true);
        h2.rollInput.value = '24K-9999';
        h2.rollInput.dispatchEvent({ type: 'input', target: h2.rollInput });
        assert.strictEqual(h2.rememberCb.checked, false, 'Typing a different Roll No. must uncheck pre-checked Remember me');
        h2.passInput.value = 'friendPw';
        h2.submitBtn.click();
        assert.strictEqual(h2.sentMessages.some(m => m.action === 'FF_LOGIN_STAGE_PENDING'), false, 'Friend password must NOT be staged silently');

        // 10c: Background tab > 90s resets mountTs when tab becomes visible
        const h3 = buildHarness({ turnstileToken: '0.turnstile_verified_token_1234567890' });
        h3.document.visibilityState = 'hidden';
        h3.sandbox.window.ffInitLoginAutoSignIn();
        h3.advance(120000);
        assert.strictEqual(h3.submitBtn._clicked || 0, 0, 'Hidden tab must not submit');
        h3.document.visibilityState = 'visible';
        h3.document.dispatchEvent({ type: 'visibilitychange' });
        h3.advance(700);
        assert.strictEqual(h3.submitBtn._clicked, 1, 'Returning to background /Login tab after >90s must reset wait timer and auto-sign in');
    }

    // Case 11: isTrusted guard, setvalue/blur Inputmask sync, window.load wait, and 8s bounce-loop protection
    {
        // 11a: Synthetic Inputmask events (isTrusted: false) must NOT cancel auto sign-in; trusted user edits MUST cancel
        const h1 = buildHarness({ turnstileToken: '0.turnstile_verified_token_1234567890' });
        const dispatchedEvents = [];
        const origDispatch = h1.rollInput.dispatchEvent.bind(h1.rollInput);
        h1.rollInput.dispatchEvent = (ev) => {
            dispatchedEvents.push(ev.type);
            return origDispatch(ev);
        };
        h1.sandbox.window.ffInitLoginAutoSignIn();
        assert.ok(dispatchedEvents.includes('setvalue'), 'ffSetLoginInputValue must dispatch setvalue for jQuery Inputmask');
        assert.ok(dispatchedEvents.includes('blur'), 'ffSetLoginInputValue must dispatch blur for validation');

        h1.rollInput.dispatchEvent({ type: 'input', isTrusted: false, target: h1.rollInput });
        h1.advance(700);
        assert.strictEqual(h1.submitBtn._clicked, 1, 'Synthetic isTrusted=false input event must NOT cancel auto sign-in');

        const h1b = buildHarness({ turnstileToken: '0.turnstile_verified_token_1234567890' });
        h1b.sandbox.window.ffInitLoginAutoSignIn();
        h1b.rollInput.dispatchEvent({ type: 'input', isTrusted: true, target: h1b.rollInput });
        h1b.advance(700);
        assert.strictEqual(h1b.submitBtn._clicked || 0, 0, 'Trusted user edit (isTrusted=true) MUST cancel auto sign-in');

        // 11b: When document.readyState === 'interactive', wait for window 'load' + 120ms before filling
        const h2 = buildHarness({ turnstileToken: '0.turnstile_verified_token_1234567890' });
        const winEmitter = makeEmitter();
        Object.assign(h2.sandbox.window, winEmitter);
        h2.document.readyState = 'interactive';
        h2.sandbox.window.ffInitLoginAutoSignIn();
        assert.strictEqual(h2.rollInput.value, '-', 'Must wait for window load before filling Roll No.');
        h2.sandbox.window.dispatchEvent({ type: 'load' });
        h2.advance(100);
        assert.strictEqual(h2.rollInput.value, '-', 'Must wait 120ms after window load for Inputmask settle');
        h2.advance(50);
        assert.strictEqual(h2.rollInput.value, '25K-0557', 'Must fill Roll No. after window load + 120ms');
        h2.advance(700);
        assert.strictEqual(h2.submitBtn._clicked, 1, 'Must click Sign In after Turnstile + countdown');

        // 11c: Bounce-loop protection keeps ff_autologin_attempt alive for 8s on authenticated pages
        const now = 1_700_000_000_000;
        const h3 = buildHarness({
            pathname: '/Student/Transcript',
            sessionInit: { ff_autologin_attempt: String(now - 1500) }
        });
        h3.sandbox.window.ffInitAuthenticatedAuthGuard();
        assert.ok(h3.sessionMap.has('ff_autologin_attempt'), 'Must keep attempt latch during first 8s to prevent redirect-bounce loops');
        h3.advance(6400);
        assert.ok(h3.sessionMap.has('ff_autologin_attempt'), 'Attempt latch must remain until full 8s elapsed');
        h3.advance(200);
        assert.strictEqual(h3.sessionMap.has('ff_autologin_attempt'), false, 'Attempt latch must clear once 8s stable on authenticated page');
    }

    // Case 12: Firefox Android cold-start retries on FF_LOGIN_GET_SAVED (and aborts if user types)
    {
        // 12a: Fails twice (cold-start lastError, then retryable:true), succeeds on 3rd attempt
        const hRetry = buildHarness({ turnstileToken: '0.turnstile_verified_token_1234567890' });
        let getCalls = 0;
        hRetry.sandbox.chrome.runtime.sendMessage = (payload, cb) => {
            hRetry.sentMessages.push(payload);
            if (!cb) return;
            if (payload.action === 'FF_LOGIN_GET_SAVED') {
                getCalls++;
                if (getCalls === 1) {
                    hRetry.sandbox.chrome.runtime.lastError = { message: 'Receiving end does not exist' };
                    cb(undefined);
                    hRetry.sandbox.chrome.runtime.lastError = null;
                } else if (getCalls === 2) {
                    cb({ ok: false, hasSaved: false, retryable: true });
                } else {
                    cb({ ok: true, hasSaved: true, roll: '25K-0557', password: 'pw123' });
                }
            } else {
                cb({ ok: true });
            }
        };
        hRetry.sandbox.window.ffInitLoginAutoSignIn();
        assert.strictEqual(getCalls, 1, 'Initial cold-start attempt must fire immediately');
        hRetry.advance(260);
        assert.strictEqual(getCalls, 2, 'Second attempt must fire after 250ms');
        hRetry.advance(620);
        assert.strictEqual(getCalls, 3, 'Third attempt must fire after 600ms');
        assert.strictEqual(hRetry.rollInput.value, '25K-0557', 'Must auto-fill once background wakes up');
        hRetry.advance(700);
        assert.strictEqual(hRetry.submitBtn._clicked, 1, 'Must auto sign-in after cold-start recovery');

        // 12b: Manual typing during pending retry cancels further retries and keeps user input
        const hType = buildHarness({ turnstileToken: '0.turnstile_verified_token_1234567890' });
        let typeGetCalls = 0;
        hType.sandbox.chrome.runtime.sendMessage = (payload, cb) => {
            if (!cb) return;
            if (payload.action === 'FF_LOGIN_GET_SAVED') {
                typeGetCalls++;
                cb({ ok: false, hasSaved: false, retryable: true });
            } else {
                cb({ ok: true });
            }
        };
        hType.sandbox.window.ffInitLoginAutoSignIn();
        assert.strictEqual(typeGetCalls, 1);
        hType.rollInput.value = '25K-9999';
        hType.rollInput.dispatchEvent({ type: 'input', isTrusted: true, target: hType.rollInput });
        hType.advance(5000);
        assert.strictEqual(typeGetCalls, 1, 'Manual typing during cold-start retry must stop all retries immediately');
        assert.strictEqual(hType.rollInput.value, '25K-9999', 'User input must never be overwritten');
    }
});

suite('Firefox', 'ff-preload.js adds ff-firefox only on Firefox UA and styles.css scopes mobile rules to html.ff-firefox', () => {
    const preloadSrc = readRootFile('src/content/ff-preload.js');
    const runPreload = (ua) => {
        const classes = new Set();
        const sandbox = {
            navigator: { userAgent: ua },
            location: { pathname: '/Student/Marks', href: 'https://flexstudent.nu.edu.pk/Student/Marks', hash: '' },
            localStorage: { getItem: () => null },
            document: {
                documentElement: {
                    classList: {
                        add: (c) => classes.add(c),
                        contains: (c) => classes.has(c)
                    }
                }
            }
        };
        vm.createContext(sandbox);
        vm.runInContext(preloadSrc, sandbox);
        return classes;
    };

    const chromeClasses = runPreload('Mozilla/5.0 Chrome/130.0.0.0 Safari/537.36');
    assert.strictEqual(chromeClasses.has('ff-firefox'), false, 'Chrome must NOT get ff-firefox class');

    const fxClasses = runPreload('Mozilla/5.0 (Android 14; Mobile; rv:132.0) Gecko/132.0 Firefox/132.0');
    assert.strictEqual(fxClasses.has('ff-firefox'), true, 'Firefox must get ff-firefox class');

    const css = readRootFile('src/content/styles.css');
    const fxBlockIdx = css.indexOf('/* ── Firefox Mobile Layout & Header Fixes');
    assert.ok(fxBlockIdx > 0, 'Firefox mobile CSS block must exist');
    const fxCss = css.slice(fxBlockIdx);
    assert.ok(fxCss.includes('html.ff-firefox:is(.ff-enabled, .ff-dark).ff-fx-mobile-mounted #m_aside_header_topbar_mobile_toggle'), 'Must gate header toggle hiding on ff-fx-mobile-mounted');
    assert.ok(fxCss.includes('html.ff-firefox.ff-enabled #ff-root .ff-course-tabs'), 'Must scope course tabs fix to html.ff-firefox');
    assert.ok(fxCss.includes('html.ff-firefox:is(.ff-enabled, .ff-dark) .m-body'), 'Must scope body top clearance to html.ff-firefox');
});

suite('Firefox', 'ffMountFirefoxMobileHeader mounts nav into hamburger parent on mobile Firefox and restores on desktop', () => {
    const contentSource = readRootFile('src/content/content.js');
    const start = contentSource.indexOf('let _ffMobileHeaderResizeBound = false;');
    const end = contentSource.indexOf('function ffInjectTopbarToggle()');
    assert.ok(start > 0 && end > start, 'ffMountFirefoxMobileHeader not found in content.js');

    const makeClassList = () => {
        const set = new Set();
        return {
            add: (c) => set.add(c),
            remove: (c) => set.delete(c),
            contains: (c) => set.has(c)
        };
    };
    const makeContainer = () => ({
        children: [],
        isConnected: true,
        insertBefore(node, ref) {
            if (node.parentNode) {
                const idx = node.parentNode.children.indexOf(node);
                if (idx !== -1) node.parentNode.children.splice(idx, 1);
            }
            node.parentNode = this;
            const refIdx = ref ? this.children.indexOf(ref) : -1;
            if (refIdx === -1) this.children.push(node);
            else this.children.splice(refIdx, 0, node);
            this.children.forEach((c, i) => { c.nextSibling = this.children[i + 1] || null; });
        }
    });

    const topbar = makeContainer();
    const tools = makeContainer();
    const hamburger = { id: 'm_aside_left_offcanvas_toggle', parentElement: tools, parentNode: tools, nextSibling: null };
    tools.children.push(hamburger);
    const nav = { classList: makeClassList(), parentNode: topbar, nextSibling: null };
    topbar.children.push(nav);
    const docRoot = { classList: makeClassList() };
    docRoot.classList.add('ff-enabled');

    const sandbox = {
        navigator: { userAgent: 'Mozilla/5.0 (Android 14; Mobile; rv:132.0) Gecko/132.0 Firefox/132.0' },
        window: { innerWidth: 412, addEventListener: () => {} },
        document: {
            documentElement: docRoot,
            getElementById: (id) => (id === 'm_aside_left_offcanvas_toggle' ? hamburger : (id === 'ff-topbar-controls' ? { parentElement: nav } : null)),
            querySelector: () => null
        }
    };
    vm.createContext(sandbox);
    vm.runInContext(contentSource.slice(start, end), sandbox);

    sandbox.ffMountFirefoxMobileHeader(nav);
    assert.strictEqual(nav.parentNode, tools, 'Must move nav into hamburger parent even without .m-brand__tools');
    assert.strictEqual(tools.children[0], nav, 'nav must be placed before hamburger');
    assert.strictEqual(nav.classList.contains('ff-fx-mobile-nav'), true);
    assert.strictEqual(docRoot.classList.contains('ff-fx-mobile-mounted'), true);

    sandbox.window.innerWidth = 1280;
    sandbox.ffMountFirefoxMobileHeader(nav);
    assert.strictEqual(nav.parentNode, topbar, 'Must restore nav to topbar on desktop width');
    assert.strictEqual(nav.classList.contains('ff-fx-mobile-nav'), false);
    assert.strictEqual(docRoot.classList.contains('ff-fx-mobile-mounted'), false);

    // ReFlex OFF + Light Mode on mobile must also restore nav to native topbar
    sandbox.window.innerWidth = 412;
    sandbox.ffMountFirefoxMobileHeader(nav);
    assert.strictEqual(nav.parentNode, tools);
    docRoot.classList.remove('ff-enabled');
    docRoot.classList.remove('ff-dark');
    sandbox.ffMountFirefoxMobileHeader(nav);
    assert.strictEqual(nav.parentNode, topbar, 'ReFlex OFF + Light Mode must restore nav to native topbar');
    assert.strictEqual(docRoot.classList.contains('ff-fx-mobile-mounted'), false);
});

suite('UI', 'Custom portal loader styles #overlay23 frosted orbit pill + top bar without forcing display', () => {
    const css = readRootFile('src/content/styles.css');

    // Core selectors & keyframes exist
    assert.ok(/html\.ff-enabled\s+#overlay23[\s\S]*?backdrop-filter:\s*blur\(/.test(css), 'Missing #overlay23 frosted backdrop');
    assert.ok(/html\.ff-dark\s+#overlay23\s*\{/.test(css), 'Missing dark mode #overlay23 backdrop');
    assert.ok(/#overlay23::before/.test(css) && /#overlay23::after/.test(css), 'Missing sweeping top bar pseudo-elements');
    assert.ok(/#overlay23\s+\.loader-box/.test(css), 'Missing #overlay23 .loader-box pill styling');
    assert.ok(/#overlay23\s+\.loader-box::before/.test(css), 'Missing orbit ring spinner pseudo-element');
    assert.ok(/@keyframes\s+ff-loader-spin/.test(css), 'Missing ff-loader-spin keyframes');
    assert.ok(/@keyframes\s+ff-loader-topsweep/.test(css), 'Missing ff-loader-topsweep keyframes');

    // Native gif and line breaks are hidden inside the pill
    assert.ok(/#overlay23\s+\.loader-box\s+img/.test(css) && /#overlay23\s+\.loader-box\s+br/.test(css), 'Must hide native Loader.gif and <br>');

    // Harmonized blockUI rules exist
    assert.ok(/\.blockUI\.blockOverlay/.test(css), 'Missing harmonized .blockUI.blockOverlay');
    assert.ok(/\.blockUI\.blockMsg/.test(css) && /\.blockUI\.blockPage/.test(css), 'Missing harmonized .blockUI.blockMsg/.blockPage');

    // Animation curves & GPU-composited top sweep (must stay animated even under prefers-reduced-motion)
    assert.ok(/#overlay23\s+\.loader-box::before[\s\S]*?cubic-bezier\(0\.55,\s*0\.15,\s*0\.45,\s*0\.85\)/.test(css), 'Orbit ring must use eased cubic-bezier spin curve');
    assert.ok(/@keyframes\s+ff-loader-topsweep\s*\{[\s\S]*?translate3d\(-100%,\s*0,\s*0\)[\s\S]*?translate3d\(100vw,\s*0,\s*0\)/.test(css), 'Top sweep must use GPU translate3d');
    assert.ok(!/@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*?#overlay23::after[\s\S]*?animation:\s*none/.test(css), 'Must not freeze #overlay23::after under prefers-reduced-motion');
    assert.ok(/@media\s+print\s*\{[\s\S]*?#overlay23,\s*\.blockUI\s*\{\s*display:\s*none\s*!important;/.test(css), 'Missing print suppression for #overlay23 and .blockUI');

    // Critical safety invariant: never override #overlay23 display outside @media print
    const overlayBlocks = [...css.matchAll(/#overlay23\s*\{([^}]*)\}/g)];
    assert.ok(overlayBlocks.length >= 2, 'Expected light and dark #overlay23 blocks');
    for (const m of overlayBlocks) {
        assert.ok(!/display\s*:\s*(flex|block|inline-flex)\b/i.test(m[1]), 'Must never force display flex/block on #overlay23');
    }
});

suite('Archive', 'Compact codec round-trip fidelity, Grand Total preservation, and >55% space savings', () => {
    const h = createBgSandbox({});
    const { packMarksSemester, unpackMarksSemester } = h.sandbox;
    const sample = [
        {
            courseName: 'CS1002 - Programming Fundamentals',
            grandTotal: { totalMarks: 100, obtainedMarks: 84.5, classAverage: 67.2, min: 18, max: 97, stdDev: 13.4 },
            categories: [
                {
                    name: 'Quiz',
                    givenWeightage: 10,
                    givenObtained: 8.5,
                    items: [
                        { label: 'Quiz #1', weight: 2.5, obtained: 9, total: 10, avg: 7.2, min: '0', max: '10' },
                        { label: 'Quiz #2', weight: 2.5, obtained: null, total: 10, avg: 6.5, min: null, max: null },
                        { label: 'Quiz #3', weight: 2.5, obtained: 10, total: 10, avg: 8.1, min: '2', max: '10' },
                        { label: 'Quiz #4', weight: 2.5, obtained: 8, total: 10, avg: 7.0, min: '1', max: '10' }
                    ]
                },
                {
                    name: 'Assignment',
                    givenWeightage: 15,
                    items: [
                        { label: 'Assignment #1', weight: 5, obtained: 95, total: 100, avg: 76.4, min: '0', max: '100' },
                        { label: 'Assignment #2', weight: 5, obtained: 88, total: 100, avg: 70.2, min: '10', max: '100' },
                        { label: 'Assignment #3', weight: 5, obtained: 92, total: 100, avg: 74.0, min: '5', max: '100' }
                    ]
                }
            ]
        },
        {
            courseName: 'MT1003 - Calculus and Analytical Geometry',
            grandTotal: { totalMarks: 100, obtainedMarks: 79.0, classAverage: 61.5, min: 14, max: 95, stdDev: 15.1 },
            categories: [
                {
                    name: 'Sessional-I',
                    givenWeightage: 15,
                    givenObtained: 12,
                    items: [
                        { label: 'Sessional-I #1', weight: 15, obtained: 24, total: 30, avg: 18.2, min: '3', max: '29' }
                    ]
                },
                {
                    name: 'Final Exam',
                    givenWeightage: 50,
                    items: [
                        { label: 'Final Exam #1', weight: 50, obtained: 40, total: 50, avg: 31.1, min: '5', max: '48' }
                    ]
                }
            ]
        }
    ];

    const packed = packMarksSemester(sample, 'Fall 2025', '20253');
    assert.ok(packed && packed.n === 'Fall 2025' && packed.o === 20253, 'Packed record metadata mismatch');
    const unpacked = unpackMarksSemester(packed);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(unpacked)), sample, 'Pack/unpack round-trip must be 100% lossless');

    // Space savings check
    const rawBytes = Buffer.byteLength(JSON.stringify(sample), 'utf8');
    const packedBytes = Buffer.byteLength(JSON.stringify(packed), 'utf8');
    const savingsPct = ((rawBytes - packedBytes) / rawBytes) * 100;
    assert.ok(savingsPct > 55, `Expected >55% byte savings, got ${savingsPct.toFixed(1)}% (${packedBytes}/${rawBytes})`);

    // Grand Total preservation when incoming background fetch lacks lazy-loaded grandTotal
    const withoutGt = sample.map(c => ({ courseName: c.courseName, categories: c.categories }));
    const repacked = packMarksSemester(withoutGt, '20253', '20253', packed);
    assert.strictEqual(repacked.n, 'Fall 2025', 'Must preserve human-readable name when semName falls back to semId');
    assert.deepStrictEqual(
        JSON.parse(JSON.stringify(unpackMarksSemester(repacked)[0].grandTotal)),
        sample[0].grandTotal,
        'Must preserve previously archived grandTotal when incoming lacks it'
    );
});

suite('Archive', 'Per-student isolation, roll/email alias adoption, empty guard, and one-time backfill probedEmpty', async () => {
    const fetchCalls = [];
    let onMessageListener = null;
    const localStore = { ff_schema_version: 4, ff_active_student_id: '25K-0557' };
    const syncStore = {};
    const makeArea = (store) => ({
        get: (keys, cb) => {
            if (keys === null) { cb({ ...store }); return; }
            const out = {};
            const list = Array.isArray(keys) ? keys : [keys];
            list.forEach(k => { if (k in store) out[k] = store[k]; });
            cb(out);
        },
        set: (obj, cb) => { Object.assign(store, obj); if (cb) cb(); },
        remove: (keys, cb) => { (Array.isArray(keys) ? keys : [keys]).forEach(k => delete store[k]); if (cb) cb(); }
    });

    const sandbox = {
        chrome: {
            runtime: {
                lastError: null,
                getURL: (p) => `chrome-extension://test/${p}`,
                onInstalled: { addListener: () => {} },
                onStartup: { addListener: () => {} },
                onMessage: { addListener: (fn) => { onMessageListener = fn; } }
            },
            alarms: { create: () => {}, onAlarm: { addListener: () => {} } },
            tabs: { query: (_q, cb) => cb([]), sendMessage: () => Promise.resolve() },
            storage: { local: makeArea(localStore), sync: makeArea(syncStore) }
        },
        ffParseMarksHtml: (html) => {
            if (html.includes('HAS_MARKS_20253')) {
                return {
                    marksData: [{ courseName: 'CS1002 - PF', categories: [{ name: 'Quiz', items: [{ label: 'Q1', weight: 5, obtained: 4, total: 5, avg: 3, min: '0', max: '5' }] }] }],
                    studentId: 'k250557@nu.edu.pk'
                };
            }
            return { marksData: [], studentId: 'k250557@nu.edu.pk' };
        },
        TextEncoder, URL, URLSearchParams, Promise, Set, Map, Array, Object, Date, JSON,
        Number, String, Boolean, Math, Error, setTimeout: (fn) => { fn(); return 0; }, clearTimeout: () => {}, console,
        AbortController: class { constructor() { this.signal = {}; } abort() {} },
        fetch: async (_url, opts) => {
            const body = String(opts?.body || '');
            fetchCalls.push(body);
            if (body.includes('SemId=20253')) return { ok: true, url: 'https://flexstudent.nu.edu.pk/Student/StudentMarks', text: async () => '<div id="m_header">HAS_MARKS_20253</div>' };
            if (body.includes('SemId=20243')) return { ok: true, url: 'https://flexstudent.nu.edu.pk/Student/StudentMarks', text: async () => '<div id="m_header">No record found</div>' };
            if (body.includes('SemId=20262')) return { ok: true, url: 'https://flexstudent.nu.edu.pk/Student/StudentMarks', text: async () => '<div id="m_header">No record found</div>' };
            return { ok: true, url: 'https://flexstudent.nu.edu.pk/Student/StudentMarks', text: async () => '<div id="m_header">No record found</div>' };
        }
    };
    sandbox.self = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(readRootFile('src/background/background.js'), sandbox);

    const diffAsync = (marks, semId, semName, sid) => new Promise(res => {
        sandbox._robustDiffAndSave(marks, semId, semName, sid, (_c, _u, _h, archList) => res(archList));
    });

    // Save under roll number 25K-0557
    await diffAsync(makeCourse('CS2001 - DS', [{ label: '1', obtained: 8, total: 10 }]), '20263', 'Fall 2026', '25K-0557');
    // Save empty marks — must NOT wipe 20263
    await diffAsync([], '20263', 'Fall 2026', 'k250557@nu.edu.pk');
    // Verify canonical alias bucket k250557 holds 20263
    assert.ok(localStore.ff_marks_archive.k250557.semesters['20263'], 'Roll and email must resolve to canonical k250557 bucket');
    assert.strictEqual(localStore.ff_marks_archive['25K-0557'], undefined, 'No duplicate non-canonical bucket should exist');

    // Different student 25K-9999 must be strictly isolated
    await diffAsync(makeCourse('EE1001 - Circuits', [{ label: '1', obtained: 5, total: 10 }]), '20261', 'Spring 2026', '25K-9999');
    assert.ok(localStore.ff_marks_archive.k259999, 'Second student must get isolated canonical k259999 bucket');
    assert.strictEqual(localStore.ff_marks_archive.k250557.semesters['20261'], undefined, 'Student B semester must never leak into Student A');

    // Verify BACKFILL_SEMESTER_ARCHIVE recovers Fall 2025 (20253), records 20243 in probedEmpty, skips live 20262 from probedEmpty
    const sendMsg = (req) => new Promise(resolve => onMessageListener(req, { tab: { id: 1 } }, resolve));
    const bf1 = await sendMsg({
        action: 'BACKFILL_SEMESTER_ARCHIVE',
        studentId: 'k250557@nu.edu.pk',
        activeSemId: '20263',
        liveOptions: [
            { id: '20263', name: 'Fall 2026' },
            { id: '20262', name: 'Summer 2026' }
        ],
        transcriptSemesterNames: ['Fall 2025', 'Fall 2024']
    });
    assert.strictEqual(bf1.addedAny, true, 'Backfill must recover Fall 2025');
    assert.ok(localStore.ff_marks_archive.k250557.semesters['20253'], 'Fall 2025 (20253) must be archived');
    assert.ok(localStore.ff_marks_archive.k250557.probedEmpty.includes('20243'), 'Empty historical 20243 must be recorded in probedEmpty');
    assert.ok(!localStore.ff_marks_archive.k250557.probedEmpty.includes('20262'), 'Live option 20262 must never be added to probedEmpty');

    // Second backfill must NOT re-probe 20243 or 20253
    fetchCalls.length = 0;
    const bf2 = await sendMsg({
        action: 'BACKFILL_SEMESTER_ARCHIVE',
        studentId: 'k250557@nu.edu.pk',
        activeSemId: '20263',
        liveOptions: [
            { id: '20263', name: 'Fall 2026' },
            { id: '20262', name: 'Summer 2026' }
        ],
        transcriptSemesterNames: ['Fall 2025', 'Fall 2024']
    });
    assert.ok(!fetchCalls.some(b => b.includes('SemId=20243')), 'probedEmpty 20243 must not be re-fetched');
    assert.ok(!fetchCalls.some(b => b.includes('SemId=20253')), 'Archived 20253 must not be re-fetched');
    assert.ok(Array.isArray(bf2.archivedSemesters) && bf2.archivedSemesters.some(s => s.id === '20253'), 'Backfill must return existing archivedSemesters even when nothing new was added');
});

suite('Archive', 'Silent-fallback protection, fresh-bucket probedEmpty, and sync archived_only guard', async () => {
    let onMessageListener = null;
    const localStore = { ff_schema_version: 4, ff_active_student_id: 'k250557@nu.edu.pk' };
    const syncStore = {};
    const makeArea = (store) => ({
        get: (keys, cb) => {
            const out = {};
            if (keys === null) { Object.assign(out, store); }
            else { (Array.isArray(keys) ? keys : [keys]).forEach(k => { if (k in store) out[k] = store[k]; }); }
            if (typeof cb === 'function') { cb(out); return; }
            return Promise.resolve(out);
        },
        set: (obj, cb) => { Object.assign(store, obj); if (cb) cb(); },
        remove: (keys, cb) => { (Array.isArray(keys) ? keys : [keys]).forEach(k => delete store[k]); if (cb) cb(); }
    });

    const liveCourseNoGt = { courseName: 'CS2001 - DS', categories: [{ name: 'Quiz', items: [{ label: 'Q1', weight: 5, obtained: 8, total: 10, avg: 6, min: '1', max: '10' }] }] };
    const liveCourseWithGt = { ...liveCourseNoGt, grandTotal: { totalMarks: 100, obtainedMarks: 80, classAverage: 60, min: 10, max: 95, stdDev: 12 } };
    const oldUniqueCourse = { courseName: 'CS1002 - PF', categories: [{ name: 'Quiz', items: [{ label: 'Q1', weight: 5, obtained: 9, total: 10, avg: 7, min: '2', max: '10' }] }] };

    const sandbox = {
        chrome: {
            runtime: {
                lastError: null,
                getURL: (p) => `chrome-extension://test/${p}`,
                onInstalled: { addListener: () => {} },
                onStartup: { addListener: () => {} },
                onMessage: { addListener: (fn) => { onMessageListener = fn; } }
            },
            alarms: { create: () => {}, onAlarm: { addListener: () => {} } },
            tabs: { query: (_q, cb) => cb([]), sendMessage: () => Promise.resolve() },
            storage: { local: makeArea(localStore), sync: makeArea(syncStore) }
        },
        ffParseMarksHtml: (html) => {
            if (html.includes('DUP_LIVE')) {
                return { marksData: [liveCourseNoGt], semesterInfo: { options: [{ id: '20263', name: 'Fall 2026' }] }, studentId: 'k250557@nu.edu.pk' };
            }
            if (html.includes('EXPLICIT_MISMATCH')) {
                return { marksData: [oldUniqueCourse], semesterInfo: { options: [{ id: '20263', name: 'Fall 2026' }] }, studentId: 'k250557@nu.edu.pk' };
            }
            return { marksData: [], semesterInfo: { options: [{ id: '20263', name: 'Fall 2026' }] }, studentId: 'k250557@nu.edu.pk' };
        },
        TextEncoder, URL, URLSearchParams, Promise, Set, Map, Array, Object, Date, JSON,
        Number, String, Boolean, Math, Error, setTimeout: (fn) => { fn(); return 0; }, clearTimeout: () => {}, console,
        AbortController: class { constructor() { this.signal = {}; } abort() {} },
        fetch: async (_url, opts) => {
            const body = String(opts?.body || '');
            if (body.includes('SemId=20241')) return { ok: true, url: 'https://flexstudent.nu.edu.pk/Student/StudentMarks', text: async () => '<div id="m_header">No record found</div>' };
            if (body.includes('SemId=20253')) return { ok: true, url: 'https://flexstudent.nu.edu.pk/Student/StudentMarks', text: async () => '<div id="m_header"><select id="SemId"><option value="20263" selected="selected">Fall 2026</option></select>EXPLICIT_MISMATCH</div>' };
            if (body.includes('SemId=20251')) return { ok: true, url: 'https://flexstudent.nu.edu.pk/Student/StudentMarks', text: async () => '<div id="m_header"><select id="SemId"><option value="20263">Fall 2026</option></select>DUP_LIVE</div>' };
            if (body.includes('SemId=20243')) return { ok: true, url: 'https://flexstudent.nu.edu.pk/Student/StudentMarks', text: async () => '<div id="m_header"><select id="SemId"><option value="20263" selected>Fall 2026</option></select>DUP_LIVE</div>' };
            return { ok: true, url: 'https://flexstudent.nu.edu.pk/Student/StudentMarks', text: async () => '<div id="m_header">No record found</div>' };
        }
    };
    sandbox.self = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(readRootFile('src/background/background.js'), sandbox);
    const sendMsg = (req) => new Promise(resolve => onMessageListener(req, { tab: { id: 1 } }, resolve));

    // 1. Fresh bucket (0 archived semesters): probedEmpty must still persist!
    await sendMsg({
        action: 'BACKFILL_SEMESTER_ARCHIVE',
        studentId: 'k250557@nu.edu.pk',
        activeSemId: '20263',
        liveOptions: [{ id: '20263', name: 'Fall 2026' }],
        transcriptSemesterNames: ['Spring 2024']
    });
    assert.ok(localStore.ff_marks_archive?.k250557?.probedEmpty?.includes('20241'), 'probedEmpty must persist even when bucket starts empty');

    // 2. Seed live 20263 (with grandTotal) and archived 20243 (with real PF course)
    await new Promise(res => sandbox._robustDiffAndSave([liveCourseWithGt], '20263', 'Fall 2026', 'k250557@nu.edu.pk', res));
    await new Promise(res => sandbox._robustDiffAndSave([oldUniqueCourse], '20243', 'Fall 2024', 'k250557@nu.edu.pk', res));

    // 3. Backfill must reject both explicit <option selected value="20263"> (20253) AND duplicate live signature ignoring grandTotal (20251)
    await sendMsg({
        action: 'BACKFILL_SEMESTER_ARCHIVE',
        studentId: 'k250557@nu.edu.pk',
        activeSemId: '20263',
        liveOptions: [{ id: '20263', name: 'Fall 2026' }],
        transcriptSemesterNames: ['Fall 2025', 'Spring 2025']
    });
    assert.strictEqual(localStore.ff_marks_archive.k250557.semesters['20253'], undefined, 'Explicit SemId mismatch must not poison archive');
    assert.strictEqual(localStore.ff_marks_archive.k250557.semesters['20251'], undefined, 'Duplicate live signature (ignoring grandTotal) must not poison archive');
    assert.ok(localStore.ff_marks_archive.k250557.probedEmpty.includes('20253'), 'Explicit mismatch must be recorded in probedEmpty');
    assert.ok(localStore.ff_marks_archive.k250557.probedEmpty.includes('20251'), 'Duplicate live signature must be recorded in probedEmpty');

    // 4. syncSpecificSemester on archived 20243 returning silent fallback to 20263 must return archived_only without overwriting PF course
    const syncRes = await sendMsg({ action: 'syncSpecificSemester', semId: '20243', semName: 'Fall 2024', studentId: 'k250557@nu.edu.pk' });
    assert.strictEqual(syncRes.status, 'archived_only', 'Silent fallback sync on archived semester must return archived_only');
    assert.strictEqual(
        sandbox.unpackMarksSemester(localStore.ff_marks_archive.k250557.semesters['20243'])[0].courseName,
        'CS1002 - PF',
        'Archived 20243 marks must remain intact'
    );
});

suite('UI', 'Marks semester dropdown shows top 3, toggles Load more/Load less, and resets on reopen', () => {
    const css = readRootFile('src/content/styles.css');
    assert.ok(/\.ff-semester-dropdown:not\(\.is-expanded-more\)\s+\.ff-semester-option-extra\s*\{\s*display:\s*none\s*!important;/.test(css), 'Extra semester options must be hidden when collapsed');
    assert.ok(/\.ff-semester-more-btn/.test(css) && /html\.ff-dark\s+\.ff-semester-more-btn/.test(css), 'Missing light/dark styles for .ff-semester-more-btn');

    const contentSrc = readRootFile('src/content/content.js');
    const start = contentSrc.indexOf('// ─ All-Semester Archive & Top-3 Dropdown Helpers');
    const end = contentSrc.indexOf('// ─ Empty State Helper');
    assert.ok(start > 0 && end > start, 'Archive dropdown helpers block not found in content.js');
    const helperSrc = contentSrc.slice(start, end);

    const makeEl = (tag) => {
        const classes = new Set();
        const listeners = {};
        const el = {
            tagName: tag.toUpperCase(),
            className: '',
            textContent: '',
            innerHTML: '',
            dataset: {},
            attrs: {},
            children: [],
            scrollTop: 0,
            classList: {
                add: (...cs) => cs.forEach(c => classes.add(c)),
                remove: (...cs) => cs.forEach(c => classes.delete(c)),
                toggle: (c, force) => {
                    const add = force === undefined ? !classes.has(c) : Boolean(force);
                    if (add) classes.add(c); else classes.delete(c);
                    return add;
                },
                contains: (c) => classes.has(c)
            },
            setAttribute: (k, v) => { el.attrs[k] = String(v); },
            getAttribute: (k) => el.attrs[k],
            addEventListener: (ev, fn) => { (listeners[ev] = listeners[ev] || []).push(fn); },
            dispatch: (ev) => { (listeners[ev] || []).forEach(fn => fn({ preventDefault() {}, stopPropagation() {} })); },
            appendChild: (ch) => { el.children.push(ch); return ch; },
            insertAdjacentHTML: () => {},
            querySelector: () => null
        };
        Object.defineProperty(el, 'className', {
            get: () => Array.from(classes).join(' '),
            set: (v) => { classes.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach(c => classes.add(c)); }
        });
        return el;
    };

    const sandbox = {
        _archivedSemestersList: [],
        _backfillTriggeredForScope: null,
        _semBackfillTimer: null,
        _activeSemDropdownCtx: null,
        _transcriptSemesters: null,
        ffUIEnabled: true,
        isMarksPageRoute: () => true,
        resolveStudentCacheKey: () => 'k250557',
        getCurrentStudentId: () => 'k250557@nu.edu.pk',
        ffShowToast: () => {},
        sessionStorage: { setItem: () => {} },
        document: { createElement: makeEl, querySelector: () => null },
        window: { _ffLiveSemesterOptions: [{ id: '20263', name: 'Fall 2026' }, { id: '20262', name: 'Summer 2026' }, { id: '20261', name: 'Spring 2026' }] },
        chrome: { runtime: { sendMessage: () => {} } },
        setTimeout, clearTimeout, Set, Array, Object, String, Boolean, parseInt
    };
    vm.createContext(sandbox);
    vm.runInContext(helperSrc, sandbox);

    const merged = sandbox.ffMergeSemesterInfoWithArchive(
        { options: sandbox.window._ffLiveSemesterOptions, selectedId: '20263', selectedName: 'Fall 2026' },
        [
            { id: '20251', name: 'Spring 2025', order: 20251 },
            { id: '20263', name: 'Fall 2026', order: 20263 },
            { id: '20253', name: 'Fall 2025', order: 20253 }
        ]
    );
    assert.deepStrictEqual(
        Array.from(merged.options, o => o.name),
        ['Fall 2026', 'Summer 2026', 'Spring 2026', 'Fall 2025', 'Spring 2025'],
        'Merged options must keep live top 3 and sort older archived newest to oldest'
    );

    const dropdown = makeEl('div');
    const semBtn = makeEl('button');
    const populated = sandbox.ffPopulateMarksSemesterDropdown(dropdown, semBtn, merged, () => {});
    const optionEls = dropdown.children.filter(c => c.classList.contains('ff-semester-option'));
    assert.strictEqual(optionEls.length, 5);
    assert.strictEqual(optionEls[0].classList.contains('ff-semester-option-extra'), false);
    assert.strictEqual(optionEls[1].classList.contains('ff-semester-option-extra'), false);
    assert.strictEqual(optionEls[2].classList.contains('ff-semester-option-extra'), false);
    assert.strictEqual(optionEls[3].classList.contains('ff-semester-option-extra'), true);
    assert.strictEqual(optionEls[4].classList.contains('ff-semester-option-extra'), true);

    const moreBtn = dropdown.children.find(c => c.classList.contains('ff-semester-more-btn'));
    assert.ok(moreBtn, 'Must render Load more button when >3 semesters exist');
    assert.strictEqual(moreBtn.children[0].textContent, 'Load more');

    // Expand -> Load less
    moreBtn.dispatch('click');
    assert.strictEqual(dropdown.classList.contains('is-expanded-more'), true);
    assert.strictEqual(moreBtn.children[0].textContent, 'Load less');
    dropdown.scrollTop = 120;

    // Collapse via Load less
    moreBtn.dispatch('click');
    assert.strictEqual(dropdown.classList.contains('is-expanded-more'), false);
    assert.strictEqual(moreBtn.children[0].textContent, 'Load more');
    assert.strictEqual(dropdown.scrollTop, 0);

    // Reopen always resets to collapsed top 3
    moreBtn.dispatch('click');
    assert.strictEqual(dropdown.classList.contains('is-expanded-more'), true);
    populated.setMoreExpanded(false);
    assert.strictEqual(dropdown.classList.contains('is-expanded-more'), false);
    assert.strictEqual(moreBtn.children[0].textContent, 'Load more');

    // Deferred refresh while dropdown is open sets pendingRefresh=true and flushes once closed
    dropdown.isConnected = true;
    const ctx = { dropdown, semBtn, syncSemOpen: () => {}, setMoreExpanded: populated.setMoreExpanded, pendingRefresh: false };
    sandbox._activeSemDropdownCtx = ctx;
    dropdown.classList.add('open');
    sandbox.ffRefreshMarksSemesterDropdown();
    assert.strictEqual(ctx.pendingRefresh, true, 'Must defer refresh while dropdown is open');
    dropdown.classList.remove('open');
    sandbox.window._ffSemesterInfo = merged;
    sandbox.ffRefreshMarksSemesterDropdown();
    assert.strictEqual(ctx.pendingRefresh, false, 'Must clear pendingRefresh once refreshed');
});

suite('Email', '1. NEW -> UPDATED replaces queued item in-place and Mark as Read prunes both variants', async () => {
    const h = createBgSandbox({
        ff_schema_version: 4,
        userEmail: 'student@gmail.com'
    });
    const base = makeCourse('CS2001-Data Structures', [{ label: '1', obtained: 8, total: 10 }]);
    await h.diffAsync(base, '20263', 'Fall 2026', '25K-0557');

    const withNew = makeCourse('CS2001-Data Structures', [
        { label: '1', obtained: 8, total: 10 },
        { label: '2', obtained: 7, total: 10 }
    ]);
    await h.diffAsync(withNew, '20263', 'Fall 2026', '25K-0557');
    assert.strictEqual(h.localStore.pending_email_queue.length, 1);
    assert.ok(h.localStore.pending_email_queue[0].endsWith('(NEW)'));

    const withUpdated = makeCourse('CS2001-Data Structures', [
        { label: '1', obtained: 8, total: 10 },
        { label: '2', obtained: 9, total: 10 }
    ]);
    await h.diffAsync(withUpdated, '20263', 'Fall 2026', '25K-0557');
    assert.strictEqual(h.localStore.pending_email_queue.length, 1, 'UPDATED must replace NEW in-place instead of duplicating');
    assert.ok(h.localStore.pending_email_queue[0].endsWith('(UPDATED)'));

    // Seed both legacy (NEW) and (UPDATED) strings and ensure Mark as Read removes both
    h.localStore.pending_email_queue = [
        '[Fall 2026] CS2001-Data Structures > Quiz > 2 (NEW)',
        '[Fall 2026] CS2001-Data Structures > Quiz > 2 (UPDATED)'
    ];
    h.localStore.email_queue_start_time = Date.now();
    await h.sandbox.processMarkAsRead(
        ['25K-0557::20263::CS2001-Data Structures||Quiz||2'],
        ['[Fall 2026] CS2001-Data Structures > Quiz > 2 (UPDATED)'],
        '20263',
        '25K-0557'
    );
    assert.strictEqual(h.localStore.pending_email_queue, undefined, 'Both (NEW) and (UPDATED) variants must be pruned');
    assert.strictEqual(h.localStore.email_queue_start_time, undefined, 'Queue timer must be cleared when empty');
});

suite('Email', '2. Oversized >50-item batch is summarized under Worker limits and HTTP 400 clears wedged batch while 500 retries', async () => {
    const items65 = Array.from({ length: 65 }, (_, i) => `[Fall 2026] CS2001-Course > Quiz > Item ${i + 1} (NEW)`);
    const h = createBgSandbox({
        ff_schema_version: 4,
        userEmail: 'student@gmail.com',
        authToken: 'tok-valid',
        tokenExpiry: Date.now() + 3600000,
        pending_email_queue: items65.slice(),
        email_queue_start_time: Date.now() - (31 * 60 * 1000)
    });

    const digest = h.sandbox.buildEmailDigestPayload(items65);
    const lines = digest.split('<br>');
    assert.strictEqual(lines.length, 36, 'Digest must cap at 35 items + 1 summary line');
    assert.ok(lines.length <= 50, 'Digest must stay under Worker 50-line limit');
    assert.ok(digest.length <= 4000, 'Digest must stay under Worker 4000-char limit');
    assert.strictEqual(lines[lines.length - 1], '...and 30 more updates on Flex Portal');

    let fetchStatus = 200;
    const sentPayloads = [];
    h.sandbox.fetch = async (url, opts) => {
        if (String(url).includes('/api/email')) {
            sentPayloads.push(JSON.parse(opts.body));
        }
        return {
            ok: fetchStatus >= 200 && fetchStatus < 300,
            status: fetchStatus,
            text: async () => (fetchStatus === 200 ? '{"success":true}' : '{"error":"fail"}')
        };
    };

    // HTTP 200 clears all 65 queued items
    await h.sandbox.processEmailQueue();
    assert.strictEqual(sentPayloads.length, 1);
    assert.ok(sentPayloads[0].message.split('<br>').length <= 50);
    assert.strictEqual(h.localStore.pending_email_queue, undefined, 'Successful send must clear all 65 items');

    // HTTP 500 keeps queue intact for retry
    fetchStatus = 500;
    h.localStore.pending_email_queue = [items65[0]];
    h.localStore.email_queue_start_time = Date.now() - (31 * 60 * 1000);
    await h.sandbox.processEmailQueue();
    assert.deepStrictEqual(h.localStore.pending_email_queue, [items65[0]], 'HTTP 500 must retain queue for retry');

    // HTTP 400 clears non-retryable wedged batch
    fetchStatus = 400;
    await h.sandbox.processEmailQueue();
    assert.strictEqual(h.localStore.pending_email_queue, undefined, 'HTTP 400 must clear non-retryable payload');
    assert.strictEqual(h.localStore.email_queue_start_time, undefined);
});

suite('Email', '3. Shared-profile student scoping auto-binds primary student and blocks second student from leaking grades', async () => {
    const h = createBgSandbox({
        ff_schema_version: 4,
        userEmail: 'personal@gmail.com',
        ff_active_student_id: '25K-9999' // Stale ID left behind by a prior logged-out user
    });

    // Null explicitStudent must NOT bind emailLinkedStudentScope to stale ff_active_student_id
    await h.diffAsync(makeCourse('CS2001-Data Structures', [{ label: '1', obtained: 8, total: 10 }]), '20263', 'Fall 2026', null);
    assert.strictEqual(h.localStore.emailLinkedStudentScope, undefined, 'Stale ff_active_student_id must not be adopted without live explicitStudent');

    // Primary student (upgrading user without emailLinkedStudentScope)
    await h.diffAsync(makeCourse('CS2001-Data Structures', [{ label: '1', obtained: 8, total: 10 }]), '20263', 'Fall 2026', '25K-0557');
    assert.strictEqual(h.localStore.emailLinkedStudentScope, 'k250557', 'Must auto-adopt first live active student scope');

    await h.diffAsync(
        makeCourse('CS2001-Data Structures', [
            { label: '1', obtained: 8, total: 10 },
            { label: '2', obtained: 9, total: 10 }
        ]),
        '20263', 'Fall 2026', 'k250557@nu.edu.pk'
    );
    assert.strictEqual(h.localStore.pending_email_queue.length, 1, 'Canonical alias k250557@nu.edu.pk must still queue');

    // Second student on same browser profile
    await h.diffAsync(makeCourse('EE1001-Circuits', [{ label: '1', obtained: 5, total: 10 }]), '20263', 'Fall 2026', '25K-9999');
    await h.diffAsync(
        makeCourse('EE1001-Circuits', [
            { label: '1', obtained: 5, total: 10 },
            { label: '2', obtained: 10, total: 10 }
        ]),
        '20263', 'Fall 2026', '25K-9999'
    );
    assert.strictEqual(h.localStore.pending_email_queue.length, 1, 'Second student updates must NOT leak into primary email queue');
    assert.ok(h.localStore.pending_email_queue[0].includes('CS2001-Data Structures'));
    assert.ok(
        Object.keys(h.localStore.ff_badge_timestamps || {}).some(k => k.startsWith('25K-9999::')),
        'Second student must still get their own local UI badges'
    );
});

suite('Email', '4. worker.js hashes email rate-limit keys via sha256Prefix and includes plain-text textContent fallback', () => {
    const workerSrc = readRootFile('cloudflare-worker/src/worker.js');
    assert.ok(workerSrc.includes('const emailHash = await sha256Prefix(normEmail);'), 'worker.js must hash normEmail before DO storage');
    assert.ok(workerSrc.includes('checkAndConsumeEmail(\n          emailHash,') || workerSrc.includes('checkAndConsumeEmail(\r\n          emailHash,'), 'worker.js must pass emailHash to checkAndConsumeEmail');
    assert.ok(!workerSrc.includes('email_min:${normEmail}') && !workerSrc.includes('email_day:${normEmail}'), 'worker.js must not store plaintext emails in DO SQLite keys');
    assert.ok(workerSrc.includes('textContent,'), 'worker.js must include plain-text textContent fallback in Brevo payload');
    assert.ok(!workerSrc.includes('BREVO_API_KEY_3'), 'worker.js must not reference deleted BREVO_API_KEY_3');
});

suite('CGPA', '14. Transcript repeat provenance & What-If simulation preserve immutability and repeat deduplication', () => {
    const semesters = [
        {
            name: 'Fall 2024',
            courses: [
                { code: 'CS1001', name: 'Programming Fundamentals', grade: 'F', points: '0.00', crhrs: '3', type: 'Core', remarks: '' },
                { code: 'MT1001', name: 'Calculus', grade: 'A', points: '4.00', crhrs: '3', type: 'Core', remarks: '' }
            ]
        },
        {
            name: 'Spring 2025',
            courses: [
                { code: 'CS1001', name: 'Programming Fundamentals', grade: 'B+', points: '3.33', crhrs: '3', type: 'Core', remarks: '' },
                { code: 'CS1002', name: 'OOP', grade: 'A-', points: '3.67', crhrs: '3', type: 'Core', remarks: '' },
                { code: 'SS1001', name: 'Seminar', grade: 'S', points: '0.00', crhrs: '0', type: 'Non-Credit', remarks: 'NC' },
                { code: 'HS1001', name: 'Withdrawn Course', grade: 'W', points: '0.00', crhrs: '3', type: 'Core', remarks: '' }
            ]
        }
    ];

    cgpa.computeTranscriptSemesterMetrics(semesters);

    // Repeat provenance on base metrics
    assert.strictEqual(semesters[1].courses[0]._isRepeat, true);
    assert.strictEqual(semesters[1].courses[0]._prevGrade, 'F');
    assert.strictEqual(semesters[1].courses[0]._prevSemName, 'Fall 2024');
    assert.strictEqual(semesters[0].courses[0]._supersededBySem, 'Spring 2025');
    assert.strictEqual(semesters[1].courses[1]._prevGrade, null);

    const baseSem1Sgpa = semesters[1].sgpa;
    const baseSem1Cgpa = semesters[1].cgpa;

    // 1. Upgrading a repeated course replaces earlier attempt in CGPA without double-counting credits
    const simRepeatUp = cgpa.computeSimulatedTranscriptMetrics(semesters, { '1:0': 'A' });
    const expectedRepeatUpSgpa = ((4.00 * 3 + 3.67 * 3) / 6).toFixed(2);
    const expectedRepeatUpCgpa = ((4.00 * 3 + 4.00 * 3 + 3.67 * 3) / 9).toFixed(2);
    assert.strictEqual(simRepeatUp[1].sgpa, expectedRepeatUpSgpa);
    assert.strictEqual(simRepeatUp[1].cgpa, expectedRepeatUpCgpa);
    assert.strictEqual(simRepeatUp[1].courses[0]._isSimulated, true);
    assert.strictEqual(simRepeatUp[1].courses[0]._origGrade, 'B+');

    // 2. Downgrading a course lowers SGPA and CGPA accurately
    const simDown = cgpa.computeSimulatedTranscriptMetrics(semesters, { '1:1': 'C' });
    const expectedDownSgpa = ((3.33 * 3 + 2.00 * 3) / 6).toFixed(2);
    const expectedDownCgpa = ((4.00 * 3 + 3.33 * 3 + 2.00 * 3) / 9).toFixed(2);
    assert.strictEqual(simDown[1].sgpa, expectedDownSgpa);
    assert.strictEqual(simDown[1].cgpa, expectedDownCgpa);

    // 3. Simulating an earlier superseded attempt updates its own SGPA without changing final CGPA
    const simSuperseded = cgpa.computeSimulatedTranscriptMetrics(semesters, { '0:0': 'A' });
    assert.strictEqual(simSuperseded[0].sgpa, '4.00');
    assert.strictEqual(simSuperseded[1].cgpa, baseSem1Cgpa);

    // 4. Non-GPA / withdrawn / non-credit courses ignore overrides
    const simNonGpa = cgpa.computeSimulatedTranscriptMetrics(semesters, { '1:2': 'A', '1:3': 'A' });
    assert.strictEqual(simNonGpa[1].courses[2].grade, 'S');
    assert.strictEqual(simNonGpa[1].courses[2]._isSimulated, false);
    assert.strictEqual(simNonGpa[1].courses[3].grade, 'W');
    assert.strictEqual(simNonGpa[1].courses[3]._isSimulated, false);
    assert.strictEqual(simNonGpa[1].sgpa, baseSem1Sgpa);

    // 5. Base semesters remain completely un-mutated
    assert.strictEqual(semesters[1].courses[0].grade, 'B+');
    assert.strictEqual(semesters[1].courses[1].grade, 'A-');
    assert.strictEqual(semesters[0].courses[0].grade, 'F');
    assert.strictEqual(semesters[1].sgpa, baseSem1Sgpa);
    assert.strictEqual(semesters[1].cgpa, baseSem1Cgpa);

    // 6. Trailing ungraded semester reports sgpa='—' and inherits prior CGPA without distorting graded metrics
    const withUngraded = semesters.concat([
        {
            name: 'Fall 2025',
            courses: [
                { code: 'CS2001', name: 'Data Structures', grade: '-', points: '', crhrs: '3', type: 'Core', remarks: '' }
            ]
        }
    ]);
    cgpa.computeTranscriptSemesterMetrics(withUngraded);
    assert.strictEqual(withUngraded[2].sgpa, '—');
    assert.strictEqual(withUngraded[2].cgpa, baseSem1Cgpa);
});

suite('CGPA', '15. In-progress (I) transcript prediction, Marks mapping & repeat retake projection', () => {
    // Simulatable classification rules
    assert.strictEqual(cgpa.isSimulatableTranscriptCourse({ code: 'CS1001', crhrs: '3', grade: 'A', type: 'Core', remarks: '' }), true);
    assert.strictEqual(cgpa.isSimulatableTranscriptCourse({ code: 'CS2001', crhrs: '3', grade: 'I', type: 'Core', remarks: '' }), true);
    assert.strictEqual(cgpa.isSimulatableTranscriptCourse({ code: 'CL2001', crhrs: '1', grade: '-', type: 'Core', remarks: '' }), true);
    assert.strictEqual(cgpa.isSimulatableTranscriptCourse({ code: 'MT2001', crhrs: '3', grade: '—', type: 'Core', remarks: '' }), true);
    assert.strictEqual(cgpa.isSimulatableTranscriptCourse({ code: 'HS1001', crhrs: '3', grade: 'W', type: 'Core', remarks: '' }), false);
    assert.strictEqual(cgpa.isSimulatableTranscriptCourse({ code: 'SS1001', crhrs: '0', grade: 'I', type: 'Core', remarks: '' }), false);
    assert.strictEqual(cgpa.isSimulatableTranscriptCourse({ code: 'SS1002', crhrs: '1', grade: 'S', type: 'Non-Credit', remarks: 'NC' }), false);
    assert.strictEqual(cgpa.isUngradedTranscriptCourse({ code: 'CS2001', crhrs: '3', grade: 'I', type: 'Core', remarks: '' }), true);
    assert.strictEqual(cgpa.isUngradedTranscriptCourse({ code: 'CS1001', crhrs: '3', grade: 'A', type: 'Core', remarks: '' }), false);

    // 2-semester transcript: Fall 2025 finalized + Spring 2026 in-progress (with repeat of CS1005)
    const semesters = [
        {
            name: 'Fall 2025',
            courses: [
                { code: 'CS1001', name: 'PF', grade: 'A', points: '4.00', crhrs: '3', type: 'Core', remarks: '' },
                { code: 'CS1005', name: 'DLD', grade: 'D', points: '1.00', crhrs: '3', type: 'Core', remarks: '' }
            ]
        },
        {
            name: 'Spring 2026',
            courses: [
                { code: 'CS2001', name: 'Data Structures', grade: 'I', points: '', crhrs: '3', type: 'Core', remarks: '' },
                { code: 'CS1005', name: 'DLD', grade: 'I', points: '', crhrs: '3', type: 'Core', remarks: '' },
                { code: 'MT2003', name: 'Linear Algebra', grade: 'I', points: '', crhrs: '3', type: 'Core', remarks: '' }
            ]
        }
    ];
    cgpa.computeTranscriptSemesterMetrics(semesters);
    assert.strictEqual(semesters[1].sgpa, '—');
    assert.strictEqual(semesters[1].cgpa, '2.50');

    // Overriding 2 of 3 I courses (including the repeat CS1005) ignores untouched MT2003 & replaces prior D
    const sim = cgpa.computeSimulatedTranscriptMetrics(semesters, { '1:0': 'A-', '1:1': 'B+' });
    assert.strictEqual(sim[1].sgpa, ((3.67 * 3 + 3.33 * 3) / 6).toFixed(2));
    assert.strictEqual(sim[1].cgpa, ((4.00 * 3 + 3.67 * 3 + 3.33 * 3) / 9).toFixed(2));
    assert.strictEqual(sim[1].courses[0]._origWasUngraded, true);
    assert.strictEqual(sim[1].courses[0]._isSimulated, true);
    assert.strictEqual(sim[1].courses[2].grade, 'I');
    assert.strictEqual(sim[1].courses[2]._isSimulated, false);

    // Clearing overrides snaps Spring 2026 cleanly back to I / '—' / 2.50
    const cleared = cgpa.computeSimulatedTranscriptMetrics(semesters, {});
    assert.strictEqual(cleared[1].sgpa, '—');
    assert.strictEqual(cleared[1].cgpa, '2.50');

    // mapMarksDataToTranscriptOverrides maps graded Marks courses via pctToGrade and skips 0%-graded courses
    const sampleMarks = [
        {
            name: 'CS2001 - Data Structures',
            categories: [
                {
                    name: 'Sessional-I',
                    givenWeightage: 15,
                    givenObtained: null,
                    items: [{ label: '1', obtained: 12.63, total: 15, weight: 15, avg: 10 }]
                }
            ]
        },
        {
            name: 'MT2003 - Linear Algebra',
            categories: [
                {
                    name: 'Quiz',
                    givenWeightage: 10,
                    givenObtained: null,
                    items: [{ label: '1', obtained: null, total: 10, weight: 10, avg: null }]
                }
            ]
        }
    ];
    const mapped = cgpa.mapMarksDataToTranscriptOverrides(semesters[1], 1, sampleMarks, {
        applyBestOfN: wHelpers.applyBestOfNPreprocessing,
        reconcileWeights: wHelpers.reconcileCategoryWeights,
        computeCourseStats: wHelpers.computeCourseStats
    });
    assert.strictEqual(mapped.totalUngradedCourses, 3);
    assert.strictEqual(mapped.matchedCount, 1);
    assert.strictEqual(mapped.skippedUngradedCount, 2); // MT2003 (0% graded) + CS1005 (not in sampleMarks)
    assert.strictEqual(mapped.overridesMap['1:0'], 'A-'); // 12.63/15 = 84.2% -> A-
    approxEqual(mapped.marksMetaMap['1:0'].pct, 84.2, 1e-6);
    assert.strictEqual(mapped.overridesMap['1:2'], undefined);
});

suite('UI', 'Transcript minimalist bento grid, inline sparkline drawer, Marks prediction & GPA Planner class preservation', () => {
    const contentSrc = readRootFile('src/content/content.js');
    const cssSrc = readRootFile('src/content/styles.css');

    // JS checks
    assert.ok(contentSrc.includes('function computeSimulatedTranscriptMetrics('), 'content.js must define computeSimulatedTranscriptMetrics');
    assert.ok(contentSrc.includes('function isSimulatableTranscriptCourse('), 'content.js must define isSimulatableTranscriptCourse');
    assert.ok(contentSrc.includes('function mapMarksDataToTranscriptOverrides('), 'content.js must define mapMarksDataToTranscriptOverrides');
    assert.ok(contentSrc.includes('PARSE_SEMESTER_HTML'), 'Transcript Marks fetch must reuse PARSE_SEMESTER_HTML');
    assert.ok(contentSrc.includes('let trendOpen = false;'), 'Transcript trend drawer must default to collapsed so courses stay above the fold');
    assert.ok(contentSrc.includes('ff-tr-spark-btn'), 'Transcript must render compact inline sparkline pill');
    assert.ok(contentSrc.includes('ff-tr-trend-drawer'), 'Transcript must render slim expandable trend drawer');
    assert.ok(contentSrc.includes('ff-tr-toolbar'), 'Transcript must render quiet single-line toolbar');
    assert.ok(contentSrc.includes('ff-tr-marks-btn'), 'Transcript must render contextual Predict from Marks button');
    assert.ok(contentSrc.includes('ff-ring-sim-proj'), 'Transcript must highlight projected SGPA ring on in-progress terms');
    assert.ok(contentSrc.includes('vector-effect="non-scaling-stroke"'), 'Trend drawer polyline must use non-scaling-stroke with pure HTML labels');
    assert.ok(contentSrc.includes('ff-tr-bento-grid'), 'Transcript must render 2-column bento grid');
    assert.ok(contentSrc.includes('ff-ring-sim-up') && contentSrc.includes('ff-ring-sim-down'), 'Transcript rings must toggle green/red classes during simulation');
    assert.ok(contentSrc.includes('ff-tr-grade-popover'), 'Transcript must render anchored What-If grade popover');
    assert.ok(contentSrc.includes('ffAttachTranscriptLetter(mainCard, semesters[currentSemesterIndex])'), 'Transcript letter integration must remain wired');

    // CSS checks
    assert.ok(cssSrc.includes('.ff-tr-bento-grid'), 'styles.css must define .ff-tr-bento-grid');
    assert.ok(cssSrc.includes('.ff-tr-card::before'), 'styles.css must keep the 3px left accent strip on bento cards');
    assert.ok(cssSrc.includes('.ff-tr-spark-btn') && cssSrc.includes('.ff-tr-trend-drawer'), 'styles.css must define sparkline pill and slim drawer styles');
    assert.ok(cssSrc.includes('.ff-tr-toolbar') && cssSrc.includes('.ff-tr-card:hover .ff-tr-caret'), 'styles.css must define quiet toolbar and hover-only badge chevron');
    assert.ok(cssSrc.includes('.ff-tr-marks-btn') && cssSrc.includes('.ff-ring.ff-ring-sim-proj'), 'styles.css must define Marks button and projected ring styles');
    assert.ok(cssSrc.includes('.ff-ring.ff-ring-sim-up') && cssSrc.includes('.ff-ring.ff-ring-sim-down'), 'styles.css must define green/red simulated ring styles');
    assert.ok(cssSrc.includes('html.ff-dark #ff-root') && cssSrc.includes('--ff-tr-card-bg: #111D33'), 'styles.css must define dark-mode transcript bento tokens');
    assert.ok(cssSrc.includes('.ff-tr-code') && cssSrc.includes('.ff-tr-weight') && cssSrc.includes('.ff-tr-contrib'), 'Legacy .ff-tr-* classes used by GPA Planner must be preserved');

    // Tier 1 + Tier 2 safety & polish checks
    assert.ok(contentSrc.includes('postSelKey && targetKey && postSelKey !== targetKey'), 'fetchMarksForTranscriptSemester must re-verify selected semester after POST');
    assert.ok(contentSrc.includes("isUngradedTranscriptCourse(baseCourse) ? 'In progress'"), 'Ungraded I transcript cards must display In progress instead of Excluded from GPA');
    assert.ok(contentSrc.includes('const isCgpaProjected = numBaseCgpa === null && numSimCgpa !== null;'), 'Freshman CGPA ring must show Est. projected highlight');
    assert.ok(contentSrc.includes('const snapSelections = { ..._gpaSelections };') && contentSrc.includes('const snapUnlocked = { ..._gpaUnlocked };'), 'debounceSaveSelections must snapshot selections/unlocked before timeout');
    assert.ok(contentSrc.includes('if (dirty) debounceSaveSelections();'), 'cleanSelections must skip storage writes when nothing changed');
    assert.ok(contentSrc.includes('const isUngradedMarks = gradedWeight <= 0.001;'), 'GPA Planner must default 0%-graded Marks courses to I (Ungraded) instead of F (0.00)');

    // Sequential Cascade trend drawer animation checks
    assert.ok(contentSrc.includes('ff-tr-drawer-shell') && contentSrc.includes('ff-tr-drawer-inner'), 'content.js must wrap trend drawer in persistent CSS Grid dropdown shell');
    assert.ok(contentSrc.includes('function setPlotClipRight(') && contentSrc.includes('inset(-24px') && contentSrc.includes('function playCascadeOpen(') && contentSrc.includes('function morphTrendTo('), 'content.js must include Sequential Cascade CSS clip-path reveal and morph controller');
    assert.ok(contentSrc.includes('cancelAllTrendAnims();'), 'content.js must cancel animation frames on cleanup');
    assert.ok(cssSrc.includes('.ff-tr-drawer-shell') && cssSrc.includes('grid-template-rows: 0fr;') && cssSrc.includes('grid-template-rows: 1fr;') && cssSrc.includes('min-height: 0;'), 'styles.css must animate trend drawer via CSS Grid 0fr <-> 1fr with min-height: 0');
    assert.ok(cssSrc.includes('.ff-tr-plot-node.is-hidden'), 'styles.css must define cascade reveal states');

    // Zero-teleport Overlapped Stagger add/reset animation checks
    assert.ok(contentSrc.includes('function playSmoothAddSegment(') && contentSrc.includes('function playSmoothRemoveSegment('), 'content.js must define playSmoothAddSegment and playSmoothRemoveSegment');
    assert.ok(contentSrc.includes('curXPcts:') && contentSrc.includes('trAnim.trailP'), 'content.js must interpolate curXPcts and trailP for zero-teleport add/reset');
    assert.ok(contentSrc.includes('const pExpand = 1 - kX;') && contentSrc.includes('trAnim.curSgpa[i] = lerp(fromSgpa[i], targetSgpaArr[i], pExpand);'), 'playSmoothRemoveSegment must morph surviving curSgpa/curCgpa using shared pExpand = 1 - kX');
    assert.ok(!contentSrc.includes('playExtendLastSegment') && !contentSrc.includes('playRetractLastSegment'), 'content.js must not leave legacy playExtendLastSegment/playRetractLastSegment code behind');

    // Fast & reliable Transcript marks fetching checks
    const bgSrc = readRootFile('src/background/background.js');
    assert.ok(bgSrc.includes('const retryDelays = [150, 350];'), 'sendToOffscreen must retry transient chrome.runtime.lastError failures');
    assert.ok(bgSrc.includes('updatedAt: rec ? (rec.t || 0) : 0'), 'GET_ARCHIVED_SEMESTER must expose updatedAt for freshness checks');
    assert.ok(contentSrc.includes('_ffTranscriptMarksCache') && contentSrc.includes('forceLive'), 'content.js must cache Transcript Marks fetches and support forceLive on Sync Marks');
    assert.ok(contentSrc.includes("'https://flexstudent.nu.edu.pk/Student/Marks'"), 'GET fallback URL must use /Student/Marks');
    assert.ok(contentSrc.includes("res.redirected && res.url && res.url.toLowerCase().includes('/login')"), '_ffFetchMarksText must detect /login redirects');
    assert.ok(contentSrc.includes('archive-fallback') && contentSrc.includes('Flex timed out'), 'Transcript marks fetch must distinguish timeouts and archive fallback');
});

// ── Audit Reliability & Security Regression Tests ────────────────────────
suite('Audit', 'Transcript teardown export, parser parity, SemId dedup, and dead code removal', () => {
    const contentSrc = readRootFile('src/content/content.js');
    const obsSrc = readRootFile('src/content/ff-observer.js');
    const runMarksSrc = readRootFile('src/content/runMarks.js');
    const offscreenSrc = readRootFile('src/offscreen/offscreen.js');
    const bgSrc = readRootFile('src/background/background.js');

    assert.ok(contentSrc.includes('window.ffTearDownTranscript = function()'), 'content.js must export window.ffTearDownTranscript');
    assert.ok(obsSrc.includes('window.ffTearDownTranscript && window.ffTearDownTranscript();'), 'ff-observer.js tearDown must call window.ffTearDownTranscript');
    assert.ok(contentSrc.includes('trAnim.curCgpa = trAnim.targetCgpa.slice();'), 'single-term trend morph must assign targetCgpa to curCgpa');
    assert.ok(contentSrc.includes('ffDeriveSemOrder(\'\', semName)'), '_ffDeriveSemIdFromName must reuse ffDeriveSemOrder');
    assert.ok(!bgSrc.includes("request.action === 'queueEmail'") && !bgSrc.includes("request.action === 'triggerEmailQueue'"), 'dead queueEmail/triggerEmailQueue handlers must be removed');
    assert.ok(!runMarksSrc.includes('ff_sync=1'), 'dead ff_sync=1 query branches must be removed from runMarks.js');
    assert.ok(offscreenSrc.includes("doc.querySelectorAll('table, .m-datatable')"), 'offscreen.js parser must match runMarks.js .m-datatable selector');
    assert.ok(offscreenSrc.includes('let lastCourseData = null;'), 'offscreen.js parser must track lastCourseData for Grand Total fallback');
});

suite('Audit', 'background.js handles missing queue start time, 401 expiry, overlap guard, CSRF save, and targeted Mark-as-Read', async () => {
    const bgSrc = readRootFile('src/background/background.js');
    let fullGetCalls = 0;
    const notifications = [];
    const localStore = {
        userEmail: 'k250557@nu.edu.pk',
        authToken: 'stale-token',
        tokenExpiry: Date.now() + 60 * 60 * 1000,
        refreshToken: 'revoked-refresh',
        pending_email_queue: ['[Fall 2026] CS2001 > Quiz > 1 (NEW)']
    };
    const listeners = [];
    let marksFetchCount = 0;

    const sandbox = {
        URL, URLSearchParams, Set, Map, Array, Object, Number, String, Boolean, Math, Date, RegExp, JSON, Promise, Error, TextEncoder, AbortController,
        setTimeout, clearTimeout,
        console: { log: () => {}, warn: () => {}, error: () => {} },
        chrome: {
            runtime: {
                id: 'ext-id',
                lastError: null,
                getURL: (p) => `chrome-extension://ext-id/${p}`,
                onInstalled: { addListener: () => {} },
                onStartup: { addListener: () => {} },
                onMessage: { addListener: (fn) => listeners.push(fn) }
            },
            alarms: { create: () => {}, clear: () => {}, onAlarm: { addListener: () => {} } },
            notifications: { create: (opts) => notifications.push(opts) },
            tabs: { query: (_q, cb) => cb([]), sendMessage: () => Promise.resolve() },
            offscreen: undefined,
            storage: {
                local: {
                    get: (keys, cb) => {
                        if (keys === null) fullGetCalls++;
                        const out = {};
                        if (keys === null) Object.assign(out, localStore);
                        else if (typeof keys === 'string') { if (keys in localStore) out[keys] = localStore[keys]; }
                        else if (Array.isArray(keys)) keys.forEach(k => { if (k in localStore) out[k] = localStore[k]; });
                        cb(out);
                    },
                    set: (obj, cb) => { Object.assign(localStore, obj); if (cb) cb(); },
                    remove: (keys, cb) => { (Array.isArray(keys) ? keys : [keys]).forEach(k => delete localStore[k]); if (cb) cb(); }
                },
                sync: {
                    get: (_keys, cb) => cb({}),
                    set: (_obj, cb) => { if (cb) cb(); },
                    remove: (_keys, cb) => { if (cb) cb(); }
                }
            }
        },
        ffParseMarksHtml: () => ({ marksData: [], semesterInfo: { selectedId: '20263', selectedName: 'Fall 2026', options: [] }, studentId: '25K-0557' }),
        fetch: async (url) => {
            if (String(url).includes('/api/email')) {
                return { ok: false, status: 401, text: async () => '{"error":"unauthorized"}' };
            }
            if (String(url).includes('/api/refresh')) {
                return { ok: false, status: 400, text: async () => '{"error":"invalid_grant"}' };
            }
            if (String(url).includes('/Student/Marks')) {
                marksFetchCount++;
                await new Promise(r => setTimeout(r, 30));
                return {
                    ok: true,
                    redirected: false,
                    url: 'https://flexstudent.nu.edu.pk/Student/Marks',
                    text: async () => '<html><input name="__RequestVerificationToken" value="csrf-123" /></html>'
                };
            }
            return { ok: false, status: 404, text: async () => '' };
        }
    };
    sandbox.self = sandbox;
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(bgSrc, sandbox);

    // 1. Missing email_queue_start_time flushes queue & 401 + invalid_grant emits session-expired alert
    await sandbox.processEmailQueue();
    assert.ok(notifications.length === 1, 'Expected session-expired notification');
    assert.ok(/session expired/i.test(notifications[0].message), 'Must NOT show misleading retry-automatically message on revoked grant');

    // 2. checkGradesInBackground prevents overlap & persists scraped ff_request_token
    await Promise.all([sandbox.checkGradesInBackground(), sandbox.checkGradesInBackground()]);
    assert.strictEqual(marksFetchCount, 1, 'Concurrent checkGradesInBackground calls must coalesce via in-flight guard');
    assert.strictEqual(localStore.ff_request_token, 'csrf-123', 'checkGradesInBackground must persist __RequestVerificationToken');

    // 3. processMarkAsRead must perform targeted local reads instead of get(null)
    fullGetCalls = 0;
    await sandbox.processMarkAsRead(['25K-0557::20263::CS2001||Quiz||1'], ['[Fall 2026] CS2001 > Quiz > 1 (NEW)'], '20263', '25K-0557');
    assert.strictEqual(fullGetCalls, 0, 'processMarkAsRead must not call chrome.storage.local.get(null)');
});

suite('Audit', 'cloudflare-worker enforces strict UUID moz-extension CORS, 400 on bad JSON, and 401 on /api/email', async () => {
    const workerSrc = readRootFile('cloudflare-worker/src/worker.js')
        .replace(/import\s+\{\s*DurableObject\s*\}\s+from\s+["']cloudflare:workers["'];?/, 'class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }')
        .replace(/export\s+class\s+RateLimiterDO/, 'class RateLimiterDO')
        .replace(/export\s+default\s+/, 'const __workerDefault = ');

    const sandbox = {
        URL, URLSearchParams, Response, Request, Headers, Date, Math, Number, String, Boolean, Array, Object, JSON, RegExp, Error, TextEncoder, Uint8Array,
        console: { log: () => {}, warn: () => {}, error: () => {} },
        crypto: require('crypto').webcrypto,
        fetch: async () => new Response('{}', { status: 200 })
    };
    vm.createContext(sandbox);
    vm.runInContext(workerSrc + '\nthis.worker = __workerDefault;', sandbox);

    const makeReq = (pathStr, origin, bodyStr, headers = {}) => ({
        method: 'POST',
        url: `https://worker.test${pathStr}`,
        headers: {
            get: (k) => {
                const lower = k.toLowerCase();
                if (lower === 'origin') return origin;
                if (lower === 'cf-connecting-ip') return '1.2.3.4';
                return headers[lower] || null;
            }
        },
        json: async () => JSON.parse(bodyStr)
    });
    const env = {
        RATE_LIMITER: {
            idFromName: (n) => n,
            get: () => ({})
        }
    };
    const ctx = { waitUntil: () => {} };

    // Forged non-UUID moz-extension origin must be rejected (403)
    const rBadOrigin = await sandbox.worker.fetch(makeReq('/api/email', 'moz-extension://abc', '{}'), env, ctx);
    assert.strictEqual(rBadOrigin.status, 403);

    // Valid UUID moz-extension origin with malformed JSON must return 400 (not 500)
    const validFxOrigin = 'moz-extension://12345678-1234-4234-8234-1234567890ab';
    const rBadJson = await sandbox.worker.fetch(makeReq('/api/email', validFxOrigin, '{not-json'), env, ctx);
    assert.strictEqual(rBadJson.status, 400);
    assert.strictEqual(rBadJson.headers.get('Access-Control-Allow-Origin'), validFxOrigin);

    // Missing Authorization header on /api/email must return 401
    const rNoAuth = await sandbox.worker.fetch(makeReq('/api/email', validFxOrigin, '{"email":"a@b.com","message":"hi"}'), env, ctx);
    assert.strictEqual(rNoAuth.status, 401);
});

suite('Audit', 'fetchMarksForTranscriptSemester handles cache, auth redirect, mismatch retry, and archive fallback', async () => {
    const contentSrc = readRootFile('src/content/content.js');
    const orderStart = contentSrc.indexOf('function ffDeriveSemOrder(');
    const orderEnd = contentSrc.indexOf('\nfunction ', orderStart + 10);
    const fetchStart = contentSrc.indexOf('const _ffTranscriptMarksCache = new Map();');
    const fetchEnd = contentSrc.indexOf('let _ffTranscriptCleanup = null;');
    assert.ok(orderStart > 0 && fetchStart > 0 && fetchEnd > fetchStart, 'Could not locate fetchMarksForTranscriptSemester slice');

    const sampleMarks = [{ courseName: 'CS2001 - DS', categories: [{ name: 'Quizzes', items: [{ label: 'Q1', weight: 5, obtained: 4, total: 5 }] }] }];
    let mode = 'live';
    let postBodies = [];
    let archiveFound = false;

    const sandbox = {
        Map, Set, Array, Object, String, Boolean, Number, Date, RegExp, URL, URLSearchParams, Promise, setTimeout, clearTimeout, AbortController,
        normalizeSemesterKey: (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim(),
        getCurrentStudentId: () => '25K-0557',
        findSidebarMarksLink: () => null,
        _cachedMarksUrl: 'https://flexstudent.nu.edu.pk/Student/Marks',
        DOMParser: class {
            parseFromString(html) {
                const tok = (html.match(/name="__RequestVerificationToken"\s+value="([^"]+)"/) || [])[1] || '';
                return {
                    querySelector: (sel) => sel === 'select#SemId'
                        ? { closest: () => ({ getAttribute: () => '/Student/StudentMarks', querySelector: () => tok ? { value: tok } : null }) }
                        : null
                };
            }
        },
        chrome: {
            runtime: {
                lastError: null,
                sendMessage: (msg, cb) => {
                    if (msg.action === 'GET_ARCHIVED_SEMESTER') {
                        cb(archiveFound ? { found: true, updatedAt: 1, marksData: sampleMarks } : { found: false });
                        return;
                    }
                    if (msg.action === 'PARSE_SEMESTER_HTML') {
                        if (mode === 'mismatch' && postBodies.length === 1) {
                            cb({
                                marksData: [],
                                semesterInfo: {
                                    selectedId: '99999',
                                    selectedName: 'Spring 2025',
                                    options: [{ id: '20263', name: 'Fall 2026' }]
                                }
                            });
                            return;
                        }
                        cb({ marksData: sampleMarks, semesterInfo: { selectedId: '20263', selectedName: 'Fall 2026', options: [] } });
                        return;
                    }
                    cb(null);
                }
            }
        },
        fetch: async (_url, opts) => {
            if (opts && opts.body) postBodies.push(String(opts.body));
            if (mode === 'auth') {
                return { ok: true, status: 200, redirected: true, url: 'https://flexstudent.nu.edu.pk/Login', text: async () => '' };
            }
            if (mode === 'network') {
                throw new Error('offline');
            }
            return {
                ok: true,
                status: 200,
                redirected: false,
                url: 'https://flexstudent.nu.edu.pk/Student/StudentMarks',
                text: async () => '<select id="SemId"><option value="20263">Fall 2026</option></select><input name="__RequestVerificationToken" value="tok99" />'
            };
        }
    };
    vm.createContext(sandbox);
    vm.runInContext(contentSrc.slice(orderStart, orderEnd) + '\n' + contentSrc.slice(fetchStart, fetchEnd), sandbox);

    // 1. Live POST & cache hit
    const rLive = await sandbox.fetchMarksForTranscriptSemester('Fall 2026');
    assert.strictEqual(rLive.ok, true);
    assert.strictEqual(rLive.source, 'live');
    const rCache = await sandbox.fetchMarksForTranscriptSemester('Fall 2026');
    assert.strictEqual(rCache.source, 'cache');

    // 2. Auth redirect detection (forceLive bypasses cache)
    mode = 'auth';
    const rAuth = await sandbox.fetchMarksForTranscriptSemester('Fall 2026', { forceLive: true });
    assert.strictEqual(rAuth.ok, false);
    assert.strictEqual(rAuth.reason, 'auth');

    // 3. Semester mismatch retry includes CSRF token
    mode = 'mismatch';
    postBodies = [];
    const rRetry = await sandbox.fetchMarksForTranscriptSemester('Fall 2026', { forceLive: true });
    assert.strictEqual(rRetry.ok, true);
    assert.strictEqual(postBodies.length, 2);
    assert.ok(postBodies[1].includes('__RequestVerificationToken=tok99'), 'Mismatch retry must include scraped CSRF token');

    // 4. Archive fallback on network failure
    mode = 'network';
    archiveFound = true;
    const rArch = await sandbox.fetchMarksForTranscriptSemester('Fall 2026', { forceLive: true });
    assert.strictEqual(rArch.ok, true);
    assert.strictEqual(rArch.source, 'archive-fallback');
});

// ── 9. Easter Eggs Regression Suite ──────────────────────────────────────
function loadEasterEggHelpers() {
    const src = readRootFile('src/content/ff-easter-eggs.js');
    const startMarker = '// ── EE_PURE_HELPERS_START ──';
    const endMarker = '// ── EE_PURE_HELPERS_END ──';
    const s = src.indexOf(startMarker);
    const e = src.indexOf(endMarker);
    assert.ok(s !== -1 && e !== -1 && e > s, 'Could not locate EE_PURE_HELPERS block in ff-easter-eggs.js');
    const sandbox = { Math, Number, String, Date, Array, Boolean, Object };
    vm.createContext(sandbox);
    vm.runInContext(src.slice(s, e), sandbox);
    return { helpers: sandbox, src };
}

suite('EasterEggs', '1. Late-night greeting strictly matches 12:00 AM - 3:59 AM local time', () => {
    const { helpers } = loadEasterEggHelpers();
    assert.strictEqual(helpers.isLateNightHour(-1), false);
    assert.strictEqual(helpers.isLateNightHour(0), true, '12:00 AM must be included');
    assert.strictEqual(helpers.isLateNightHour(1), true);
    assert.strictEqual(helpers.isLateNightHour(2), true);
    assert.strictEqual(helpers.isLateNightHour(3), true, '3:59 AM hour must be included');
    assert.strictEqual(helpers.isLateNightHour(4), false, '4:00 AM must be excluded');
    assert.strictEqual(helpers.isLateNightHour(12), false);
    assert.strictEqual(helpers.isLateNightHour(23), false);
    assert.strictEqual(helpers.isLateNightHour(NaN), false);

    // Local date key formatting (no UTC slice skew)
    const d = new Date(2026, 11, 23, 0, 7, 0);
    assert.strictEqual(helpers.getLocalDateKey(d), '2026-12-23');
    assert.strictEqual(helpers.formatLateNightClock(d), '12:07 AM');
    assert.strictEqual(helpers.formatLateNightClock(new Date(2026, 11, 23, 3, 45, 0)), '3:45 AM');

    // Messages reference accurate clock & avoid dark-mode-only wording
    for (let seed = 0; seed < 10; seed++) {
        const msg = helpers.pickLateNightMessage(d, seed);
        assert.ok(typeof msg === 'string' && msg.length > 15);
        assert.ok(!/2\s*am|3\s*am/i.test(msg), `Must not hardcode 2 AM / 3 AM at 12:07 AM: ${msg}`);
        assert.ok(!/eye strain|dark mode/i.test(msg), `Must remain mode-agnostic: ${msg}`);
        assert.ok(!/relative|curve/i.test(msg), `Must not joke about relative grading or curve: ${msg}`);
    }
});

suite('EasterEggs', '2. Toggle guilt-trip keeps ReFlex label intact with wiggle & light-mode-safe copy', () => {
    const { helpers } = loadEasterEggHelpers();
    const st = { turnedOffInSession: false, offIndex: 0, onIndex: 0 };

    // Cold ON stays silent
    const coldOn = helpers.getToggleGuiltAction(true, st);
    assert.strictEqual(coldOn.shouldToast, false);
    assert.strictEqual(coldOn.labelText, 'ReFlex');
    assert.strictEqual(coldOn.wiggle, false);

    // OFF cycles through all messages safely without mutating the ReFlex header label
    const offMsgs = new Set();
    for (let i = 0; i < 4; i++) {
        const off = helpers.getToggleGuiltAction(false, st);
        assert.strictEqual(off.shouldToast, true);
        assert.strictEqual(off.labelText, 'ReFlex');
        assert.strictEqual(off.revertLabelMs, 0);
        assert.strictEqual(off.wiggle, true);
        assert.ok(!/eye strain|blinding|dark mode/i.test(off.message), `Copy must be light-mode safe: ${off.message}`);
        offMsgs.add(off.message);
    }
    assert.strictEqual(offMsgs.size, 3, 'Should cycle across 3 distinct OFF messages');

    // ON after OFF welcomes back and resets session flag
    const backOn = helpers.getToggleGuiltAction(true, st);
    assert.strictEqual(backOn.shouldToast, true);
    assert.strictEqual(backOn.labelText, 'ReFlex');
    assert.strictEqual(backOn.revertLabelMs, 0);
    assert.strictEqual(backOn.wiggle, true);

    // Second ON without OFF stays silent again
    const repeatOn = helpers.getToggleGuiltAction(true, st);
    assert.strictEqual(repeatOn.shouldToast, false);
});

suite('EasterEggs', '3. Server-down detector catches 5xx/IIS/52x and rejects normal/CF pages', () => {
    const { helpers } = loadEasterEggHelpers();

    // True positives
    const r503 = helpers.detectServerDownPage({ pathname: '/Student/Marks', title: '503 Service Unavailable', bodyText: 'HTTP Error 503. The service is unavailable.' });
    assert.strictEqual(r503.isServerDown, true);
    assert.strictEqual(r503.badge, 'HTTP 503');
    assert.strictEqual(
        helpers.detectServerDownPage({ pathname: '/', title: '502 Bad Gateway', bodyText: 'Cloudflare 502 Bad Gateway' }).isServerDown,
        true
    );
    assert.strictEqual(
        helpers.detectServerDownPage({ pathname: '/', title: 'Connection timed out', bodyText: 'Error 522 Connection timed out — flexstudent.nu.edu.pk' }).isServerDown,
        true
    );
    assert.strictEqual(
        helpers.detectServerDownPage({ pathname: '/Student/Home', title: 'Runtime Error', bodyText: "Server Error in '/' Application. Object reference not set." }).isServerDown,
        true
    );
    assert.strictEqual(
        helpers.detectServerDownPage({ pathname: '/', title: '504 Gateway Time-out', bodyText: '504 Gateway Time-out nginx' }).isServerDown,
        true
    );

    // False positive guards
    assert.strictEqual(
        helpers.detectServerDownPage({ pathname: '/Student/Marks', title: '503 Service Unavailable', bodyText: 'Service Unavailable', hasPortalShell: true }).isServerDown,
        false
    );
    assert.strictEqual(
        helpers.detectServerDownPage({ pathname: '/Login', title: '500 Internal Server Error', bodyText: 'Internal Server Error', hasLoginForm: true }).isServerDown,
        false
    );
    assert.strictEqual(
        helpers.detectServerDownPage({ pathname: '/', title: 'Just a moment...', bodyText: 'Checking your browser before accessing flexstudent.nu.edu.pk' }).isServerDown,
        false
    );
    assert.strictEqual(
        helpers.detectServerDownPage({ pathname: '/cdn-cgi/challenge-platform/h/b', title: '503 Service Unavailable', bodyText: 'Service Unavailable' }).isServerDown,
        false
    );
    assert.strictEqual(
        helpers.detectServerDownPage({ pathname: '/', title: '503', bodyText: 'Service Unavailable', isCloudflareChallenge: true }).isServerDown,
        false
    );
    assert.strictEqual(
        helpers.detectServerDownPage({ pathname: '/Student/Challan.pdf', title: '500 Server Error', bodyText: 'Internal Server Error', hasPdfEmbed: true }).isServerDown,
        false
    );
    assert.strictEqual(
        helpers.detectServerDownPage({ pathname: '/Student/NotFound', title: '404 Not Found', bodyText: 'The requested URL was not found on this server.' }).isServerDown,
        false
    );
    assert.strictEqual(
        helpers.detectServerDownPage({ pathname: '/', title: '', bodyText: '   ' }).isServerDown,
        false
    );
});

suite('EasterEggs', '4. Skin A physics: ducking, aerial quiz, tall teacher, moving Point Bus & dt parity', () => {
    const { helpers } = loadEasterEggHelpers();

    assert.ok(helpers.computeObstacleMinGap(4.8) >= 185);
    assert.ok(helpers.computeObstacleMinGap(12) >= helpers.computeObstacleMinGap(4.8));
    assert.strictEqual(helpers.computeDinoSpeed(10000), 8.6);

    // Standing vs crouching hitbox shrinks height
    const standState = helpers.createDinoState(0);
    standState.ducking = false;
    standState.onGround = true;
    const duckState = helpers.createDinoState(0);
    duckState.ducking = true;
    duckState.onGround = true;
    const standBox = helpers.getPlayerHitbox(standState);
    const duckBox = helpers.getPlayerHitbox(duckState);
    assert.ok(duckBox.top < standBox.top, 'Crouching hitbox must be shorter than standing');

    // Aerial pop-quiz hits standing FASTian but passes cleanly over crouching FASTian
    const quiz = helpers.getObstacleSpec('aerial');
    quiz.x = 60;
    assert.strictEqual(helpers.checkDinoCollision(standBox, quiz, 4), true, 'Standing must collide with aerial pop-quiz');
    assert.strictEqual(helpers.checkDinoCollision(duckBox, quiz, 4), false, 'Crouching must dodge aerial pop-quiz');

    // Tall strict teacher (h=50) hits grounded runner but clears cleanly at jump apex
    const teacher = helpers.getObstacleSpec('teacher');
    assert.ok(teacher.h >= 48, 'Strict teacher must be tall');
    teacher.x = 60;
    assert.strictEqual(helpers.checkDinoCollision(standBox, teacher, 4), true, 'Grounded runner must hit tall teacher');
    const apexState = helpers.createDinoState(0);
    apexState.yOffset = 60;
    apexState.onGround = false;
    assert.strictEqual(helpers.checkDinoCollision(helpers.getPlayerHitbox(apexState), teacher, 4), false, 'Jump apex must clear tall teacher');

    // Point Bus moves faster toward player (1.32x) & respects fair spawn guard
    const bus = helpers.getObstacleSpec('bus');
    assert.strictEqual(bus.speedMult, 1.32, 'Point Bus must move faster than static obstacles');
    assert.ok(bus.w >= 72 && bus.h >= 36, 'Point Bus must be chunky and clearly bigger than the runner');
    assert.strictEqual(helpers.canSpawnFastBus([], 640), true);
    assert.strictEqual(helpers.canSpawnFastBus([{ x: 400 }], 640), false, 'Must not spawn fast bus right behind slow obstacle');
    assert.strictEqual(helpers.canSpawnFastBus([{ x: 200 }], 640), true, 'May spawn fast bus once ahead obstacle is clear');

    const moveSt = helpers.createDinoState(0);
    moveSt.status = 'playing';
    const slowObs = helpers.getObstacleSpec('fgrade');
    slowObs.x = 500;
    const fastBus = helpers.getObstacleSpec('bus');
    fastBus.x = 500;
    moveSt.obstacles.push(slowObs, fastBus);
    helpers.stepDinoRunner(moveSt, 1);
    const slowMoved = 500 - slowObs.x;
    const busMoved = 500 - fastBus.x;
    approxEqual(busMoved, slowMoved * 1.32, 1e-4, 'Point Bus must travel 1.32x faster per tick');

    // All 7 obstacle kinds return distinct non-empty crash roasts
    const kinds = ['fgrade', 'server', 'gate', 'lab', 'teacher', 'bus', 'aerial'];
    const stamps = new Set();
    for (const k of kinds) {
        const info = helpers.getCrashRoast(k);
        assert.ok(info && info.stamp && info.roast, `Missing crash roast for ${k}`);
        assert.ok(!/sessional-i|biometric|relative|curve/i.test(`${info.stamp} ${info.roast}`), `Disallowed wording in ${k} roast`);
        stamps.add(info.stamp);
    }
    assert.strictEqual(stamps.size, kinds.length, 'Each obstacle kind should have its own stamp');

    // 60Hz vs 120Hz delta-time parity
    const st60 = helpers.createDinoState(0);
    const st120 = helpers.createDinoState(0);
    st60.status = 'playing';
    st120.status = 'playing';
    st60.jumpBufferMs = 110;
    st120.jumpBufferMs = 110;
    for (let i = 0; i < 4; i++) helpers.stepDinoRunner(st60, 1);
    for (let i = 0; i < 8; i++) helpers.stepDinoRunner(st120, 0.5);
    approxEqual(st60.distance, st120.distance, 1e-4, 'Distance parity 60Hz vs 120Hz');
    approxEqual(st60.yOffset, st120.yOffset, 1.5, 'Jump height parity 60Hz vs 120Hz');

    // Huge dt spike clamps and never falls below ground
    const spike = helpers.createDinoState(0);
    spike.status = 'playing';
    spike.yOffset = 40;
    spike.vy = -120;
    spike.onGround = false;
    helpers.stepDinoRunner(spike, 50);
    assert.strictEqual(spike.yOffset, 0, 'Runner must clamp cleanly onto ground');
    assert.strictEqual(spike.onGround, true);

    // Collision sets game over & captures obstacle kind
    const hit = helpers.createDinoState(0);
    hit.status = 'playing';
    const hitTeacher = helpers.getObstacleSpec('teacher');
    hitTeacher.x = 60;
    hit.obstacles.push(hitTeacher);
    helpers.stepDinoRunner(hit, 1);
    assert.strictEqual(hit.status, 'over');
    assert.strictEqual(hit.lastHitKind, 'teacher');

    // Milestone ladder, 2k-5k specials & endgame cycling
    assert.strictEqual(helpers.getMilestoneMessage(100), 'QUIZ PASSED!');
    assert.strictEqual(helpers.getMilestoneMessage(700), "DEAN'S LIST!");
    assert.strictEqual(helpers.getMilestoneMessage(1000), "RECTOR'S LIST!");
    assert.strictEqual(helpers.getMilestoneMessage(1100), 'GRADUATION READY');
    assert.strictEqual(helpers.getMilestoneMessage(2000), 'HOW ARE U STILL ALIVE?!');
    assert.strictEqual(helpers.getMilestoneMessage(3000), 'OKAY, SERIOUSLY... SLEEP!');
    assert.strictEqual(helpers.getMilestoneMessage(4000), 'FLEX ADMIN CALLED. STOP.');
    assert.strictEqual(helpers.getMilestoneMessage(5000), 'LEGEND. GO GET CHAI.');
    assert.strictEqual(helpers.getMilestoneMessage(5100), 'GRADUATION READY');
    assert.ok(!/summa|cum\s*laude/i.test(helpers.getMilestoneMessage(1200)));

    // New high score triggers golden flash once when beating prior best >= 50
    const bestRun = helpers.createDinoState(60);
    bestRun.status = 'playing';
    bestRun.distance = 60 * 32;
    bestRun.score = 60;
    helpers.stepDinoRunner(bestRun, 2.5);
    helpers.stepDinoRunner(bestRun, 2.5);
    helpers.stepDinoRunner(bestRun, 2.5);
    assert.strictEqual(bestRun.newBestAnnounced, true);
    assert.strictEqual(bestRun.isNewBestFlash, true);
    assert.strictEqual(bestRun.milestoneText, 'NEW HIGH SCORE!');

    // Beating 699 at 700 queues DEAN'S LIST! right after NEW HIGH SCORE! finishes
    const overlapRun = helpers.createDinoState(699);
    overlapRun.status = 'playing';
    overlapRun.distance = 699 * 32 + 24;
    overlapRun.score = 699;
    helpers.stepDinoRunner(overlapRun, 2.5);
    assert.strictEqual(overlapRun.milestoneText, 'NEW HIGH SCORE!');
    assert.strictEqual(overlapRun.isNewBestFlash, true);
    assert.strictEqual(overlapRun.pendingMilestone, "DEAN'S LIST!");
    overlapRun.flashTimer = 0.5;
    helpers.stepDinoRunner(overlapRun, 1);
    assert.strictEqual(overlapRun.milestoneText, "DEAN'S LIST!");
    assert.strictEqual(overlapRun.isNewBestFlash, false);
    assert.strictEqual(overlapRun.pendingMilestone, '');

    // Aerial Pop Quiz matches ground speed (1.0x) so it doesn't creep onto a Tall Teacher
    assert.strictEqual(helpers.getObstacleSpec('aerial').speedMult, 1);

    // Stunt-hop preserved: holding duck while jumping yields a noticeably shorter hop apex
    const normalHop = helpers.createDinoState(0);
    normalHop.status = 'playing';
    normalHop.jumpBufferMs = 110;
    let normalMax = 0;
    for (let i = 0; i < 45; i++) {
        helpers.stepDinoRunner(normalHop, 1);
        if (normalHop.yOffset > normalMax) normalMax = normalHop.yOffset;
    }
    const stuntHop = helpers.createDinoState(0);
    stuntHop.status = 'playing';
    stuntHop.ducking = true;
    stuntHop.jumpBufferMs = 110;
    let stuntMax = 0;
    for (let i = 0; i < 45; i++) {
        helpers.stepDinoRunner(stuntHop, 1);
        if (stuntHop.yOffset > stuntMax) stuntMax = stuntHop.yOffset;
    }
    assert.ok(stuntMax > 20 && stuntMax < normalMax * 0.7, `Stunt hop (${stuntMax}) should stay lower than normal hop (${normalMax})`);
    assert.strictEqual(stuntHop.yOffset, 0, 'Stunt hop must land cleanly at ground level');
});

suite('EasterEggs', '5. Zero-blur canvas, wiring, print/reduced-motion isolation & excluded features', () => {
    const manifest = JSON.parse(readRootFile('manifest.json'));
    const jsList = manifest.content_scripts[1].js;
    const eeIdx = jsList.indexOf('src/content/ff-easter-eggs.js');
    const cjsIdx = jsList.indexOf('src/content/content.js');
    assert.ok(eeIdx !== -1 && eeIdx < cjsIdx, 'ff-easter-eggs.js must load before content.js');

    const { src } = loadEasterEggHelpers();
    assert.ok(!/\.fillText\s*\(/.test(src), 'Skin A zero-blur renderer must not call ctx.fillText');
    assert.ok(!/konami|flappy|pipe|crt-bar/i.test(src), 'Excluded Konami/Flappy/CRT features must not exist in ff-easter-eggs.js');
    assert.ok(!/relative|curve|biometric|sessional-i/i.test(src), 'ff-easter-eggs.js must not reference disallowed terms');

    const obs = readRootFile('src/content/ff-observer.js');
    assert.ok(obs.includes('ff-ee-server-down') && obs.includes('.ff-ee-game-shell'), 'ff-observer.js must ignore EE nodes');
    assert.ok(obs.includes('ffEasterEggs.onNavChange'), 'ff-observer.js must notify ffEasterEggs on SPA nav');
    assert.ok(obs.includes('ffEasterEggs.tearDown'), 'ff-observer.js must call ffEasterEggs.tearDown');

    const runMarks = readRootFile('src/content/runMarks.js');
    assert.ok(runMarks.includes('#ff-ee-server-down') && runMarks.includes('.ff-ee-game-shell'), 'runMarks.js GT_SKIP_SELECTOR must skip EE nodes');

    const css = readRootFile('src/content/styles.css');
    assert.ok(css.includes('#ff-ee-server-down') && css.includes('.ff-ee-game-shell') && css.includes('.ff-ee-overlay[hidden]'), 'styles.css must define Skin A styles & [hidden] guard');
    assert.ok(css.includes('body.ff-ee-server-down-body') && css.includes('body.ff-ee-server-down-body #ff-update-note'), 'styles.css must reset body margin & hide update note on 5xx pages');
    assert.ok(css.includes('prefers-reduced-motion: reduce') && css.includes('.ff-switch.ff-ee-wiggle'), 'styles.css must guard wiggle under reduced motion');
    const printIdx = css.indexOf('.ff-update-note,');
    const printSlice = css.slice(printIdx, printIdx + 400);
    assert.ok(printSlice.includes('.ff-toast') && printSlice.includes('#ff-ee-server-down') && printSlice.includes('.ff-ee-game-shell'), 'styles.css @media print must hide EE elements and toasts');

    // Race-condition & lifecycle guard checks
    assert.ok(src.includes('isGamePlaying'), 'ff-easter-eggs.js must export isGamePlaying');
    assert.ok(src.includes('visibilityState') && src.includes('isLoginPage'), 'Late-night toast must gate on visibilityState & skip /login');
    assert.ok(src.includes('isOutsideInteractiveControl') && src.includes('focusin') && src.includes('.ff-ee-hide-btn'), 'Keyboard handler must yield to focused controls & hide button');
    assert.ok(src.includes('ff-ee-server-down-body') && src.includes('ff-ee-server-down-body--raw'), 'Server-down page must manage body margin/raw classes');
    assert.ok(src.includes('chrome.storage.onChanged') && src.includes("area === 'local'") && src.includes('ff_ee_dino_best'), 'High score must use simple local chrome.storage key & cross-tab listener');
    assert.ok(src.includes('pagehide') && src.includes('_pendingSave'), 'Mid-run scores must flush on pagehide without dropping in-flight saves');
    assert.ok(!src.includes('chrome.storage.sync'), 'ff-easter-eggs.js must not use chrome.storage.sync');
    const contentSrcCheck = readRootFile('src/content/content.js');
    assert.ok(contentSrcCheck.includes('ffEasterEggs.isGamePlaying'), 'content.js must protect active Empty Marks runs during background sync');
});

suite('EasterEggs', '6. Simple local high-score sanitization, mid-run save & popup ? guard', () => {
    const { helpers } = loadEasterEggHelpers();

    assert.strictEqual(helpers.sanitizePositiveScore(582), 582);
    assert.strictEqual(helpers.sanitizePositiveScore(420.9), 420);
    assert.strictEqual(helpers.sanitizePositiveScore(99999999), 9999999);
    assert.strictEqual(helpers.sanitizePositiveScore(0), 0);
    assert.strictEqual(helpers.sanitizePositiveScore(-5), 0);
    assert.strictEqual(helpers.sanitizePositiveScore(NaN), 0);
    assert.strictEqual(helpers.sanitizePositiveScore(Infinity), 0);
    assert.strictEqual(helpers.sanitizePositiveScore(null), 0);
    assert.strictEqual(helpers.sanitizePositiveScore('oops'), 0);

    const popupJs = readRootFile('src/popup/popup.js');
    const replayIdx = popupJs.indexOf("replayBtn.addEventListener('click'");
    assert.ok(replayIdx !== -1 && popupJs.slice(replayIdx, replayIdx + 120).includes('closePopupGame();'), 'Clicking ? while playing in popup must close Campus Run first');

    const privacyMd = readRootFile('PRIVACY.md');
    assert.ok(privacyMd.includes('| Campus Run high score | Saves your local mini-game high score | `local` |'), 'PRIVACY.md must document Campus Run high score as local');
});

suite('EasterEggs', '7. Phone-only two-zone touch controls & desktop isolation', () => {
    const { helpers, src } = loadEasterEggHelpers();

    // Device gate: strictly false on desktop Chrome, Firefox, Windows touchscreen laptops & large tablets
    assert.strictEqual(
        helpers.isPhoneTouchEnvironment({ coarsePointer: false, hoverNone: false, maxTouchPoints: 0, mobileUa: false, shortSide: 1080 }),
        false,
        'Desktop Chrome mouse must stay disabled'
    );
    assert.strictEqual(
        helpers.isPhoneTouchEnvironment({ coarsePointer: false, hoverNone: false, maxTouchPoints: 10, mobileUa: false, shortSide: 900 }),
        false,
        'Windows touchscreen laptop must stay disabled'
    );
    assert.strictEqual(
        helpers.isPhoneTouchEnvironment({ coarsePointer: false, hoverNone: false, maxTouchPoints: 0, mobileUa: false, shortSide: 768 }),
        false,
        'Desktop Firefox must stay disabled'
    );
    assert.strictEqual(
        helpers.isPhoneTouchEnvironment({ coarsePointer: true, hoverNone: true, maxTouchPoints: 5, mobileUa: false, shortSide: 1024 }),
        false,
        'Large tablet without mobile UA must stay disabled'
    );
    assert.strictEqual(
        helpers.isPhoneTouchEnvironment({ coarsePointer: true, hoverNone: true, maxTouchPoints: 5, mobileUa: true, shortSide: 390 }),
        true,
        'Android/iOS phone portrait must enable two-zone touch controls'
    );
    assert.strictEqual(
        helpers.isPhoneTouchEnvironment({ coarsePointer: true, hoverNone: true, maxTouchPoints: 5, mobileUa: false, shortSide: 390 }),
        true,
        'Phone in Desktop-Site / landscape mode (shortSide <= 600) must enable two-zone touch controls'
    );
    assert.strictEqual(helpers.isPhoneTouchEnvironment(null), false);

    // Zone classifier: left half = duck, right half / midpoint / invalid = jump
    assert.strictEqual(helpers.classifyTouchZone(10, 0, 360), 'duck');
    assert.strictEqual(helpers.classifyTouchZone(179, 0, 360), 'duck');
    assert.strictEqual(helpers.classifyTouchZone(180, 0, 360), 'jump');
    assert.strictEqual(helpers.classifyTouchZone(350, 0, 360), 'jump');
    assert.strictEqual(helpers.classifyTouchZone(140, 100, 200), 'duck');
    assert.strictEqual(helpers.classifyTouchZone(210, 100, 200), 'jump');
    assert.strictEqual(helpers.classifyTouchZone(50, 0, 0), 'jump');
    assert.strictEqual(helpers.classifyTouchZone(50, 0, -10), 'jump');
    assert.strictEqual(helpers.classifyTouchZone(NaN, 0, 360), 'jump');

    // Smooth hold-to-jump without mid-air double jump
    const holdSt = helpers.createDinoState(0);
    holdSt.status = 'playing';
    holdSt.holdingJump = true;
    helpers.stepDinoRunner(holdSt, 1);
    assert.strictEqual(holdSt.onGround, false, 'Holding jump on ground must launch immediately');
    let prevVy = holdSt.vy;
    let landedOnce = false;
    let relaunched = false;
    for (let i = 0; i < 60; i++) {
        helpers.stepDinoRunner(holdSt, 1);
        if (!landedOnce) {
            if (holdSt.onGround) {
                landedOnce = true;
            } else {
                assert.ok(holdSt.vy < prevVy, 'Must never double-jump mid-air while holding jump');
                prevVy = holdSt.vy;
            }
        } else if (!holdSt.onGround && holdSt.vy > 0) {
            relaunched = true;
            break;
        }
    }
    assert.ok(landedOnce && relaunched, 'Holding jump must smoothly re-jump on landing without double-jumping');

    // Releasing hold mid-air lands cleanly and stays grounded
    holdSt.holdingJump = false;
    for (let i = 0; i < 60; i++) helpers.stepDinoRunner(holdSt, 1);
    assert.strictEqual(holdSt.onGround, true);
    assert.strictEqual(holdSt.yOffset, 0);

    // Continuous stunt-hop while holding both duck & jump stays lower than normal hop
    const stuntHold = helpers.createDinoState(0);
    stuntHold.status = 'playing';
    stuntHold.holdingJump = true;
    stuntHold.ducking = true;
    let stuntHoldApex = 0;
    for (let i = 0; i < 45; i++) {
        helpers.stepDinoRunner(stuntHold, 1);
        if (stuntHold.yOffset > stuntHoldApex) stuntHoldApex = stuntHold.yOffset;
    }
    assert.ok(stuntHoldApex > 20 && stuntHoldApex < 75, `Held stunt-hop (${stuntHoldApex}) should stay compact`);

    // Static wiring & CSS media gate checks
    assert.ok(src.includes('isPhoneTouchDevice') && src.includes('activeDuckPointers') && src.includes('activeJumpPointers') && src.includes('holdingJump') && src.includes('pointercancel'), 'ff-easter-eggs.js must wire phone detection, hold-to-jump & multi-touch cleanup');
    assert.ok(src.includes('mountPopupGame') && src.includes('ffEeNoAutoboot'), 'ff-easter-eggs.js must export mountPopupGame & guard autoboot in popup');
    const popupHtml = readRootFile('src/popup/popup.html');
    const popupJs = readRootFile('src/popup/popup.js');
    assert.ok(popupHtml.includes('id="playGameBtn"') && popupHtml.includes('data-ff-ee-no-autoboot="1"') && popupHtml.includes('../content/ff-easter-eggs.js'), 'popup.html must mount top-left game button & load ff-easter-eggs.js without autoboot');
    assert.ok(popupJs.includes('mountPopupGame') && popupJs.includes('closePopupGame'), 'popup.js must wire top-left Campus Run toggle');
    assert.ok(src.includes('ff-ee-phone-zones') && src.includes('ff-ee-touch-zones'), 'ff-easter-eggs.js must mount phone-only touch zone classes');
    const css = readRootFile('src/content/styles.css');
    assert.ok(css.includes('@media (pointer: coarse) and (hover: none)'), 'styles.css must strictly gate touch zones to coarse + hover:none devices');
    assert.ok(css.includes('.ff-ee-touch-zones[hidden]') && css.includes('ff-ee-zone-flicker'), 'styles.css must define [hidden] guard & flicker keyframes');
    assert.ok(css.includes('.ff-ee-viewport.ff-ee-phone-zones .ff-ee-zone'), 'styles.css must scope zone rules & reduced-motion override');

    // Phone-only virtual runway scaling (520px logical width) & fullscreen focus mode
    assert.strictEqual(helpers.computeWorldScale(360, false), 1, 'Desktop narrow window must stay unscaled');
    assert.strictEqual(helpers.computeWorldScale(640, false), 1, 'Desktop width must stay unscaled');
    const phoneScale = helpers.computeWorldScale(360, true);
    assert.ok(phoneScale < 1 && Math.round(360 / phoneScale) === 520, 'Portrait phone must scale to 520px logical runway');
    assert.strictEqual(helpers.computeWorldScale(640, true), 1, 'Landscape phone (>=520px) must stay unscaled');
    assert.ok(src.includes('ff-ee-fs-btn') && src.includes('isPhone && !options.isPopup'), 'Fullscreen button must be phone-only and excluded from popup');
    assert.ok(src.includes('ff-ee-fs-lock') && src.includes('ff-ee-game-shell--fullscreen'), 'ff-easter-eggs.js must toggle & clean up fullscreen lock');
    assert.ok(css.includes('.ff-ee-game-shell.ff-ee-game-shell--fullscreen') && css.includes('html.ff-ee-fs-lock'), 'styles.css must style fullscreen mode & scroll lock');
    assert.ok(css.includes('.ff-marks-empty-state') && css.includes('padding: 24px 0;'), 'styles.css must allow edge-to-edge empty state on mobile');
});

suite('EasterEggs', '8. Marks grade quips: all 12 grades (active + finalized), edge cases & copy guardrails', () => {
    const { helpers, src } = loadEasterEggHelpers();
    const tiers = ['A+', 'A', 'A-', 'B+', 'B', 'B-', 'C+', 'C', 'C-', 'D+', 'D', 'F'];

    // Edge cases: ungraded, invalid weight, invalid tier
    assert.strictEqual(helpers.getMarksGradeQuip('A+', 0, 100, 'CS1001:A+:2026-12-26'), '');
    assert.strictEqual(helpers.getMarksGradeQuip('F', -5, 100, 'CS1001:F:2026-12-26'), '');
    assert.strictEqual(helpers.getMarksGradeQuip('A', NaN, 100, 'CS1001:A:2026-12-26'), '');
    assert.strictEqual(helpers.getMarksGradeQuip('Z', 50, 50, 'CS1001:Z:2026-12-26'), '');
    assert.strictEqual(helpers.getMarksGradeQuip(null, 50, 50, 'CS1001:x:2026-12-26'), '');

    // Early days (< 10% graded) always uses MARKS_QUIPS_EARLY regardless of tier
    const earlyPool = vm.runInNewContext('MARKS_QUIPS_EARLY', helpers);
    const activeMap = vm.runInNewContext('MARKS_QUIPS_ACTIVE', helpers);
    const finalMap = vm.runInNewContext('MARKS_QUIPS_FINAL', helpers);
    assert.strictEqual(earlyPool.length, 5);
    assert.ok(earlyPool.includes(helpers.getMarksGradeQuip('A+', 5, 95, 'CS1001:A+:2026-12-26')));
    assert.ok(earlyPool.includes(helpers.getMarksGradeQuip('F', 9.9, 90.1, 'CS1001:F:2026-12-26')));

    // All 12 tiers exist for both active and finalized states, and return valid non-empty lines
    for (const t of tiers) {
        assert.ok(Array.isArray(activeMap[t]) && activeMap[t].length === 5, `Active pool missing/invalid for ${t}`);
        assert.ok(Array.isArray(finalMap[t]) && finalMap[t].length === 5, `Final pool missing/invalid for ${t}`);

        const activeMsg = helpers.getMarksGradeQuip(t, 50, 50, `CS1001:${t}:2026-12-26`);
        const activeMsgRepeat = helpers.getMarksGradeQuip(t, 50, 50, `CS1001:${t}:2026-12-26`);
        assert.strictEqual(activeMsg, activeMsgRepeat, `Determinism failed for active ${t}`);
        assert.ok(activeMap[t].includes(activeMsg), `Active message for ${t} must come from active pool`);

        const finalMsg = helpers.getMarksGradeQuip(t, 100, 0, `CS1001:${t}:2026-12-26`);
        const finalMsgRepeat = helpers.getMarksGradeQuip(t, 100, 0, `CS1001:${t}:2026-12-26`);
        assert.strictEqual(finalMsg, finalMsgRepeat, `Determinism failed for final ${t}`);
        assert.ok(finalMap[t].includes(finalMsg), `Final message for ${t} must come from final pool`);

        // ungradedWeight omitted with gradedWeight >= 99.99 also counts as finalized
        const finalByWeight = helpers.getMarksGradeQuip(t, 100, undefined, `CS1001:${t}:2026-12-26`);
        assert.ok(finalMap[t].includes(finalByWeight), `Final message fallback failed for ${t}`);
    }

    // Lowercase/padded tier normalization
    assert.ok(activeMap['B+'].includes(helpers.getMarksGradeQuip(' b+ ', 45, 55, 'CS1001:B+:2026-12-26')));

    // Copy guardrails: strictly secular, no disallowed terms, no future-assessment wording in finalized pools
    const religiousRe = /\b(masha\s?allah|mashallah|alhamdulillah|insha\s?allah|inshallah|subhanallah|bismillah|allah|dua|namaz)\b/i;
    const disallowedRe = /\b(relative|curve|biometric|sessional-?i|summa|cum laude|eye strain)\b/i;
    const futureAssessRe = /\b(weightage left|remaining weightage|next one|next assessment|assessment drops)\b/i;

    const allMsgs = [
        ...earlyPool,
        ...tiers.flatMap(t => activeMap[t]),
        ...tiers.flatMap(t => finalMap[t])
    ];
    for (const msg of allMsgs) {
        assert.ok(!religiousRe.test(msg), `Religious term found in quip: ${msg}`);
        assert.ok(!disallowedRe.test(msg), `Disallowed term found in quip: ${msg}`);
    }
    for (const t of tiers) {
        for (const msg of finalMap[t]) {
            assert.ok(!futureAssessRe.test(msg), `Future-assessment wording found in finalized ${t}: ${msg}`);
        }
    }

    // Tone mapping: neutral A+..C-, warn D+/D, danger F, final golden (except F -> neutral)
    for (const t of ['A+', 'A', 'A-', 'B+', 'B', 'B-', 'C+', 'C', 'C-']) {
        assert.strictEqual(helpers.getMarksGradeQuipTone(t, 50, 50), 'neutral', `Active ${t} must be neutral`);
    }
    assert.strictEqual(helpers.getMarksGradeQuipTone('D+', 50, 50), 'warn', 'Active D+ must be warn');
    assert.strictEqual(helpers.getMarksGradeQuipTone('D', 50, 50), 'warn', 'Active D must be warn');
    assert.strictEqual(helpers.getMarksGradeQuipTone('F', 50, 50), 'danger', 'Active F must be danger');
    assert.strictEqual(helpers.getMarksGradeQuipTone('F', 5, 95), 'neutral', 'Early F must be neutral');
    assert.strictEqual(helpers.getMarksGradeQuipTone('D', 5, 95), 'neutral', 'Early D must be neutral');
    assert.strictEqual(helpers.getMarksGradeQuipTone('A+', 0, 100), 'neutral', 'Ungraded must be neutral');
    assert.strictEqual(helpers.getMarksGradeQuipTone('Z', 50, 50), 'neutral', 'Invalid tier must be neutral');
    for (const t of ['A+', 'A', 'A-', 'B+', 'B', 'B-', 'C+', 'C', 'C-', 'D+', 'D']) {
        assert.strictEqual(helpers.getMarksGradeQuipTone(t, 100, 0), 'final', `Finalized ${t} must be final`);
        assert.strictEqual(helpers.getMarksGradeQuipTone(t, 100, undefined), 'final', `Finalized ${t} (omitted ungradedWeight) must be final`);
    }
    assert.strictEqual(helpers.getMarksGradeQuipTone('F', 100, 0), 'neutral', 'Finalized F must be neutral');

    // Click-to-roll never repeats the current message across all pools
    const early0 = earlyPool[0];
    assert.notStrictEqual(helpers.getNextMarksGradeQuip('A+', 5, 95, early0), early0, 'Early click-to-roll must rotate');
    for (const t of tiers) {
        const a0 = activeMap[t][0];
        const aNext = helpers.getNextMarksGradeQuip(t, 50, 50, a0);
        assert.ok(activeMap[t].includes(aNext) && aNext !== a0, `Active click-to-roll failed for ${t}`);
        const f0 = finalMap[t][0];
        const fNext = helpers.getNextMarksGradeQuip(t, 100, 0, f0);
        assert.ok(finalMap[t].includes(fNext) && fNext !== f0, `Final click-to-roll failed for ${t}`);
    }
    assert.strictEqual(helpers.getNextMarksGradeQuip('A+', 0, 100, ''), '', 'Ungraded click-to-roll must return empty');

    // Static wiring checks across ff-easter-eggs.js, content.js, and styles.css
    assert.ok(/window\.ffEasterEggs\s*=\s*\{[\s\S]*\bgetMarksGradeQuip\b[\s\S]*\bgetMarksGradeQuipTone\b[\s\S]*\bgetNextMarksGradeQuip\b[\s\S]*\bsyncMarksGradeQuip\b/.test(src), 'ff-easter-eggs.js must export getMarksGradeQuip, getMarksGradeQuipTone, getNextMarksGradeQuip & syncMarksGradeQuip');
    assert.ok(src.includes("'ff-quip-sp'") && src.includes('animationiteration'), 'ff-easter-eggs.js must create ff-quip-sp sparkles and randomize on animationiteration');
    const contentJs = readRootFile('src/content/content.js');
    const callMatches = contentJs.match(/getMarksGradeQuip\?\.\(/g) || [];
    assert.ok(callMatches.length >= 2, 'content.js must call getMarksGradeQuip in both initial render and late Grand Total update');
    assert.ok(contentJs.includes('const gradeQuip = window.ffEasterEggs?.getMarksGradeQuip?.('), 'content.js missing initial gradeQuip wiring');
    assert.ok(contentJs.includes('const refreshedQuip = window.ffEasterEggs?.getMarksGradeQuip?.('), 'content.js missing late Grand Total refreshedQuip wiring');
    assert.ok(contentJs.includes('data-quip-tone=') && contentJs.includes('syncMarksGradeQuip'), 'content.js must wire data-quip-tone and syncMarksGradeQuip in both render sites');
    const syncMatches = contentJs.match(/syncMarksGradeQuip/g) || [];
    assert.ok(syncMatches.length >= 3, 'content.js must call syncMarksGradeQuip in both initial render and late Grand Total update');
    const gtBlockStart = contentJs.indexOf('// ── SURGICAL UPDATE OF ENTIRE PERFORMANCE CARD ──');
    assert.ok(gtBlockStart !== -1 && contentJs.slice(gtBlockStart, gtBlockStart + 600).includes('ungradedWeight'), 'Late Grand Total block must destructure ungradedWeight');

    const css = readRootFile('src/content/styles.css');
    assert.ok(css.includes('.ff-grade-quip {') && css.includes('html.ff-dark .ff-grade-quip'), 'styles.css must define Light and Dark .ff-grade-quip rules');
    assert.ok(css.includes('[data-quip-tone="warn"]') && css.includes('[data-quip-tone="danger"]') && css.includes('[data-quip-tone="final"]'), 'styles.css must define warn, danger, and final tone rules');
    assert.ok(css.includes('.ff-grade-quip-text') && css.includes('.ff-quip-sp') && css.includes('@keyframes ff-quip-twinkle'), 'styles.css must define .ff-grade-quip-text, .ff-quip-sp, and @keyframes ff-quip-twinkle');
    assert.ok(css.includes('animation: ff-quip-gold-sheen 3.6s ease-in-out infinite;') && css.includes('@keyframes ff-quip-gold-sheen'), 'styles.css must repeat ff-quip-gold-sheen smoothly');
    const bottomReducedIdx = css.lastIndexOf('@media (prefers-reduced-motion: reduce)');
    assert.ok(bottomReducedIdx !== -1 && !css.slice(bottomReducedIdx).includes('.ff-grade-quip') && !css.slice(bottomReducedIdx).includes('.ff-quip-sp'), 'Golden sweep & sparkles must not be disabled under prefers-reduced-motion');
    const printIdx = css.indexOf('/* Hide update note and tab warning dots during print/PDF export */');
    assert.ok(printIdx !== -1 && css.slice(printIdx, printIdx + 600).includes('.ff-grade-quip'), 'styles.css must hide .ff-grade-quip in @media print');
});

// ── ReFlex Wrapped Analytics & Persona Suite ────────────────────────────
function loadWrappedStats() {
    const src = readRootFile('src/content/ff-wrapped-stats.js');
    const mod = { exports: {} };
    const sandbox = { module: mod, exports: mod.exports, Math, Map, Set, Array, Number, Object, String, Boolean, RegExp, parseFloat, parseInt, console };
    vm.createContext(sandbox);
    vm.runInContext(src, sandbox);
    return mod.exports;
}

suite('Wrapped', 'Semester Wrapped stats, deltas, repeats & non-credit exclusion', () => {
    const W = loadWrappedStats();
    const sems = [
        {
            name: 'Fall 2025',
            courses: [
                { code: 'CS1001', name: 'Programming Fundamentals', grade: 'C', crhrs: '3', points: '2.00' },
                { code: 'MT1001', name: 'Calculus', grade: 'B', crhrs: '3', points: '3.00' },
                { code: 'SS1001', name: 'Seminar', grade: 'S', crhrs: '0', type: 'Non-Credit' }
            ]
        },
        {
            name: 'Spring 2026',
            courses: [
                { code: 'CS1001', name: 'Programming Fundamentals', grade: 'A', crhrs: '3', points: '4.00' },
                { code: 'CS1002', name: 'Data Structures', grade: 'A+', crhrs: '4', points: '4.00' },
                { code: 'EE1001', name: 'DLD', grade: 'B+', crhrs: '3', points: '3.33' },
                { code: 'SS1002', name: 'Civics', grade: 'W', crhrs: '2' }
            ]
        }
    ];
    const stats = W.computeSemesterWrappedStats(sems, 1);
    assert.strictEqual(stats.mode, 'semester');
    assert.strictEqual(stats.title, 'Spring 2026');
    approxEqual(stats.sgpa, 3.80, 0.01, 'Spring 2026 SGPA');
    approxEqual(stats.prevSgpa, 2.50, 0.01, 'Prev SGPA');
    approxEqual(stats.sgpaDelta, 1.30, 0.01, 'SGPA delta');
    assert.strictEqual(stats.totalCourses, 3, 'Withdrawn course excluded from totalCourses');
    assert.strictEqual(stats.semCredits, 10, 'Withdrawn & non-credit excluded from semCredits');
    assert.strictEqual(stats.aCount, 2, 'A+ and A count');
    assert.strictEqual(stats.repeatRedemptions.length, 1, 'CS1001 C->A redemption detected');
    assert.strictEqual(stats.repeatRedemptions[0].fromGrade, 'C');
    assert.strictEqual(stats.repeatRedemptions[0].toGrade, 'A');
    assert.strictEqual(stats.persona.id, 'deans_architect', 'SGPA >= 3.50 triggers Dean\'s List Architect');
});

suite('Wrapped', 'Journey Wrapped trend, best semester & biggest comeback', () => {
    const W = loadWrappedStats();
    const sems = [
        { name: 'Fall 2024', courses: [{ code: 'CS1001', name: 'PF', grade: 'C', crhrs: '3' }] },
        { name: 'Spring 2025', courses: [{ code: 'CS1002', name: 'OOP', grade: 'B+', crhrs: '3' }] },
        { name: 'Fall 2025', courses: [{ code: 'CS2001', name: 'DSA', grade: 'A', crhrs: '3' }] }
    ];
    const stats = W.computeJourneyWrappedStats(sems);
    assert.strictEqual(stats.mode, 'journey');
    assert.strictEqual(stats.totalSemesters, 3);
    assert.strictEqual(stats.gradedSemesters, 3);
    assert.strictEqual(stats.trendPoints.length, 3);
    assert.strictEqual(stats.bestSemester.name, 'Fall 2025');
    approxEqual(stats.bestSemester.sgpa, 4.0, 0.01);
    assert.strictEqual(stats.biggestComeback.fromName, 'Fall 2024');
    assert.strictEqual(stats.biggestComeback.toName, 'Spring 2025');
    approxEqual(stats.biggestComeback.delta, 1.33, 0.01);
});

suite('Wrapped', 'Pending semester & empty data never produce NaN', () => {
    const W = loadWrappedStats();
    const sems = [
        { name: 'Fall 2025', courses: [{ code: 'CS2001', name: 'DSA', grade: 'A', crhrs: '3' }] },
        { name: 'Spring 2026', courses: [{ code: 'CS3001', name: 'OS', grade: '-', crhrs: '3' }] },
        { name: 'Fall 2026', courses: [{ code: 'CS3002', name: 'DB', grade: 'A', crhrs: '3' }, { code: 'CS3003', name: 'CN', grade: 'I', crhrs: '3' }] }
    ];
    const done = W.computeSemesterWrappedStats(sems, 0);
    assert.strictEqual(done.isOngoing, false);
    assert.strictEqual(done.pendingCount, 0);

    const allPending = W.computeSemesterWrappedStats(sems, 1);
    assert.strictEqual(allPending.isPending, true);
    assert.strictEqual(allPending.isOngoing, true);
    assert.strictEqual(allPending.pendingCount, 1);
    assert.strictEqual(allPending.sgpa, null);
    assert.strictEqual(allPending.lastCompletedSemIdx, 0);
    assert.strictEqual(allPending.lastCompletedSemName, 'Fall 2025');
    assert.strictEqual(allPending.persona.id, 'semester_survivor');

    const partial = W.computeSemesterWrappedStats(sems, 2);
    assert.strictEqual(partial.isOngoing, true, 'Partially graded semester with I grade is ongoing');
    assert.strictEqual(partial.pendingCount, 1);
    assert.strictEqual(partial.lastCompletedSemIdx, 0);

    assert.strictEqual(W.computeSemesterWrappedStats([], 0), null);
    assert.strictEqual(W.computeJourneyWrappedStats([]), null);
});

suite('Wrapped', 'Marks enrichment respects Best-of-N dropped items & class avg', () => {
    const W = loadWrappedStats();
    const marksData = [
        {
            courseName: 'CS2001 - Data Structures',
            categories: [
                {
                    name: 'Quizzes',
                    items: [
                        { label: 'Quiz 1', obtained: 2, total: 10, weight: 2, avg: 6, isDropped: true },
                        { label: 'Quiz 2', obtained: 9, total: 10, weight: 2, avg: 7 },
                        { label: 'Quiz 3', obtained: 10, total: 10, weight: 2, avg: 7.5 }
                    ]
                }
            ],
            grandTotal: { totalMarks: 100, obtainedMarks: 91 }
        }
    ];
    const m = W.computeMarksEnrichment(marksData);
    assert.strictEqual(m.totalAssessments, 2, 'Dropped quiz must be excluded');
    assert.strictEqual(m.beatClassAvgCount, 2);
    assert.strictEqual(m.beatClassAvgPct, 100);
    assert.strictEqual(m.highestAssessment.itemName, 'Quiz 3');
    assert.strictEqual(m.highestAssessment.pct, 100);
    assert.strictEqual(m.topMarksCourse.pct, 91);
    assert.ok(m.biggestWinVsClass && m.biggestWinVsClass.code === 'CS2001', 'Course-level biggest win');
    approxEqual(m.biggestWinVsClass.yourPct, 91.0, 0.1, 'Course total is 91%');
    approxEqual(m.biggestWinVsClass.classAvgPct, 72.5, 0.1, 'Weighted class avg of non-dropped quizzes is 72.5%');
    approxEqual(m.biggestWinVsClass.marginPct, 18.5, 0.1, '91.0 - 72.5 = 18.5%');
});

suite('Wrapped', 'hardestCourseSurvived picks lowest class average across courses', () => {
    const W = loadWrappedStats();
    const m = W.computeMarksEnrichment([
        { courseName: 'CS2001 - DSA', categories: [{ name: 'Q', items: [{ label: 'Q1', obtained: 8, total: 10, weight: 5, avg: 7 }] }], grandTotal: { totalMarks: 100, obtainedMarks: 82, classAverage: 68 } },
        { courseName: 'EE2003 - COAL', categories: [{ name: 'Q', items: [{ label: 'Q1', obtained: 7, total: 10, weight: 5, avg: 4.5 }] }], grandTotal: { totalMarks: 100, obtainedMarks: 74, classAverage: 52.5 } }
    ]);
    assert.strictEqual(m.hardestCourseSurvived.code, 'EE2003');
    approxEqual(m.hardestCourseSurvived.classAvgPct, 52.5, 0.1);
    approxEqual(m.hardestCourseSurvived.yourPct, 74.0, 0.1);
    assert.strictEqual(m.biggestWinVsClass.code, 'CS2001');
    approxEqual(m.biggestWinVsClass.yourPct, 82.0, 0.1);
    approxEqual(m.biggestWinVsClass.classAvgPct, 68.0, 0.1);

    const noAvg = W.computeMarksEnrichment([
        { courseName: 'SS1001 - Ethics', categories: [{ name: 'Q', items: [{ label: 'Q1', obtained: 9, total: 10, weight: 5 }] }], grandTotal: { totalMarks: 100, obtainedMarks: 90 } }
    ]);
    assert.strictEqual(noAvg.biggestWinVsClass, null, 'No class average yields null biggestWinVsClass');
    assert.strictEqual(noAvg.hardestCourseSurvived, null, 'No class average yields null hardestCourseSurvived');
});

suite('Wrapped', 'Attendance HTML parser & enrichment handles 100% and 80% cliff', () => {
    const W = loadWrappedStats();
    const html = `
        <h4>CS2001 - Data Structures</h4>
        <table>
            <tr><th>Lecture #</th><th>Date</th><th>Duration (Hours)</th><th>Presence</th></tr>
            <tr><td>1</td><td>01 Sep</td><td>1.5</td><td>P</td></tr>
            <tr><td>2</td><td>03 Sep</td><td>1.5</td><td>P</td></tr>
            <tr><td>3</td><td>08 Sep</td><td>1.5</td><td>P</td></tr>
            <tr><td>4</td><td>10 Sep</td><td>1.5</td><td>P</td></tr>
            <tr><td>5</td><td>15 Sep</td><td>1.5</td><td>A</td></tr>
        </table>
        <h4>EE1001 - Logic Design</h4>
        <table>
            <tr><th>Lecture #</th><th>Duration</th><th>Presence</th></tr>
            <tr><td>1</td><td>3</td><td>P</td></tr>
            <tr><td>2</td><td>3</td><td>P</td></tr>
        </table>
    `;
    const parsed = W.parseAttendanceHtml(html);
    assert.strictEqual(parsed.length, 2);
    const att = W.computeAttendanceEnrichment(parsed);
    assert.strictEqual(att.perfectCourses.length, 1);
    assert.strictEqual(att.perfectCourses[0].code, 'EE1001');
    assert.strictEqual(att.closestCall.code, 'CS2001');
    approxEqual(att.closestCall.pct, 80.0, 0.1, 'CS2001 is 4/5 = 80%');
    assert.strictEqual(W.parseAttendanceHtml('<html>broken</html>').length, 0);
});

suite('Wrapped', 'Deterministic persona selection covers Semester & Full Journey archetypes', () => {
    const W = loadWrappedStats();
    const mk = (overrides) => ({
        mode: 'semester', sgpa: 2.5, cgpa: 2.5, sgpaDelta: null, semCredits: 15, totalCredits: 45,
        totalCourses: 5, aCount: 0, fCount: 0, isPending: false, marks: null, attendance: null,
        topGrade: 'B+', biggestComeback: null, repeatRedemptions: [], totalSemesters: 4, ...overrides
    });
    // Semester archetypes
    assert.strictEqual(W.selectAcademicPersona(mk({ sgpa: 4.00 })).id, 'rectors_legend');
    assert.strictEqual(W.selectAcademicPersona(mk({ sgpa: 3.50 })).id, 'deans_architect');
    assert.strictEqual(W.selectAcademicPersona(mk({ sgpa: 3.10, sgpaDelta: 0.60 })).id, 'comeback_kid');
    assert.strictEqual(W.selectAcademicPersona(mk({ attendance: { overallPct: 84, totalPresentHours: 40, totalAbsentHours: 8, perfectCourses: [], closestCall: { code: 'CS1001', pct: 81.2 } } })).id, 'tightrope_walker');
    assert.strictEqual(W.selectAcademicPersona(mk({ attendance: { overallPct: 96, totalPresentHours: 48, totalAbsentHours: 2, perfectCourses: [{}, {}], closestCall: { code: 'CS1001', pct: 92 } } })).id, 'attendance_ghostbuster');
    assert.strictEqual(W.selectAcademicPersona(mk({ marks: { totalAssessments: 10, comparableAvgCount: 8, beatClassAvgCount: 6, beatClassAvgPct: 75, highestAssessment: null } })).id, 'curve_breaker');
    assert.strictEqual(W.selectAcademicPersona(mk({ semCredits: 19 })).id, 'heavy_lifter');
    assert.strictEqual(W.selectAcademicPersona(mk({ sgpa: 3.25, fCount: 0 })).id, 'steady_climber');
    assert.strictEqual(W.selectAcademicPersona(mk({ sgpa: 2.10, fCount: 1 })).id, 'semester_survivor');

    // Full Journey archetypes (distinct from Semester titles)
    const mkJ = (overrides) => mk({ mode: 'journey', cgpa: 2.5, sgpa: 2.5, ...overrides });
    assert.strictEqual(W.selectAcademicPersona(mkJ({ cgpa: 4.00 })).id, 'journey_immortal');
    assert.strictEqual(W.selectAcademicPersona(mkJ({ cgpa: 3.55 })).id, 'journey_deans_veteran');
    assert.strictEqual(W.selectAcademicPersona(mkJ({ cgpa: 3.10, biggestComeback: { fromName: 'Fall 2024', toName: 'Spring 2025', delta: 0.65 } })).id, 'journey_phoenix');
    assert.strictEqual(W.selectAcademicPersona(mkJ({ cgpa: 2.80, repeatRedemptions: [{ code: 'CS1001', fromGrade: 'D', toGrade: 'A', gain: 3 }] })).id, 'journey_redemption');
    assert.strictEqual(W.selectAcademicPersona(mkJ({ cgpa: 2.80, totalCredits: 102 })).id, 'journey_marathoner');
    assert.strictEqual(W.selectAcademicPersona(mkJ({ cgpa: 3.20, fCount: 0 })).id, 'journey_consistent');
    assert.strictEqual(W.selectAcademicPersona(mkJ({ cgpa: 2.30, fCount: 1 })).id, 'journey_voyager');

    // topGrade populated cleanly when student has no A / A+
    const noA = W.computeSemesterWrappedStats([{
        name: 'Fall 2025',
        courses: [
            { code: 'CS1001', name: 'PF', grade: 'B+', crhrs: '3' },
            { code: 'MT1001', name: 'Calc', grade: 'C', crhrs: '3' }
        ]
    }], 0);
    assert.strictEqual(noA.aCount, 0);
    assert.strictEqual(noA.topGrade, 'B+');
});

suite('Wrapped', 'Latest repeat attempt replaces earlier (higher or lower) & 4cr A beats 3cr A+', () => {
    const W = loadWrappedStats();
    // 1. Improved repeat (C -> A) and dropped repeat (A -> C), plus pending retake (must not wipe finalized B+)
    const sems = [
        {
            name: 'Fall 2024',
            courses: [
                { code: 'CS1001', name: 'PF', grade: 'C', crhrs: '3' },
                { code: 'MT1001', name: 'Calculus', grade: 'A', crhrs: '3' },
                { code: 'EE1001', name: 'DLD', grade: 'B+', crhrs: '3' }
            ]
        },
        {
            name: 'Spring 2025',
            courses: [
                { code: 'CS1001', name: 'PF', grade: 'A', crhrs: '3' },      // improved C -> A
                { code: 'MT1001', name: 'Calculus', grade: 'C', crhrs: '3' }, // dropped A -> C
                { code: 'EE1001', name: 'DLD', grade: 'I', crhrs: '3' },      // pending retake must keep B+
                { code: 'CS2001', name: 'DSA', grade: 'A', crhrs: '4' },      // 4cr A
                { code: 'SS1001', name: 'Ethics', grade: 'A+', crhrs: '3' }   // 3cr A+
            ]
        }
    ];
    const journey = W.computeJourneyWrappedStats(sems);
    assert.strictEqual(journey.aCount, 3, 'MT1001 older A replaced by C; only CS1001(A), CS2001(A), SS1001(A+) remain');
    assert.strictEqual(journey.topCourses[0].code, 'CS2001', '4cr A must beat 3cr A+');
    assert.strictEqual(journey.topCourses[0].grade, 'A');
    const cBucket = journey.gradeBreakdown.find(b => b.label === 'C');
    assert.ok(cBucket && cBucket.courses.length === 1 && cBucket.courses[0].code === 'MT1001', 'Only dropped MT1001 C should remain in C bucket');
    const bpBucket = journey.gradeBreakdown.find(b => b.label === 'B+');
    assert.ok(bpBucket && bpBucket.courses.some(c => c.code === 'EE1001'), 'Pending I retake must not erase finalized B+');
    assert.strictEqual(journey.repeatCount, 3, 'All 3 repeated courses (CS1001, MT1001, EE1001) count toward repeatCount');
    assert.strictEqual(journey.repeatRedemptions.length, 1, 'Only improved CS1001 counts as a redemption');

    const droppedOnly = W.computeJourneyWrappedStats([
        { name: 'Fall 2024', courses: [{ code: 'MT1001', name: 'Calculus', grade: 'A', crhrs: '3' }] },
        { name: 'Spring 2025', courses: [{ code: 'MT1001', name: 'Calculus', grade: 'C', crhrs: '3' }] }
    ]);
    assert.strictEqual(droppedOnly.repeatCount, 1, 'Dropped repeat must still increment repeatCount');
    assert.strictEqual(droppedOnly.repeatRedemptions.length, 0, 'Dropped repeat must not count as a redemption');
});

suite('Wrapped', 'Property-based invariants & audit regressions (remarks-withdrawn, 0h att, dup tables)', () => {
    const W = loadWrappedStats();

    // Regression #1: Remarks-only withdrawal must not mark a finished semester ongoing
    const wdSem = W.computeSemesterWrappedStats([{
        name: 'Fall 2025',
        courses: [
            { code: 'CS2001', name: 'DSA', grade: 'A', crhrs: '3' },
            { code: 'SS1001', name: 'Civics', grade: '-', crhrs: '3', remarks: 'Withdrawn' }
        ]
    }], 0);
    assert.strictEqual(wdSem.isOngoing, false);
    assert.strictEqual(wdSem.pendingCount, 0);
    assert.strictEqual(wdSem.totalCourses, 1);
    assert.strictEqual(wdSem.semCredits, 3);

    // Regression #2: 0-duration attendance row counts as 0h, not 1h
    const zeroAtt = W.parseAttendanceHtml('<h4>CS2001 - DSA</h4><table><tr><th>Date</th><th>Duration</th><th>Presence</th></tr><tr><td>1</td><td>0</td><td>P</td></tr><tr><td>2</td><td>1.5</td><td>A</td></tr></table>');
    assert.strictEqual(zeroAtt.length, 1);
    assert.strictEqual(zeroAtt[0].presentHours, 0);
    assert.strictEqual(zeroAtt[0].absentHours, 1.5);
    assert.strictEqual(zeroAtt[0].pct, 0);

    // Regression #4: Identical attendance tables resolve to their own course headings
    const dupAtt = W.parseAttendanceHtml(
        '<h4>CS2001 - Data Structures</h4><table><tr><th>#</th><th>Duration</th><th>Presence</th></tr><tr><td>1</td><td>3</td><td>P</td></tr></table>' +
        '<h4>EE2003 - Computer Org</h4><table><tr><th>#</th><th>Duration</th><th>Presence</th></tr><tr><td>1</td><td>3</td><td>P</td></tr></table>'
    );
    assert.strictEqual(dupAtt.length, 2);
    assert.strictEqual(dupAtt[0].code, 'CS2001');
    assert.strictEqual(dupAtt[1].code, 'EE2003');

    // Deterministic Mulberry32 PRNG property-based fuzz checks (500 transcripts, 200 marks, 200 attendance)
    let seed = 0x5EED1234;
    const rnd = () => {
        seed |= 0; seed = seed + 0x6D2B79F5 | 0;
        let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
        t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
        return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
    const pick = (a) => a[Math.floor(rnd() * a.length)];
    const int = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));

    const GRADES = ['A+','A','A-','B+','B','B-','C+','C','C-','D+','D','F','FA','W','I','IP','-','','NC','S','U','P','TBA'];
    const CODES = ['CS1001','CS1002','CS2001','MT1001','EE1001','SS1001','MG1001','CL1001'];
    const SEM_PERSONAS = new Set(['rectors_legend','deans_architect','comeback_kid','tightrope_walker','attendance_ghostbuster','curve_breaker','heavy_lifter','steady_climber','semester_survivor']);

    for (let t = 0; t < 500; t++) {
        const sems = [];
        const n = int(1, 6);
        for (let i = 0; i < n; i++) {
            const courses = [];
            for (let j = 0; j < int(0, 7); j++) {
                const code = pick(CODES);
                courses.push({
                    code, name: code + ' - Course ' + j, grade: pick(GRADES),
                    crhrs: pick(['0','1','2','3','4','-1','','3.5','abc']),
                    points: pick(['','4.00','3.67','3.00','2.00','0.00','NaN','-1','5.5']),
                    type: pick(['Core','Lab','Non-Credit','NC','Audit','']),
                    remarks: pick(['','Repeat','Withdrawn','NC',''])
                });
            }
            sems.push({ name: pick(['Spring','Summer','Fall']) + ' ' + (2022 + Math.floor(i / 2)), courses });
        }
        const idx = int(0, sems.length - 1);
        const s1 = W.computeSemesterWrappedStats(sems, idx);
        const s2 = W.computeSemesterWrappedStats(sems, idx);
        assert.strictEqual(JSON.stringify(s1), JSON.stringify(s2), 'semester determinism');
        assert.ok(s1.sgpa === null || (Number.isFinite(s1.sgpa) && s1.sgpa >= 0 && s1.sgpa <= 4.01));
        assert.ok(s1.cgpa === null || (Number.isFinite(s1.cgpa) && s1.cgpa >= 0 && s1.cgpa <= 4.01));
        assert.ok(Number.isFinite(s1.semCredits) && s1.semCredits >= 0);
        assert.ok(s1.topCourses.length <= 3);
        assert.ok(s1.topCourses.every((c, i, a) => i === 0 || a[i - 1].points >= c.points));
        assert.strictEqual(s1.gradeBreakdown.reduce((a, b) => a + b.count, 0), s1.totalCourses);
        assert.ok(SEM_PERSONAS.has(s1.persona.id));

        const j1 = W.computeJourneyWrappedStats(sems);
        assert.ok(j1.cgpa === null || (Number.isFinite(j1.cgpa) && j1.cgpa >= 0 && j1.cgpa <= 4.01));
        assert.ok(j1.aCount <= j1.totalCourses);
        assert.ok(!SEM_PERSONAS.has(j1.persona.id), 'Journey personas must be distinct from Semester personas');
    }

    for (let t = 0; t < 200; t++) {
        const items = [];
        for (let j = 0; j < int(0, 6); j++) {
            items.push({
                label: 'Q' + j, obtained: pick([null, -5, 0, 5, 10, 12, '8.5', 'NaN']),
                total: pick([null, 0, -10, 10, 20]), weight: pick([null, 0, 2.5, 10]),
                avg: pick([null, -2, 0, 6, 10]), isDropped: rnd() < 0.25
            });
        }
        const m = W.computeMarksEnrichment([{ courseName: pick(CODES) + ' - T', categories: [{ name: 'Q', items }] }]);
        if (m) {
            assert.ok(m.beatClassAvgCount <= m.comparableAvgCount);
            assert.ok(m.beatClassAvgPct === null || (m.beatClassAvgPct >= 0 && m.beatClassAvgPct <= 100));
            assert.ok(!m.highestAssessment || (Number.isFinite(m.highestAssessment.pct) && m.highestAssessment.pct >= 0 && m.highestAssessment.pct <= 100));
            assert.ok(!m.biggestWinVsClass || (Number.isFinite(m.biggestWinVsClass.yourPct) && m.biggestWinVsClass.yourPct >= 0 && m.biggestWinVsClass.yourPct <= 100 && Number.isFinite(m.biggestWinVsClass.classAvgPct) && m.biggestWinVsClass.classAvgPct > 0 && m.biggestWinVsClass.classAvgPct <= 100));
            assert.ok(!m.hardestCourseSurvived || (Number.isFinite(m.hardestCourseSurvived.classAvgPct) && m.hardestCourseSurvived.classAvgPct > 0 && m.hardestCourseSurvived.classAvgPct <= 100));
        }
    }

    for (let t = 0; t < 200; t++) {
        const rows = [];
        for (let r = 0; r < int(0, 8); r++) {
            rows.push('<tr><td>' + r + '</td><td>' + pick(['0','1','1.5','-2','abc','3']) + '</td><td>' + pick(['P','A','-','','L']) + '</td></tr>');
        }
        const att = W.computeAttendanceEnrichment(W.parseAttendanceHtml('<h4>' + pick(CODES) + ' - S</h4><table><tr><th>#</th><th>Duration</th><th>Presence</th></tr>' + rows.join('') + '</table>'));
        if (att) {
            assert.ok(Number.isFinite(att.overallPct) && att.overallPct >= 0 && att.overallPct <= 100);
            assert.ok(Math.abs((att.totalPresentHours + att.totalAbsentHours) - att.totalConductedHours) < 0.2);
        }
    }
});

suite('UI', 'Marks mobile UI fixes bar collision, grade scale ladder, 2-row target grade, and keeps desktop untouched', () => {
    const css = readRootFile('src/content/styles.css');
    const contentJs = readRootFile('src/content/content.js');

    const blockStart = css.indexOf('/* ── Marks Tab Mobile UI (strictly <= 768px; desktop untouched)');
    assert.ok(blockStart > 0, 'Marks mobile UI CSS block must exist');
    const blockEnd = css.indexOf('/* Respect user reduced-motion preference', blockStart);
    assert.ok(blockEnd > blockStart, 'Marks mobile UI CSS block must sit above reduced-motion block');
    const block = css.slice(blockStart, blockEnd);

    // Desktop-invisible defaults outside @media (max-width: 768px)
    const mqIdx = block.indexOf('@media (max-width: 768px)');
    assert.ok(mqIdx > 0, 'Marks mobile UI rules must be wrapped in @media (max-width: 768px)');
    const basePart = block.slice(0, mqIdx);
    const mobilePart = block.slice(mqIdx);

    assert.ok(basePart.includes('.ff-gpa-controls { display: contents; }'), 'Desktop .ff-gpa-controls must use display: contents');
    assert.ok(basePart.includes('.ff-gpa-text-mobile { display: none; }'), 'Desktop must hide .ff-gpa-text-mobile');
    assert.ok(basePart.includes('.ff-mobile-scale { display: none; }'), 'Desktop must hide .ff-mobile-scale');

    // Mobile bar collision & grade scale rules
    assert.ok(mobilePart.includes('.ff-threshold-label') && mobilePart.includes('display: none !important'), 'Mobile must hide overlapping threshold labels');
    assert.ok(mobilePart.includes('.ff-mobile-scale') && mobilePart.includes('.ff-mobile-scale-grid'), 'Mobile must show collapsible grade scale grid');
    assert.ok(mobilePart.includes('html.ff-dark #ff-root .ff-mobile-scale-pill'), 'Mobile grade scale grid must style dark mode');
    assert.ok(mobilePart.includes('grid-template-columns: repeat(2, minmax(0, 1fr))'), 'Mobile .ff-stats-row must use 2-column grid');
    assert.ok(mobilePart.includes('.ff-gpa-controls') && mobilePart.includes('.ff-gpa-text-desktop'), 'Mobile must split Target Grade into 2 rows with compact copy');
    assert.ok(mobilePart.includes('.ff-item-minmax') && mobilePart.includes('background: transparent !important'), 'Mobile must de-box .ff-item-minmax pills');
    assert.ok(mobilePart.includes('.m-scroll-top'), 'Mobile must compact .m-scroll-top for clearance');

    // Stale Firefox !important overrides on Marks cards must be gone so unified rules apply
    const fxBlockStart = css.indexOf('/* ── Firefox Mobile Layout & Header Fixes');
    const fxBlock = css.slice(fxBlockStart, css.indexOf('/* ── ReFlex Easter Eggs'));
    assert.ok(!fxBlock.includes('.ff-stats-row'), 'Firefox block must not override new mobile .ff-stats-row');
    assert.ok(!fxBlock.includes('.ff-gpa-next'), 'Firefox block must not override new mobile .ff-gpa-next');

    // content.js markup hooks
    assert.ok(contentJs.includes('ff-mobile-scale-toggle'), 'content.js must render .ff-mobile-scale-toggle');
    assert.ok(contentJs.includes('ff-mobile-scale-grid'), 'content.js must render .ff-mobile-scale-grid');
    assert.ok(contentJs.includes('ff-gpa-controls'), 'content.js must wrap Target Grade controls in .ff-gpa-controls');
    assert.ok(contentJs.includes('ff-gpa-text-desktop') && contentJs.includes('ff-gpa-text-mobile'), 'content.js must preserve desktop copy and provide compact mobile copy');
    assert.ok(contentJs.includes('data-edge='), 'content.js must set data-edge on bar pointers');
});

suite('GradeReport', 'Classifies all 7 statuses strictly, rejects non-grade text, avoids observer loop, decodes TotAttp_YYYYT, preserves dark-mode CSS & restores DOM', () => {
    const grJs = readRootFile('src/content/ff-grade-report.js');
    const css = readRootFile('src/content/styles.css');
    const tdStore = [];
    const thStore = [];
    const legendHolder = { removed: false, replaceCalls: 0, el: null };
    let observerCb = null;
    const observerOps = [];
    let currentRoot = null;
    let scheduledCb = null;

    const rootNode = {
        id: 'TranscriptDivision',
        parentNode: { insertBefore(el) { legendHolder.el = el; legendHolder.removed = false; } },
        querySelector(sel) {
            const m = sel.match(/^td\.([\w-]+)$/);
            if (m) return tdStore.find(t => t.classes.has(m[1])) || null;
            return null;
        },
        querySelectorAll(sel) {
            if (sel === 'th[style*="204px"]') return thStore;
            if (sel === '.row > .col-md-3') return [colNode];
            return [];
        }
    };
    const makeTd = (text, bg, fg, extraAttrs) => {
        const attrs = new Map(Object.entries(extraAttrs || {}));
        const td = {
            tagName: 'TD',
            textContent: text,
            id: '',
            dataset: {},
            style: { backgroundColor: bg, color: fg },
            classes: new Set(),
            classList: {
                add(...cs) { cs.forEach(c => td.classes.add(c)); },
                remove(...cs) { cs.forEach(c => td.classes.delete(c)); }
            },
            getAttribute(k) {
                if (k === 'style') return this.style._raw !== undefined ? this.style._raw : (bg ? `background-color: ${bg};` : '');
                return attrs.has(k) ? attrs.get(k) : null;
            },
            setAttribute(k, v) {
                if (k === 'style') this.style._raw = v;
                else attrs.set(k, v);
            },
            removeAttribute(k) {
                if (k === 'style') this.style._raw = '';
                else attrs.delete(k);
            }
        };
        tdStore.push(td);
        return td;
    };
    const th0 = {
        children: [],
        querySelector(sel) { return sel === '.ff-gr-term' ? this.children.find(c => c.className === 'ff-gr-term') || null : null; },
        appendChild(el) { this.children.push(el); }
    };
    const th1 = { id: 'TotAttp_20243', style: { width: '204px', removeProperty() { this.width = ''; } }, dataset: {} };
    thStore.push(th1);
    const tds = [
        { textContent: 'CS2001 - Data Structures' },
        makeTd('I', 'rgb(0, 191, 255)', ''),
        makeTd('-', 'rgb(239, 178, 215)', '')
    ];
    const summaryTd1 = makeTd('15', '', '');
    const summaryTd2 = makeTd('3', '', '');
    const extraRows = [
        { children: [{ textContent: 'CS1001' }, makeTd('F', '', 'rgb(156, 0, 6)'), makeTd('A', '', '')] },
        { children: [{ textContent: 'CS1002' }, makeTd('R', 'rgb(0, 209, 178)', ''), makeTd('N', 'rgb(231, 105, 83)', '')] },
        { children: [{ textContent: 'CS1003' }, makeTd('Tr', 'rgb(0, 255, 255)', ''), makeTd('F', 'rgb(0, 209, 178)', '')] },
        { children: [{ textContent: 'SS1019' }, makeTd('S', '', ''), makeTd('R', '', '', { bgcolor: '#00d1b2' })] },
        { children: [{ textContent: '' }, summaryTd1, summaryTd2] }
    ];
    const table = { querySelectorAll() { return [{ children: tds }, ...extraRows]; } };
    const colNode = {
        querySelector(sel) {
            if (sel === ':scope > table.tbl23') return { querySelectorAll() { return [th0, th1]; } };
            if (sel === ':scope > .portlet-body') return { querySelector() { return table; } };
            return null;
        }
    };
    const makeEl = (tag) => ({
        tag,
        id: '',
        className: '',
        textContent: '',
        dataset: {},
        children: [],
        attrs: {},
        setAttribute(k, v) { this.attrs[k] = v; },
        replaceChildren(...ns) {
            if (this.id === 'ff-gr-legend') legendHolder.replaceCalls++;
            this.children = [...ns];
        },
        appendChild(n) { this.children.push(n); },
        append(...ns) { this.children.push(...ns); },
        remove() { legendHolder.removed = true; }
    });
    const bodyNode = { id: 'body' };
    const sandbox = {
        window: {},
        document: {
            body: bodyNode,
            createElement: makeEl,
            createTextNode: (t) => ({ nodeType: 3, textContent: t }),
            getElementById(id) {
                if (id === 'TranscriptDivision') return currentRoot;
                if (id === 'ff-gr-legend') return legendHolder.removed ? null : legendHolder.el || null;
                return null;
            },
            querySelectorAll(sel) {
                if (sel === '.ff-gr-term') return th0.children.slice();
                if (sel === 'th[data-ff-gr-had-width="1"]') return thStore.filter(t => t.dataset.ffGrHadWidth === '1');
                if (sel === 'td[data-ff-gr-processed="1"]') return tdStore.filter(t => t.dataset.ffGrProcessed === '1');
                return [];
            }
        },
        location: { pathname: '/Student/GradeReport', hash: '' },
        localStorage: { getItem: () => 'true' },
        MutationObserver: class {
            constructor(cb) { observerCb = cb; }
            observe(node) { observerOps.push({ type: 'observe', node }); }
            disconnect() { observerOps.push({ type: 'disconnect' }); }
        },
        setTimeout: (cb) => { scheduledCb = cb; return 1; },
        clearTimeout: () => { scheduledCb = null; }
    };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(grJs, sandbox);

    // 1. Strict classification of all 7 statuses, dual-status, text-only R, hex bgcolor, and S grade
    assert.deepStrictEqual(Array.from(sandbox.ffClassifyGradeReportCell('I', 'rgb(0, 191, 255)', '')), ['ff-gr-now']);
    assert.deepStrictEqual(Array.from(sandbox.ffClassifyGradeReportCell('R', 'rgb(0, 209, 178)', '')), ['ff-gr-next']);
    assert.deepStrictEqual(Array.from(sandbox.ffClassifyGradeReportCell('R', '', '')), ['ff-gr-next']);
    assert.deepStrictEqual(Array.from(sandbox.ffClassifyGradeReportCell('X', '#00d1b2', '')), ['ff-gr-next']);
    assert.deepStrictEqual(Array.from(sandbox.ffClassifyGradeReportCell('F', 'rgb(0, 209, 178)', '')), ['ff-gr-fail', 'ff-gr-next']);
    assert.deepStrictEqual(Array.from(sandbox.ffClassifyGradeReportCell('FA', '', '')), ['ff-gr-fail']);
    assert.deepStrictEqual(Array.from(sandbox.ffClassifyGradeReportCell('N', 'rgb(231, 105, 83)', '')), ['ff-gr-blocked']);
    assert.deepStrictEqual(Array.from(sandbox.ffClassifyGradeReportCell('-', 'rgb(239, 178, 215)', '')), ['ff-gr-open']);
    assert.deepStrictEqual(Array.from(sandbox.ffClassifyGradeReportCell('Tr', 'rgb(0, 255, 255)', '')), ['ff-gr-tr']);
    assert.deepStrictEqual(Array.from(sandbox.ffClassifyGradeReportCell('B+', '', '')), ['ff-gr-pass']);
    assert.deepStrictEqual(Array.from(sandbox.ffClassifyGradeReportCell('S', '', '')), ['ff-gr-pass']);

    // 2. Non-grade / credit-total / summary text must NOT be classified as passed
    ['15', '3', '0', '3.42', 'Total', ''].forEach((val) => {
        assert.deepStrictEqual(Array.from(sandbox.ffClassifyGradeReportCell(val, '', '')), [], `expected [] for "${val}"`);
    });

    // 3. TotAttp_YYYYT decoding
    assert.strictEqual(sandbox.ffDecodeGradeReportTerm('TotAttp_20243'), 'Fall 2024');
    assert.strictEqual(sandbox.ffDecodeGradeReportTerm('TotAttp_20251'), 'Spring 2025');
    assert.strictEqual(sandbox.ffDecodeGradeReportTerm('TotAttp_20252'), 'Summer 2025');
    assert.strictEqual(sandbox.ffDecodeGradeReportTerm('bad'), '');

    // 4. Async load fallback to body -> upgrades observer to #TranscriptDivision, ignores self-mutations, caches legend signature
    currentRoot = null;
    sandbox.ffRunGradeReport();
    assert.strictEqual(observerOps[observerOps.length - 1].node, bodyNode, 'should observe body when #TranscriptDivision missing');

    currentRoot = rootNode;
    observerCb([{ target: { closest: () => null } }]);
    assert.ok(typeof scheduledCb === 'function', 'external mutation should schedule enhance');
    scheduledCb();
    assert.strictEqual(observerOps[observerOps.length - 1].node, rootNode, 'observer should upgrade to #TranscriptDivision');
    assert.ok(tds[1].classes.has('ff-gr-now'));
    assert.strictEqual(tds[2].textContent, '–');
    assert.strictEqual(summaryTd1.classes.size, 0, 'credit total "15" must not be styled');
    assert.strictEqual(summaryTd2.classes.size, 0, 'credit total "3" must not be styled');
    assert.ok(th0.children.some(c => c.textContent === 'Fall 2024'));
    assert.ok(legendHolder.el && legendHolder.el.children.length === 7, 'legend should include all 7 present statuses');
    assert.strictEqual(legendHolder.replaceCalls, 1, 'initial render should build legend once');

    // Self-mutation inside #ff-gr-legend must be ignored
    scheduledCb = null;
    observerCb([{ target: { closest: (sel) => (sel.includes('#ff-gr-legend') ? legendHolder.el : null) } }]);
    assert.strictEqual(scheduledCb, null, 'self-mutation inside #ff-gr-legend must not schedule enhance');

    // Re-running with unchanged statuses must not rebuild legend
    observerCb([{ target: { closest: () => null } }]);
    assert.ok(typeof scheduledCb === 'function');
    scheduledCb();
    assert.strictEqual(legendHolder.replaceCalls, 1, 'unchanged legend signature must skip replaceChildren()');

    // 5. Full teardown restoration
    sandbox.ffTearDownGradeReport();
    assert.strictEqual(legendHolder.removed, true);
    assert.strictEqual(tds[2].textContent, '-');
    assert.strictEqual(tds[1].classes.has('ff-gr-now'), false);
    assert.strictEqual(th1.style.width, '204px');

    // 6. CSS assertions (light, dark with opacity: 1, print suppression)
    ['pass', 'now', 'next', 'fail', 'blocked', 'open', 'tr'].forEach((s) => {
        assert.ok(css.includes(`#TranscriptDivision td.ff-gr-${s}`), `missing light rule for ff-gr-${s}`);
        const darkSelector = `html.ff-dark #TranscriptDivision tr td.ff-gr-${s}`;
        const idx = css.indexOf(darkSelector);
        assert.ok(idx !== -1, `missing dark rule for ff-gr-${s}`);
        assert.ok(css.slice(idx, idx + 220).includes('opacity: 1 !important'), `dark rule for ff-gr-${s} must set opacity: 1 !important`);
    });
    const printIdx = css.lastIndexOf('@media print');
    assert.ok(printIdx !== -1 && css.slice(printIdx).includes('.ff-gr-legend'), 'styles.css must hide .ff-gr-legend in @media print');
});

suite('Home', 'Parses valid dates strictly, normalizes reversed ranges, keeps longest Classes span, tracks calendar deadlines only, caches profile on /?dump=... & routes /Home', () => {
    const homeJs = readRootFile('src/content/ff-home.js');
    const obsJs = readRootFile('src/content/ff-observer.js');
    const css = readRootFile('src/content/styles.css');
    const removedIds = [];
    const sentMessages = [];
    const storageWrites = [];
    const fakeEl = () => ({
        tagName: 'DIV', id: '', className: '', textContent: '', title: '', href: '', style: {},
        setAttribute() {}, appendChild() {}, append() {}, remove() { removedIds.push(this.id || 'node'); }
    });
    const sandbox = {
        window: {},
        document: {
            createElement: fakeEl,
            createElementNS: fakeEl,
            getElementById: (id) => ({ remove: () => removedIds.push(id) }),
            querySelector: (sel) => sel === '.m-content' ? { prepend() {} } : null,
            querySelectorAll: (sel) => sel === '.m-portlet' ? [
                {
                    querySelector: (s) => s === '.m-portlet__head-text' ? { textContent: 'Academic Calendar' } : null,
                    querySelectorAll: (s) => s === 'p, tr, .col-md-3, .col-md-4, .col-md-6' ? [{
                        tagName: 'TR',
                        querySelectorAll: () => [{ textContent: 'Classes' }, { textContent: '04-Sep-2026 to 28-Dec-2026' }]
                    }] : []
                },
                {
                    querySelector: (s) => s === '.m-portlet__head-text' ? { textContent: 'University Information' } : null,
                    querySelectorAll: (s) => s === 'p, tr, .col-md-3, .col-md-4, .col-md-6' ? [
                        { tagName: 'P', textContent: 'Roll No: 25K-0557', querySelector: () => null },
                        { tagName: 'P', textContent: 'Section: BCS-253A', querySelector: () => null }
                    ] : []
                }
            ] : []
        },
        location: { pathname: '/', hash: '', search: '?dump=lJcjURy11r%2F5kcGn8Mlw%2BA%3D%3D' },
        localStorage: { getItem: () => 'true' },
        chrome: {
            storage: {
                local: {
                    get: (_keys, cb) => cb({}),
                    set: (patch) => { storageWrites.push(patch); }
                }
            },
            runtime: {
                sendMessage: (msg) => { sentMessages.push(msg); }
            }
        },
        setTimeout: () => 1,
        clearTimeout: () => {},
        Date, Math, Array, Set, String, Number, RegExp, Object, Boolean
    };
    sandbox.window = sandbox;
    sandbox.ffGetCurrentStudentId = () => '25K-0557';
    vm.createContext(sandbox);
    vm.runInContext(homeJs, sandbox);

    // 1. Valid formats & invalid date rejection
    const d1 = sandbox.ffParseCalendarDates('04-Sep-2026 to 28-Dec-2026');
    assert.strictEqual(d1.length, 2);
    assert.strictEqual(d1[0].getMonth(), 8);
    assert.strictEqual(d1[0].getDate(), 4);
    const d2 = sandbox.ffParseCalendarDates('Sep 4, 2026 - Dec 28, 2026');
    assert.strictEqual(d2.length, 2);
    assert.strictEqual(d2[1].getMonth(), 11);
    assert.strictEqual(sandbox.ffParseCalendarDates('31-Feb-2026 to 30-Feb-2026').length, 0, 'invalid Feb dates must be rejected');

    // 2. Reversed range normalization & longest Classes span wins over Make-up Classes
    const now = new Date(2026, 9, 10); // Oct 10, 2026
    const cal = sandbox.ffEvaluateCalendarEvents([
        { label: 'Classes', value: '28-Dec-2026 to 04-Sep-2026' },
        { label: 'Make-up Classes', value: '29-Dec-2026 to 02-Jan-2027' },
        { label: 'Course Withdrawal', value: '01-Oct-2026 to 12-Oct-2026' },
        { label: 'Course Feedback', value: '15-Oct-2026 to 20-Oct-2026' }
    ], now);
    assert.ok(cal.weekInfo && cal.weekInfo.state === 'active', 'reversed Classes range must normalize to active');
    assert.strictEqual(cal.weekInfo.currentWeek, 6, 'longest Classes span must not be overwritten by Make-up Classes');
    assert.strictEqual(cal.deadlines[0].label, 'Course Withdrawal');
    assert.strictEqual(cal.deadlines[0].statusText, '2 days left');

    // 3. Needs Attention lists only calendar deadlines (no Marks badges or background sync)
    const items = sandbox.ffBuildAttentionItems(cal);
    assert.strictEqual(items.length, 2, 'should list closing withdrawal and upcoming feedback deadlines only');
    assert.ok(items[0].text.includes('Course Withdrawal') && items[0].tone === 'urgent');
    assert.ok(items[1].text.includes('Course Feedback') && items[1].tone === 'info');
    assert.ok(!homeJs.includes('silentBackgroundSync') && !homeJs.includes('ff_badge_timestamps'), 'ff-home.js must not reference Marks sync or badges');

    // 4. Caches University Information on /?dump=... with zero network/sendMessage calls
    assert.deepStrictEqual(JSON.parse(JSON.stringify(sandbox.ffReadUniversityInfo())), { roll: '25K-0557', section: 'BCS-253A' });
    sandbox.ffRunHome();
    assert.ok(storageWrites.some(w => w.ff_student_profile_v1 && w.ff_student_profile_v1['25k-0557'] && w.ff_student_profile_v1['25k-0557'].roll === '25K-0557' && w.ff_student_profile_v1['25k-0557'].section === 'BCS-253A'), 'Home must cache Roll No and Section under ff_student_profile_v1');
    assert.strictEqual(sentMessages.length, 0, 'Home must not trigger any background Marks sync');

    // 5. Observer routing covers /Home, /Home/Index, / and /Student + teardown + print isolation
    assert.ok(obsJs.includes('function isHomeRoute(') && obsJs.includes("r === 'home'") && obsJs.includes("r === 'home/index'"), 'observer must route /Home and /Home/Index');
    assert.ok(obsJs.includes('ffRunHome') && obsJs.includes('ffTearDownHome'));
    sandbox.ffTearDownHome();
    assert.ok(removedIds.includes('ff-home-overview'));
    const printIdx = css.lastIndexOf('@media print');
    assert.ok(printIdx !== -1 && css.slice(printIdx).includes('.ff-home-overview'), 'styles.css must hide .ff-home-overview in @media print');
});

suite('AttendanceDispute', 'Extracts row date/duration (incl. 0h), formats student signature, builds safe Gmail compose URL, scopes section per student & prints cleanly', () => {
    const attJs = readRootFile('src/content/ff-attendance.js');
    const css = readRootFile('src/content/styles.css');
    const sandbox = {
        window: {},
        document: {
            addEventListener: () => {},
            querySelector: () => null,
            querySelectorAll: () => [],
            getElementById: () => null
        },
        MutationObserver: class { observe() {} disconnect() {} },
        setTimeout: () => 1,
        clearTimeout: () => {},
        WeakSet, Map, Set, Array, Number, String, RegExp, Object, Math, console, encodeURIComponent, URL
    };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(attJs, sandbox);

    // 1. Row extraction including 0h duration parity & missing date fallback
    const row = sandbox.ffExtractAttendanceRowDetails(
        {},
        [{ textContent: '12' }, { textContent: '14-Oct-2026' }, { textContent: '1.5' }, { textContent: 'A' }],
        2
    );
    assert.strictEqual(row.date, '14-Oct-2026');
    assert.strictEqual(row.duration, 1.5);
    const zeroRow = sandbox.ffExtractAttendanceRowDetails(
        {},
        [{ textContent: '12' }, { textContent: '14-Oct-2026' }, { textContent: '0' }, { textContent: 'A' }],
        2
    );
    assert.strictEqual(zeroRow.duration, 0, '0h row duration must stay 0h');

    // 2. Signature formatting (email -> FAST roll, slug -> Title Case, cached Roll No -> Name (Roll))
    assert.strictEqual(sandbox.ffFormatStudentSignature('k250557@nu.edu.pk'), '25K-0557');
    assert.strictEqual(sandbox.ffFormatStudentSignature('muhammad_shayan_asim'), 'Muhammad Shayan Asim');
    assert.strictEqual(sandbox.ffFormatStudentSignature('muhammad_shayan_asim', '25K-0557'), 'Muhammad Shayan Asim (25K-0557)');
    assert.strictEqual(sandbox.ffFormatStudentSignature('', '25K-0557'), '25K-0557');
    assert.strictEqual(sandbox.ffFormatStudentSignature(''), 'Student');
    assert.ok(attJs.includes('ff_student_profile_v1'), 'dispute dialog must read cached profile from /Home');

    // 3. Draft formatting (preserving 0h) & Gmail URL parameter-injection safety
    const zeroDraft = sandbox.ffBuildDisputeEmailDraft({
        courseHeading: 'CL2001-Data Structures - Lab (BCS-3A)\n\n   Attendance Pecentage:\n   81.00%',
        courseCode: 'CL2001',
        date: '14-Oct-2026',
        duration: 0,
        teacherName: 'Dr. Ali',
        section: 'BCS-5A',
        reason: 'Signed sheet late.',
        roll: '25K-0557'
    });
    assert.ok(zeroDraft.body.includes('CL2001-Data Structures - Lab (BCS-3A) on 14-Oct-2026 (0h session)'), 'draft must clean heading whitespace/percentage and preserve 0h duration');
    assert.ok(!/pecentage|percentage|81\.00%/i.test(zeroDraft.body), 'draft must strip Attendance Pecentage block from heading');
    assert.ok(zeroDraft.body.includes('Dear Dr. Ali,') && zeroDraft.body.includes('Section: BCS-5A') && zeroDraft.body.includes('25K-0557'));

    const url = sandbox.ffBuildGmailComposeUrl('ali@nu.edu.pk&cc=evil@x.com', zeroDraft.subject, zeroDraft.body);
    const parsedUrl = new URL(url);
    assert.strictEqual(parsedUrl.searchParams.get('cc'), null, 'encoded to param must not inject cc');
    assert.strictEqual(parsedUrl.searchParams.get('to'), 'ali@nu.edu.pk&cc=evil@x.com');

    // 4. Guards, debounced scoped persistence, maxlength, closedby fallback & print CSS
    assert.ok(attJs.includes("setAttribute('closedby', 'any')") && attJs.includes("!('closedBy' in HTMLDialogElement.prototype)"));
    assert.ok(attJs.includes('secMap[studentScope]'), 'section must be scoped per student');
    assert.ok(attJs.includes('maxlength="1200"'), 'reason textarea must cap length for Gmail URL safety');
    assert.ok(attJs.includes('_attDisputeSaveTimer'), 'contact persistence must be debounced');
    const printIdx = css.lastIndexOf('@media print');
    assert.ok(printIdx !== -1 && css.slice(printIdx).includes('.ff-att-dispute-btn') && css.slice(printIdx).includes('dialog.ff-att-dispute-dialog'));
});

suite('MCA', 'NUCES Spring 2020 Table-1 oracle, invariants, coercion & wiring', () => {
    const start = contentJs.indexOf('const GPA_TIERS = [');
    const end = contentJs.indexOf('function mountRoot()');
    assert.ok(start !== -1 && end > start, 'Could not locate GPA_TIERS..mountRoot slice');
    const sandbox = { Math, Array, Number, Object, console };
    vm.createContext(sandbox);
    vm.runInContext(contentJs.slice(start, end), sandbox);

    // 1. Oracle: all 7 official NUCES Spring 2020 Table-1 rows
    const table1 = [
        { mca: 40, expected: { 'C-': 30, 'C': 33, 'C+': 38, 'B-': 43, 'B': 48, 'B+': 53, 'A-': 58, 'A': 65, 'A+': 70 } },
        { mca: 46, expected: { 'D+': 30, 'C-': 34, 'C': 39, 'C+': 44, 'B-': 49, 'B': 54, 'B+': 59, 'A-': 64, 'A': 69, 'A+': 74 } },
        { mca: 53, expected: { 'D': 30, 'D+': 31, 'C-': 36, 'C': 41, 'C+': 46, 'B-': 51, 'B': 56, 'B+': 61, 'A-': 66, 'A': 71, 'A+': 76 } },
        { mca: 59, expected: { 'D': 32, 'D+': 37, 'C-': 42, 'C': 47, 'C+': 52, 'B-': 57, 'B': 62, 'B+': 67, 'A-': 72, 'A': 77, 'A+': 82 } },
        { mca: 68, expected: { 'D': 36, 'D+': 41, 'C-': 46, 'C': 51, 'C+': 56, 'B-': 61, 'B': 66, 'B+': 71, 'A-': 76, 'A': 81, 'A+': 86 } },
        { mca: 75, expected: { 'D': 43, 'D+': 48, 'C-': 53, 'C': 58, 'C+': 63, 'B-': 68, 'B': 73, 'B+': 78, 'A-': 83, 'A': 88, 'A+': 93 } },
        { mca: 84, expected: { 'D': 50, 'D+': 57, 'C-': 62, 'C': 67, 'C+': 72, 'B-': 77, 'B': 82, 'B+': 87, 'A': 90, 'A+': 95 } },
    ];
    for (const row of table1) {
        const got = Object.fromEntries(sandbox.buildRelativeMcaTiers(row.mca).filter(t => t.label !== 'F').map(t => [t.label, t.pct]));
        assert.deepStrictEqual(got, row.expected, `Table-1 mismatch at MCA=${row.mca}`);
    }

    // 2. Property sweep across full valid domain MCA ∈ [30..89]
    for (let mca = 30; mca <= 89; mca++) {
        const tiers = sandbox.buildRelativeMcaTiers(mca);
        const center = mca < 50 ? 'C+' : (mca < 65 ? 'B-' : 'B');
        assert.strictEqual(sandbox.pctToGrade(mca, tiers).label, center, `Center grade mismatch at MCA=${mca}`);
        assert.notStrictEqual(sandbox.pctToGrade(50, tiers).label, 'F', `Rule (v) pass guarantee failed at MCA=${mca}`);
        assert.ok(['A', 'A+'].includes(sandbox.pctToGrade(90, tiers).label), `Rule (v) A guarantee failed at MCA=${mca}`);
        assert.strictEqual(sandbox.pctToGrade(29, tiers).label, 'F', `Rule (vi) <30 floor failed at MCA=${mca}`);
        assert.ok(!['A', 'A+'].includes(sandbox.pctToGrade(64, tiers).label), `Rule (vi) <65 A ceiling failed at MCA=${mca}`);
        for (let i = 0; i < tiers.length - 1; i++) {
            assert.ok(tiers[i].pct > tiers[i + 1].pct, `Non-monotonic pct at MCA=${mca}`);
            assert.ok(tiers[i].gpa >= tiers[i + 1].gpa, `Non-monotonic gpa at MCA=${mca}`);
        }
    }

    // 3. Coercion safety: invalid/empty inputs must fall back to GPA_TIERS
    for (const bad of [null, undefined, '', '   ', false, true, [], [60], NaN, Infinity, -Infinity]) {
        const out = sandbox.buildRelativeMcaTiers(bad);
        assert.strictEqual(out[0].label, 'A+', `Unexpected fallback top label for ${JSON.stringify(bad)}`);
        assert.strictEqual(out[0].pct, 90, `Unexpected fallback A+ pct for ${JSON.stringify(bad)}`);
        assert.strictEqual(out.length, 12, `Expected 12 absolute tiers for ${JSON.stringify(bad)}`);
    }

    // 4. Async storage merge race test (cold-load click must not wipe saved courses)
    let persisted = { 's1::20261::CS1001': { mode: 'rel', mca: 58 } };
    let pendingGetCb = null;
    const storageSandbox = {
        Math, Array, Number, Object, Set, String, console,
        window: { _ffCurrentSemesterId: '20261' },
        resolveStudentCacheKey: () => 's1',
        normalizeCourseCode: (s) => (String(s || '').match(/[A-Z]{2,4}\d{3,4}/i)?.[0] || '').toUpperCase(),
        GPA_TIERS: sandbox.GPA_TIERS,
        buildRelativeMcaTiers: sandbox.buildRelativeMcaTiers,
        chrome: {
            storage: {
                local: {
                    get: (_keys, cb) => { pendingGetCb = cb; },
                    set: (obj) => { persisted = JSON.parse(JSON.stringify(obj.ff_grading_schemes_v1)); }
                }
            }
        }
    };
    const storageStart = contentJs.indexOf('let _ffGradingSchemesCache = {};');
    const storageEnd = contentJs.indexOf('function _ffBuildThresholdsInnerHtml(');
    assert.ok(storageStart !== -1 && storageEnd > storageStart, 'Could not locate grading scheme storage slice');
    vm.createContext(storageSandbox);
    vm.runInContext(contentJs.slice(storageStart, storageEnd), storageSandbox);
    let callbackFired = false;
    storageSandbox._ffLoadGradingSchemes(() => { callbackFired = true; });
    storageSandbox._ffSetCourseScheme('CS2002', { mode: 'rel', mca: 62 });
    assert.strictEqual(persisted['s1::20261::CS2002'], undefined, 'Must defer write until initial storage read resolves');
    pendingGetCb({ ff_grading_schemes_v1: { ...persisted } });
    assert.strictEqual(callbackFired, true, 'Queued load listener must fire after resolve');
    assert.deepStrictEqual(persisted['s1::20261::CS1001'], { mode: 'rel', mca: 58 }, 'Saved course must survive cold-load edit');
    assert.deepStrictEqual(persisted['s1::20261::CS2002'], { mode: 'rel', mca: 62 }, 'Cold-load edit must be persisted after merge');
    storageSandbox.window._ffCurrentSemesterId = undefined;
    const coldScheme = storageSandbox._ffGetActiveTiersForCourse('CS1001', 60, '20261').scheme;
    assert.strictEqual(coldScheme.mode, 'rel', 'semIdOverride must resolve saved mode on cold Transcript tab');
    assert.strictEqual(coldScheme.mca, 58, 'semIdOverride must resolve saved mca on cold Transcript tab');

    // 5. Integration & regression checks
    const css = readRootFile('src/content/styles.css');
    assert.ok(contentJs.includes('function buildGpaProjectionRow(currentPct, gradedWeight, ungradedWeight, onTargetChange, customTiers)'), 'buildGpaProjectionRow must keep onTargetChange as 4th arg and customTiers as 5th');
    assert.ok(contentJs.includes('ff-stddev-stat'), 'Marks stats row should surface Std Dev when present');
    assert.ok(contentJs.includes('_ffBuildMobileScalePillsHtml'), 'Mobile grade scale pills must sync with active tiers');
    assert.ok(contentJs.includes('if (!overallCard.isConnected) return;'), 'applyCourseScaleUi must bail when overallCard is detached');
    assert.ok(contentJs.includes('_ffDeriveSemIdFromName(sem && sem.name)'), 'mapMarksDataToTranscriptOverrides must derive semId when global is unset');
    const printIdx = css.lastIndexOf('@media print');
    assert.ok(printIdx !== -1 && css.slice(printIdx).includes('.ff-scale-bar'), 'styles.css must hide .ff-scale-bar in @media print');
});

// ── Runner ───────────────────────────────────────────────────────────────
(async () => {
    let passed = 0;
    let failed = 0;
    for (const s of suites) {
        try {
            await s.fn();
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
})();
