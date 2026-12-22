# Plan: AntiBrainRot, a Chrome extension that hides YouTube thumbnails and enforces hard time limits

## Context
The user wants a Chrome extension (**AntiBrainRot**) that stops YouTube from being a time sink:
it hides thumbnails/Shorts/home feed/related videos and enforces a **daily budget + per-session cap with cooldown**.
When a limit is hit YouTube is blocked with **no "more time" button**; the only ways out are changing limits on the
extension's own settings page (applies immediately, by the user's choice) or turning the extension off in
`chrome://extensions`. It must be TypeScript (shared types in a top-level `types/` dir), runnable locally from a script,
tested automatically and in the user's real Chrome, built by agents in a build-test-fix loop, and documented
(including future deployment for other people). The project folder `/Users/ayushpatel/Documents/projects/youtubeExtension` is empty.

### Already verified this session
- Claude in Chrome is connected (1 browser, macOS): opening a tab and loading youtube.com works (screenshot OK).
- `chrome://extensions` **cannot** be opened by automation (Chrome blocks internal pages; no setting fixes this).
  → The user must click **Load unpacked** once; afterwards WXT's dev server auto-reloads the extension, so no further manual steps.
- Tooling: Node 24.2, npm 11.3, git 2.45 (identity = the user), gh logged in as 4yushP4tel (repo+workflow scopes),
  Chrome 159, Playwright Chromium 1223 cached (→ pin `@playwright/test@1.60.0`).

## User decisions
| Topic | Decision |
|---|---|
| Name | **AntiBrainRot** (manifest name; `AntiBrainRot (DEV)` for dev builds); code prefix `abr` |
| Limits | Daily budget + per-session cap + cooldown. Defaults **60 / 60 / 60 min** |
| Time counted | Only while a YouTube tab is **visible**; multiple tabs never double-count; daily reset at local midnight |
| Thumbnails | Hidden, layout kept (blank box, titles stay, still clickable) |
| Extras (toggleable, default on) | Hide Shorts (+ redirect `/shorts/ID` → `/watch?v=ID`), hide home feed, hide sidebar/related/end-screen, warnings at 5 and 1 min left |
| Changing limits | Only on the extension's settings (options) page; changes apply **immediately, even while blocked**. Popup is status-only. Block page has no more-time/snooze button |
| Browser | Chrome only |
| Stack | TypeScript + **WXT**; Vitest (unit) + Playwright (e2e) |
| Testing | Both: automated (Playwright Chromium) + real Chrome via Claude in Chrome |
| Distribution | Just the user for now; **document** future deployment only |
| Git | **Private GitHub repo `AntiBrainRot`, created before anything else.** Commit + push after every successful step. Commits authored by the user only: **no `Co-Authored-By` trailer, no body, just a single `-m "<message>"` line** (e.g. `feat: add time accounting core`) |

Recommended defaults for the open minor points (change at approval if wanted): music.youtube.com and m.youtube.com are
counted and blocked; embeds on other sites are never blocked or counted (user decision 2026-12-20, Step 5 fix; their
"Watch on YouTube" link is a top-level YouTube load and is blocked); block page shows reason + countdown, no settings link.
⚠️ Note: with 60/60/60 the session cap and daily budget are hit at the same moment, so the cooldown never kicks in.
Defaults stay as chosen; the settings page makes it easy to set e.g. session 30 / cooldown 60.

## Architecture (summary; full detail goes in `docs/main.md` and `docs/PLAN.md`)
- **Content script** `entrypoints/youtube.content/` (`*://*.youtube.com/*` and `*://*.youtube-nocookie.com/*`, top frame only, excluding `*://accounts.youtube.com/*`, `document_start`): `hide.css` injected via
  manifest (fails closed: hidden by default, opt-out tokens on `html[data-abr-off]`); heartbeat tick every 15 s that beats while the tab is watched (visible or in Picture-in-Picture), plus
  `visibilitychange/pageshow/pagehide` and PiP enter/leave; one extra `timer` beat at `msUntilLimit + 250 ms`; in-page toast (closed shadow root); on
  `block` push → pause videos + `location.replace(blocked.html?from=<URL>)`; SPA `/shorts/` interception.
- **Background service worker** `entrypoints/background.ts`: all state in `chrome.storage.local` behind a promise-queue
  `mutate()`; no `setInterval`; listeners at top level; `evaluateAndApply(now)` on every message/alarm/startup →
  status, DNR rules, alarms, pushes. Router validates sender (`saveSettings` only from the options page; `dev:*` compiled out of prod).
- **Pure core** `lib/core/` (accounting, evaluate, warnings, time, settings, constants), no browser APIs, `now` passed in, ~100% unit-tested.
- **Blocking**: DNR dynamic rules, (1) redirect `main_frame` youtube.com/youtu.be/youtube-nocookie → `/blocked.html?from=<URL>`, excluding accounts.youtube.com
  (embeds on other sites are never blocked or counted; id 2, an earlier embed-blocking rule, is retired and removed from
  existing profiles), (3) Shorts → watch redirect when not blocked; plus `tabs.onUpdated` fallback and
  content-script check on start/`pageshow` (bfcache, YouTube SW). One `abr-wake` alarm at the earlier of cooldown end and
  local midnight (`dayResetsAt`); status is also re-evaluated lazily so late alarms never keep you blocked.
