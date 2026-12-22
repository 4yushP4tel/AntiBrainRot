# Testing AntiBrainRot

AntiBrainRot is tested in four layers. The first three are automated; the last is a manual checklist for a real
Chrome profile.

| Layer | Tool | What it covers | Command |
|---|---|---|---|
| Unit | Vitest (`tests/unit/`) | Pure core (accounting, sessions, midnight/DST, warnings, settings), background modules with a fake browser, content-script helpers, page view models, the local tooling scripts | `npm test` |
| End-to-end | Playwright + Chromium (`tests/e2e/*.spec.ts`) | The built extension in a real browser against fake YouTube pages: hiding, Shorts redirect, time counting, warnings, blocking and unblocking, settings page, popup, hardening | `npm run e2e` |
| Live | Playwright (`tests/e2e/live.spec.ts`, tagged `@live`) | Selectors against the real youtube.com (catches YouTube markup changes) | `npm run e2e:live` |
| Real Chrome | You (or an agent using Claude in Chrome) | The dev build in an everyday Chrome profile, signed in, with real YouTube | [checklist below](#real-chrome-checklist) |

`npm run verify` runs everything automated except the live tests: typecheck, lint, unit tests, production build plus
bundle check (`npm run check`), then `npm run e2e`. CI runs the same command (see [CI](#ci)).

## Commands

| Command | What it does |
|---|---|
| `npm test` | Unit tests once. |
| `npm run test:watch` | Unit tests in watch mode. |
| `npm run test:coverage` | Unit tests with coverage (HTML report in `coverage/`). `lib/core/**` must stay at 95% or more for branches, functions, lines and statements. |
| `npm run e2e` | Builds `.output/chrome-mv3-e2e` (`wxt build --mode e2e`) and runs the Playwright tests headless. |
| `npm run e2e:headed` | Same, with visible browser windows. |
| `npm run e2e:live` | Builds the e2e flavour and runs only the `@live` tests against the real youtube.com (needs network). |
| `npm run check:prod` | Production build plus `scripts/check-prod-bundle.mjs` (below). |
| `npm run check` | Typecheck, lint, unit tests, `check:prod`. |
| `npm run verify` | `check`, then `e2e`. |

Useful Playwright options (append after `--`, or call `npx playwright test` directly after `npm run build:e2e`):

```bash
npx playwright test tests/e2e/blocking.spec.ts        # one file
npx playwright test -g "cooldown"                     # tests whose title matches
npx playwright test --headed --debug                  # step through with the inspector
npx playwright show-trace test-results/<test>/trace.zip   # traces are kept for failed tests
```

## Build flavours

| Flavour | Built by | Folder | Test hooks | Limits |
|---|---|---|---|---|
| `production` | `npm run build` | `.output/chrome-mv3` | none (enforced by `check:prod`) | whole minutes, at least 1 minute |
| `development` | `npm run dev`, `npm run dev:real` | `.output/chrome-mv3-dev` | `__abrTest`, dev bridge, Developer panel | seconds allowed (at least 5 s) |
| `e2e` | `npm run build:e2e` | `.output/chrome-mv3-e2e` | same as development | same as development |

Non-production builds are named **AntiBrainRot (DEV)**. `npm run start -- --test` opens the e2e build in Chromium for
quick manual tests with second-based limits.

`scripts/check-prod-bundle.mjs` fails the production build if any test hook string (`__abrTest`, `abr-dev`,
`dev:*`, the Developer panel) appears in it, if the manifest asks for any permission or host beyond the four
permissions and three YouTube host patterns, if `web_accessible_resources` is anything other than `blocked.html`
for `<all_urls>`, or if the content-script matches change.

## Unit tests

- Live in `tests/unit/*.test.ts`; `vitest.config.ts` includes only that folder.
- `WxtVitest()` provides WXT's `fakeBrowser` (in-memory `chrome.*` APIs) and the `@/` alias.
- The time zone is fixed to `America/New_York` in `vitest.config.ts`, so midnight and DST tests behave the same on
  every machine and in CI.
- The pure core (`lib/core/`) never reads the clock: `now` is always a parameter, so tests pass explicit timestamps.
- `tests/unit/helpers/core.ts` has shared helpers: a fixed start time (`T0`, local noon), time units, settings and usage-state builders.

## End-to-end tests

### How the extension is loaded

`tests/e2e/fixtures.ts` extends Playwright's `test` with three fixtures:

- `context`: a fresh persistent Chromium profile per test (`channel: 'chromium'`, headless unless `--headed`) started
  with `--load-extension` and `--disable-extensions-except` for the e2e build (override the folder with `ABR_EXT_DIR`).
- `serviceWorker`: the extension's background service worker.
- `extensionId`: parsed from the worker URL, for opening `chrome-extension://<id>/options.html`, `popup.html` and `blocked.html`.

Tests run one at a time (`workers: 1`) to keep the service worker deterministic. In CI each failed test is retried
once and an HTML report is written to `playwright-report/`.

**Time zone:** `playwright.config.ts` sets `TZ` for the runner and every browser it starts to a fixed-offset zone
(`Etc/GMT...`, no DST) in which it is currently about noon. Limits, cooldowns, the wake alarm and the "until HH:MM"
texts depend on local midnight, so a run that crossed midnight used to fail. Force a zone with
`ABR_E2E_TZ=America/New_York npm run e2e`.

### How YouTube is faked

`serveYouTube(context)` in `tests/e2e/helpers/youtube.ts` installs a `context.route('**/*')` handler, so tests never
touch the network:

| Request | Answer |
|---|---|
| `www.`, `m.`, `music.`, `studio.youtube.com` pages | An HTML fixture from `tests/e2e/pages/` chosen by path: `/` home, `/results` search, `/watch` watch, `/shorts/<id>` shorts, `/@name` channel. `_common.css` is inlined. |
| `/embed/...` on youtube.com or youtube-nocookie.com | `embed.html` (recorded in `server.embeds`) |
| `youtu.be/<id>` | 301 to `/watch?v=<id>` |
| `accounts.youtube.com` | A tiny sign-in page (must never be blocked or counted) |
| `example.com` | `host.html`, a third-party site with YouTube links and two embeds; `/frame?src=` frames any URL |
| `i.ytimg.com`, `yt3.ggpht.com`, `yt3.googleusercontent.com` | A 16x9 grey PNG |
| `chrome-extension://` | Passed through |
| Anything else | Aborted |

Main-frame navigations are recorded in `server.navigations`, which is how tests prove that a blocked YouTube page was
never requested. The fixtures copy the real YouTube element names and attributes that the selectors in
[SELECTORS.md](SELECTORS.md) target; when you add or change a selector, add the matching markup to the fixtures.

### Test hooks

Non-production builds expose two ways to drive the background. Neither exists in the production build.

**`globalThis.__abrTest`** in the service worker (typed in `types/global.d.ts`, wrapped by
`tests/e2e/helpers/sw.ts`): `getState()`, `setUsage({ dailyUsedMs, sessionUsedMs })`,
`setLimits({ dailyLimitMs, sessionLimitMs, cooldownMs })`, `advanceClock(ms)` (moves the dev clock offset),
`fireAlarms()` (runs the wake-alarm handler now), `reset()`, `reviveTabs()`, `rules()`, and `dev(command)`.

```ts
const state = await getState(serviceWorker);          // settings, usage, status, wake alarm time
await setLimits(serviceWorker, { sessionLimitMs: 10_000 });
await advanceClock(serviceWorker, 29_000);
await fireAlarms(serviceWorker);
```

**Dev bridge** (`lib/content/dev-bridge.ts`): the YouTube content script of a dev or e2e build listens for
`window.postMessage({ source: 'abr-dev', id, cmd, ... })` from the page and answers with
`{ source: 'abr-dev-reply', id, ok, value | error, contentRevision }`. This lets DevTools, Claude in Chrome or a test
(`bridge(page, ...)` in `tests/e2e/helpers/youtube.ts`) drive the background from a YouTube tab.

| `cmd` | Payload | Effect |
|---|---|---|
| `status` | | Current status snapshot |
| `rules` | | Diagnostics: background `revision`, phase, installed DNR rules, recent effect errors, `warningLog`, `lastWarningCheck`, `notificationPermission`, wake alarm |
| `setUsage` | `dailyUsedMs`, `sessionUsedMs` | Sets today's and this session's usage |
| `setLimits` | `limits: { dailyLimitMs, sessionLimitMs, cooldownMs }` | Changes limits (any subset) |
| `advanceClock` | `ms` | Moves the dev clock forward |
| `fireAlarms` | | Runs the wake-alarm handler now |
| `reset` | | Default settings, fresh usage, clock offset 0 |
| `reload` | | Reloads the extension |

The options page of a dev or e2e build also has a **Developer** panel with the same actions, and
`blocked.html#abr-reset` runs `reset` (handy while every YouTube tab is blocked).

## Real-Chrome checklist

Use this after behaviour changes, with the dev build loaded in your everyday Chrome (`npm run dev:real`, then
Load unpacked `.output/chrome-mv3-dev` once; see [HOW_TO.md](HOW_TO.md)). Turn off the production AntiBrainRot card
while testing so only one build counts and blocks. When you are done, turn the DEV card off again and use the
production build (`npm run install-local`) for daily use: the dev bridge lets any main-world script on youtube.com
reset usage (`dev:reset`), so the DEV build is not a real limit.

1. **Load the helper.** Open a YouTube tab, open DevTools (Cmd+Option+I or Ctrl+Shift+I), Console, and paste:

   ```js
   const abr = (cmd, extra = {}) => new Promise((resolve) => {
     const id = Math.random();
     addEventListener('message', function onReply(e) {
       if (e.data?.source === 'abr-dev-reply' && e.data.id === id) {
         removeEventListener('message', onReply);
         resolve(e.data);
       }
     });
     postMessage({ source: 'abr-dev', id, cmd, ...extra }, '*');
   });
   ```

   No answer at all means the content script is not the dev build (or the tab predates the last reload: refresh it).
2. **Check the running revision.** `await abr('rules')`. Compare `value.revision` (background) and
   `contentRevision` (content script) with `CODE_REVISION` in `lib/shared/revision.ts`. If either is older, WXT missed a
   hot reload: click **reload** on the AntiBrainRot (DEV) card in `chrome://extensions` and refresh the tab. Bump
   `CODE_REVISION` whenever you change behaviour so this check means something.
3. **Hiding.** On home, search, a watch page and a channel: no visible thumbnail images, titles and channel names
   visible, Shorts shelves and the Shorts nav entry hidden, home feed replaced by the empty state, related videos and
   end screens hidden. `/shorts/<id>` opens as `/watch?v=<id>`.
4. **Set usage before lowering limits.** Always reset usage first, then lower the limits:

   ```js
   await abr('setUsage', { dailyUsedMs: 0, sessionUsedMs: 0 });
   await abr('setLimits', { limits: { sessionLimitMs: 60000, dailyLimitMs: 120000, cooldownMs: 30000 } });
   ```

   Lowering limits below the usage already counted blocks YouTube at once (that is correct behaviour, but it looks
   like a false redirect if you did not mean it).
5. **Warnings.** Keep the tab visible. With the 60 s session and the default thresholds (5 and 1 minutes) the 1-minute
   warning fires right away: the toast appears bottom right and a system notification is shown (macOS may need
   notifications allowed for Chrome). If nothing shows, `await abr('rules')` and read `warningLog` and
   `lastWarningCheck`.
6. **Session block.** When the session cap is reached every YouTube tab lands on `blocked.html?from=...`, videos stop,
   new YouTube tabs and youtu.be links are blocked, and a YouTube link clicked on another site lands on the blocked
   page. Embeds on other sites keep working. `rules` shows rule id 1 installed and phase `blocked`.
7. **Cooldown end.** After 30 s the blocked page says YouTube is available again (it re-checks at 0 and polls every
   5 s) and access returns.
8. **Daily block.** Use YouTube until the 120 s daily budget runs out: blocked until `00:00 tomorrow`.
9. **Clean up.** `await abr('reset')` on a YouTube tab, or open `chrome-extension://<dev id>/blocked.html#abr-reset`
   while blocked. Close the tabs you opened.

The Developer panel on the dev options page does steps 4 and 9 with buttons, and its **Show rules and diagnostics**
button prints the same diagnostics as `rules`.

## When YouTube changes its markup

Symptoms: thumbnails or Shorts reappear, or the live tests fail.

1. Run `npm run e2e:live`. The search test fails with "visible thumbnail images" or "no ytimg thumbnails found" when
   selectors no longer match. A consent page (EU) skips the tests instead of failing them.
2. Inspect the live page in Chrome (DevTools Elements panel) and find the new element names or attributes. Never select
   on localized text.
3. Update `entrypoints/youtube.content/hide.css` (keep the `html:not([data-abr-off~="<token>"])` scoping, so it fails
   closed), update the tables in [SELECTORS.md](SELECTORS.md) (selector, effect, page, verified date), and mirror the
   new markup in `tests/e2e/pages/*.html`.
4. Run `npm run e2e` and `npm run e2e:live` until both pass, then check the pages in real Chrome (checklist step 3).

The live tests never run in CI: they depend on the network, YouTube's A/B tests and the region.

## CI

`.github/workflows/ci.yml` runs on every push and pull request to `main` on `ubuntu-24.04`
(pinned: `ubuntu-latest` is Ubuntu 26.04, which Playwright 1.60.0 does not support; upgrade both together):

1. Node from `.nvmrc`, with the npm cache.
2. `npm ci`.
3. `npx playwright install --with-deps chromium` (browser cached between runs, keyed on `package-lock.json`).
4. `npm run verify` (the e2e tests run Playwright's bundled Chromium headless with the extension loaded; no display needed).
5. On failure, the Playwright HTML report and the traces in `test-results/` are uploaded as the `playwright-report`
   artifact (kept 14 days).

Check runs with the GitHub CLI:

```bash
gh run list --limit 5
gh run watch                    # follow the latest run
gh run view <run-id> --log-failed
gh run download <run-id> -n playwright-report   # then: npx playwright show-report playwright-report
```
