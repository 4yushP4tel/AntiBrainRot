# YouTube selectors

Source of truth: `entrypoints/youtube.content/hide.css`. Every rule is scoped as
`html:not([data-abr-off~="<token>"]) <selector>`, so everything is hidden by default (**fail closed**) and the
content script (`lib/content/flags.ts`) only **adds** an opt-out token when the user switches a setting off.

| Token | Setting (`settings.hide.*`) |
|---|---|
| `thumbs` | `thumbnails` |
| `shorts` | `shorts` |
| `home` | `homeFeed` |
| `related` | `related` |

Rules: never select on localized text (titles, `aria-label`, tab names); prefer tag names and URL patterns
(`i.ytimg.com/vi…`, `href^="/shorts"`). Avatars (`yt3.ggpht.com`, `yt3.googleusercontent.com`) must stay visible.

**Verified** = observed live in real Chrome on 2026-12-20 by the main session (desktop www.youtube.com).
**Assumed** = known from earlier YouTube layouts / mobile web but not seen in that session; kept as a safety net.
Every selector (verified or assumed) is exercised by the fixtures in `tests/e2e/pages/` except where noted.

## `thumbs`: thumbnails (layout kept; titles, channel names, durations and links stay)

| Selector | Effect | Page(s) | Status |
|---|---|---|---|
| `img[src*="ytimg.com/vi"]` (covers `/vi/`, `/vi_webp/`, `i1–i9.ytimg.com`) | `visibility: hidden` | all | verified 2026-12-20 (live, main session) |
| `img[src*="ytimg.com/an_webp"]` | `visibility: hidden` (animated previews) | home, search | assumed |
| `img[srcset*="ytimg.com/vi"]` | `visibility: hidden` | all | assumed |
| `[style*="ytimg.com/vi"]`, `[style*="ytimg.com/an_webp"]` | `background-image: none` | watch (player) | verified 2026-12-20 (live, main session), `div.ytp-modern-videowall-still-image` uses an inline ytimg background |
| `.ytp-cued-thumbnail-overlay-image` | `background-image: none` (poster before play) | watch | verified 2026-12-20 (live, main session) |
| `.ytp-modern-videowall-still-image` | `background-image: none` | watch (end-of-video grid) | verified 2026-12-20 (live, main session) |
| `.ytp-videowall-still-image` | `background-image: none` | watch (older end screen) | assumed |
| `yt-thumbnail-view-model` | neutral grey box | home, watch sidebar, channel | verified 2026-12-20 (live, main session) |
| `ytd-thumbnail` | neutral grey box | search, playlist panel | verified 2026-12-20 (live, main session) |
| `ytd-playlist-thumbnail`, `yt-collection-thumbnail-view-model` | neutral grey box | playlists | assumed (not in fixtures) |
| `#video-preview`, `ytd-video-preview` | `display: none` (hover inline playback) | home | verified 2026-12-20 (live, main session) |
| `ytd-moving-thumbnail-renderer` | `display: none` | older layouts | assumed (not in fixtures) |

## `shorts`: Shorts

