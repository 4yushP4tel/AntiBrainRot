// Limit warnings: in-page toast (closed shadow root) and system notification.
import type { Worker } from '@playwright/test';
import { expect, test } from './fixtures';
import { getState, notificationIds, resetState, setLimits, setUsage } from './helpers/sw';
import { readToast, serveYouTube } from './helpers/youtube';

const YT = 'https://www.youtube.com';
const M = 60_000;

test.beforeEach(async ({ context, serviceWorker }) => {
  await serveYouTube(context);
  await resetState(serviceWorker);
});

const visibleTabCount = async (sw: Worker) => Object.keys((await getState(sw)).usage.visibleTabs).length;

test('daily warning: toast in a closed shadow root and a system notification', async ({ context, serviceWorker }) => {
  await setLimits(serviceWorker, { dailyLimitMs: 10 * M });
  const page = await context.newPage();
  await page.goto(`${YT}/watch?v=a`);
  await expect.poll(() => visibleTabCount(serviceWorker)).toBe(1);
  expect(await readToast(page)).toBeNull();
  expect(await notificationIds(serviceWorker)).toEqual([]);

  // 5 minutes left (minus a second): the 5-minute threshold fires while the tab is being watched.
  await setUsage(serviceWorker, { dailyUsedMs: 5 * M + 1_000 });

  await expect.poll(async () => (await readToast(page))?.text).toBe(
    '5 minutes of YouTube left today Then YouTube is blocked until midnight.',
  );
  expect((await readToast(page))?.mode).toBe('closed');
  // The page cannot reach into it, and it offers nothing to click.
  const fromPage = await page.evaluate(() => {
    const host = document.querySelector('[data-abr-toast]');
    return { found: Boolean(host), shadowRoot: host?.shadowRoot ?? null };
  });
  expect(fromPage).toEqual({ found: true, shadowRoot: null });
  await expect(page.getByRole('button', { name: /more|snooze|extend|minutes/i })).toHaveCount(0);

  await expect.poll(() => notificationIds(serviceWorker)).toEqual(['abr-warning']);

  // Fires once: more beats do not show it again, and it goes away by itself after ~8 s.
  await expect.poll(async () => readToast(page), { timeout: 12_000 }).toBeNull();
  await page.waitForTimeout(2_500);
  expect(await readToast(page)).toBeNull();
});

test('session warning names the session', async ({ context, serviceWorker }) => {
  await setLimits(serviceWorker, { dailyLimitMs: 30 * M, sessionLimitMs: 2 * M, cooldownMs: 10 * M });
  const page = await context.newPage();
  await page.goto(`${YT}/`);
  await expect.poll(() => visibleTabCount(serviceWorker)).toBe(1);

  // One step crosses both thresholds (5 and 1 min): only the smallest fires.
  await setUsage(serviceWorker, { sessionUsedMs: M });
  await expect.poll(async () => (await readToast(page))?.text).toBe(
    '1 minute left in this session Then YouTube takes a 10m 00s break.',
  );
});
