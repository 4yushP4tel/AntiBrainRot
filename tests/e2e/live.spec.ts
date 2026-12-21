// @live: selector smoke tests against the REAL youtube.com (network). Run with `npm run e2e:live` only.
// Normal runs and CI exclude them (playwright.config.ts `grepInvert` unless ABR_LIVE=1, and the skip below).
// A failure here usually means YouTube changed its markup: see docs/SELECTORS.md and docs/TESTING.md.
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';

test.skip(process.env.ABR_LIVE !== '1', 'live tests only run with ABR_LIVE=1 (npm run e2e:live)');
test.describe.configure({ timeout: 90_000 });

const YT = 'https://www.youtube.com';

/** Skips the test when YouTube shows a cookie-consent interstitial instead of the page (EU regions). */
async function skipOnConsent(page: Page) {
  test.skip(new URL(page.url()).hostname.startsWith('consent.'), `consent page shown (${page.url()})`);
}

test('@live search: thumbnails are hidden, titles stay visible, Shorts hidden', async ({ context }) => {
  const page = await context.newPage();
  await page.goto(`${YT}/results?search_query=lofi+music`, { waitUntil: 'domcontentloaded' });
  await skipOnConsent(page);

  const thumbs = page.locator('img[src*="ytimg.com/vi"]');
  await expect(thumbs.first(), 'no ytimg thumbnails found: did the search page markup change?').toBeAttached({ timeout: 30_000 });
  await page.mouse.wheel(0, 2000);
  await page.waitForTimeout(1500);

  const visible = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLImageElement>('img[src*="ytimg.com/vi"], img[srcset*="ytimg.com/vi"]')].filter((img) => {
      const r = img.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && getComputedStyle(img).visibility !== 'hidden';
    }).length,
  );
  expect(visible, 'visible thumbnail images').toBe(0);

  await expect(page.locator('a#video-title').first()).toBeVisible();
  const shortsVisible = await page.evaluate(() =>
    [...document.querySelectorAll('ytm-shorts-lockup-view-model, ytm-shorts-lockup-view-model-v2')].filter(
      (el) => el.getBoundingClientRect().height > 0,
    ).length,
  );
  expect(shortsVisible, 'visible Shorts items').toBe(0);
});

test('@live /shorts/<id> opens in the normal watch page', async ({ context }) => {
  const page = await context.newPage();
  await page.goto(`${YT}/shorts/aqz-KE-bpKQ`, { waitUntil: 'domcontentloaded' });
  await skipOnConsent(page);
  await expect(page).toHaveURL(/\/watch\?v=aqz-KE-bpKQ/);
});
