import path from 'node:path';
import { defineConfig } from 'wxt';
import { PROFILES_DIR } from './scripts/paths.mjs';

const YOUTUBE_MATCHES = [
  '*://*.youtube.com/*',
  '*://youtu.be/*',
  '*://*.youtube-nocookie.com/*',
];

const CHROME_BINARY = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

// See https://wxt.dev/api/config.html
export default defineConfig({
  manifest: ({ mode }) => ({
    name: mode === 'production' ? 'AntiBrainRot' : 'AntiBrainRot (DEV)',
    description:
      'Hides YouTube thumbnails and distractions and enforces daily and per-session time limits.',
    minimum_chrome_version: '120',
    // Never add `tabs` or `scripting` here: scripts/check-prod-bundle.mjs fails the prod build if they appear.
    permissions: ['storage', 'alarms', 'declarativeNetRequest', 'notifications'],
    host_permissions: YOUTUBE_MATCHES,
    // Every site: a YouTube link followed from another site is redirected (DNR) to the blocked page only if
    // the page is web-accessible to that site. Trade-off (user-approved): sites can detect the extension.
    // scripts/check-prod-bundle.mjs enforces exactly this entry.
    web_accessible_resources: [{ resources: ['blocked.html'], matches: ['<all_urls>'] }],
  }),
  // Dev runner (`npm run dev`). `ABR_NO_BROWSER=1` (used by `npm run dev:real`) disables auto-launch
  // so the dev build can be loaded once via "Load unpacked" into the user's real Chrome profile.
  webExt: {
    disabled: process.env.ABR_NO_BROWSER === '1',
    binaries: { chrome: process.env.ABR_CHROME_BIN ?? CHROME_BINARY },
    chromiumArgs: [`--user-data-dir=${path.join(PROFILES_DIR, 'wxt-chrome')}`],
  },
});
