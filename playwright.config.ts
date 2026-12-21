import { defineConfig } from '@playwright/test';

// Tests tagged @live hit the real youtube.com; they only run via `npm run e2e:live` (ABR_LIVE=1).
const live = process.env.ABR_LIVE === '1';

// Time zone for the test runner and every browser it starts (Chromium honours TZ in pages and the service
// worker). Limits, cooldowns and the wake alarm all depend on local midnight, so a run that crosses midnight
// would fail; pick a fixed-offset zone (no DST) in which it is now about noon. Set ABR_E2E_TZ to force a zone.
// The choice is stored in ABR_E2E_TZ so the worker processes (which load this file again) use the same zone.
if (!process.env.ABR_E2E_TZ) {
  const offsetHours = 12 - new Date().getUTCHours(); // -11 .. +12
  // Etc/GMT names have the inverted sign: Etc/GMT-7 is UTC+7.
  process.env.ABR_E2E_TZ = offsetHours === 0 ? 'Etc/GMT' : `Etc/GMT${offsetHours > 0 ? '-' : '+'}${Math.abs(offsetHours)}`;
}
process.env.TZ = process.env.ABR_E2E_TZ;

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
