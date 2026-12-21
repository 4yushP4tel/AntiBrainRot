// Background accounting end to end (e2e build: 2 s heartbeat, 5 s max gap, dev hooks available).
// Note: headless Chromium reports every page as `visible` (minimising the window, background targets
// and focus emulation do not change that), so "a hidden tab does not count" is covered by unit tests
// (tests/unit/heartbeat.test.ts, controller.test.ts, accounting.test.ts). Here the same "stops counting"
// path is exercised by leaving YouTube (pagehide) and by closing the tab (tabs.onRemoved).
import type { BrowserContext, Page, Worker } from '@playwright/test';
import { expect, test, type ChromeApi } from './fixtures';
import { advanceClock, fireAlarms, getState, resetState, setLimits, setUsage } from './helpers/sw';
import { dynamicRules, serveYouTube } from './helpers/youtube';

const YT = 'https://www.youtube.com';

test.beforeEach(async ({ context, serviceWorker }) => {
  await serveYouTube(context);
  await resetState(serviceWorker);
});

async function openYouTube(context: BrowserContext, path = '/'): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`${YT}${path}`);
  return page;
}

const visibleTabCount = async (sw: Worker) => Object.keys((await getState(sw)).usage.visibleTabs).length;

test('two visible YouTube tabs count wall time once, not twice', async ({ context, serviceWorker }) => {
  await openYouTube(context, '/watch?v=a');
  await openYouTube(context, '/');
  await expect.poll(() => visibleTabCount(serviceWorker)).toBe(2);

  const before = (await getState(serviceWorker)).usage;
  await new Promise((r) => setTimeout(r, 6_000));
  const after = (await getState(serviceWorker)).usage;

  const used = after.dailyUsedMs - before.dailyUsedMs;
  // Each read is at most one heartbeat (2 s) stale, so ~6 s ± 2 s; double counting would give ~12 s.
  expect(used).toBeGreaterThanOrEqual(4_000);
  expect(used).toBeLessThanOrEqual(8_000);
  // Exactly the accounted wall time: every moment counted once no matter how many tabs beat.
  expect(Math.abs(used - ((after.lastAccrualAt ?? 0) - (before.lastAccrualAt ?? 0)))).toBeLessThanOrEqual(5);
  expect(after.session.usedMs - before.session.usedMs).toBe(used);
});

test('leaving YouTube and closing a tab stop counting', async ({ context, serviceWorker, extensionId }) => {
  const a = await openYouTube(context, '/watch?v=a');
  const b = await openYouTube(context, '/');
  await expect.poll(() => visibleTabCount(serviceWorker)).toBe(2);

  // tabs.onRemoved → applyTabGone.
  await b.close();
  await expect.poll(() => visibleTabCount(serviceWorker)).toBe(1);

  // Same-process navigation: the pagehide beat (visible: false) arrives and the tab is dropped at once.
  await a.goto('about:blank');
  await expect.poll(() => visibleTabCount(serviceWorker)).toBe(0);
  const usedAfterBlank = (await getState(serviceWorker)).usage.dailyUsedMs;
  await new Promise((r) => setTimeout(r, 2_500));
  expect((await getState(serviceWorker)).usage.dailyUsedMs).toBe(usedAfterBlank);

  // Cross-process navigation (here to an extension page): Chrome may drop the pagehide message, but with
  // no beats nothing more is counted, and the stale entry expires after MAX_GAP.
  await a.goto(`${YT}/`);
  await expect.poll(() => visibleTabCount(serviceWorker)).toBe(1);
  await a.goto(`chrome-extension://${extensionId}/options.html`);
  const usedAfterLeaving = (await getState(serviceWorker)).usage.dailyUsedMs;
  await new Promise((r) => setTimeout(r, 2_500));
  expect((await getState(serviceWorker)).usage.dailyUsedMs).toBe(usedAfterLeaving);
});

test('the popup shows usage and what is left', async ({ context, serviceWorker, extensionId }) => {
  await setUsage(serviceWorker, { dailyUsedMs: 125_000, sessionUsedMs: 65_000 });
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(popup.getByTestId('daily-used')).toHaveText('2m 05s of 1h 00m');
  await expect(popup.getByTestId('daily-left')).toHaveText('57m 55s');
  await expect(popup.getByTestId('session-left')).toHaveText('58m 55s');
  await expect(popup.getByTestId('phase')).toHaveText('Not counting: no YouTube tab on screen');

  // It refreshes by itself (status push; plus a 5 s poll for the counters).
  await setUsage(serviceWorker, { dailyUsedMs: 3_600_000 });
  await expect(popup.getByTestId('phase')).toContainText('Blocked until');
  await expect(popup.getByTestId('phase')).toHaveAttribute('data-phase', 'blocked');
  await expect(popup.getByTestId('daily-left')).toHaveText('0s');
});

