<div align="center">
  <img src="assets/icons/reflex-icon-128.png" alt="ReFlex" width="128" />

  <p>A handcrafted, zero-dependency interface and academic toolkit for the FAST-NUCES Flex Student Portal.</p>

  <p>
    <a href="https://chromewebstore.google.com/detail/reflex/hljpjnkdjelocgcgocknamkjafgbfkfg"><img src="https://img.shields.io/chrome-web-store/v/hljpjnkdjelocgcgocknamkjafgbfkfg?label=Chrome&style=for-the-badge&color=2563EB&labelColor=0D182B" alt="Chrome Web Store" /></a>
    <a href="https://chromewebstore.google.com/detail/reflex/hljpjnkdjelocgcgocknamkjafgbfkfg"><img src="https://img.shields.io/chrome-web-store/users/hljpjnkdjelocgcgocknamkjafgbfkfg?label=Installs&style=for-the-badge&color=2563EB&labelColor=0D182B" alt="Chrome Web Store installs" /></a>
    <a href="https://chromewebstore.google.com/detail/reflex/hljpjnkdjelocgcgocknamkjafgbfkfg"><img src="https://img.shields.io/chrome-web-store/rating/hljpjnkdjelocgcgocknamkjafgbfkfg?label=Rating&style=for-the-badge&color=2563EB&labelColor=0D182B" alt="Chrome Web Store rating" /></a>
    <a href="https://addons.mozilla.org/en-US/firefox/addon/reflex-fast/"><img src="https://img.shields.io/amo/v/reflex-fast?label=Firefox&style=for-the-badge&color=FF7139&labelColor=0D182B" alt="Firefox Add-ons" /></a>
  </p>

  <p>
    <a href="#features">Features</a> ·
    <a href="#installation">Installation</a> ·
    <a href="#privacy-and-security">Privacy</a> ·
    <a href="#development">Development</a> ·
    <a href="CHANGELOG.md">Changelog</a>
  </p>
</div>

## Overview

ReFlex is a browser extension for Chrome, Edge, Brave, and Firefox (Desktop and Android) that replaces the dated FAST-NUCES FlexStudent portal (`flexstudent.nu.edu.pk`) with a clean, responsive dashboard while keeping the official portal as the source of truth.

Built entirely in pure vanilla JavaScript with zero third-party runtime dependencies, ReFlex loads instantly via a zero-flash veil, stores academic snapshots locally in your browser scoped per student account, and offers optional background email alerts when teachers upload or edit marks.

## ReFlex vs. Original Flex

| Feature | Original Flex | ReFlex |
|---|---|---|
| Visual design | Dated, cluttered tables | Deep Navy dark mode and Royal Ocean light mode |
| Marks layout | One long stacked table per course | Compact horizontal tabs with keyboard navigation |
| Grade updates | No notification | `NEW`/`UPD` badges, updates drawer, and optional email alerts |
| GPA projection | None | Live SGPA and CGPA planner with FAST `.5` rounding parity |
| Attendance insight | Percentage only | Absents-allowed counter, tab dots, and absents-only filter |
| Page load | Flash of unstyled native UI | Zero-flash veil with synchronous theme switching |
| Native fallback | Not available | One-click toggle back to the original portal UI |

## Features

### Design and themes

- **Universal Deep Navy dark mode:** Applies a cohesive `#0D182B` navy, `#F4EDE0` warm cream, and `#38BDF8` ice-blue palette across every portal page including login, tables, and challans.
- **Royal Ocean light mode:** Pairs crisp light surfaces with `#2563EB` accents and compressed local WOFF2 typography.
- **Zero-flash veil:** Hides the native portal during load and commits theme switches in a single synchronous frame.
- **Keyboard-navigable tabs:** Switch courses and semesters with `ArrowLeft`, `ArrowRight`, `Home`, and `End` with no vertical scrolling.
- **One-click native toggle:** A top-bar switch reveals the original Flex UI immediately and restores ReFlex without a reload.
- **Retractable SPA-aware sidebar:** Collapsible navigation with persisted state and a live active-page indicator that tracks client-side route changes.

### Marks dashboard

- **Ghost Sync refresh:** Silently fetches updated marks in the background and hot-swaps the dashboard without reloading the page or losing your active tab.
- **Recent Updates drawer:** Aggregates every `NEW` and `UPD` assessment in one slide-out view; clicking an entry jumps straight to the course tab and highlighted row.
- **Live SGPA and CGPA planner:** Calculates the exact percentage required for any target grade (`C` through `A+`) alongside projected SGPA and CGPA using FAST `.5` rounding parity, repeat-course replacement, and 8-tier color coding.
- **Best-of-N and weight reconciliation:** Automatically strikes through dropped lowest assessments and reconciles rounded fractional weights to match official Flex totals.
- **Class analytics:** Shows class average markers, below-average `!` flags, `Min | Max` range pills, animated grade-threshold progress bars, and raw-vs-weightage score toggles.
- **Grade-based quips:** Displays clickable, deterministic desi/English motivational messages tailored to each grade (`A+` through `F`, 5 lines per tier) — shifting to a subtle red on `D`/`F` and a golden sparkle sheen once a course is complete (`≥ 99.8%` graded; finalized `F` stays neutral).
- **Interactive tutorial:** Walks first-time users through the Marks dashboard, with a replay button in the extension popup.

### Attendance tracker

- **Absents-allowed counter:** Calculates how many more lecture hours you can miss before dropping below the 80% threshold.
- **Live warning tiers:** Tracks absence hours from 100% green tiers through clickable desi warning messages.
- **Subject tab warning dots:** Flags courses approaching or exceeding the 80% threshold directly on the tab bar.
- **Show Absents Only filter:** Collapses attendance logs to missed dates in a single click.

