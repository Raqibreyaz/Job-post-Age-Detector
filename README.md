# JobAge — Exact Job Post Timestamp Tracker

A lightweight, 100% local **Chrome Extension (Manifest V3)** built with **TypeScript** and **Vite** that reveals the exact date and time a job was posted—and whether it was **reposted**—across major job boards and ATS career pages, so you can immediately spot and skip old or ghost jobs.

---

## Key Features

- **Exact Local-Timezone Timestamps** — Displays a crisp pill near the job title (and on matching search cards) formatted as `Posted Dec 14, 11:42 AM • 5d ago` (or `Posted Dec 14 • 5d ago` for date-only sources to avoid UTC day-shift bugs).
- **Color-Coded Freshness Tiers** — Customizable thresholds:
  - 🟢 **Fresh** (`≤ 3 days` by default)
  - 🟡 **Aging** (`4–10 days` by default)
  - 🔴 **Stale / Skip** (`> 10 days` by default)
- **Reposted Warning** — Flags LinkedIn jobs where `listedAt` and `originalListedAt` differ by more than 24 hours with an inline amber tag (`⚠️ Reposted • Orig: Aug 12`) and a hover tooltip showing the full original timestamp.
- **Auto-Dim Stale Job Cards** — Optionally lowers opacity (`0.45`) on stale search-result cards (restores to `0.88` on hover so you can still read them).
- **Floating Fallback Pill** — On generic career pages without a clear title anchor, renders a compact, dismissible badge in the bottom-right corner.
- **Passive Interception Only** — Never fires active `fetch` or `XHR` requests to internal APIs on LinkedIn, Naukri, or Workday. Passively clones JSON responses the page already loads, avoiding rate limits, CORS issues, and anti-bot blocks.
- **Zero Backend & Synced Preferences** — Runs entirely in your browser; settings are saved locally via `chrome.storage.sync`.
- **Popup Control Panel** — Master enable/disable toggle, live active-tab detection status (platform, source, tracked job count), threshold inputs, display toggles, and one-click reset to defaults.

---

## Supported Platforms

| Platform | Data Source | Fields Extracted | Repost / Notes |
| --- | --- | --- | --- |
| **LinkedIn** | `voyager-api` | `listedAt`, `originalListedAt`, `expireAt` | Recursively scans normalized `included` arrays; merges sibling entities by job ID; flags reposts when delta > 24h |
| **Naukri** | `naukri-api` | `createdDate`, `expiryDate` / `validTill` | Extracts ID from `jobId`, `id`, or `jdURL` suffix |
| **Workday** (`*.myworkdayjobs.com`) | `workday-cxs` | `startDate`, `endDate` | Supports `/wday/cxs/...` `jobPostingInfo` details and `jobPostings` lists |
| **Greenhouse** | `greenhouse-api` | `first_published`, `updated_at` | Prefers `first_published` so routine typo edits don't mask old postings |
| **Lever** | `lever-api` | `createdAt` | Epoch ms timestamp for single or array posting payloads |
| **Ashby** | `ashby-api` | `publishedAt` / `publishedDate` | Matches `posting-api`, `/api/`, and GraphQL responses |
| **SmartRecruiters** | `smartrecruiters-api` | `releasedDate` | Extracts job ID, title, and company metadata |
| **Generic Career Sites** | `json-ld` / `meta-tag` | `datePosted`, `validThrough`, `article:published_time` | Scans `<script type="application/ld+json">` (including arrays & nested `@graph`) and `<meta>` fallbacks |

---

## Architecture

Chrome Manifest V3 runs content scripts in isolated execution worlds. JobAge splits network observation and DOM rendering cleanly across both worlds, bundled into standalone IIFE scripts with **zero external chunk imports**:

```mermaid
flowchart LR
  A["Page Network Traffic\n(fetch / XMLHttpRequest)"] -->|passive clone| B["interceptor.js\n(world: MAIN, document_start)"]
  B -->|window.postMessage\nJOBAGE_INTERCEPTOR| C["content.js\n(world: ISOLATED, document_idle)"]
  D["JSON-LD & Meta Tags\n(universal fallback)"] --> C
  C --> E["In-Memory Cache\nMap&lt;jobId, JobTimestampData&gt;"]
  E --> F["Debounced MutationObserver\n&amp; Route Change Watcher"]
  F --> G["Scoped UI Badges\n(.jobage-* CSS)"]
  H["Popup UI\n(popup.html / popup.js)"] <-->|chrome.runtime.sendMessage| C
  H <-->|chrome.storage.sync| C
```

### Why `scripts/build.mjs`?
Chrome MV3 content scripts do not cleanly support split ES module chunks across `MAIN` and `ISOLATED` worlds. `scripts/build.mjs` runs Vite programmatically in three isolated passes:
1. `src/interceptor.ts` → `dist/interceptor.js` (self-contained IIFE)
2. `src/content.ts` → `dist/content.js` (self-contained IIFE)
3. `src/popup/popup.html` → `dist/popup.html`, `dist/popup.js`, `dist/popup.css`

It also asserts that `interceptor.js` and `content.js` contain no top-level `import` or `export` statements, and copies `public/manifest.json`, `public/icons/`, and `src/styles.css` into `dist/`.

---

## Badge Output Format

| State | Example Appearance | Default Rule |
| --- | --- | --- |
| **Fresh** | `🟢 Posted Dec 18, 2:15 PM • 1d ago` | `age ≤ 3 days` |
| **Aging** | `🟡 Posted Dec 14, 11:42 AM • 5d ago` | `4–10 days` |
| **Stale** | `🔴 Posted Nov 28, 9:05 AM • 21d ago` | `age > 10 days` (card dimmed if enabled) |
| **Date-only** | `🟡 Posted Dec 14 • 5d ago` | ISO `YYYY-MM-DD` (anchored to local midnight) |
| **Reposted** | `🔴 Posted Dec 14, 11:42 AM • 5d ago  ⚠️ Reposted • Orig: Aug 12` | `\|listedAt - originalListedAt\| > 24h` |

> **Tip:** JobAge formats dates consistently as `Mon D, H:MM AM/PM` using your browser's **local timezone**. This makes it easy to distinguish JobAge's colored pill from a job board's native relative text (such as `"Posted 2 days ago"`).

---

## Project Structure

```text
Job-Age-Extension/
├── package.json              # Scripts & dev dependencies (TS, Vite, Vitest, @types/chrome)
├── tsconfig.json             # Strict TypeScript config (noUncheckedIndexedAccess, etc.)
├── vite.config.ts            # Vitest configuration
├── scripts/
│   └── build.mjs             # Multi-pass MV3 bundler (standalone IIFE + popup + assets)
├── public/
│   ├── manifest.json         # Manifest V3 declaration
│   └── icons/                # Extension PNG icons (16, 48, 128)
├── src/
│   ├── interceptor.ts        # MAIN world passive fetch/XHR wrapper
│   ├── content.ts            # ISOLATED world cache, scanners, observer & badge injector
│   ├── styles.css            # Strictly scoped .jobage-* CSS (no host leakage)
│   ├── types/
│   │   └── index.ts          # Shared interfaces, defaults, and discriminated unions
│   ├── parsers/
│   │   ├── jsonld.ts         # Universal JSON-LD (@graph, arrays) & meta tag scanner
│   │   └── platforms.ts      # Strongly typed platform adapters & payload parsers
│   ├── utils/
│   │   ├── date.ts           # Timezone-safe formatting, age & freshness classification
│   │   └── storage.ts        # Typed chrome.storage.sync wrapper with normalization
│   └── popup/
│       ├── popup.html        # Settings popup markup
│       ├── popup.css         # Popup styling
│       └── popup.ts          # Live tab status query & synced preference controls
├── tests/
│   └── parsers.test.ts       # Vitest unit tests (14 test cases)
└── dist/                     # Ready to load unpacked in Chrome
```

---

## Getting Started

### Prerequisites
- **Node.js** 18+ (tested with Node 24)
- **Google Chrome** (or any Chromium browser supporting Manifest V3)