- **Accounting**: add `min(t - lastAccrualAt, MAX_GAP)` only if some tab beat visibly within MAX_GAP (20 s prod, 5 s dev);
  clock-backwards clamp. Session: IDLE → ACTIVE → COOLDOWN (when session cap hit; ends after cooldown, or a break ≥ cooldown resets the session);
  DAILY_EXHAUSTED until local midnight; both reasons can apply. Settings changes re-evaluated immediately.
- **Pages**: `entrypoints/options/` (limits, toggles, dev panel in non-prod), `entrypoints/popup/` (status only),
  `entrypoints/blocked/` (reason, end time, countdown, no buttons).
- **Types** (`types/`, type-only): `settings.ts` (Settings, LimitSettings, HideSettings, WarningSettings, BuildFlavor),
  `state.ts` (UsageState, SessionState, WarningLedger, BlockReason, BlockInfo, RemainingInfo, StatusSnapshot, EvaluateResult…),
  `messages.ts` (RuntimeRequest union, ResponseMap, BackgroundPush, DevCommand), `content.ts` (ContentConfig, HeartbeatReason, ToastPayload),
  `global.d.ts` (test hook typing). Imported as `@/types/...` (WXT built-in alias).
- **Build flavours** (`import.meta.env.MODE`): `production` (minutes, no hooks), `development` (`wxt` dev server, seconds allowed,
  dev bridge), `e2e` (`wxt build --mode e2e`). `scripts/check-prod-bundle.mjs` fails if dev hooks or `tabs`/`scripting` perms leak into prod.
- Permissions: `storage, alarms, declarativeNetRequest, notifications`; hosts `*://*.youtube.com/*, *://youtu.be/*, *://*.youtube-nocookie.com/*`; `blocked.html` web-accessible to `<all_urls>` (needed so a YouTube link on another site lands on the blocked page; trade-off: any site can detect that the extension is installed).

## File tree (key files)
```
README.md  package.json  tsconfig.json  wxt.config.ts  vitest.config.ts  playwright.config.ts  eslint.config.js  .gitignore  .nvmrc
docs/ main.md  architecture.html  PLAN.md  HOW_TO.md  TESTING.md  SELECTORS.md  PRIVACY.md
types/ settings.ts  state.ts  messages.ts  content.ts  global.d.ts
lib/core/ accounting.ts evaluate.ts warnings.ts time.ts settings.ts constants.ts
lib/core/ usage.ts (also)
lib/background/ store.ts clock.ts router.ts controller.ts blocking.ts enforce.ts alarms.ts notify.ts tabs.ts dev.ts
lib/content/ heartbeat.ts flags.ts toast.ts shorts.ts block.ts dev-bridge.ts
lib/shared/ messaging.ts urls.ts status-text.ts blocked-view.ts settings-form.ts revision.ts
entrypoints/ background.ts  youtube.content/{index.ts,hide.css}  popup/  options/ (incl. dev-panel.ts, dev-panel.css)  blocked/
assets/icon.svg
public/icon/ 16 32 48 128 .png
scripts/ run-local.sh  dev-real-chrome.sh  launch-chromium.mjs  check-prod-bundle.mjs  paths.mjs  install-local.mjs  deps-check.mjs  render-icons.mjs
tests/unit/*.test.ts   tests/e2e/{fixtures.ts, helpers/{sw,youtube}.ts, pages/*.html, *.spec.ts, live.spec.ts}
.github/workflows/ci.yml   (npm run verify on push/PR to main)
```

## Docs
- **`docs/main.md`**: explains the architecture and tech stack: what each component does, how they talk (messages, storage, DNR, alarms),
  the session/daily state machine, blocking flow, why WXT/TypeScript/Vitest/Playwright, folder layout.
- **`docs/architecture.html`**: self-contained custom HTML/SVG page (no external deps, light/dark) with three diagrams:
  (1) components + message arrows, (2) limit state machine, (3) block-sequence timeline. Checked in real Chrome via Claude in Chrome.
- `docs/PLAN.md` (this plan + milestone status table + probe results + risks), `TESTING.md`, `SELECTORS.md`, `PRIVACY.md`; short README linking to docs.
- **`docs/HOW_TO.md`** (running locally + deployment; written 2026-12-20): replaces the separately planned `RUNNING.md` and
  `DEPLOYMENT.md`. Covers prerequisites, the three ways to run locally, checks, `npm run zip`, Chrome Web Store
  ($5 account, listing assets, single-purpose + permission justifications, privacy policy, optional `wxt submit`) and
  GitHub Release zip + Load unpacked. Step 7 added `npm run install-local` (recommended daily use), the `npm run start` options and CI to it.
- **`docs/TESTING.md`** (Step 7): test layers, commands, fixtures and route-faked YouTube, `__abrTest` and the dev bridge,
  the real-Chrome checklist, selector updates with `npm run e2e:live`, CI.
- **`docs/PRIVACY.md`** (Step 7): Chrome Web Store privacy policy (no data collected or transmitted).

