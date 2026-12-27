# ReFlex Changelog

All notable changes, features, optimizations, UI/UX refinements, and security/reliability fixes for **ReFlex**.

---

## [3.4.0] — 2026-12-26

Feature release introducing the **Campus Run** mini-game, clickable **Marks grade-based messages** with a golden sparkle finish, and subtle late-night & UI-toggle Easter eggs.

### ✨ New Features

- **Campus Run Mini-Game (`src/content/ff-easter-eggs.js`, `src/popup/popup.html`, `src/popup/popup.js`):**
  - Added a 1-bit FAST-NUCES runner (dodge the animated Point Bus, tall Strict Teacher, and aerial Pop Quiz) accessible from the popup's top-left gamepad icon, empty Marks pages, and HTTP 5xx server-down pages.
  - Uses simple, unified local high-score persistence (`chrome.storage.local['ff_ee_dino_best']` with live cross-tab/popup sync) and `pagehide` mid-run score saves.
  - Added phone-only two-zone touch controls (left hold to duck, right tap/hold to jump with pre-play zone flicker), strictly isolated from desktop browsers and touchscreen laptops.
- **Marks Grade-Based Messages (`src/content/ff-easter-eggs.js`, `src/content/content.js`, `src/content/styles.css`):**
  - Added 125 inclusive, secular desi/English quips across **early-days (`< 10%`)**, **in-progress (`10%–99%`)**, and **finalized (`100%` / `≥ 99.8%` graded)** pools (5 lines per grade, `A+` through `F`).
  - Matches Attendance typography with subtle red tones for in-progress `D`/`F`, neutral finalized `F`, and a repeating golden sheen + random-position twinkling sparkles for finalized passing courses (`A+` through `D`, independent of OS reduced-motion settings).
  - Supports **click-to-roll** (and `Enter`/`Space` keyboard rolling) with non-repeating rotation, bounce lock, and smooth sparkle reuse on finalized courses.
  - Updates cleanly in-place during late Grand Total lazy-loads and stays hidden in `@media print`.
- **Late-Night Greeting & UI Toggle Surprise (`src/content/ff-easter-eggs.js`, `src/content/content.js`):**
  - Once-per-night toast greeting between `12:00 AM` and `3:59 AM` local time (visibility-gated, skips `/login` and 5xx pages, `5.5s` duration).
  - Playful switch wiggle and light-mode-safe toast when toggling back to the native Flex UI while keeping the `ReFlex` header label intact.
- **v3.4 Update Announcement Pill (`src/content/content.js`):**
  - Updated `FF_UPDATE_CONFIG` to `v3.4` (`ff_update_v340_note_dismissed`) with a coming-soon note for relative grading support.

### 🐛 Improvements & Verification

- **Course Completion Snap (`src/content/content.js`):**
  - Lowered the course-level `isFullyGraded` snap threshold from `> 99.9` to `>= 99.8 - 1e-6` so courses with `≤ 0.2` ungraded weight left complete cleanly.
- **Docs & Tests (`README.md`, `PRIVACY.md`, `tests/run.js`):**
  - Updated `README.md` and `PRIVACY.md` for v3.4 features and local storage disclosures.
  - Expanded regression suite to **`97/97` passing checks** (covering Easter eggs, touch-zone isolation, all 125 quip copy guardrails, click-to-roll, and the `99.8%` snap threshold).

---

## [3.3.1] — 2026-12-22

Patch release focused on GPA Planner polish, background sync and email queue reliability, teardown cleanup, and Cloudflare Worker hardening.

### ✨ Improvements

- **GPA Planner Polish (`src/content/content.js`, `src/content/styles.css`):**
  - Added themed hover tooltips for truncated course names inside the GPA Planner.
  - Prevented subscript truncation across viewport sizes.

### 🐛 Fixes & Reliability