### Install, Test & Build
```bash
npm install         # Install dependencies
npm test            # Run Vitest unit tests
npm run typecheck   # Run strict TypeScript check (tsc --noEmit)
npm run build       # Typecheck + build standalone MV3 bundles into dist/
```

For active development with automatic rebuilds:
```bash
npm run dev         # Watch mode rebuilds into dist/
```

### Load in Chrome
1. Navigate to `chrome://extensions`.
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked**.
4. Select the **`dist/`** directory inside this repository.
5. Pin **JobAge** from the toolbar puzzle menu for quick access to settings and live status.

> After editing source files and running `npm run build`, click the **↻ Reload** icon on the JobAge card in `chrome://extensions`, then refresh any open job tabs.

---

## Using the Popup

Click the **JobAge** toolbar icon on any tab to view and configure:

- **Master Toggle** — Pause or resume badge injection and card dimming globally.
- **Live Status Card**:
  - **Green ("Timestamp detected")** — Displays platform chip, formatted post time, repost indicator, detection `Source` (e.g., `voyager-api`, `workday-cxs`, `json-ld`), and count of tracked jobs on the tab.
  - **Gray ("No job timestamp detected")** — Indicates no supported job timestamp was captured on the current page.
- **Freshness Thresholds**:
  - `Fresh (≤ days)` — Default: `3`
  - `Stale / Skip (> days)` — Default: `10` (automatically clamped `≥ freshMaxDays`)
- **Display Options**:
  - `Auto-dim stale job cards` — Default: enabled
  - `Floating fallback badge` — Default: enabled
- **Reset defaults** — Restores all settings to their factory values.

---

## Verification Checklist

1. **LinkedIn**: Open a job search or job detail view. Refresh if the tab was already open before installing. Confirm the pill renders under the title and on matched search cards, and the popup reports `Source: voyager-api`.
2. **Workday**: Open any role on `*.myworkdayjobs.com`. Confirm the pill renders with the ISO `startDate` and the popup reports `Source: workday-cxs`.
3. **Generic JSON-LD Career Page**: Open a job page containing `<script type="application/ld+json">` with `"@type": "JobPosting"`. Confirm the pill appears under `<h1>` or as the dismissible bottom-right floating badge, and the popup reports `Source: json-ld`.

---

## Troubleshooting

- **Only seeing the site's own `"Posted X days ago"` text?**
  - Open the JobAge popup and check the **status card**:
    - If **Timestamp detected** (green), the data was captured—check the title selector for that site layout in `findDetailTitleAnchor()` inside `src/content.ts`.
    - If **No job timestamp detected** (gray), refresh the tab once (tabs open prior to loading the extension do not receive `document_start` scripts). If it stays gray, the site may use a new API endpoint path or JSON field not yet covered in `src/parsers/platforms.ts`.
- **Badge doesn't update after editing code?**
  - Run `npm run build`, reload the extension in `chrome://extensions`, and refresh the job tab.
- **No badge on a `chrome://` or Chrome Web Store page?**
  - Browser-restricted pages block content scripts by design.

---

## Adding a New Platform Adapter

1. Add the platform & source union literals to `src/types/index.ts`.
2. Implement a pure parser function and `PlatformAdapter` object in `src/parsers/platforms.ts` and register it in `PLATFORM_ADAPTERS`.
3. Add host detection in `detectPlatformFromUrl()` in `src/parsers/jsonld.ts`.
4. (Optional) Add platform-specific title/card selectors in `src/content.ts`.
5. Add fixture-based unit tests in `tests/parsers.test.ts` and run `npm test && npm run build`.

---

## Privacy & Security

- **100% Local Processing** — No external servers, analytics, telemetry, or third-party requests.
- **Minimal Permissions** — Requests only `storage` (for synced user preferences) and `activeTab` (so the popup can query the active tab's live status).
- **Safe Interception** — All `response.clone().json()` and `XHR` reads execute inside detached `try/catch` blocks so host pages are never blocked, delayed, or broken.
- **Idempotent DOM Updates** — Uses `data-jobage-injected` signatures to prevent duplicate badges across repeated `MutationObserver` ticks.
