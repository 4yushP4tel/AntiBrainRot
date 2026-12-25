# How to run AntiBrainRot locally and deploy it

This guide covers two things:

1. [Running the extension on your own machine](#2-run-it-locally) (daily use, development, test browsers).
2. [Shipping it to other people](#4-deploy-it-for-other-people) (Chrome Web Store, GitHub Release).

Everything below reflects what exists in the repo today (version `0.1.0`, plan Step 7 done).
Testing is covered in [TESTING.md](TESTING.md), the privacy policy in [PRIVACY.md](PRIVACY.md).

Paths like `/Users/you/code/AntiBrainRot` are examples. Replace them with wherever you cloned the repo.

## Contents

1. [Prerequisites](#1-prerequisites)
2. [Run it locally](#2-run-it-locally)
3. [Checks and tests](#3-checks-and-tests)
4. [Deploy it for other people](#4-deploy-it-for-other-people)
5. [FAQ](#5-faq)

## 1. Prerequisites

| Tool | Version | Notes |
|---|---|---|
| Node.js | 22.4 or newer | The repo pins 24 in `.nvmrc` (run `nvm use` in the repo). `package.json` enforces `>=22.4`. |
| npm | ships with Node | Tested with npm 11. |
| Google Chrome | 120 or newer | The manifest sets `minimum_chrome_version: 120`. |
| git | any recent | Plus the GitHub CLI `gh` if you want to clone or publish releases with it. |

### Get the code

Clone the repository from GitHub (replace `<owner>` with the account that hosts it; if the repo is private, your GitHub account needs access).

```bash
gh repo clone <owner>/AntiBrainRot
# or
git clone https://github.com/<owner>/AntiBrainRot.git

cd AntiBrainRot
nvm use        # optional, picks Node 24 from .nvmrc
npm install    # postinstall runs `wxt prepare` (generates .wxt/ types)
```

Some commands (`npm run start`, `npm run launch`, `npm run e2e`, `npm run icons`) use Playwright's bundled Chromium.
If Playwright says the browser is missing, install it once:

```bash
npx playwright install chromium
```

### Where build output goes

All build output lives in the hidden, git-ignored `.output/` folder at the repo root:

| Folder | Built by | Manifest name |
|---|---|---|
| `.output/chrome-mv3` | `npm run build` (production; also `check:prod`, `install-local`, `start`) | `AntiBrainRot` |
| `.output/chrome-mv3-dev` | `npm run dev`, `npm run dev:real` (dev server) | `AntiBrainRot (DEV)` |
| `.output/chrome-mv3-e2e` | `npm run build:e2e` (used by `npm run e2e` and `npm run start -- --test`) | `AntiBrainRot (DEV)` |
| `.output/antibrainrot-<version>-chrome.zip` | `npm run zip` | `AntiBrainRot` |

These paths are defined once in `scripts/paths.mjs`. `npm run install-local` copies the production build out of
`.output` to `~/AntiBrainRot-extension` (way A below).

## 2. Run it locally

Pick one of these ways:

| Way | Command | Browser | Auto-reload on code changes | Runs in the background |
|---|---|---|---|---|
| A. Daily use (recommended) | `npm run install-local` | Your normal Chrome | No (run it again + reload) | Nothing |
| B. Development in your real Chrome | `npm run dev:real` | Your normal Chrome | Yes | The dev server, while you develop |
| C. Separate browser windows | `npm run start` (Chromium), `npm run start -- --browser chrome` | A separate Chromium or Chrome profile | `chrome`: yes, `chromium`: no | Only while the window is open |

### A. Daily use in your own Chrome (`npm run install-local`)

This installs the production build into a normal, visible folder that Chrome loads directly. Nothing keeps running
afterwards: no dev server, no terminal.

1. Build, check and copy the extension:

   ```bash
   npm run install-local
   ```

   This runs `npm run check:prod` (production build plus the bundle check) and then copies `.output/chrome-mv3` to
   `~/AntiBrainRot-extension` (for example `/Users/you/AntiBrainRot-extension`). To use another folder:

   ```bash
   ABR_INSTALL_DIR=/path/to/folder npm run install-local
   ```
2. One time only: open `chrome://extensions`, turn on **Developer mode** (top right), click **Load unpacked** and
   select the folder it printed (`~/AntiBrainRot-extension`). The card is named **AntiBrainRot**.
3. Open (or refresh) a YouTube tab. Thumbnails, Shorts, the home feed and related videos are hidden and your time is
   counted.
4. If the **AntiBrainRot (DEV)** card is also loaded (from way B), turn it off. Only one build should run at a time,
   otherwise both count and block. Keep it off whenever you are not developing: the DEV build has a test bridge that
   lets any script on youtube.com reset your usage, so it is not a real limit. Use this production install for daily
   use.
5. Keep **Site access** on "On all sites" or "On specific sites" with the three YouTube sites (`chrome://extensions` >
   AntiBrainRot > **Details**). If you withhold it, AntiBrainRot cannot see YouTube and blocks it outright until access
   is back; the popup and the settings page say "Site access withheld".

**After pulling new changes:**

```bash
git pull
npm run install-local     # `npm ci` first if package-lock.json changed
```

Then click the **reload** icon (circular arrow) on the AntiBrainRot card in `chrome://extensions` and refresh your
YouTube tabs.

How it is safe to run again and again:

- The folder is replaced as a whole: the new build is copied to a temporary folder next to it and swapped in with
  renames, so Chrome never sees a half-written folder.
- It only ever replaces an empty folder or an earlier AntiBrainRot install (a folder whose `manifest.json` is named
  `AntiBrainRot`). Any other existing folder makes it stop with an error and nothing is changed. It also refuses your
  home folder itself and anything inside the repo's `.output`.
- Keep the folder where it is. Chrome derives the ID of an unpacked extension from its folder path, so loading it from
  a different folder creates a "new" extension with fresh settings and usage.

Alternative without copying: `npm run start -- --browser manual` builds and prints the path of `.output/chrome-mv3`
to load instead. That folder is hidden on macOS and is rewritten by every `npm run build` (including `npm run check`
and `npm run verify`), so `install-local` is the better choice for daily use.

### B. Development with auto-reload in your real Chrome

Use this when you are changing code and want to see it in the Chrome you normally use (signed in to YouTube, with your history).

1. Start the dev server (leave it running):

   ```bash
   npm run dev:real
   ```

   It prints the folder to load (`<repo>/.output/chrome-mv3-dev`) and does **not** open a browser.
2. One time only: `chrome://extensions` > **Developer mode** on > **Load unpacked** > select `<repo>/.output/chrome-mv3-dev`.
   The card is named **AntiBrainRot (DEV)**.

   **macOS tip:** `.output` is a hidden folder, so the file dialog does not show it by default. Either press
   **Cmd+Shift+G** and paste the absolute path (for example `/Users/you/code/AntiBrainRot/.output/chrome-mv3-dev`), or
   press **Cmd+Shift+.** (period) to show hidden files.
3. Edit code. WXT rebuilds and reloads the extension automatically. Refresh YouTube tabs to pick up content-script changes if they do not update on their own.
4. Stop with **Ctrl+C**, then turn the **AntiBrainRot (DEV)** card off and the production card back on. The DEV build's
   test bridge lets any script on youtube.com reset usage, so it is only for development.

Caveats:

- If `wxt.config.ts` changes, or you stop and restart the dev server, the loaded extension loses its connection to the
  dev server. Click the **reload** icon on the AntiBrainRot (DEV) card once and it works again.
- Do not keep the dev build and the production build enabled at the same time. Both would act on YouTube, count time
  and block. Turn one of them off in `chrome://extensions`.
- The dev build has extra permissions (`tabs`, `scripting`, `http://localhost/*`) that WXT needs for hot reload.
  The production build does not (this is enforced by `npm run check:prod`).
- The dev build accepts limits in seconds and has test hooks; [TESTING.md](TESTING.md) has the real-Chrome checklist.

### C. Separate browser windows (`npm run start`)

These keep your normal Chrome untouched. `npm run start` (`scripts/run-local.sh`, works from any folder) always:

1. Checks that Node is 22.4 or newer.
2. Runs `npm ci` if `node_modules/` is missing or does not match `package-lock.json` (otherwise skips it).
3. Builds the right flavour, then opens the chosen browser.

Options (note the `--` that passes them through npm):

```bash
npm run start -- --help
npm run start                              # same as --browser chromium
npm run start -- --browser chromium        # Playwright's Chromium, production build
npm run start -- --browser chromium --test # Playwright's Chromium, test build (limits in seconds)
npm run start -- --browser chrome          # WXT dev server + Google Chrome with its own profile
npm run start -- --browser manual          # build, then print the folder to Load unpacked
npm run start -- --browser manual --test   # same for the test build
```

| Option | What happens |
|---|---|
| `--browser chromium` (default) | Builds `.output/chrome-mv3` and opens **Playwright's Chromium** (not Google Chrome) with it loaded and `https://www.youtube.com/` open. Uses a persistent profile at `<repo>/.profiles/chromium`, so sign-ins and settings survive between runs. Runs until you close the window (or press Ctrl+C). |
| `--browser chrome` | Runs `npm run dev`: the WXT dev server (writes `.output/chrome-mv3-dev`, auto-reloads) opens Google Chrome with a **separate profile** at `<repo>/.profiles/wxt-chrome` and AntiBrainRot (DEV) loaded. Chrome is expected at `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`; elsewhere set `ABR_CHROME_BIN=/path/to/chrome`. Stop with Ctrl+C. Do not run it while `npm run dev:real` is running (both use the same dev output folder). |
| `--browser manual` | Builds and prints the absolute path to load with **Load unpacked**, with the steps (including the macOS hidden-folder tip). Opens nothing. |
| `--test` | Uses the e2e build (`.output/chrome-mv3-e2e`, named AntiBrainRot (DEV)): the settings page accepts limits in seconds (minimum 5 s) and has a Developer panel. For quick manual tests, not for daily use. With `--browser chrome` it changes nothing, because the dev server build already accepts seconds. |

If Playwright says the browser is missing, run `npx playwright install chromium` once.

**`npm run launch`** opens Chromium with an existing build without rebuilding: `npm run launch` (production build),
`npm run launch -- --test` (e2e build), `npm run launch -- --url https://www.youtube.com/results?search_query=cats`.
`ABR_EXT_DIR=<folder> npm run launch` loads any other build folder.

### Other useful bits

- **Icons:** `npm run icons` regenerates `public/icon/{16,32,48,128}.png` from `assets/icon.svg`. Rebuild afterwards.
- **Incognito:** extensions do not run in Incognito by default. To enable it: `chrome://extensions` > AntiBrainRot > **Details** > turn on **Allow in Incognito**.

### Troubleshooting

| Symptom | Fix |
|---|---|
| Nothing is hidden on YouTube | Click **reload** on the extension card in `chrome://extensions`, then refresh the YouTube tab. Check the extension is enabled and only one AntiBrainRot build is enabled. |
| "Extension context invalidated" in the console of an old tab | The extension was reloaded under that tab. Refresh the tab. |
| Errors from the background script | On the extension card, click the **service worker** link to open its DevTools console. |
| Errors from the content script | Open DevTools on the YouTube tab (Cmd+Option+I) and check the Console. |
| `install-local` says the folder "does not look like an earlier AntiBrainRot install" | The target folder has other files in it. Pick another folder with `ABR_INSTALL_DIR`, or empty that folder yourself. |
| Load unpacked dialog does not show `.output` | Press Cmd+Shift+. or use Cmd+Shift+G and paste the path (see way B). |
| `npm run dev:real` changes not showing | See the caveats in way B: reload the extension card once. |
| Playwright says Chromium is not installed | Run `npx playwright install chromium`. |
| "The profile ... is already in use" from `npm run start` | Another AntiBrainRot Chromium window is still open. Close it first. |

## 3. Checks and tests

| Command | What it does |
|---|---|
| `npm run check` | Typecheck, lint, unit tests, then a production build plus `scripts/check-prod-bundle.mjs` (fails if dev hooks or extra permissions leak into the prod build). |
| `npm test` | Vitest unit tests only (`npm run test:watch` to keep them running, `npm run test:coverage` for coverage). |
| `npm run e2e` | Builds `.output/chrome-mv3-e2e` and runs the Playwright end-to-end tests in headless Chromium against local YouTube fixtures (`npm run e2e:headed` to watch). |
| `npm run e2e:live` | Selector smoke tests against the real youtube.com (needs network; never run in CI). |
| `npm run verify` | `npm run check` followed by `npm run e2e`. Run this before releasing. |

**CI:** `.github/workflows/ci.yml` runs `npm run verify` on GitHub Actions (Ubuntu 24.04, Node from `.nvmrc`) for every
push and pull request to `main`. On failure the Playwright report and traces are uploaded as the `playwright-report`
artifact. Check runs with `gh run list` and `gh run view <id> --log-failed`.

[TESTING.md](TESTING.md) explains the test layers, how YouTube is faked, the test hooks, the real-Chrome checklist and
what to do when YouTube changes its markup.

## 4. Deploy it for other people

Nothing below has been set up yet. These are the steps you would do yourself when you want to share the extension.

### 4a. Version and package

1. Bump `version` in `package.json` using semver (for example `0.1.0` to `0.2.0`). WXT copies it into the manifest.
   The Chrome Web Store rejects an upload whose version is not higher than the published one.

   ```bash
   npm version minor --no-git-tag-version   # or edit package.json by hand
   ```
2. Run the full checks, then build the zip:

   ```bash
   npm run verify
   npm run zip
   ```

   `npm run zip` first runs `npm run check:prod` (prod build + bundle check) and then `wxt zip`. The result is:

   ```
   .output/antibrainrot-<version>-chrome.zip
   ```

   For the current version that is `.output/antibrainrot-0.1.0-chrome.zip`. The zip contains the contents of
   `.output/chrome-mv3` (manifest at the top level), which is what the Web Store expects.
3. Commit the version bump and push.

### 4b. Chrome Web Store (recommended for other people)

Users get one-click install and automatic updates. Every version goes through Google's review.

**One-time account setup**

1. Turn on **2-Step Verification** on the Google account you will publish with (required to publish).
2. Register as a Chrome Web Store developer at the [Developer Dashboard](https://chrome.google.com/webstore/devconsole)
   and pay the one-time **US$5** registration fee.

**Create the item**

1. In the Developer Dashboard click **New item** and upload `.output/antibrainrot-<version>-chrome.zip`.
2. **Store listing** tab:
   - Description: what it hides and how the limits work.
   - Category: for example *Productivity* (or *Tools*).
   - Icon: 128x128 PNG (use `public/icon/128.png`).
   - Screenshots: at least one, 1280x800 or 640x400.
   - The dashboard marks any other required image (such as a promo tile) when you try to submit.
3. **Privacy** tab:
   - **Single purpose:** "AntiBrainRot reduces time spent on YouTube by hiding thumbnails and distracting sections and
     enforcing daily and per-session time limits the user sets."
   - **Permission justifications:**

     | Permission | Justification |
     |---|---|
     | `storage` | Saves the user's settings and today's usage locally on the device. |
     | `alarms` | Unblocks YouTube when a cooldown ends and resets the daily budget at midnight. |
     | `declarativeNetRequest` | When a limit is reached, redirects top-level YouTube page loads to the extension's block page; otherwise redirects Shorts URLs to the normal video player. |
     | `notifications` | Shows warnings shortly before a time limit is reached. |
     | Host permissions `*://*.youtube.com/*`, `*://youtu.be/*`, `*://*.youtube-nocookie.com/*` | Hides elements on YouTube pages and counts time spent on YouTube only. No other sites are accessed. |

   - **Remote code:** No. All code ships inside the package.
   - **Data usage:** declare that no user data is collected or transmitted. Everything stays in `chrome.storage.local` on the user's device.
   - **Web-accessible block page:** `blocked.html` is web-accessible to all sites (`<all_urls>`) so a YouTube link
     followed from any website lands on the block page. Trade-off to mention in the privacy policy: any website can
     detect that AntiBrainRot is installed by trying to load that page. No data is exposed through it.
   - **Privacy policy URL:** required. The policy is [`docs/PRIVACY.md`](PRIVACY.md). The repo is private, so it
     needs a public URL, for example published through GitHub Pages from a public repo, or a public gist.
4. **Distribution** tab, visibility:
   - **Public:** anyone can find and install it.
   - **Unlisted:** only people with the link can install it.
   - **Private:** only trusted testers you list (Account tab > Trusted testers) can install it.
5. Click **Submit for review**. Review usually takes a few days and can take longer (Google says to contact support
   after two weeks). You get an email when it passes or is rejected.

**Publishing updates**

1. Bump `version` in `package.json`.
2. `npm run verify && npm run zip`
3. Dashboard > your item > **Package** > upload the new zip > submit for review.
4. Once approved, Chrome updates installed copies automatically (usually within a few hours).

**Optional: automate uploads with `wxt submit`**

WXT includes `wxt submit` (a wrapper around the `publish-browser-extension` package) to upload and submit from the command line.

1. Create the item manually once (above) so it has an extension ID.
2. Run the interactive setup. It asks for your credentials and writes them to `.env.submit` in the repo root:

   ```bash
   npx wxt submit init
   ```

   `.env.submit` is git-ignored (by the `.env.*` rule in `.gitignore`). Never commit it.
3. The variables, as WXT documents them (Chrome Web Store API v1.1):

   ```bash
   CHROME_EXTENSION_ID=...
   CHROME_CLIENT_ID=...
   CHROME_CLIENT_SECRET=...
   CHROME_REFRESH_TOKEN=...
   ```

   The bundled `publish-browser-extension` 6.2 marks these v1.1 options as deprecated and also supports the newer
   API v2 (`CHROME_API_VERSION=v2`, `CHROME_PUBLISHER_ID`, and a service account via `CHROME_SERVICE_ACCOUNT_CLIENT_EMAIL`
   and `CHROME_SERVICE_ACCOUNT_PRIVATE_KEY`). `wxt submit init` lets you pick the API version. Run
   `npx wxt submit --help` for every option.
4. Test the credentials without uploading anything:

   ```bash
   npx wxt submit --dry-run --chrome-zip .output/antibrainrot-0.1.0-chrome.zip
   ```
5. If the dry run passes, run it again without `--dry-run` to upload and submit for review.

### 4c. GitHub Release (friends, no store review)

Quick, free and no review, but no automatic updates.

1. Build the zip (section 4a), then create a release with it attached:

   ```bash
   gh release create v0.1.0 .output/antibrainrot-0.1.0-chrome.zip \
     --title "AntiBrainRot v0.1.0" \
     --notes "Unzip, then load the folder via chrome://extensions > Developer mode > Load unpacked."
   ```
2. Because the repo is private, recipients need access to the repo to download it. Otherwise share the zip another
   way (for example a file-sharing link or a separate public repo that only holds releases).
3. Recipients:
   1. Download and unzip the file into a folder they will keep (do not delete it afterwards; Chrome loads it from there).
   2. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and select the unzipped folder.
   3. To update: download the new zip, replace the folder contents, and click **reload** on the extension card.
4. Chrome may show a "Disable developer mode extensions" warning on startup. Clicking **Cancel** (or closing it) keeps the extension on.

### 4d. Managed Chrome (out of scope)

Organisations that manage Chrome (Google Admin console or enterprise policies such as `ExtensionInstallForcelist`)
can force-install an extension for their users. That needs the extension in the Web Store (or a self-hosted update
URL) and is not covered here.

## 5. FAQ

**How do I turn it off?**
Open `chrome://extensions` and switch off the toggle on the AntiBrainRot card. Switch it back on to re-enable it.
Removing the extension also deletes its stored data.

**How do I change limits?**
Limits can only be changed on the AntiBrainRot settings page. It is deliberately not linked from the popup or the block page; open it from the extension options in either of these ways:

- Right-click the toolbar icon and choose **Options**.
- `chrome://extensions` > AntiBrainRot > **Details** > **Extension options**.

The page opens in a tab and has these sections:

- **Today:** time used today, time left today and in this session, and, while blocked, why and until when. It updates live.
- **Time limits:** daily budget, session length and the break after a session, in whole minutes (1 minute to 24 hours).
  A summary sentence shows what the values mean; if the session is as long as the daily budget, a note explains that the
  break never applies.
- **Hide on YouTube:** switches for thumbnails, Shorts, the home feed, and related videos and end screens.
- **Warnings:** the minutes-left values that trigger a warning (up to 5, for example `5, 1`; empty for none), the message
  on the YouTube page, and the system notification.

Click **Save** (or press Cmd+S on macOS, Ctrl+S elsewhere). Invalid values are pointed out next to the field and nothing is
saved until they are fixed. Saved changes apply right away, even while YouTube is blocked: raising a limit above today's
usage unblocks YouTube at once, and lowering it below today's usage blocks it at once. **Reset to defaults** asks for
confirmation on the page and then restores 60 min a day, 60 min sessions, 60 min breaks, everything hidden and warnings at
5 and 1 minutes. The popup itself is status only, and the block page has no settings link and no "more time" button, by design.

Development and e2e builds also accept seconds (minimum 5 seconds, via a unit selector next to each limit) and show a
**Developer** panel at the bottom (set usage, advance the clock, fire alarms, reset today, reload the extension, rules
diagnostics). The production build has neither.

**Where is my data stored?**
Locally, in `chrome.storage.local` inside your Chrome profile. Nothing is sent to any server. Each build (dev, prod)
and each Chrome profile has its own separate storage. Details: [PRIVACY.md](PRIVACY.md).

**Why do I see two AntiBrainRot entries?**
You have both the dev build (`AntiBrainRot (DEV)`, from `.output/chrome-mv3-dev`) and the production build
(`AntiBrainRot`, from `~/AntiBrainRot-extension` or `.output/chrome-mv3`) loaded. Keep only one enabled.