| Selector | Effect | Page(s) | Status |
|---|---|---|---|
| `grid-shelf-view-model:has(ytm-shorts-lockup-view-model[-v2])` | hide shelf | search | verified 2026-12-20 (live, main session) |
| `ytm-shorts-lockup-view-model-v2`, `ytm-shorts-lockup-view-model` | hide item | search (anywhere) | verified 2026-12-20 (live, main session) |
| `ytd-mini-guide-entry-renderer:has(a[href^="/shorts"])` | hide nav entry | left mini guide | verified 2026-12-20 (live, main session) |
| `ytd-guide-entry-renderer:has(a[href^="/shorts"])` | hide nav entry | left full guide | assumed (kept as a fallback) |
| `ytd-guide-entry-renderer:has(a[title="Shorts"])`, `ytd-mini-guide-entry-renderer:has(a[title="Shorts"])` | hide nav entry | left full guide | verified 2026-12-20 (live, main session): the full guide link has no href, only `title="Shorts"` (a brand name YouTube does not translate) |
| `ytd-shorts`, `ytd-reel-video-renderer` | hide Shorts player | `/shorts/<id>` (normally redirected) | verified 2026-12-20 (live, main session) |
| `ytd-rich-shelf-renderer[is-shorts]`, `ytd-rich-section-renderer:has(ytd-rich-shelf-renderer[is-shorts])` | hide shelf | home | assumed |
| `ytd-rich-section-renderer:has(ytm-shorts-lockup-view-model[-v2])` | hide shelf | home | assumed |
| `ytd-reel-shelf-renderer` | hide shelf | channel, search, watch (older layout) | assumed |
| `ytd-rich-item-renderer:has(a[href^="/shorts/"])` | hide item | channel grid, home | assumed |
| `ytd-video-renderer:has(a#thumbnail[href^="/shorts/"])`, `ytd-grid-video-renderer:has(a#thumbnail[href^="/shorts/"])` | hide a Short shown as a normal result | search, older grids | assumed (`ytd-grid-video-renderer` not in fixtures) |
| `yt-lockup-view-model:has(a[href^="/shorts/"])` | hide a Short lockup | anywhere | assumed (not in fixtures) |
| `ytm-reel-shelf-renderer`, `ytm-pivot-bar-item-renderer:has(a[href^="/shorts"])` | hide shelf / bottom-bar entry | m.youtube.com | assumed (not in fixtures) |

Not covered by CSS (no locale-independent selector): the "Shorts" tab on channel pages and the "Shorts" search
filter chip. Opening a Short from there is still redirected (below).

**Redirect** `/shorts/<id>` → `/watch?v=<id>` (only while `hide.shorts` is on):
- page loads: DNR dynamic rule id 3 (`lib/background/blocking.ts`), `main_frame`,
  `^https://(www|m)\.youtube\.com/shorts/([\w-]+)` → `https://www.youtube.com/watch?v=\2`;
- in-page (SPA) navigations: `lib/content/shorts.ts`, `yt-navigate-finish`, Navigation API `navigate`,
  `pageshow`, and a 1 s pathname poll; `location.replace` to the same-origin watch URL.

## `home`: home feed

| Selector | Effect | Page(s) | Status |
|---|---|---|---|
| `ytd-browse[page-subtype="home"] ytd-rich-grid-renderer` | hide the feed grid (incl. chip bar) | home `/` | verified 2026-12-20 (live, main session) |
| `ytd-browse[page-subtype="home"]:not([hidden])::before` | empty state "Home feed hidden by AntiBrainRot. Use search to find videos." | home `/` | verified structure 2026-12-20; pseudo-element rendering to check in real Chrome |

Search (masthead) is untouched; other `ytd-browse` pages (channels, subscriptions) keep their grids.

## `related`: related videos, end screens

| Selector | Effect | Page(s) | Status |
|---|---|---|---|
| `ytd-watch-flexy #related`, `ytd-watch-next-secondary-results-renderer` | hide sidebar / below-player related list | watch | verified 2026-12-20 (live, main session) |
| `.ytp-endscreen-content` | hide end screen | watch (player) | verified 2026-12-20 (live, main session) |
| `.ytp-fullscreen-grid`, `.ytp-fullscreen-grid-stills-container` | hide end-of-video / fullscreen grid | watch (player) | verified 2026-12-20 (live, main session) |
| `.ytp-ce-element` | hide end-screen cards | watch (player) | verified 2026-12-20 (live, main session) |
| `.ytp-autonav-endscreen-upnext-container` | hide autoplay "up next" overlay | watch (player) | assumed (not in fixtures) |

The playlist panel (`ytd-playlist-panel-renderer`) stays visible; only its thumbnails hide under `thumbs`.

## Left alone on purpose
Chip bar (`yt-chip-cloud-chip-renderer`, hidden on home anyway with the grid), ads (`ytd-ad-slot-renderer`),
avatars (`yt3.ggpht.com`), storyboard scrub previews on the progress bar (`ytimg.com/sb/`, frames of the current video).