## Running locally
| Command | What it does |
|---|---|
| `npm run start` (`scripts/run-local.sh`) | checks Node ≥22.4, installs, builds, then `--browser chromium` (default: opens Playwright Chromium window with AntiBrainRot loaded and youtube.com open, persistent profile) / `chrome` (`wxt` dev runner) / `manual` (prints Load-unpacked path); `--test` = second-based limits |
| `npm run install-local` (`scripts/install-local.mjs`) | `check:prod`, then copies `.output/chrome-mv3` to `~/AntiBrainRot-extension` (`ABR_INSTALL_DIR`) by copy-to-temp + rename swap; refuses folders that are not empty or an earlier install; Load unpacked once, reload after updates |
| `npm run dev:real` (`scripts/dev-real-chrome.sh`) | builds dev to `.output/chrome-mv3-dev` with auto-reload for the user's real Chrome; prints one-time Load-unpacked steps |
| `npm run build` / `zip` | prod build `.output/chrome-mv3` / Web Store zip |
| `npm run check` / `verify` | typecheck+lint+unit+prod-bundle check / + e2e |
| `npm test`, `npm run e2e`, `e2e:headed`, `e2e:live` | unit / Playwright / visible / against real youtube.com |

## Steps (each = build-test-fix loop, then commit + push)
**Loop per step:** implement → `typecheck && lint` → unit tests → e2e → Claude in Chrome checks (main session) →
**Code Reviewer** agent review (bypasses, double counting, DST, permission creep) → fix → repeat; escalate to user after 3 failing rounds.
When green: `git add -A && git commit -m "<single line>" && git push`, no body, no co-author trailer. Commits may also be made at smaller green checkpoints within a step.

| # | Step | Agents | Exit criteria |
|---|---|---|---|
| 0 | Save the commit-style preference to memory. `git init -b main`, `.gitignore`, README stub; `gh repo create AntiBrainRot --private --source=. --remote=origin --push` | Git Workflow Master | Private repo exists with first commit pushed |
| 1 | Bootstrap WXT (manual install: wxt, vite, typescript, web-ext, vitest, @playwright/test@1.60.0, eslint), configs, hello-world entrypoints, `types/` stubs, `docs/PLAN.md` + skeletons. Probes: WXT runner vs Chrome 159, custom-mode outDir, Vitest/WxtVitest compat, Playwright headless smoke | DevOps Automator | `npm run check` + smoke e2e pass; probe results in PLAN.md |
| 2 | Complete `types/*` + `lib/core/*` | Frontend Developer | unit tests (accounting, two-tab no-double-count, midnight/DST, session/cooldown, settings changes, warnings, clock-backwards, sanitize, nextWakeAt) pass, ≥95% branch coverage |
| 3 | **User clicks Load unpacked once** on `.output/chrome-mv3-dev` (with `dev:real` running). Main session inspects live YouTube DOM via Claude in Chrome → selectors; then `hide.css`, flags, Shorts redirect, fixtures, `SELECTORS.md` | Main session, Frontend Developer | hiding/shorts e2e pass; real-Chrome: 0 visible thumbnails, titles visible, Shorts/home/related hidden |
| 4 | Background: store+queue, clock, router, heartbeat content script, alarms, status push, dev hooks/bridge | Frontend Developer | store/router unit + accounting e2e pass |
| 5 | Warnings + blocking (DNR, tab redirect, onUpdated guard, blocked page, unblock) | Frontend Developer | warnings/blocking/unblock e2e pass; real-Chrome: with 60 s session / 120 s daily / 30 s cooldown see toast → block in all tabs → unblock after cooldown → daily block |
| 6 | Options page (limits, toggles, immediate effect, dev panel) + popup (status only) | Frontend Developer | settings/popup e2e pass; options UI checked in real Chrome |
| 7 | Scripts (`run-local.sh`, `dev-real-chrome.sh`, `launch-chromium.mjs`, `check-prod-bundle.mjs`), CI workflow, TESTING/PRIVACY docs, update HOW_TO, README | DevOps Automator | `npm run start` works from a clean clone; `npm run zip` works |
| 8 | `docs/main.md` + `docs/architecture.html`, matched to the real code | Frontend Developer (HTML), main session (review) | page renders correctly in Chrome; content matches code |
| 9 | Hardening: whole-repo bypass audit + fixes; final real-Chrome acceptance on the prod build | Code Reviewer, Frontend Developer, main session | no high/medium findings; `npm run verify` green; user signs off |

## Verification
- `npm run verify` (typecheck, lint, Vitest unit, prod-bundle check, Playwright e2e on the e2e build with YouTube served from local fixtures).
- `npm run e2e:live` against real youtube.com to catch selector drift.
- Real Chrome via Claude in Chrome (new window → youtube.com): count visible thumbnail `<img>` (expect 0), titles present, Shorts/home/related hidden, `/shorts/ID` → watch; set tiny limits through the dev bridge; screenshot toast, confirm every YouTube tab lands on `blocked.html` and new tabs are blocked; cooldown ends → access returns; daily exhausted → blocked until midnight; `dev:reset` afterwards. Tabs opened by Claude are closed after each check.
- `git log` shows one-line commits authored by the user only, all pushed to the private repo.

