# AntiBrainRot privacy policy

Effective date: 2026-12-21. Applies to the AntiBrainRot Chrome extension, version 0.1.0 and later.

## Summary

AntiBrainRot does not collect, transmit, sell or share any data. Everything it needs is kept in Chrome's extension
storage on your own device, and nothing ever leaves it. There are no accounts, no analytics, no ads, no tracking and no
remote servers.

## What the extension stores, and where

All data lives in `chrome.storage.local` inside your Chrome profile, on your device. It is readable only by the
extension's own pages and its background service worker (web pages and the extension's script on YouTube pages cannot
read it directly). It is not synced to your Google account.

| Data | Contents | Why |
|---|---|---|
| Settings | Your daily budget, session length and break length; which YouTube elements to hide (thumbnails, Shorts, home feed, related videos); warning thresholds and whether to show the on-page message and the system notification | To apply the limits and options you chose |
| Today's usage counters | Time spent on YouTube today and in the current session, session state (active, cooling down) with its start and end times, the date of the current day and the time of the next daily reset, which warnings were already shown, and the internal ids of YouTube tabs that are currently on screen with the time each was last seen | To count time and enforce the limits |

In addition, `chrome.storage.session` (memory only, cleared whenever the extension restarts) holds a single flag used
to recover YouTube tabs after an extension update.

The extension does **not** store or read your browsing history, the videos you watch, search terms, video titles,
cookies, your Google or YouTube account, or any personal information. Usage counters are totals only; they are reset
at local midnight (today's total) or when a new session starts.

## What is transmitted

Nothing. The extension makes no network requests of its own: it contains no analytics, crash reporting, telemetry,
advertising or third-party code, and it does not load or run remote code. All of its code ships inside the extension
package.

## Permissions and why they are needed

| Permission | Why |
|---|---|
| `storage` | Saves your settings and today's usage counters locally (see above). |
| `alarms` | Wakes the extension when a break ends, at local midnight (daily reset) and when a warning is due. |
| `declarativeNetRequest` | While a limit is reached, redirects YouTube page loads to the extension's block page; otherwise opens Shorts links in the normal YouTube player. The rules only match YouTube addresses. |
| `notifications` | Shows a system notification shortly before a time limit is reached (can be turned off in the settings). |
| Site access to `*://*.youtube.com/*`, `*://youtu.be/*`, `*://*.youtube-nocookie.com/*` | Hides thumbnails and other distracting parts of YouTube pages and measures time only while a YouTube tab is on screen. The extension does not access any other site. |

## A note on detectability

The extension's block page (`blocked.html`) is web-accessible to all sites. This is needed so that a YouTube link
followed from another website is redirected to the block page while a limit is reached. A side effect is that any
website could detect that AntiBrainRot is installed by trying to load that page. No data is exposed this way: when
another site embeds the block page, it shows only the name "AntiBrainRot" and never reveals whether you are blocked
or how much you have used.

## Your control over the data

- Change or reset your settings on the extension's settings page (right-click the toolbar icon, then **Options**).
- Usage counters reset automatically at local midnight.
- Removing the extension in `chrome://extensions` deletes all of its stored data.

## Children

The extension collects no personal information from anyone, including children.

## Changes to this policy

If this policy changes, the new version will be published at the same place with a new effective date. Because the
extension collects no data, a change cannot apply to data collected earlier.

## Contact

Questions about this policy: contact the repository owner through GitHub (open an issue or a discussion in the
AntiBrainRot repository).
