# AntiBrainRot: architecture and tech stack

> **Visual version:** open [`docs/architecture.html`](architecture.html) in Chrome (double-click it, or drag it into a
> tab). It is a single offline file with four diagrams: components and messages, the limit state machine, the block
> sequence, and what counts as YouTube time.

This document describes the code as it is, not the original plan. Decisions, probe results and the step history are in
[PLAN.md](PLAN.md); running and deploying are in [HOW_TO.md](HOW_TO.md); tests are in [TESTING.md](TESTING.md).

## Contents

1. [What it does](#1-what-it-does)
2. [Tech stack](#2-tech-stack)
3. [Components](#3-components)
4. [Data model](#4-data-model)
5. [How time is counted](#5-how-time-is-counted)
6. [Limits: the session, cooldown and daily state machine](#6-limits-the-session-cooldown-and-daily-state-machine)
7. [Warnings](#7-warnings)
8. [Blocking and unblocking](#8-blocking-and-unblocking)
9. [Build flavours](#9-build-flavours)
10. [Folder layout](#10-folder-layout)
11. [Testing and CI](#11-testing-and-ci)
12. [Security and known escape hatches](#12-security-and-known-escape-hatches)

## 1. What it does

AntiBrainRot is a Chrome (Manifest V3) extension that makes YouTube less of a time sink. On YouTube it hides video
thumbnails (the layout, titles and links stay), Shorts (and turns `/shorts/<id>` into `/watch?v=<id>`), the home feed
and related videos / end screens. It counts the time a YouTube tab is actually on screen and enforces two limits: a
**daily budget** (resets at local midnight) and a **session cap** followed by a **cooldown**. When a limit is reached,
every YouTube tab is sent to the extension's blocked page and YouTube stays blocked until the limit ends. Defaults are
60 min daily, 60 min per session, 60 min cooldown, with warnings at 5 and 1 minute left.

User decisions that shape the design (details in [PLAN.md, User decisions](PLAN.md#user-decisions)):

| Decision | Effect on the code |
|---|---|
| Limits are changed only on the extension's options page, and changes apply **immediately**, even while blocked | `saveSettings` is accepted only from `options.html`; the state is re-evaluated with the new settings at once. The popup is read-only. |
| **No "more time" button** anywhere | The blocked page, popup, toast and system notification have no buttons and no settings link. The only ways out are the options page and turning the extension off. |
| **Embeds on other sites are never blocked or counted** | The content script runs in the top frame only, and DNR rule 1 matches `main_frame` loads only. |
| **Picture-in-Picture counts** | A tab whose video (or a Document Picture-in-Picture window) is in PiP beats as "watched" even when hidden. |
| A **top-level youtube-nocookie.com player** counts and is blocked | The content script also matches `*://*.youtube-nocookie.com/*`; DNR rule 1 covers that domain. |
| **accounts.youtube.com is never blocked or counted** (Google sign-in passes through it) | Excluded from the content script (`excludeMatches`), from DNR rule 1 (`excludedRequestDomains`) and from `isCountedUrl` / `isBlockableUrl`. |
| **youtubekids.com and youtube.googleapis.com/embed stay unblocked and uncounted** (accepted) | Not in the host permissions, the content-script matches or the DNR rules. |
| **Without site access YouTube is blocked outright** (fail closed) | If the user withholds the host permissions (Site access "On click" or "On specific sites"), DNR rule 4 blocks every top-level YouTube load and the popup, options page and a one-time notification say why. |
| **`blocked.html` is web-accessible to `<all_urls>`** | A YouTube link followed from any site lands on the blocked page instead of Chrome's error page. Trade-off: any site can detect the extension. |

## 2. Tech stack

| Technology | Version | Why |
|---|---|---|
| TypeScript | `~6.0.3` | Typed message contracts and state shared by every part (`types/`). Pinned below 6.1 because typescript-eslint 8.76 requires it. |
| WXT | `0.21.5` (on Vite 8) | Builds the MV3 manifest and entrypoints from `wxt.config.ts` and `entrypoints/`, gives a dev server with auto-reload, build modes (`--mode e2e`), the `@/` alias and a fake browser for unit tests. |
| Chrome Manifest V3 APIs | Chrome 120+ (`minimum_chrome_version`) | See the list below. Only four permissions: `storage`, `alarms`, `declarativeNetRequest`, `notifications`, plus host access to the three YouTube domains. |
| Vitest + WXT `fakeBrowser` | Vitest `5.1` | Fast unit tests of the pure core and of background modules with in-memory `chrome.*` APIs (`WxtVitest()`); fixed time zone for midnight and DST tests; 95% coverage gate on `lib/core`. |
| Playwright with its bundled Chromium | `1.60.0` (exact) | End-to-end tests load the real built extension into a fresh Chromium profile with `--load-extension` (headless, so it also runs in CI) and serve fake YouTube pages from fixtures, so no network is needed. `npm run start` uses the same Chromium for manual tries. |
| ESLint + typescript-eslint | ESLint `10`, typescript-eslint `8.76` | Flat config (`eslint.config.js`) with browser and webextension globals for extension code. |
| GitHub Actions | `ubuntu-24.04` | Runs `npm run verify` (typecheck, lint, unit, production bundle check, e2e) on every push and pull request to `main`. |
| Node | `>= 22.4` (`.nvmrc`: 24) | Build tooling and the scripts in `scripts/`. |
| No UI framework | plain DOM + CSS | Three small pages and a content script. A framework would add bundle size and, in the content script, code running inside YouTube's page for nothing. Plain DOM keeps the production bundle small and easy to audit (`check-prod-bundle.mjs` scans it as text). |

Chrome APIs in use:

| API | Used for |
|---|---|
| `chrome.storage.local` with `setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })` | Settings and usage. Only the service worker and extension pages can read it; content scripts get everything by message. |
| `chrome.storage.session` | Two flags: `abrTabsChecked` (orphaned YouTube tabs are revived only once per extension session) and `abrAccessNoticeShown` (the site-access notification shows once). |
| `chrome.alarms` | A single alarm, `abr-wake`, at the earlier of the cooldown end and the next local midnight. |
| `chrome.declarativeNetRequest` (dynamic rules) | Rule 1 blocks top-level YouTube loads while blocked; rule 3 redirects Shorts page loads when not blocked; rule 4 blocks YouTube outright while site access is withheld (a plain `block` needs no host access). |
| `chrome.notifications` | One system notification per warning (`abr-warning`), text only. |
| `chrome.runtime` messaging | Typed requests to the background (`runtime.sendMessage`) and pushes to pages; `tabs.sendMessage` for pushes to YouTube tabs. |
| `chrome.tabs` **without** the `tabs` permission | `tabs.query({ url })`, `tab.url` and `changeInfo.url` work for URLs covered by the host permissions; `tabs.update` to the extension's own page and `tabs.reload` need no permission. |

## 3. Components

The visual version of this section is diagram 1 in [architecture.html](architecture.html#components).

### Content script (YouTube tab)

`entrypoints/youtube.content/index.ts` runs at `document_start` in the **top frame** of `*://*.youtube.com/*` and
`*://*.youtube-nocookie.com/*`, excluding `*://accounts.youtube.com/*`. It never touches storage.

| Part | File | What it does |
|---|---|---|
| Hiding | `entrypoints/youtube.content/hide.css`, `lib/content/flags.ts` | The CSS is injected by the manifest and **fails closed**: every rule applies unless `<html data-abr-off="...">` carries an opt-out token (`thumbs`, `shorts`, `home`, `related`). The script only adds tokens for settings the user switched off, and a `MutationObserver` puts the attribute back if the page changes it. Selectors: [SELECTORS.md](SELECTORS.md). |
| Settings | `lib/content/flags.ts` | Initial `getContentConfig` request, then stamped `config` pushes and every heartbeat reply. Until the first answer everything stays hidden. |
| Heartbeat | `lib/content/heartbeat.ts` | A tick every `heartbeatMs` (15 s in production) reads the real `document.visibilityState` and PiP state (`isWatched`) and beats while watched, plus one "not watched" beat when that changes. Lifecycle events (`visibilitychange`, `pageshow`, `pagehide`, PiP enter/leave) only make a beat happen sooner; they are registered on `window` in the capture phase at `document_start` and untrusted (script-dispatched) events are ignored. One extra beat (`reason: 'timer'`) fires at `msUntilLimit + 250 ms`, so a limit lands on time. While the page is hidden but watched (PiP), the playing media's trusted `timeupdate` events also beat, at most once per `heartbeatMs`, because Chrome's intensive timer throttling runs the tick only about once a minute in a tab hidden for 5 minutes. |
| Shorts redirect | `lib/content/shorts.ts` | YouTube is a single-page app, so `/shorts/<id>` SPA navigations never hit DNR. The script checks on `yt-navigate-finish`, Navigation API `navigate`, `pageshow` and a 1 s poll, then `location.replace`s to `/watch?v=<id>` (only once the real settings are known). |
| Toast | `lib/content/toast.ts` | Warning text in a **closed shadow root**. The host element is the fixed box itself (bottom right, max z-index, inline `!important` styles) and enters the **top layer** as a manual popover, so it shows above a fullscreen player. Text only, ignores the pointer, gone after 8 s. |
| Block | `lib/content/block.ts` | Pauses and mutes every `<video>`/`<audio>`, including media in open or closed shadow roots (`chrome.dom.openOrClosedShadowRoot`), keeps pausing anything that starts (capture `play` listener, plus a pass over all media every second while blocked), and `location.replace`s to `blocked.html?from=<url>`. Retries after 3 s if the navigation was cancelled (for example a "Leave site?" prompt). |
| Dev bridge | `lib/content/dev-bridge.ts` | **Non-production only.** Lets the page's main world (DevTools, Claude in Chrome) send `dev:*` commands via `window.postMessage({ source: 'abr-dev', ... })`. |

Shutdown: WXT's "newer content script" event can be forged by the page, so the script stops only when the extension
context is really gone (`browser.runtime.id` missing) or a heartbeat fails with "Extension context invalidated".

### Background service worker

`entrypoints/background.ts` wires the modules together. All listeners are registered synchronously at top level so
events wake the worker; there is no `setInterval` in the worker.

| Module | File | What it does |
|---|---|---|
| Store | `lib/background/store.ts` | `chrome.storage.local` behind a promise queue: `mutate(fn)` loads a **sanitized** snapshot, runs `fn`, writes only the keys that changed, then runs `after` (the effects) inside the queue. Calls run strictly one after another, so concurrent heartbeats never lose an update. Also `restrictStorageToTrustedContexts()`. |
| Clock | `lib/background/clock.ts` | `now()` = `Date.now()` plus a dev-only offset (`dev:advanceClock`); the offset is always 0 in production. `toRealTime` converts for `alarms.create`. |
| Router | `lib/background/router.ts` | Typed request router; every reply is `{ ok: true, value }` or `{ ok: false, error }`. Sender checks: only this extension (`sender.id`); `heartbeat` only from a top frame (`frameId === 0`) of a counted YouTube URL, with the tab id taken from `sender.tab.id`, never from the payload; `saveSettings` only from `chrome-extension://<id>/options.html`; `dev:*` only when the dev handler exists (non-production). |
| Controller | `lib/background/controller.ts` | `evaluateAndApply(trigger, update?)`: one pass inside the store queue: load, apply the update (heartbeat, tab gone, new settings), `evaluate()`, write, then the effects. Each effect (DNR sync, wake alarm, config/status pushes, block, warning push, notification) runs **isolated** with a 10 s timeout, so one failure or hang never skips the others; failures are kept for the dev `rules` diagnostics. `getStatus` is read-only and falls back to a full evaluation when the result differs from what was last applied (lazy re-evaluation). |
| Blocking rules | `lib/background/blocking.ts` | `buildRules` (pure) and `syncRules`: **rule 1** (priority 2) redirects every `main_frame` load on `youtube.com`, `youtu.be`, `youtube-nocookie.com` (all subdomains, except `accounts.youtube.com`) to `blocked.html?from=<original URL>` while blocked; **rule 3** (priority 1) redirects `https://(www|m).youtube.com/shorts/<id>` to `/watch?v=<id>` while not blocked and Shorts are hidden; **rule 4** (priority 3, alone) blocks every `main_frame` load on the same domains (except `accounts.youtube.com`) while site access is withheld. `syncRules` diffs against the installed rules, removes any other id (for example a retired rule 2), falls back to replacing all rules if the update fails, and reads the rules back to verify. Calls are serialised. |
| Enforcement | `lib/background/enforce.ts` | `blockOpenTabs`: the stamped `block` push to every YouTube tab; tabs that do not answer within 2.5 s get `tabs.update` to the blocked page. `redirectRemainingTabs`: a sweep 2 s later. `guardNavigation`: the `tabs.onUpdated` fallback for navigations DNR misses (bfcache, YouTube's service worker). Every path re-checks the current status first and never moves a tab whose URL it cannot see. |
| Alarms | `lib/background/alarms.ts` | `scheduleWake(when)`: creates or moves `abr-wake`; no-op when it is already set for that time. |
| Pushes and notifications | `lib/background/notify.ts` | One push queue for tabs and pages (each push is fully sent before the next), every tab message times out after 2.5 s so a frozen tab cannot stall the queue. `showWarningNotification` clears the previous `abr-warning` before creating it again (macOS does not re-show an updated notification). |
| Tab revive | `lib/background/tabs.ts` | After install, update, reload or re-enable, YouTube tabs have no or an orphaned content script. Once per extension session (flag in `storage.session`) it pings every loaded YouTube tab (`abr-ping`) and reloads the ones that cannot answer, except the selected tab of each window and audible tabs (an update never cuts off a video; such a tab counts again after its next full page load). It runs only after the first evaluation has synced the DNR rules. |
| Site access | `lib/background/access.ts` | `siteAccessGranted` = `permissions.contains` for the three host patterns, checked on every evaluation (worker start, `permissions.onAdded` / `onRemoved`, every `getStatus`). Missing access (or a failing check) sets `siteAccessWithheld` in the status and makes `syncRules` install rule 4 only; `createAccessNotice` shows the "Site access withheld" notification once per browser session. |
| Blocked-tab eviction | `lib/background/enforce.ts` (`createTabEvictor`) | Any message from a top-level YouTube page while blocked means it did not leave (a page script cancelled the navigation, or "Leave site?" was answered with Stay): the background mutes the tab and `tabs.update`s it to the blocked page, at most once per 3 s per tab. When the block ends it unmutes only the tabs it muted, and only if they are still on YouTube or the blocked page. |
| Dev | `lib/background/dev.ts` | **Non-production only.** `dev:*` command handler and the `__abrTest` hook on the worker's global scope. |

Background triggers: `runtime.onMessage` (router), `alarms.onAlarm` (`abr-wake`), `runtime.onInstalled` and
`onStartup`, `tabs.onUpdated` (navigation guard), `tabs.onRemoved` (stop counting that tab),
`storage.onChanged` for the `settings` key, and every worker start (evaluate, then revive).

### Pure core (`lib/core/`)

No browser APIs, no clock reads: `now` is always a parameter and every function returns a new state. Unit-tested with
a 95% coverage gate.

| File | Responsibility |
|---|---|
| `lib/core/accounting.ts` | `applyHeartbeat`, `applyTabGone`, `advanceClock` (clock-back rebase), `rolloverDay`, `maybeResetSession` (session state machine), `normalizeState`, `isBlocked`, `atLimit` (`!(used < limit)`, so NaN blocks). |
| `lib/core/evaluate.ts` | `evaluate()` → `{ state, status, warnings, watching, nextWakeAt }`; `computeStatus`, `msUntilLimit`, `applySettingsChange`. |
| `lib/core/warnings.ts` | `dueWarnings`: which threshold fires now, re-arming rules. |
| `lib/core/usage.ts` | `initialUsageState`, `sanitizeUsageState` (invalid fields fall back to fresh values). |
| `lib/core/settings.ts` | `DEFAULT_SETTINGS`, `sanitizeSettings` (validator for the options page and storage), `readHideSettings` (fails closed). |
| `lib/core/time.ts` | `dayKey`, `nextLocalMidnight` (calendar based, DST safe), `formatDuration`, `formatClock`. |
| `lib/core/constants.ts` | Timing per flavour (heartbeat, `MAX_GAP`, minimum limit, limit step), `parseFlavor` (unknown modes are treated as production). |

### Pages

| Page | Files | What it does |
|---|---|---|
| Options | `entrypoints/options/{index.html,main.ts,style.css}` | The only place to change settings: Today (live status and progress), Time limits (daily, session, break), Hide on YouTube switches, Warnings (thresholds, toast, notification). Client-side validation, the background validates again; Save (also Ctrl/Cmd+S), Reset to defaults with an in-page confirm. Reachable only from the extension options (right-click the icon > Options, or `chrome://extensions` > Details). The Developer panel (`dev-panel.ts/.css`) is loaded by dynamic import in non-production builds only. |
| Popup | `entrypoints/popup/{index.html,main.ts,style.css}` | Read-only status: "Counting now", "Not counting: no YouTube tab on screen" or "Blocked until HH:MM", daily progress bar, time left. No inputs, no buttons. |
| Blocked page | `entrypoints/blocked/{index.html,main.ts,style.css}` | Reason(s) with end times, "Available again at HH:MM", live countdown, today's usage. No buttons, no settings link. At 0 it asks `getStatus` (polls every 5 s anyway) and then shows "YouTube is available again" with a link back to `?from=` (http(s) YouTube URLs only). If its first status says "ok" (a stale redirect) it sends the tab straight back, at most once per 10 s. When framed by another site it shows only "AntiBrainRot" and never asks for the status. |

Options page and popup re-read the status every 5 s and also take stamped `status` pushes.

### Shared helpers (`lib/shared/`)

| File | What it does |
|---|---|
| `lib/shared/messaging.ts` | `sendRequest` (unwraps the router envelope), `isContextInvalidated`, `createStampGate` (drops out-of-order pushes), `isBackgroundPush`. |
| `lib/shared/urls.ts` | `isCountedUrl`, `isBlockableUrl`, `isExtensionPage`, `blockedPageUrl`, `returnUrlFromSearch`, the domain lists and `EXEMPT_HOSTS`. |
| `lib/shared/status-text.ts` | Warning toast texts, block reason lines, `usedPercent`. |
| `lib/shared/blocked-view.ts` | Blocked page view model (`blockedView`, `endClock`, `shouldBounce`). |
| `lib/shared/settings-form.ts` | Pure form model of the options page (minutes/seconds units, validation mapping). |
| `lib/shared/revision.ts` | `CODE_REVISION`, reported by the dev diagnostics to spot a missed hot reload. |

## 4. Data model

All types live in `types/` (type-only modules, imported as `@/types/...`). All times are epoch milliseconds and all
durations milliseconds.

**`Settings`** (`types/settings.ts`), storage key `settings`:

- `limits`: `dailyLimitMs`, `sessionLimitMs`, `cooldownMs` (production: whole minutes, 1 min to 24 h; dev/e2e: whole seconds, at least 5 s).
- `hide`: `thumbnails`, `shorts`, `homeFeed`, `related` (booleans).
- `warnings`: `thresholdsMs` (up to 5, unique, descending; default `[300000, 60000]`), `inPageToast`, `systemNotification`.

**`UsageState`** (`types/state.ts`), storage key `usage`:

- `dayKey` (`YYYY-MM-DD`, a label) and `dayResetsAt` (absolute time of the next daily reset).
- `dailyUsedMs`.
- `session`: `usedMs`, `startedAt`, `lastActiveAt`, `cooldownStartedAt` (the phase is derived, not stored).
- `visibleTabs`: tab id → time of its last watched heartbeat.
- `lastAccrualAt` (time up to which usage is counted) and `lastSeenNow` (for clock-back detection).
- `backShiftMs` (optional): how far timestamps were shifted back by clock-back jumps and not yet given back.
- `warnings`: `firedMs` (thresholds already shown) and `lastLeftMs` (time left at the last evaluation).

Other storage: `devClockOffsetMs` (non-production only), `storage.session` `abrTabsChecked`, and the blocked page's
per-tab `sessionStorage` `abrBounceAt`.

**Derived status** (`StatusSnapshot`): `phase` (`ok` or `blocked`), `block` (`reasons`, `until`, `dailyResetsAt`,
`cooldownEndsAt`), `remaining` (`dailyMs`, `sessionMs`, `effectiveMs`, `limitingKind`), counters, `counting`,
`siteAccessWithheld` (set by the background), settings, flavour and `now`.

**Messages** (`types/messages.ts`):

| Direction | Message | Answer |
|---|---|---|
| content → background | `heartbeat { visible, reason }` (`start`, `interval`, `visibility`, `pageshow`, `pagehide`, `timer`) | `{ status, config, stamp, msUntilLimit }` |
| content → background | `getContentConfig` | `ContentConfig` (`hide`, `heartbeatMs`, `devBridge`, `blockedUrl`) |
| content / pages → background | `getStatus` | `StatusSnapshot` |
| options → background | `saveSettings { settings }` | `{ ok: true, status }` or `{ ok: false, errors }` |
| dev bridge / tests → background | `dev:advanceClock`, `dev:setUsage`, `dev:setLimits`, `dev:reset`, `dev:reload`, `dev:fireAlarms`, `dev:rules` (non-production) | status or diagnostics |
| background → YouTube tabs | pushes `config`, `status`, `warning` (with the toast text), `block` | a `block` push is answered with `{ blocked }` |
| background → YouTube tabs | `abr-ping` (revive check) | `{ ok: true }` |
| background → extension pages | push `status` | none |

**Stamps:** every push and every heartbeat reply carries a `PushStamp { epoch, seq }`. `epoch` is random per worker
start and `seq` grows with every evaluation. Receivers keep one `createStampGate()` per kind of data and drop anything
older than what they already applied; a new epoch (restarted worker) is always newer.

## 5. How time is counted

Rules from [PLAN.md, Session semantics](PLAN.md#session-semantics-implemented-in-libcore-step-2), as implemented:

- **Which pages count:** top-level pages on youtube.com (any subdomain, including studio and music) and a
  youtube-nocookie.com player opened as its own tab. Embeds inside other sites, accounts.youtube.com, hidden tabs and
  the blocked page never count. youtubekids.com and youtube.googleapis.com/embed are not covered at all (accepted
  by the user).
- **Site access withheld:** YouTube is blocked outright by DNR rule 4 until access is back, so no new YouTube page
  loads. A page that was already open is not moved by the background (it cannot see it); its content script keeps
  running until the page is reloaded.
- **When:** only while at least one YouTube tab sent a *watched* heartbeat within `MAX_GAP` (20 s in production, 5 s
  in dev/e2e). Watched means the page is visible, or one of its videos is in Picture-in-Picture, or it has an open
  Document Picture-in-Picture window.
- **How much:** each heartbeat adds the time since the last accounted moment (`lastAccrualAt`), capped at `MAX_GAP`,
  once, no matter how many tabs are beating. Two tabs on screen never double-count. A "not watched" beat removes that
  tab, and a closed tab (`tabs.onRemoved`) or a tab that left for the blocked page is forgotten at once.
- **Never while blocked,** and usage never goes past a limit (the last step is clipped at the limit).
- **Page scripts cannot stop counting:** the content script beats on its own timer from the real state in its isolated
  world; events can only make beats sooner, and untrusted events are ignored.
- **Clock protections** (`advanceClock` in `lib/core/accounting.ts`):
  - Clock set **back**: detected when `now` is earlier than `lastSeenNow`. Every stored timestamp (last accrual, tab
    beats, session times, `dayResetsAt`) is shifted back by the same amount, so the jump adds no time, does not reset
    the day and does not change a cooldown. The amount is remembered in `backShiftMs`.
  - Clock set back **and then restored**: a later forward jump of more than 20 s (`CLOCK_JUMP_MS`) first gives back
    up to `backShiftMs`, shifting the timestamps forward again, so restoring the clock is not a free clock-forward.
    Only the part of a jump beyond what was shifted back acts like real time passing. (If the machine sleeps after a
    set-back, the wake-up jump is treated the same way, which errs toward keeping the block.)
  - Clock set **forward**: cannot be told apart from real time passing (no trusted time source), so it can end a
    cooldown or reach midnight early. Counting stays safe: a jump longer than `MAX_GAP` adds nothing.
  - **Time zone change:** the daily reset happens only when `now >= dayResetsAt`, an absolute time fixed when the day
    started, so a zone change can never reset the budget early. The next boundary is the later of the next local
    midnight and the previous boundary plus 20 h (`MIN_DAY_MS`), so moving west (for example Berlin to London) right
    after a reset cannot reach a second midnight an hour later and give a second budget.
  - **DST:** `nextLocalMidnight` is built from calendar fields, so 23 h and 25 h days are right (both are longer than
    `MIN_DAY_MS`).
  - A non-finite `now` is ignored; corrupted (NaN) counters block, because limits are checked as `!(used < limit)`.
- **Stored usage is untrusted** (`sanitizeUsage` in `lib/core/usage.ts`): an unreadable daily or session counter
  becomes `CORRUPT_COUNTER_MS` (the largest limit), so the current day is blocked instead of starting from 0. Usage
  stored by another schema version keeps today's daily counter when its day boundary is still ahead and not later
  than today's; otherwise it starts fresh.

## 6. Limits: the session, cooldown and daily state machine

The visual version is diagram 2 in [architecture.html](architecture.html#states).

The session phase is derived from `UsageState.session` by `maybeResetSession`:

- **Idle**: nothing counted in this session (`usedMs === 0`).
- **Active (counting)**: the first counted second starts the session; each counted beat updates `lastActiveAt`.
- **Cooldown** (blocked, reason `cooldown`): when session usage reaches the session cap. The cooldown starts at the
  moment the cap was actually crossed and ends at `cooldownStartedAt + cooldownMs`, always computed with the
  **current** settings. When it ends the session is Idle again with a fresh cap.
- A **break** with no counted time at least as long as the cooldown also resets the session to Idle; a shorter break
  does not.

Independently, the **daily budget**:

- **Daily exhausted** (blocked, reason `daily`) once `dailyUsedMs` reaches `dailyLimitMs`, until `dayResetsAt` (the
  next local midnight). At the reset only the daily counter goes back to 0; the session and any cooldown carry on.
- Time between two beats that spans midnight counts toward the new day.

Both reasons can apply at once; the block then shows both and lasts until the later end. With the defaults
(60 / 60 / 60) a session that starts the day reaches the session cap and the daily budget at the same moment, so the
cooldown only matters when the session cap is smaller than the daily budget (for example session 30, cooldown 60).

**Settings apply immediately, even while blocked** (`applySettingsChange` = re-normalize with the new settings):

- Raising the daily limit above usage lifts a daily block.
- Raising the session cap above usage ends the cooldown and the session continues.
- Lowering a limit below current usage blocks at once (a cooldown starts now).
- Shortening the cooldown moves its end earlier, or ends it.

## 7. Warnings

`dueWarnings` in `lib/core/warnings.ts` runs on every evaluation:

- Thresholds (default 5 min and 1 min) are compared with `remaining.effectiveMs`, the smaller of the daily and session
  time left. The message says which one is limiting ("5 minutes left in this session" or "5 minutes of YouTube left
  today").
- A warning fires only while a tab is being watched (`counting`) and nothing is blocked; never at 0 left (that is a
  block).
- Each threshold fires once and is recorded in `warnings.firedMs`. It is re-armed when the time left is above it again,
  and **all** thresholds are re-armed whenever the time left grew since the last evaluation (`lastLeftMs`: new session,
  new day, raised limit). Without that rule a 60 s session cap, which starts at exactly the 1-minute threshold, would
  never warn again.
- If one step crosses several thresholds, only the smallest fires (all are marked fired).
- The controller shows each warning as an in-page toast (a `warning` push to every YouTube tab) and as a system
  notification, each only if enabled in the settings.

Warnings are driven by heartbeats and the content script's limit timer, not by alarms: an alarm cannot add usage.

## 8. Blocking and unblocking

The visual version is diagram 3 in [architecture.html](architecture.html#sequence).

**Reaching a limit:**

1. A watched tab beats every 15 s; each reply carries `msUntilLimit`, and the tab arms a one-off timer for that moment
   plus 250 ms.
2. The timer beat (or a regular beat) makes `evaluate()` return `phase: 'blocked'`.
3. `applyEffects` first runs `syncRules` (rule 1 installed, rule 3 removed) and `scheduleWake` (alarm at the cooldown
   end or midnight, whichever is earlier), then sends the `status` pushes.
4. On the transition to blocked (once per transition, and once more when a worker starts while blocked) it calls
   `enforceBlock` with a stamped `block` push:
   - Each live content script answers `{ blocked: true }`, confirms with a fresh `getStatus`, pauses and mutes its
     media and `location.replace`s to `blocked.html?from=<url>`.
   - Tabs that do not answer within 2.5 s (orphaned, discarded, still loading, youtube-nocookie without a script) get
     `tabs.update` to the blocked page, after re-checking that the block is still on.
   - 2 s later a sweep moves any YouTube tab that is still open.
   - Tabs that left are forgotten for accounting at once.
5. The heartbeat reply itself also says "blocked", so the tab that sent the timer beat leaves even without the push.

**While blocked:**

- New top-level YouTube loads (typed URL, bookmark, link from another site, youtu.be) are redirected by DNR rule 1 to
  `blocked.html?from=<original URL>` before any request reaches YouTube.
- `tabs.onUpdated` catches navigations DNR does not see (bfcache restores, YouTube's own service worker) and moves the
  tab; a content script also checks `getStatus` at start and on `pageshow`.
- Embeds on other sites keep playing and are not counted. accounts.youtube.com keeps working.
- A YouTube page that is still open and keeps sending messages (its scripts cancelled the navigation, or "Leave
  site?" was answered with Stay) is muted and moved by the background, at most once per 3 s; its content script
  pauses all media, also inside shadow roots, every second.
- The blocked page shows the reasons, "Available again at HH:MM" and a countdown. Nothing is counted.

**Unblocking:**

1. The `abr-wake` alarm fires at the cooldown end or midnight, or the user raises a limit on the options page.
2. `evaluateAndApply` returns `phase: 'ok'`; `syncRules` removes rule 1 (and installs rule 3 again if Shorts are
   hidden) **before** the pages hear about it.
3. The `status` push (and the blocked page's own `getStatus` when the countdown reaches 0, plus a re-check every
   `min(60 s, time left / 2)`, at least 5 s) switches the blocked page to "YouTube is available again" with a link
   back to `?from=`.
4. Tabs the background muted while blocked (see Blocked-tab eviction) are unmuted if they are still on YouTube or the
   blocked page.
5. A late alarm never keeps anyone blocked: every `getStatus` re-evaluates lazily when the computed status differs from
   the applied one.

## 9. Build flavours

The flavour comes from `import.meta.env.MODE` (`parseFlavor` in `lib/core/constants.ts`; anything unknown is treated
as production).

| Flavour | Built by | Output | Heartbeat / MAX_GAP | Limits | Test hooks |
|---|---|---|---|---|---|
| `production` | `npm run build`, `npm run install-local`, `npm run zip` | `.output/chrome-mv3` | 15 s / 20 s | whole minutes, at least 1 min | none |
| `development` | `npm run dev`, `npm run dev:real` | `.output/chrome-mv3-dev` | 2 s / 5 s | whole seconds, at least 5 s | `__abrTest`, dev bridge, Developer panel, `blocked.html#abr-reset` |
| `e2e` | `npm run build:e2e` (used by `npm run e2e`, `npm run start -- --test`) | `.output/chrome-mv3-e2e` | 2 s / 5 s | whole seconds, at least 5 s | same as development |

Non-production builds are named **AntiBrainRot (DEV)**. WXT's dev server also adds `tabs` and `scripting` to the dev
manifest; the production and e2e builds do not have them.

**Compiled out of production** (every one sits behind `import.meta.env.MODE !== 'production'`, a build-time constant):
`lib/background/dev.ts` (the `dev:*` handler and `__abrTest`), `lib/content/dev-bridge.ts`, the options page Developer
panel (dynamic import of `dev-panel.ts` and its CSS), the blocked page's `#abr-reset`, and the dev clock offset (the
store never reads `devClockOffsetMs` in production).

`scripts/check-prod-bundle.mjs` (run by `npm run check:prod`, `install-local`, `zip` and CI) fails the build if:

- any production file contains a test-hook string (`__abrTest`, `abr-dev`, every `dev:*` command, `abr-reset`,
  `dev-panel`, the "Developer" heading);
- the permissions are not exactly `storage, alarms, declarativeNetRequest, notifications`, or the hosts are not
  exactly the three YouTube patterns, or `optional_permissions`, `optional_host_permissions` or
  `externally_connectable` appear;
- `web_accessible_resources` is anything other than `blocked.html` for `<all_urls>`;
- the content script is not exactly one top-frame script on youtube.com and youtube-nocookie.com excluding
  accounts.youtube.com;
- the manifest name contains `(DEV)`.

## 10. Folder layout

Key files only.

```
wxt.config.ts            manifest (permissions, hosts, web_accessible_resources), dev runner
package.json             scripts and pinned tool versions
vitest.config.ts  playwright.config.ts  eslint.config.js  tsconfig.json  .nvmrc
assets/icon.svg          source of public/icon/{16,32,48,128}.png (npm run icons)
types/                   settings.ts  state.ts  messages.ts  content.ts  global.d.ts (type-only)
lib/core/                accounting.ts  evaluate.ts  warnings.ts  usage.ts  settings.ts  time.ts  constants.ts
lib/background/          store.ts  clock.ts  router.ts  controller.ts  blocking.ts  enforce.ts
                         alarms.ts  notify.ts  tabs.ts  dev.ts (non-prod)
lib/content/             heartbeat.ts  flags.ts  shorts.ts  toast.ts  block.ts  dev-bridge.ts (non-prod)
lib/shared/              messaging.ts  urls.ts  status-text.ts  blocked-view.ts  settings-form.ts  revision.ts
entrypoints/
  background.ts          service worker wiring and listeners
  youtube.content/       index.ts  hide.css
  options/               index.html  main.ts  style.css  dev-panel.ts/.css (non-prod)
  popup/                 index.html  main.ts  style.css
  blocked/               index.html  main.ts  style.css
scripts/                 run-local.sh  dev-real-chrome.sh  launch-chromium.mjs  install-local.mjs
                         check-prod-bundle.mjs  deps-check.mjs  render-icons.mjs  paths.mjs
tests/unit/              *.test.ts (Vitest), helpers/
tests/e2e/               *.spec.ts (Playwright), fixtures.ts, helpers/{sw,youtube}.ts, pages/*.html
.github/workflows/ci.yml npm run verify on push and pull request to main
docs/                    main.md  architecture.html  PLAN.md  HOW_TO.md  TESTING.md  SELECTORS.md  PRIVACY.md
```

## 11. Testing and CI

Full details: [TESTING.md](TESTING.md).

- **Unit** (`npm test`, Vitest): the pure core with explicit timestamps (midnight, DST, clock back, two tabs, sessions,
  warnings, settings), background modules against WXT's `fakeBrowser` and injected API fakes, content-script helpers,
  page view models and the scripts. Time zone fixed to `America/New_York`; `lib/core` must keep 95% coverage.
- **End-to-end** (`npm run e2e`, Playwright): the e2e build loaded into Playwright's Chromium, with YouTube served from
  `tests/e2e/pages/` fixtures by a route handler (no network). Covers hiding, Shorts, counting, warnings, blocking and
  unblocking, settings, popup and hardening. Tests drive time through the `__abrTest` hook in the service worker.
- **Live** (`npm run e2e:live`, tagged `@live`): selectors against the real youtube.com; never in CI.
- **Real Chrome:** a manual checklist in TESTING.md (dev build plus the dev bridge).
- **Gates:** `npm run check` (typecheck, lint, unit, production build and bundle check) and `npm run verify` (`check`
  plus e2e). CI (`.github/workflows/ci.yml`, `ubuntu-24.04`) runs `npm run verify` on every push and pull request to
  `main` and uploads the Playwright report on failure.

## 12. Security and known escape hatches

Hardening in place:

- Storage is restricted to trusted contexts; content scripts get data only by message, and only the background writes.
- The router checks every sender: foreign extensions and web pages are rejected, heartbeats must come from a YouTube
  top frame (tab id from the sender), settings can be saved only by the options page.
- Stored data is untrusted: settings and usage are sanitized on every load, and corrupted counters fail closed.
- Hiding fails closed (CSS applies unless the script opts out); settings missing or malformed mean "hidden".
- Page scripts cannot stop the heartbeat, forge lifecycle events, remove the toast's content or stop the content
  script through WXT's forgeable invalidation event.
- Effects are isolated and verified (DNR rules read back), pushes are stamped and time out, and every path that moves a
  tab re-checks the current status first.
- The production bundle is checked for test hooks and permission creep.

Known escape hatches and trade-offs (see [PLAN.md, Risks](PLAN.md#risks)):

- The options page itself (by the user's choice), disabling or removing the extension in `chrome://extensions`,
  incognito (unless allowed there), other browsers or Chrome profiles.
- Setting the system clock **forward** can end a cooldown or the day early (no trusted time source). Setting it back,
  back and then forward again, and time-zone changes are handled.
- Withholding site access blocks YouTube outright (rule 4), but the background cannot see or move tabs that were
  already open on YouTube until access is back.
- youtubekids.com and youtube.googleapis.com/embed are not blocked or counted (accepted by the user).
- The DEV build's bridge lets any script on youtube.com reset usage; use the production build
  (`npm run install-local`) for daily use and keep the DEV card turned off.
- `blocked.html` is web-accessible to every site, so any site can detect that AntiBrainRot is installed. A framed
  blocked page shows only "AntiBrainRot" and never reveals the status.
- studio.youtube.com is blocked and counted like YouTube (it can play videos).
- YouTube markup changes can let something show again; the CSS fails closed and `npm run e2e:live` checks the
  selectors (see [SELECTORS.md](SELECTORS.md)).
- A missed WXT hot reload during development can leave older code running (check the dev bridge `rules` command:
  `revision` and `contentRevision`).