## Risks
YouTube DOM changes (fail-closed CSS + `@live` tests + SELECTORS.md); DNR redirects for navigations started from other sites need `blocked.html` web-accessible to all sites, so it is (`<all_urls>`, user-approved), which lets any website detect that AntiBrainRot is installed by requesting `chrome-extension://<id>/blocked.html` (a fingerprinting signal; no data is exposed); a missed WXT hot reload can leave the real browser running older code (check with the dev bridge `rules` command: `revision` and `contentRevision`); late alarms (lazy re-evaluation); WXT runner may not load into Chrome 159 (fallback: Playwright Chromium / manual Load unpacked); testing in real Chrome affects the user's actual YouTube while the dev build is loaded; known escape hatches by design: settings page, disabling the extension, incognito (unless allowed), other browsers/profiles,
setting the system clock forward (no trusted time source; clock set back, set back and then restored, and time-zone changes are handled; see Session semantics); youtubekids.com and youtube.googleapis.com/embed are not blocked or counted (ACCEPTED by the user 2026-12-21: they stay outside the host permissions, content-script matches and DNR rules); withholding site access (Site access "On click" / "On specific sites") makes the extension fail closed: DNR rule 4 blocks every top-level YouTube load until access is back, and the popup, options page and a one-time notification say why, but tabs that were already open on YouTube cannot be seen or moved by the background meanwhile; the DEV build's bridge lets any youtube.com main-world script reset usage, so daily use should be the production build (`npm run install-local`) with the DEV card turned off; after an install or update, the selected tab of each window and audible YouTube tabs are not reloaded (no video is cut off), so an orphaned one counts again only after its next full page load; Chrome's intensive timer throttling of hidden tabs is covered by media `timeupdate` beats in PiP, which is unit-tested but not verified in a real throttled browser (Playwright keeps its pages visible); studio.youtube.com stays blocked and counted while blocked (it can play videos), so creators lose access to YouTube Studio during a block (accounts.youtube.com, used by Google sign-in, is exempt); the blocked page can be framed by any site (it is web-accessible), so when framed it shows only a neutral "AntiBrainRot" and never asks for the status or navigates (no blocked-state or usage leak through load events).