test('a limit lands on time (limit timer) and swaps the Shorts rule for the block rules while blocked', async ({ context, serviceWorker }) => {
  await expect.poll(() => dynamicRules(serviceWorker).then((r) => r.length)).toBe(1);
  await setLimits(serviceWorker, { dailyLimitMs: 5_000 });
  const start = Date.now();
  await openYouTube(context, '/watch?v=a');
  await expect.poll(async () => (await getState(serviceWorker)).status.phase, { timeout: 10_000 }).toBe('blocked');
  const elapsed = Date.now() - start;
  const { status } = await getState(serviceWorker);
  expect(status.dailyUsedMs).toBe(5_000);
  expect(status.block?.reasons).toEqual(['daily']);
  expect(elapsed).toBeLessThan(7_500);
  await expect.poll(async () => (await dynamicRules(serviceWorker)).map((r) => r.id).sort()).toEqual([1]);

  // Settings apply immediately even while blocked.
  await setLimits(serviceWorker, { dailyLimitMs: 60_000 });
  await expect.poll(async () => (await dynamicRules(serviceWorker)).map((r) => r.id)).toEqual([3]);
});

test('cooldown: wake alarm at the cooldown end; dev clock and fired alarms unblock', async ({ serviceWorker }) => {
  await setLimits(serviceWorker, { sessionLimitMs: 10_000, cooldownMs: 30_000, dailyLimitMs: 120_000 });
  const status = await setUsage(serviceWorker, { sessionUsedMs: 10_000 });
  expect(status.block?.reasons).toEqual(['cooldown']);
  const state = await getState(serviceWorker);
  expect(state.wakeAlarmAt).not.toBeNull();
  expect(Math.abs((state.wakeAlarmAt ?? 0) - (state.now + 30_000))).toBeLessThan(1_000);

  await advanceClock(serviceWorker, 29_000);
  expect((await fireAlarms(serviceWorker)).phase).toBe('blocked');
  expect((await advanceClock(serviceWorker, 1_000)).phase).toBe('ok');
});

test('saveSettings is accepted from the options page and rejected elsewhere', async ({ context, extensionId }) => {
  const send = (page: Page, message: unknown) =>
    page.evaluate((m) => (globalThis as unknown as { chrome: ChromeApi }).chrome.runtime.sendMessage(m), message);
  const options = await context.newPage();
  await options.goto(`chrome-extension://${extensionId}/options.html`);
  const ok = await send(options, { type: 'saveSettings', settings: { limits: { dailyLimitMs: 90_000 } } });
  expect(ok).toMatchObject({ ok: true, value: { ok: true, status: { settings: { limits: { dailyLimitMs: 90_000 } } } } });

  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  expect(await send(popup, { type: 'saveSettings', settings: {} })).toMatchObject({ ok: false });
});

test('dev bridge: the page main world can drive dev commands', async ({ context, serviceWorker }) => {
  const page = await openYouTube(context, '/');
  const call = (data: Record<string, unknown>) =>
    page.evaluate(
      (d) =>
        new Promise<unknown>((resolve) => {
          const id = Math.random();
          addEventListener('message', function onReply(e) {
            if (e.data?.source === 'abr-dev-reply' && e.data.id === id) {
              removeEventListener('message', onReply);
              resolve(e.data);
            }
          });
          postMessage({ source: 'abr-dev', id, ...d }, '*');
        }),
      data,
    );
  await expect.poll(() => visibleTabCount(serviceWorker)).toBe(1);
  expect(await call({ cmd: 'setLimits', limits: { sessionLimitMs: 30_000 } })).toMatchObject({ ok: true });
  expect((await getState(serviceWorker)).settings.limits.sessionLimitMs).toBe(30_000);
  expect(await call({ cmd: 'status' })).toMatchObject({ ok: true, value: { phase: 'ok' } });
});

test('state survives a service-worker restart', async ({ context, serviceWorker, extensionId }) => {
  await setUsage(serviceWorker, { dailyUsedMs: 42_000 });
  await serviceWorker.evaluate(() => Object.assign(globalThis, { abrMarker: 1 }));
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(page.getByTestId('daily-used')).toHaveText('42s of 1h 00m');

  // Stop the worker (as Chrome does after 30 s idle).
  const cdp = await context.newCDPSession(page);
  const { targetInfos } = await cdp.send('Target.getTargets');
  const sw = targetInfos.find((t) => t.type === 'service_worker' && t.url.includes(extensionId));
  await cdp.send('Target.closeTarget', { targetId: sw?.targetId ?? '' });

  // The popup keeps polling getStatus, which starts a fresh worker that reloads everything from storage.
  const freshWorker = async (): Promise<Worker | null> => {
    for (const w of context.serviceWorkers()) {
      const marker = await w
        .evaluate(() => (globalThis as { abrMarker?: number }).abrMarker ?? 0)
        .catch(() => -1);
      if (marker === 0) return w;
    }
    return null;
  };
  await expect.poll(async () => (await freshWorker()) !== null, { timeout: 10_000 }).toBe(true);
  const fresh = (await freshWorker()) as Worker;
  expect((await getState(fresh)).usage.dailyUsedMs).toBe(42_000);
  await expect(page.getByTestId('daily-used')).toHaveText('42s of 1h 00m');
});