### Transcript and PDF export

- **Built-in PDF exporter:** Generates styled single-semester or full academic history PDFs with a zero-dependency internal generator.
- **Semester tabs with GPA rings:** Displays visual SGPA and CGPA rings alongside inline course point values.
- **Repeat-course deduplication:** Computes CGPA per FAST-NUCES rules (keeping the latest attempt) and marks repeated courses with a `Repeat` badge.
- **Global credit-hour cache:** Reads and stores credit-hour metadata locally to power accurate GPA planning across the portal.

### Automation and notifications

- **Optional Gmail grade alerts:** Monitors marks in the background and sends formatted email notifications via a stateless Cloudflare Worker when scores change (requires linking your Google email and an active Flex session).
- **Keep-alive session heartbeat:** Periodically pings the portal to reduce unexpected session timeouts while your browser stays open.
- **Course feedback auto-fill:** Adds one-click presets (*Strongly Agree*, *Agree*, *Random*, *Disagree*, *Strongly Disagree*), *Clear*, and *Submit* controls above evaluation forms.

### Campus Run & Easter eggs

- **Campus Run mini-game:** A 1-bit FAST-NUCES runner (dodge the point bus, strict instructor, and aerial pop quizzes) playable from the popup's top-left gamepad icon, empty Marks pages, or HTTP 5xx server-down pages, with local high-score persistence and phone-only two-zone touch controls.
- **Late-night greeting:** Shows a once-per-night friendly toast when checking Flex between `12:00 AM` and `3:59 AM` local time.
- **UI toggle surprise:** Playfully wiggles the switch and pops a light-mode-safe toast when toggling back to the native Flex UI.

## Supported pages

- Home dashboard
- Marks and assessment breakdowns
- Attendance logs
- Transcript and PDF export
- Course feedback questionnaires
- Course registration
- Fee details and challans
- Login screen (including reCAPTCHA theme matching)

## Privacy and security

- **Per-student local storage:** Marks snapshots, baselines, credit caches, and planner settings are stored in `chrome.storage.local` scoped per roll number or account ID so shared browsers never mix data.
- **Zero telemetry:** No analytics, tracking scripts, advertising SDKs, or third-party trackers.
- **Stateless email delivery:** When optional Gmail alerts are enabled, email addresses and grade summaries pass through a stateless Cloudflare Worker solely to send the message; nothing is persisted to a database.
- **Minimal Manifest V3 permissions:** Host access is restricted strictly to `https://flexstudent.nu.edu.pk/*`.

See the full [Privacy Policy](PRIVACY.md) for details on data handling and Google OAuth scope usage.

## Permissions

- `storage` — Saves local marks snapshots, update badges, credit caches, and UI preferences.
- `identity` — Reads your Google email address only when you opt in to grade alert emails (no password access).
- `alarms` and `offscreen` — Schedules silent background grade checks without opening visible tabs (`offscreen` is Chromium-only; Firefox parses directly in its background event page).
- `notifications` — Displays native alerts if your session expires or an email alert fails to send.
- `host_permissions` — Scoped strictly to `https://flexstudent.nu.edu.pk/*`.

## Installation

### Chrome, Edge, and Brave (Recommended)

Install from the [Chrome Web Store](https://chromewebstore.google.com/detail/reflex/hljpjnkdjelocgcgocknamkjafgbfkfg) to receive automatic updates.

### Firefox (Desktop and Android)

Install from [Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/reflex-fast/). Background Gmail alerts require Firefox Desktop.

### Manual installation (Developer Mode)

1. Download the latest release `.zip` from [GitHub Releases](https://github.com/MShayanasim/ReFlex/releases/latest) and extract it to a folder.
2. Open `chrome://extensions/` (Chrome/Brave) or `edge://extensions/` (Edge) and enable **Developer mode**.
3. Click **Load unpacked** and select the extracted folder.
4. Log in to [flexstudent.nu.edu.pk](https://flexstudent.nu.edu.pk/) and open your **Marks** or **Transcript** page.

## Development

### Stack

- Pure vanilla JavaScript (Manifest V3) with zero runtime dependencies
- Built-in zero-dependency PDF generator and compressed local WOFF2 fonts
- Node.js regression test suite and `.zip` release packager
- Optional stateless Cloudflare Worker for grade-change email delivery

### Testing and packaging

```bash
# Run the automated regression test suite
node tests/run.js

# Build a clean Chrome Web Store release .zip (runs tests first)
node scripts/pack.js

# Build a clean Firefox Add-ons release .zip
node scripts/pack.js --firefox
```

### Project map

```text
├── manifest.json       # Chrome Manifest V3 extension definition
├── src/
│   ├── background/     # Service worker, alarms, sync, and alert routing
│   ├── content/        # Portal UI injection, Marks, Attendance, Transcript, Feedback
│   ├── offscreen/      # Chromium offscreen parser and zero-dependency PDF generator
│   └── popup/          # Extension toolbar settings popup
├── assets/             # Local WOFF2 fonts, icons, and static data
├── cloudflare-worker/  # Stateless worker for optional email notifications
├── scripts/            # Release packager (pack.js)
└── tests/              # Automated regression suite (run.js)
```

## Contributing

1. Fork the repository and create a branch for your change.
2. Make your edits while keeping ReFlex free of external runtime dependencies.
3. Run `node tests/run.js` and ensure all checks pass (add regression cases when changing grade math, CGPA, attendance, or manifest logic).
4. Open a pull request with a clear summary of what changed.

## Disclaimer

ReFlex is an independent, open-source community project built by a FAST-NUCES student. It is not affiliated with, endorsed by, or sponsored by FAST-NUCES, and it does not modify university records on the server side. Always verify critical academic information against the official Flex portal.
