#!/usr/bin/env node
// Opens Playwright Chromium with AntiBrainRot loaded (persistent profile) and youtube.com open.
// Minimal version from Step 1; Step 7 adds options (--test, build selection, etc.).
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { PROD_DIR, PROFILES_DIR, extensionDir } from './paths.mjs';

const extDir = extensionDir(PROD_DIR);
if (!fs.existsSync(path.join(extDir, 'manifest.json'))) {
  console.error(`No built extension at ${extDir}. Run \`npm run build\` first.`);
  process.exit(1);
}
const profile = path.join(PROFILES_DIR, 'chromium');
const context = await chromium.launchPersistentContext(profile, {
  channel: 'chromium',
  headless: false,
  viewport: null,
  args: [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`],
});
const page = context.pages()[0] ?? (await context.newPage());
await page.goto('https://www.youtube.com/').catch((e) => console.warn(`Could not open YouTube: ${e.message}`));
console.log(`Chromium running with ${extDir} (profile ${profile}). Close the window to exit.`);
await new Promise((resolve) => context.on('close', resolve));
