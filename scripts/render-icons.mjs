// Renders assets/icon.svg to public/icon/{16,32,48,128}.png using Playwright's bundled Chromium.
// WXT picks up public/icon/<size>.png automatically and adds them to the manifest.
// Usage: node scripts/render-icons.mjs
import { chromium } from '@playwright/test';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const svg = await readFile(path.join(root, 'assets/icon.svg'), 'utf8');
const outDir = path.join(root, 'public/icon');
await mkdir(outDir, { recursive: true });

const browser = await chromium.launch();
try {
  for (const size of [16, 32, 48, 128]) {
    const page = await browser.newPage({ viewport: { width: size, height: size } });
    const sized = svg.replace('width="128" height="128"', `width="${size}" height="${size}"`);
    await page.setContent(
      `<html><body style="margin:0;background:transparent">${sized}</body></html>`,
    );
    await page.locator('svg').screenshot({
      path: path.join(outDir, `${size}.png`),
      omitBackground: true,
    });
    await page.close();
    console.log(`icon ${size}px -> public/icon/${size}.png`);
  }
} finally {
  await browser.close();
}
