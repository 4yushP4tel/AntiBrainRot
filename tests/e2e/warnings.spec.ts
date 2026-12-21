// Limit warnings: in-page toast (closed shadow root) and system notification.
import type { Page, Worker } from '@playwright/test';
import { expect, test } from './fixtures';
import { getState, notificationIds, resetState, setLimits, setUsage } from './helpers/sw';
import { bridge, readToast, serveYouTube, toastBox } from './helpers/youtube';
import type { DevRulesInfo } from '@/types/messages';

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

/** The bridge's `rules` diagnostics, read from the page like a manual check in the real browser would. */
async function rules(page: Page): Promise<DevRulesInfo> {
  const reply = await bridge(page, { cmd: 'rules' });
  expect(reply.ok).toBe(true);
  return reply.value as DevRulesInfo;
}

test('a dev setUsage jump shows the toast ON SCREEN (box and pixels) and the diagnostics record it', async ({
  context,
  serviceWorker,
}) => {
  await setLimits(serviceWorker, { dailyLimitMs: 30 * M, sessionLimitMs: 20 * M, cooldownMs: 10 * M });
  const page = await context.newPage();
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(`${YT}/results?search_query=chess`);
  await expect.poll(() => visibleTabCount(serviceWorker)).toBe(1);
  const corner = { x: 1280 - 440, y: 720 - 180, width: 440, height: 180 };
  const before = await page.screenshot({ clip: corner });
  expect(await toastBox(page)).toBeNull();

  // The real-Chrome step: about 20 minutes left, then a jump to 10 s left from the page's dev bridge.
  expect(await bridge(page, { cmd: 'setUsage', dailyUsedMs: 50_000, sessionUsedMs: 20 * M - 10_000 })).toMatchObject({ ok: true });

  await expect.poll(async () => (await readToast(page))?.text).toMatch(/^10s left in this session Then YouTube takes a 10m 00s break\.$/);
  const box = await toastBox(page);
  expect(box).toMatchObject({ position: 'fixed', zIndex: '2147483647', topLayer: true });
  // Bottom right, fully inside the viewport, a real size.
  expect(box!.width).toBeGreaterThan(150);
  expect(box!.height).toBeGreaterThan(40);
  expect(box!.x + box!.width).toBeCloseTo(1280 - 24, 0);
  expect(box!.y + box!.height).toBeCloseTo(720 - 24, 0);
  // And it is actually painted: the corner of the page looks different now.
  const after = await page.screenshot({ clip: corner });
  expect(after.equals(before)).toBe(false);

  const info = await rules(page);
  expect(info.notificationPermission).toBe('granted');
  expect(info.warningLog.at(-1)).toMatchObject({
    trigger: 'dev',
    event: { thresholdMs: M, limitingKind: 'session', remainingMs: 10_000 },
    title: '10s left in this session',
    toastTabs: 1,
    notification: 'shown',
  });
  expect(info.lastWarningCheck).toMatchObject({ watching: true, thresholdsMs: [5 * M, M] });
  expect(info.lastWarningCheck?.ledger.firedMs.sort()).toEqual([M, 5 * M].sort());
  await expect.poll(() => notificationIds(serviceWorker)).toEqual(['abr-warning']);
});

test('a 60 s session after an expired cooldown warns again (the cap equals the 1-minute threshold)', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  test.setTimeout(60_000);
  await setLimits(serviceWorker, { dailyLimitMs: 30 * M, sessionLimitMs: M, cooldownMs: 5_000 });
  const page = await context.newPage();
  await page.goto(`${YT}/results?search_query=chess`);
  // First session: 60 s left at the start is already "1 minute left".
  await expect.poll(async () => (await readToast(page))?.text).toMatch(/^1 minute left in this session/);
  expect((await rules(page)).warningLog).toHaveLength(1);

  // The session ends in a cooldown, which then expires (the previous real-Chrome run).
  await setUsage(serviceWorker, { sessionUsedMs: M });
  await expect(page).toHaveURL(new RegExp(`^chrome-extension://${extensionId}/blocked\\.html`));
  await expect(page.getByTestId('available')).toBeVisible({ timeout: 15_000 });

  // Back on YouTube, the new session starts at exactly 60 s left: the warning fires again.
  await page.goto(`${YT}/results?search_query=chess`);
  await expect.poll(async () => (await readToast(page))?.text, { timeout: 10_000 }).toMatch(/^1 minute left in this session/);
  const info = await rules(page);
  expect(info.warningLog.map((r) => r.title)).toEqual(['1 minute left in this session', '1 minute left in this session']);
  expect(await toastBox(page)).toMatchObject({ position: 'fixed', topLayer: true });
});