- **Background Sync & Email Queue (`src/background/background.js`):**
  - Hardened email queue handling (missing queue start time, `401` expiry handling, and targeted Mark-as-Read cleanup).
  - Added background sync overlap locking, fetch timeouts, and CSRF token persistence.
- **Transcript Teardown & Code Cleanup (`src/content/content.js`, `src/content/ff-observer.js`):**
  - Cleaned up transcript event listeners on teardown, deduplicated the `SemId` helper, removed dead `ff_sync=1` logic, and synced parser parity across content and offscreen parsers.
- **Cloudflare Worker (`cloudflare-worker/src/worker.js`):**
  - Tightened strict UUID `moz-extension://` CORS origin validation.
  - Returns `400` on malformed JSON request bodies and `401` on unauthorized `/api/email` requests.
- **Verification (`tests/run.js`):**
  - Added regression tests covering the audit fixes and skipped checks for gitignored `scripts/pack.js` when absent.

### 🤝 Credits

- Thanks to [**Sameer**](https://github.com/MSameer0) for the reliability and cleanup audit in **PR #11**.

---

## [3.3.0] — 2026-12-22

Feature release redesigning the Transcript experience with minimalist bento cards and What-If / Marks prediction, adding a compact all-semester Marks archive, and hardening email alerts and Firefox Android login.

### ✨ New Features

- **Redesigned Transcript Bento Grid & Trend Sparklines (`src/content/content.js`, `src/content/styles.css`):**
  - Minimalist bento card layout with smooth trend animations and an inline sparkline drawer.
  - Repeat provenance tracking and **What-If** grade simulation while preserving immutability and repeat-course deduplication.
- **In-Progress (`I`) Prediction & Marks Mapping (`src/content/content.js`):**
  - Maps current Marks into in-progress (`I`) transcript entries to predict semester SGPA/CGPA and repeat-retake projections.
  - Reliable `fetchMarksForTranscriptSemester` flow with caching, auth redirect handling, mismatch retry, and archive fallback.
- **Compact All-Semester Marks Archive & Dropdown (`src/content/content.js`, `src/background/background.js`):**
  - Compact storage codec with round-trip fidelity, Grand Total preservation, and **>55% space savings**.
  - Per-student isolation, roll-number ↔ email alias adoption, empty guards, one-time backfill (`probedEmpty`), silent-fallback protection, and `archived_only` sync guard.
  - Marks semester dropdown now shows the top 3 semesters with a **Load more / Load less** toggle that resets on reopen.
- **Update Announcement Pill (`src/content/content.js`):**
  - Added the expandable floating announcement pill for **v3.3.0** release highlights.

### 🛡️ Email Alerts & Firefox Android Fixes

- **Hardened Grade Alert Emails (`src/background/background.js`, `cloudflare-worker/src/worker.js`):**
  - `NEW` → `UPDATED` replaces queued items in place, and Mark-as-Read prunes both variants.
  - Summarizes oversized `>50`-item batches within Worker limits; clears wedged batches on HTTP `400` while retrying on `500`.
  - Shared-profile student scoping auto-binds the primary student and prevents another student's grades from leaking.
  - Hashes email rate-limit keys via `sha256Prefix` and includes plain-text `textContent` fallback in email payloads.
- **Firefox Android Cold-Start Login (`src/background/background.js`):**
  - Handles Firefox Android cold-start sender URL differences, IndexedDB error recovery, and retries.

---

## [3.0.1] — 2026-12-08

Patch release fixing Marks update badge persistence, cross-page student scoping consistency, and storage sync edge cases discovered after the v3.0.0 rollout.

### 🐛 Fixes

- **Slim Single-Line Marks Item Rows (`src/content/styles.css`, `src/content/content.js`):**
  - Tightened `.ff-item-row` proportional `fr` column tracks and padding and lowered the 2-line `@container ff-card` fallback from `440px` to `370px`, keeping quiz/assignment/sessional rows on one slim, vertically aligned line on standard laptops without zig-zagging or right-edge cramping.
  - Added single-line ellipsis truncation with hover tooltips on `.ff-item-label-text` for unusually long assessment titles.
- **Marks Update Badges & `v3 → v4` Migration (`src/background/background.js`):**
  - Fixed `v3 → v4` migration overwriting `allStored.ff_badge_timestamps` before snapshotting `prevBadgesJson`, which prevented migrated `NEW`/`UPD` badges from persisting when no brand-new mark arrived on the same run.
  - Added automatic self-healing for users already on `v3.0.0` (`ff_schema_version: 4`): adopts stranded 1-colon unscoped badges, `default` scope snapshots/badges, and roll-number↔email aliases (`25K-XXXX` ↔ `k25XXXX@nu.edu.pk`) instead of silently treating subsequent visits as `isFirstRun`.
  - Fixed `chrome.storage.sync` tie-breaking (`syncUpdatedAt > localUpdatedAt` instead of `>=`), preserved badges during pre-v3 sync migration, hardened `processMarkAsRead()` key matching, and prevented empty semester parses (`marksData = []`) from wiping existing snapshots or active badges.
- **Unified Cross-Page Student Identity (`src/content/content.js`, `src/offscreen/offscreen.js`):**
  - Standardized `extractStudentIdFromDoc()` identically across content and offscreen parsers on the shared Metronic topbar (`.m-card-user__email` / `.m-topbar__username`), eliminating cross-page scope splits between Home, Marks, Transcript, Attendance, and background sync.
  - Updated Credit/NC caches and GPA Planner state loaders to adopt matching roll↔email aliases and `default` entries seamlessly.
- **Verification (`tests/run.js`):**
  - Expanded automated regression suite with `async` test support and 9 new end-to-end tests covering Marks migration, badge persistence, alias adoption, sync tie-breaking, empty parses, multi-student isolation, and slim Marks row alignment (**49 checks**).

---

## [3.0.0] — 2026-12-07

Major release upgrading performance, bundle size, academic accuracy, visual polish, accessibility, multi-user safety, and backend resilience across the entire extension.

### ✨ New Features

- **Live CGPA Projection & Compact Toggle (`src/content/content.js`):**
  - Projects both **Semester SGPA** and **Cumulative CGPA** in real time inside the GPA Planner using prior transcript credits, repeated-course replacement, and FAST `.5` rounding parity.
  - Added an **8-tier CGPA/SGPA color & glow scale** tuned for both Light and Dark themes (`4.00` gold glow down to `< 2.00` crimson).
  - Added a **CGPA visibility toggle** in the GPA Planner header so students can switch between the dual SGPA+CGPA view and compact SGPA-only mode.
  - Added course credit-hour ghost-syncing from the Transcript page and per-student, per-semester GPA Planner state (`ff_gpa_planner_state`) so browsing older semesters never erases current-semester projections.
- **Repeated Course CGPA & `Repeat` Badges (`src/content/content.js`, `src/content/styles.css`):**
  - Updated Transcript Dashboard & PDF CGPA calculation (`computeTranscriptSemesterMetrics()`) to deduplicate repeated courses by course code, keeping the **latest attempt** per **FAST-NUCES Rules 5.8–5.11**.
  - Added a subtle **`Repeat`** pill badge next to repeated courses on the Transcript Dashboard with hover context (`"Repeated course — latest grade replaces earlier attempt in CGPA"`).
- **Smart Marks Weight Reconciliation (`src/content/content.js`):**
  - Automatically reconciles rounded or truncated FAST category item weights (e.g., `49.94 -> 50.00`, `6 x 1.67 = 10.02 -> 10.00`, `3.33 + 5 + 6.66 -> 15.00`, and Best-of-N fractional drops) and adopts FLEX 5-decimal `Total.Obtained Marks` when consistent.
  - Preserves the student's **active subject tab** when clicking **Sync marks** or receiving background grade refreshes.
- **Attendance Warning Dots & 100% Celebrations (`src/content/ff-attendance.js`):**
  - Displays color-coded warning dots directly on Attendance subject tabs when absent hours approach or cross limits.
  - Adds green **click-to-roll 100% attendance messages** alongside the Desi warning message pool.
  - Supports **Show Absents Only** filtering safely even on theme toggles and async AJAX table updates.
- **Retractable Desktop Sidebar & Keyboard Navigation (`src/content/content.js`, `src/content/ff-observer.js`):**
  - Smooth collapse/expand desktop sidebar toggle persisted across page loads (`ff-preload.js`) without FOUC.
  - Added page-wide **Left/Right Arrow** tab switching across Marks and Transcript tabs (disabled automatically during typing, open popovers, or tutorials) and **Escape** dismissal across drawers, dropdowns, modals, GPA Planner, and Tutorial.

---

### 🎨 UI / UX & Accessibility Overhaul

- **Animated Marks Progress Bar (`src/content/styles.css`, `src/content/content.js`):**
  - Added elastic swerve bounce transitions on initial load (`0.85s`) and tab switches (`0.62s` morph), synchronized with an infinite `3.2s` pulsing light stream (`ff-bar-stream`) and tip glow (`ff-bar-tip-pulse`), suppressed cleanly in print mode.
- **Responsive Marks Layout (`src/content/styles.css`):**
  - Converted Marks category card grid to full-width CSS container-query responsive columns (`1 / 2 / 3` columns depending on viewport width) with aligned 5-column item rows.
- **Unified ReFlex Controls (`src/content/content.js`, `src/content/ff-attendance.js`, `src/content/styles.css`):**
  - Unified Marks target grade selectors, Attendance semester dropdowns, and GPA Planner selects with the custom ReFlex dropdown (`enhanceCustomSelect()`), including full keyboard (`ArrowUp/Down`, `Home/End`, `Escape`, `Tab`) and upward-drop viewport flipping.
  - Unified portal buttons across Marks, Attendance, Fee Details, Course Feedback, Extension Popup, and Onboarding Tutorial.
- **Light & Dark Theme Contrast & Native Portal Polish (`src/content/styles.css`):**
  - Fixed WCAG AA text contrast across Light and Dark Mode (including Dark Mode profile menu logout button, absent rows, scroll-to-top button, and login inputs/reCAPTCHA).
  - Resolved mobile header collisions, inline Updates Drawer positioning, dual-box profile dropdown glitches, stuck mouse click focus outlines (`:focus-visible`), and GPA Planner row text truncation.
- **Safer Onboarding Tutorial & Feedback Auto-Fill (`src/content/content.js`, `src/content/ff-feedback.js`):**
  - Auto-closes open drawers/popovers when advancing tutorial steps, clamps tutorial tooltips inside the viewport on smaller laptop screens, and supports **`Escape` / backdrop click** dismissal.
  - Added an inline 2-click **`Submit` → `Confirm?`** safety confirmation on Course Feedback Auto-Fill (`button[type="submit"], input[type="submit"]` + `requestSubmit()` validation support) and clean teardown when ReFlex UI is turned off.

---

### ⚡ Performance & Bundle Optimizations

- **Zero-Dependency PDF Generator (`src/offscreen/ff-pdf.js`):**
  - Replaced bundled `jsPDF` + `AutoTable` with a tiny, custom PDF 1.4 generator using Adobe AFM Helvetica/Helvetica-Bold metrics, WinAnsi text sanitization, long header/name clamping, and alternating zebra rows + disclaimer footers.
- **Asset & Font Optimization (`assets/`):**
  - Compressed bundled UI WOFF2 fonts and losslessly compressed extension icons, deferring non-critical asset loads until needed.
- **Faster Portal Parsing & Clean Project Layout (`src/`):**
  - Eliminated redundant DOM queries, table scans, and forced layout reads in Marks, Transcript, and Attendance observers; stripped inline event handlers in `offscreen.js` before `DOMParser` to prevent CSP console warnings.
  - Reorganized the repository cleanly into `src/` (`background/`, `content/`, `offscreen/`, `popup/`) and `assets/` (`data/`, `fonts/`, `icons/`).

---

### 🛡️ Reliability, Security & Backend Hardening

- **Per-Student Storage Isolation (`background.js`, `content.js`, `offscreen.js`):**
  - Scoped Marks snapshots (`SCHEMA_VERSION = 4` with seamless `v3 → v4` migration), notification badges, CGPA baselines, credit/NC caches, and GPA Planner selections by student Roll Number / account identifier to prevent cross-student data leakage on shared browsers.
- **Marks Sync, Routing & Offscreen Fixes (`runMarks.js`, `offscreen.js`, `ff-preload.js`, `ff-observer.js`):**
  - Consumes and resets `_ffBackgroundMarksCache` cleanly after use so live DOM parses and foreground polling are never shadowed.
  - Skips `GrandtotalColumn` / `isGrandTotalTable` rows inside `offscreen.js` so background checks never emit phantom `0%` categories.
  - Uses strict route predicates (`marks && !plo`) so non-Marks pages like **Marks PLO Report** are never veiled or hijacked.
  - Adds a 15s `AbortController` fetch timeout + 16s UI recovery timer on **Sync marks** so stalled requests never permanently lock the button.
- **MV3 Lifecycle & Storage Consistency (`src/background/background.js`, `manifest.json`):**
  - Keeps `"minimum_chrome_version": "109"` using a `self.clients.matchAll()` fallback when `chrome.runtime.getContexts` (Chrome 116+) is absent.
  - Awaits snapshot `storage.local` writes before releasing `diffQueue`, resolves `sync` vs `local` badge timestamp conflicts accurately, trims sync items by UTF-8 byte length, and pairs the idle offscreen timer with a 1-minute `chrome.alarms` close fallback.
- **OAuth & Popup Hardening (`src/background/background.js`, `src/popup/popup.js`):**
  - Adds an OAuth `state` nonce on `launchWebAuthFlow()`, clears broken credentials on `invalid_grant`, retries `401` email sends once via forced refresh, adds a 12-hour cooldown on server error notifications, tracks `ff_auth_epoch` to prevent logout-vs-refresh races, delegates POST revocation to `background.js`, and resets the popup Login button immediately on Logout.
- **Manifest, Privacy & Release Packager (`manifest.json`, `PRIVACY.md`, `scripts/pack.js`):**
  - Restricted all portal host permissions, content scripts, and WAR matches to `https://flexstudent.nu.edu.pk/*`, removed unused `"oauth2"` manifest metadata, updated [PRIVACY.md](PRIVACY.md), and converted `scripts/pack.js` from a root blocklist to an explicit release allowlist (`manifest.json`, `src`, `assets`).
- **Cloudflare Worker (`cloudflare-worker/src/worker.js`):**
  - Enforced extension-only `Origin` checks on `POST`, added per-token SHA-256 rate limiting + fixed-window KV buckets (`300/hr` refresh & `60/min` email per IP for shared FAST campus Wi-Fi NAT), capped message length (`<= 4000` chars), encoded OAuth tokens properly in `tokeninfo`, cached exhausted Brevo keys, and sanitized error responses.

---

### 🧪 Verification

- Added permanent zero-dependency regression suite (`tests/run.js`) covering **40 automated checks** across Build/Manifest, Marks weight reconciliation, Best-of-N drops, Transcript & GPA Planner CGPA repeat-course math, strict SPA routing, Offscreen & Transcript parsers, and Attendance edge cases (`node tests/run.js` → **40/40 passed, 0 failed**).

---

### 🤝 Credits

- Special thanks to [**Sameer**](https://github.com/MSameer0) for contributing to ReFlex v3.0.0.
