import { defineConfig } from '@playwright/test';

// Tests tagged @live hit the real youtube.com; they only run via `npm run e2e:live` (ABR_LIVE=1).
const live = process.env.ABR_LIVE === '1';

export default defineConfig({
  testDir: './tests/e2e',
  // Extensions need a persistent context per test; run one at a time to keep the service worker deterministic.
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  timeout: 30_000,
  grepInvert: live ? undefined : /@live/,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    headless: true,
    trace: 'retain-on-failure',
  },
});