## Status
| # | Step | Status |
|---|---|---|
| 0 | Repo + private GitHub remote | Done |
| 1 | Bootstrap WXT, configs, hello-world entrypoints, `types/` stubs, probes | Done |
| 2 | `types/*` + `lib/core/*` | Done (116 unit tests, 100% statement/branch coverage on `lib/core`; review fixes: TZ-safe rollover, clock-back rebase, NaN fail-closed, warning re-arm, exact-allow-list prod check) |
| 3 | Selectors, `hide.css`, flags, Shorts redirect | Done (real Chrome verified 2026-12-20) (fail-closed `hide.css`, `lib/content/{flags,shorts}.ts`, DNR Shorts rule id 3 in `lib/background/blocking.ts`; 173 unit tests, 12 e2e; selectors in `docs/SELECTORS.md`) |
| 4 | Background store/clock/router, heartbeat, alarms, dev hooks | Done (`lib/background/{store,clock,router,controller,alarms,notify,dev}.ts`, `lib/content/{heartbeat,dev-bridge}.ts`, read-only popup; content script gets settings only by message; probes: `storage.local.setAccessLevel(TRUSTED_CONTEXTS)` works, `tabs.query({url})` works with host permissions only, headless Chromium cannot hide a tab (hidden-tab rule unit-tested), pagehide beat is lost on cross-process navigations (harmless, stale entry expires after MAX_GAP); 262 unit tests, 20 e2e) |
| 5 | Warnings + blocking | Done (real Chrome verified 2026-12-20: toast, notification "shown", block, cross-site link, embeds allowed, unblock; the brief redirects seen during testing were caused by the test setting limits below current usage before resetting usage) (revision `step5.2`; `lib/content/{toast,block}.ts`, `lib/background/enforce.ts`, block rule 1 in `lib/background/blocking.ts` (embeds never blocked), `lib/shared/{status-text,blocked-view,revision}.ts`, blocked page, popup block reason, dev bridge `rules` with warning diagnostics; `blocked.html` web-accessible to `<all_urls>`; 407 unit tests, 43 e2e; probes and the real-Chrome failure analyses below) |
| 6 | Options page + popup | Done (real Chrome checked by the user 2026-12-20; at the user's request the popup has no "Open settings" button, so the settings page is reachable only from the extension options: right-click the icon > Options, or chrome://extensions > Details > Extension options) (`entrypoints/options/{index.html,main.ts,style.css,dev-panel.ts}`: Today (live status, daily progress bar, block reason and end time), Time limits (daily / session / break, minutes; dev/e2e also seconds via a unit selector) with a live summary and a note when session >= daily, Hide on YouTube switches, Warnings (thresholds, toast, notification), Save (also Ctrl/Cmd+S) with client-side validation and inline errors (validator and router errors mapped onto fields), Reset to defaults with an in-page confirm; Developer panel (set usage, advance clock, fire alarms, reset today, full reset, reload, rules) only in non-production builds and absent from the prod bundle; pure form model in `lib/shared/settings-form.ts`, `usedPercent` in `lib/shared/status-text.ts`; popup: progress bar, no inputs and no buttons, "Counting now" only while a YouTube tab is on screen, otherwise "Not counting: no YouTube tab on screen"; options page and popup re-read the status every 5 s plus stamped pushes. Review fixes (revision `step6.1`, `fix: keep google sign-in working and harden block page`): accounts.youtube.com exempt from blocking and counting (Google sign-in); a top-level youtube-nocookie.com player is counted (content script on `*://*.youtube-nocookie.com/*`, top frame only); every tab message in the push queue and the block push times out after 2.5 s (a frozen tab never stalls later pushes; an unanswered block push gets the `tabs.update` fallback); a page whose navigation to the blocked page was cancelled (e.g. "Leave site?" answered with Stay) tries again on the next blocked answer after 3 s; a framed blocked page shows nothing about the status; the minutes/seconds selector converts from the unit the value is really in (`data-unit`); the Developer panel module and its stylesheet load only in dev/e2e builds (dynamic import), and `scripts/check-prod-bundle.mjs` forbids its strings and checks the content-script matches; 466 unit tests, 59 e2e) |
| 7 | Scripts, CI, TESTING/PRIVACY docs, README | Done (`scripts/run-local.sh`: `--browser chromium\|chrome\|manual`, `--test` (e2e build, seconds), `--help`, Node >= 22.4 check, `npm ci` only when `scripts/deps-check.mjs` finds node_modules missing or different from package-lock.json (content compare, not mtimes); `scripts/launch-chromium.mjs` `--test`/`--url`, exits when the last page closes or on Ctrl+C; `npm run install-local` (`scripts/install-local.mjs`, default `~/AntiBrainRot-extension`, override `ABR_INSTALL_DIR`; copy to a sibling temp folder then rename swap with rollback; refuses a non-empty folder without a manifest named AntiBrainRot, symlinks, the home folder, the root, the repo and `.output`); `.github/workflows/ci.yml` (ubuntu-24.04, pinned because Playwright 1.60.0 does not support the ubuntu-latest image Ubuntu 26.04; Node from `.nvmrc`, npm cache, Playwright Chromium cache, `npm run verify`, report + traces uploaded on failure); `tests/e2e/live.spec.ts` (`@live`, real youtube.com: search thumbnails hidden, titles visible, Shorts hidden, `/shorts/<id>` to watch; skipped unless `ABR_LIVE=1`, never in CI); `playwright.config.ts` pins TZ to a fixed-offset zone where it is about noon (two e2e tests failed when a run crossed local midnight); `tests/unit/scripts.test.ts`; docs `TESTING.md`, `PRIVACY.md`, HOW_TO and README updated) |
| 8 | `docs/main.md` + `docs/architecture.html` | Done (`docs/main.md`: what it does, user decisions, tech stack, components with file paths, data model and messages, time counting, session/cooldown/daily state machine, warnings, blocking and unblocking, build flavours and the prod bundle check, folder layout, testing/CI, security and escape hatches; `docs/architecture.html`: one offline HTML file with inline SVG, light and dark, four diagrams: components and messages, limit state machine, block sequence, what counts; checked in Playwright Chromium at 1280 px light/dark and 800 px) |
| 9 | Hardening + final acceptance | Done (2026-12-21: production build installed with `npm run install-local` to `~/AntiBrainRot-extension` and accepted by the user; DEV build and dev server retired from daily use). Audit fixes (revision `step9.1`, `fix: fail closed without site access and harden time and blocking`): withheld site access fails closed (DNR block rule 4 for youtube.com, youtu.be and youtube-nocookie.com except accounts.youtube.com; checked on worker start, `permissions.onAdded`/`onRemoved` and every `getStatus`; `siteAccessWithheld` in the status; popup and options say "Site access withheld"; one notification per browser session; `lib/background/access.ts`); next daily boundary = max(next local midnight, previous boundary + 20 h) so a westward time-zone switch at the reset gives no second budget; a clock set back and then restored no longer acts like a clock-forward (`backShiftMs`); an unreadable stored counter blocks the current day (`CORRUPT_COUNTER_MS`) and another schema version keeps today's daily counter; a blocked tab that keeps messaging is muted and moved by the background at most once per 3 s per tab and unmuted on unblock only if we muted it and it is still on YouTube (`createTabEvictor`); the content script silences media in open and closed shadow roots and re-pauses every second while blocked; PiP in a hidden tab also beats from media `timeupdate` (rate-limited to `heartbeatMs`) so intensive timer throttling cannot stop counting (unit-tested; not verifiable under Playwright, which keeps its pages visible); install/update no longer reloads the selected tab of a window or an audible tab; the blocked page re-checks every min(60 s, time left / 2), at least 5 s; the popup's "Limits can only be changed..." note was removed (user decision); youtubekids.com and youtube.googleapis.com/embed stay unblocked (accepted, see Risks); 503 unit tests, 63 e2e. Final real-Chrome acceptance on the prod build still pending |

## Session semantics (implemented in `lib/core/`, Step 2)
All rules live in pure functions (`now` is always a parameter); the background only stores state and applies the results.
- **Which pages count:** top-level pages on youtube.com (any subdomain, studio included) and a youtube-nocookie.com
  player opened as a tab of its own (it is a full YouTube player; review decision 2026-12-20, Step 6 fix). YouTube
  embedded inside other sites never counts and is never blocked. accounts.youtube.com (Google sign-in, no videos)
  is never counted or blocked: DNR rule 1 excludes it, `isBlockableUrl`/`isCountedUrl` reject it and the content
  script does not run there (`excludeMatches`).
- **What counts:** time is counted only while at least one YouTube tab sent a *visible* heartbeat within `MAX_GAP`
  (20 s prod, 5 s dev/e2e). Each heartbeat adds the time since the last accounted moment, capped at `MAX_GAP`, once:
  no matter how many tabs are beating, so several tabs never double-count. A hidden heartbeat stops that tab counting.
- **Picture-in-Picture counts:** a tab whose video plays in Picture-in-Picture (or that has an open Document
  Picture-in-Picture window) beats as *visible* even when the tab itself is hidden, so PiP playback counts as YouTube use.
- **Page scripts cannot stop counting (Step 4 hardening):** the content script beats on a timer that reads the real
  `document.visibilityState` / PiP state every heartbeat interval; lifecycle events only make beats happen sooner.
  Untrusted (script-dispatched) events are ignored, listeners are registered on `window` in the capture phase at
  `document_start` (before any page listener), and WXT's forgeable "newer content script" event cannot shut the
  script down (it only stops when the extension context is really gone). After an install, update, reload or
  re-enable, YouTube tabs whose content script is missing or orphaned are reloaded once (ping, then `tabs.reload`).
- **Clock set back:** detected when `now` is earlier than the last seen time. Every stored timestamp (last accrual,
  tab beats, session start/last active/cooldown start and the `dayResetsAt` boundary) is shifted back by the same
  amount, so the jump adds no (negative) time, does not reset the day, does not shorten or extend a cooldown, and
  counting continues at the real rate while the clock stays back. A non-finite `now` is ignored. The shift is
  remembered (`backShiftMs`); a later forward jump of more than 20 s (`CLOCK_JUMP_MS`) first gives it back (timestamps
  shifted forward again), so setting the clock back and then restoring it is not a free clock-forward (Step 9). If the
  machine sleeps while the clock is set back, the wake-up jump is treated the same way, which errs toward keeping the
  block.
- **Clock set forward (known escape hatch):** without a trusted clock a forward jump cannot be told apart from real time
  passing, so it can end a cooldown or reach the daily reset early. Counting itself is safe (a jump > `MAX_GAP` adds
  nothing), and a later correction back is handled as above.
- **Daily budget:** resets once `now >= dayResetsAt`, an absolute time fixed when the day started (the next local
  midnight, calendar-based so 23 h/25 h DST days are correct). Changing the OS time zone therefore can never reset the
  budget early; it only changes where the NEXT boundary falls: the later of the next local midnight (in the zone
  current at the rollover) and the previous boundary + 20 h (`MIN_DAY_MS`), so switching west right after a reset
  (e.g. Berlin to London) cannot reach a second midnight an hour later (Step 9). Only the
  daily counter resets; the session and any cooldown carry on. Time between two beats that spans the boundary counts
  toward the new day.
- **Corrupted state fails closed:** limit checks are written as `!(used < limit)`, so a NaN counter blocks. Stored state
  goes through `sanitizeUsage`: an unreadable daily or session counter becomes `CORRUPT_COUNTER_MS` (the largest limit),
  so the current day stays blocked instead of starting from 0; other invalid fields fall back to fresh values. State of
  another schema version keeps today's daily counter when its day boundary is still ahead (and not later than
  today's); otherwise it starts fresh.
- **Site access withheld (fail closed, Step 9):** checked with `permissions.contains` on every evaluation (worker
  start, `permissions.onAdded`/`onRemoved`, every `getStatus`). Without access DNR rule 4 blocks every top-level
  YouTube load (except accounts.youtube.com); the status carries `siteAccessWithheld` for the popup and options page.
- **Session:** IDLE (nothing used) → ACTIVE (first counted time) → COOLDOWN when session usage reaches the session cap.
  The cooldown lasts `cooldownMs` from the moment the cap was actually crossed; when it ends the session is IDLE again (fresh cap).
  A break with no counted time at least as long as the cooldown also resets the session to IDLE; a shorter break does not.
- **Embeds:** YouTube players embedded in other sites are never blocked and never counted (the content script only runs
  in the top frame of youtube.com pages); a top-level YouTube page opened from an embed is blocked like any other.
- **Blocked** when the daily budget is used up (reason `daily`, until next local midnight) and/or a cooldown is running
  (reason `cooldown`, until cooldown end). With both, both reasons are shown and the block lasts until the later end.
  Nothing is counted while blocked, and usage never goes past a limit.
- **Settings apply immediately, even while blocked:** the cooldown end is always derived from the *current* settings.
  Raising the daily limit lifts a daily block; raising the session cap above usage ends the cooldown (the session
  continues); lowering a limit below usage blocks at once (a cooldown starts now); shortening the cooldown moves its end
  earlier (or ends it).
- **Warnings:** each threshold (default 5 min and 1 min left of the smaller of daily/session remaining) fires once and
  is re-armed only when the time left rises above it again (new session, new day for a daily-limited budget, raised
  limit). So a session-limited warning does not re-fire at midnight. Warnings fire only while a tab is being watched
  (visible beat within `MAX_GAP`) and not blocked; if one step crosses several thresholds only the smallest fires.
- **Wake-ups:** the next alarm is the earlier of `dayResetsAt` and the cooldown end. Warnings are driven by heartbeats
  and the content script's limit timer, not by alarms (an alarm cannot add usage).
- **Note:** with the defaults 60 / 60 / 60 min, a single session that starts the day hits the session cap and the daily
  budget at the same moment, so the block shows both reasons and lasts until midnight; the cooldown only matters when the
  session cap is smaller than the daily budget (e.g. session 30 / cooldown 60).

## Probe results (Step 5, 2026-12-20)
| Probe | Result |
|---|---|
| Does DNR `requestDomains` match subdomains? | **Yes.** `requestDomains: ['youtube.com', 'youtu.be', 'youtube-nocookie.com']` redirects `youtube.com`, `www.`, `m.` and `music.youtube.com` and top-level `www.youtube-nocookie.com` pages (`tests/e2e/blocking.spec.ts`). (The embed-blocking `sub_frame` rule that also confirmed it for embeds was later removed by user decision.) |
| Does the DNR redirect apply to navigations started from another site? | **Only if `blocked.html` is web-accessible to that site.** A link click or `window.open` on example.com while blocked is matched by rule 1, but Chrome refuses a redirect to an extension resource whose `web_accessible_resources.matches` do not cover the initiator: the tab shows Chrome's "blocked by an extension" error page (`chrome-error://chromewebdata/`). YouTube still never loads (no request reaches the network), but our blocked page is not shown, and `tabs.onUpdated` sees no URL for that error page, so the guard cannot fix it. Verified on a scratch copy of the e2e build: with `matches: ['<all_urls>']` for `blocked.html` (with or without `use_dynamic_url`) the same clicks land on `blocked.html` and the whole blocking/warnings suite passes. **Applied (user-approved):** `wxt.config.ts` makes `blocked.html` web-accessible to `<all_urls>` (exactly that, checked by `scripts/check-prod-bundle.mjs`), and cross-site links now land on the blocked page (`tests/e2e/blocking.spec.ts`). Cost: any site can detect that the extension is installed by probing `chrome-extension://<id>/blocked.html`. |
| `tabs.update` without the `tabs` permission | **Works.** The e2e build has no `tabs` permission; `tabs.update(tabId, { url: blocked page })` moves tabs that cannot answer the block push (top-level youtube-nocookie page, DNR gaps via the `tabs.onUpdated` guard). `tabs.query({ url })` returns `tab.url` and `tabs.onUpdated` gives `changeInfo.url` for host-permission URLs only. |
| `chrome.notifications` in headless Chromium | `notifications.create` works and `notifications.getAll()` lists `abr-warning`. |
| Closed shadow root in e2e | Playwright locators cannot see into it; `DOM.getDocument({ pierce: true })` over CDP can (`readToast` in `tests/e2e/helpers/youtube.ts`). The host element itself is visible to the page, so its on-screen box is checked with `getBoundingClientRect` plus a screenshot of the corner (`toastBox`). |
| DNR redirect that keeps the original URL | **Works.** `regexSubstitution: 'chrome-extension://<id>/blocked.html?from=\0'` with `regexFilter: '^https?://.*'` plus `requestDomains` lands on `blocked.html?from=<full original URL>` (query and `&` included, unencoded) for typed URLs, youtu.be, subdomains and cross-site links. |
| `runtime.reload()` under Playwright `--load-extension` | Unloads the extension without loading it again, so an extension reload cannot be driven in e2e; it is simulated by letting the block expire without an evaluation, clearing `storage.session` and restarting the worker. |

Step 5 behaviour notes:
- Embeds are never blocked (user decision): only rule 1 (top-level loads) while blocked; a leftover rule 2 is removed by `syncRules`.
- Block push only on the transition to blocked (also once when a worker starts while blocked). A content script answers `{ blocked }`, pauses/mutes every `<video>`/`<audio>` (and keeps pausing on `play`, capture listener on `window`) and `location.replace`s to `blocked.html?from=<url>`; tabs that do not answer get `tabs.update`; a sweep after 2 s moves any YouTube tab still open. Tabs that left (and any tab whose heartbeat is answered "blocked") are forgotten for accounting at once.
- Content-script check at start and on `pageshow` (bfcache) through the heartbeat reply; `tabs.onUpdated` guard for page loads DNR misses.
- Blocked page: reason(s) with their end times, "Available again at HH:MM" (`00:00 tomorrow` for the daily reset), live countdown, today's usage; no buttons, no inputs, no settings link. At 0 it asks `getStatus` (lazy re-evaluation) and polls every 5 s; when unblocked it shows "YouTube is available again" with a link to `?from=` (only http(s) YouTube URLs, else youtube.com). Non-production builds only: `blocked.html#abr-reset` runs `dev:reset` (for manual tests in the real browser while blocked; compiled out of production).
- **Real-Chrome check failure (fixed 2026-12-20, `fix: make blocking enforcement robust in real Chrome`):** in the
  user's Chrome (dev server mode, profile with Step 3/4 state) neither the toast, nor the tab redirect, nor DNR rule 1
  happened, and Chrome recorded no extension errors. Reproduction in Playwright Chromium with the committed Step 5 code,
  pre-seeded Step 3/4 state (old Shorts rule shape, an unknown rule id, fired warnings, stale tab entries) and four
  service-worker restarts mid-session (`tests/e2e/real-setup.spec.ts`) showed the toast, redirected every tab and
  installed the rule; the dev build itself also passes the blocking/warning specs in Chromium. Every failing effect
  of the new code logs `[abr] ... failed` (which Chrome would have listed under Errors), and all three independent
  paths (DNR, block push with `tabs.update` fallback, content-script redirect) failed together, which matches
  pre-Step-5 code running: most likely a missed WXT hot reload left an older background and content script loaded.
  Hardening: every effect (DNR, alarm, each push, notification) runs isolated with a 10 s timeout, so a throw, a
  rejection or a hang never skips the others, and failures are kept for diagnostics; `syncRules` falls back to
  replacing all dynamic rules when the incremental update fails and verifies the rules by reading them back; the content
  script blocks on any "blocked" answer to its own requests (heartbeat reply, `getStatus` at start and on `pageshow`)
  without the push stamp gate; dev bridge `rules` (non-prod) returns the background `revision`, installed rules, applied
  phase, recent effect errors and the wake alarm, and every bridge reply carries the content script's `contentRevision`.
- **Real-Chrome re-check, two bugs (fixed 2026-12-20, `fix: avoid false block redirects and show limit warning toast`):**
  - *False redirect after an extension reload (phase ok):* the tab landed on a bare `blocked.html` (no `?from=`),
    which only DNR rule 1 produces (`tabs.update` and the content script always add `?from=` for a visible YouTube URL).
    Dynamic rules survive an extension reload, so a block that expired while nothing evaluated left rule 1 installed;
    on the new worker, `revive` (orphaned-tab reload, once per `storage.session`, which a reload clears) ran in parallel
    with the first evaluation and reloaded the YouTube tab before `syncRules` removed the rule. Reproduced in e2e
    (block expires without an evaluation, `storage.session` cleared, worker restarted, YouTube tab loads): the old build
    leaves the tab on `blocked.html` with no `?from=`, titled "YouTube available". Fixes: the revive runs only after an
    evaluation has synced the rules; rule 1 now redirects to `blocked.html?from=<original URL>`; the blocked page sends
    the tab straight back to `?from=` when its first status says ok (at most once per 10 s, `shouldBounce`); every
    background path (block push fallback, sweep, guard) re-checks the current status right before moving a tab and
    never moves a tab whose URL it cannot see (`tab.url`, else `pendingUrl`, always as `?from=`); the content script
    acts on a pushed block (`block` or `status`) only after a fresh `getStatus` confirms it.
  - *No warning toast (and no system notification):* the warning ledger re-armed a threshold only once the time left
    was ABOVE it again. With a 60 s session cap and the 1-minute threshold, the previous run ended in a cooldown
    (both thresholds fired), and every later session started at exactly 60 s left, so nothing ever re-armed: no
    warning was emitted at all (hence no toast and no notification), including after the `setUsage` jump. Reproduced
    in e2e (60 s cap, cooldown, expiry, back to YouTube: the old build never warns again). Fix: the ledger also keeps
    the time left it last saw (`lastLeftMs`) and re-arms every threshold whenever the time left grew (new session or
    day, raised limit, a dev `setUsage` that lowers usage). The toast host is now the fixed box itself (bottom right,
    z-index 2147483647, inline `!important` styles the page cannot override) and enters the top layer as a manual
    popover (also above a fullscreen player). A system notification first clears the previous one, because
    `create` with an existing id only updates it and macOS does not show it again. Dev bridge `rules` adds
    `warningLog` (recent warnings with the toast push result: tabs reached, and the `notifications.create` result or
    error), `lastWarningCheck` (time left, whether a tab counted as watched, thresholds, ledger) and
    `notificationPermission` (`notifications.getPermissionLevel()`; macOS settings are not visible to extensions).
- Fixed: `dev:reset` built the fresh state from a later `wall()` than the evaluation time, so the clock-back rebase put `dayResetsAt` a few ms before midnight (showed "23:59").

## Probe results (Step 1, 2026-12-20)
Toolchain installed: wxt 0.21.5, vite 8.4.4, typescript 6.0.3, web-ext 10.10.0, vitest 5.1.2,
@vitest/coverage-v8 5.1.2, @playwright/test 1.60.0 (exact), eslint 10.17.0, typescript-eslint 8.76.0,
@eslint/js 10.0.1, globals 17.15.0, @types/node 26.6.12.

| Probe | Result |
|---|---|
| WXT dev runner (`npm run dev`) vs Chrome 159 | **Works.** web-ext 10.10 launches branded Chrome with `--remote-debugging-pipe --enable-unsafe-extension-debugging` and loads the extension over CDP (not `--load-extension`). Our `--user-data-dir=<repo>/.profiles/wxt-chrome` (absolute, from `PROFILES_DIR` in `scripts/paths.mjs`) overrides web-ext's temp profile; the profile's Secure Preferences shows the extension at `.output/chrome-mv3-dev`, location 4 (unpacked), no disable reasons. |
| `dev:real` (`ABR_NO_BROWSER=1`) | Builds `.output/chrome-mv3-dev`, prints "Load ... as an unpacked extension manually", no browser launched. |
| Dev-mode manifest | WXT dev adds `tabs` + `scripting` permissions and `http://localhost/*`, and registers content scripts dynamically (no `content_scripts` in the dev manifest). The `e2e` and `production` builds have neither. |
| Custom mode outDir | `wxt build --mode e2e` → `.output/chrome-mv3-e2e` (no collision with prod `.output/chrome-mv3`); no `outDirTemplate` override needed. Manifest name is `AntiBrainRot (DEV)` for every non-production mode. |
| Content-script CSS | `import './hide.css'` adds `content-scripts/youtube.css` to the manifest `css` list **only if the file has at least one rule**; a comment-only file is dropped from prod/e2e builds (kept in dev). |
| Vitest vs WxtVitest | Latest vitest 5.1.2 works with `WxtVitest()` (`wxt/testing/vitest-plugin`) and `fakeBrowser` (`wxt/testing/fake-browser`); `@/types/*` alias resolves. TZ fixed to `America/New_York` in `vitest.config.ts`. |
| TypeScript version | typescript 7.x is `latest` on npm, but typescript-eslint 8.76 requires `typescript <6.1.0`, so TS is pinned to `~6.0.3`. |
| Playwright headless extension smoke | Passes: Playwright Chromium (channel `chromium`, headless) loads `.output/chrome-mv3-e2e`, service worker `chrome-extension://<id>/background.js` found, popup/options/blocked pages render. |
| `e2e:live` placeholder | `--grep @live --pass-with-no-tests` exits 0 (no live tests yet). `@live` tests are excluded from normal runs via `grepInvert` unless `ABR_LIVE=1`. (Step 7 added `tests/e2e/live.spec.ts`.) |
