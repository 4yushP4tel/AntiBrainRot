#!/usr/bin/env node
// Opens Playwright's Chromium (visible) with AntiBrainRot loaded, a persistent profile and youtube.com open.
// Runs until every window is closed (or Ctrl+C).
//
// Usage: node scripts/launch-chromium.mjs [--test] [--url <url>]
//   --test       load the e2e build (.output/chrome-mv3-e2e, seconds allowed) instead of the production build
//   --url <url>  page to open (default https://www.youtube.com/)
// ABR_EXT_DIR overrides the extension folder (absolute or relative to the repo root).
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';
import { E2E_DIR, PROD_DIR, PROFILES_DIR, extensionDir } from './paths.mjs';

const { values } = parseArgs({
  options: {
    test: { type: 'boolean', default: false },
    url: { type: 'string', default: 'https://www.youtube.com/' },
  },
});

const extDir = extensionDir(values.test ? E2E_DIR : PROD_DIR);
if (!fs.existsSync(path.join(extDir, 'manifest.json'))) {
  const build = values.test ? 'npm run build:e2e' : 'npm run build';
  console.error(`No built extension at ${extDir}. Run \`${build}\` first.`);
  process.exit(1);
}

const profile = path.join(PROFILES_DIR, 'chromium');
let context;
try {
  context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    headless: false,
    viewport: null,
    args: [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`],
  });
} catch (e) {
  const message = e instanceof Error ? e.message : String(e);
  if (/Executable doesn't exist|npx playwright install/i.test(message)) {
    console.error("Playwright's Chromium is not installed. Run `npx playwright install chromium` and try again.");
  } else if (/ProcessSingleton|profile.*in use|SingletonLock/i.test(message)) {
    console.error(`The profile ${profile} is already in use. Close the other AntiBrainRot Chromium window first.`);
  } else {
    console.error(message);
  }
  process.exit(1);
}

const closed = new Promise((resolve) => context.on('close', resolve));
let closing = false;
const shutdown = async () => {
  if (closing) return;
  closing = true;
  await context.close().catch(() => {});
};
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => void shutdown());

// Closing the last window on macOS does not quit Chromium, so exit once no page is left.
const onPageClosed = () =>
  setTimeout(() => {
    if (context.pages().length === 0) void shutdown();
  }, 500);
context.on('page', (page) => page.on('close', onPageClosed));
for (const page of context.pages()) page.on('close', onPageClosed);

const page = context.pages()[0] ?? (await context.newPage());
await page.goto(values.url).catch((e) => console.warn(`Could not open ${values.url}: ${e.message}`));
console.log(`Chromium running with ${extDir}`);
console.log(`Profile: ${profile} (kept between runs). Close the window or press Ctrl+C to exit.`);
await closed;
