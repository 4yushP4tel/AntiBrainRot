// Regression for the Step 5 real-Chrome check: the same dev-bridge flow, on a profile carrying state from
// earlier steps (old Shorts rule shape, an unknown rule, fired warnings, stale tabs, a dev clock offset)
// and with service-worker restarts in the middle of the session.
import type { Page, Worker } from '@playwright/test';
import { expect, test, type ChromeApi } from './fixtures';
import { getState, restartWorker } from './helpers/sw';
import { bridge, dynamicRules, readToast, serveYouTube } from './helpers/youtube';

const YT = 'https://www.youtube.com';

const ruleIds = async (sw: Worker) => (await dynamicRules(sw)).map((r) => r.id).sort((a, b) => a - b);

async function seedOldState(sw: Worker): Promise<void> {
  await sw.evaluate(async () => {
    const { chrome } = globalThis as unknown as { chrome: ChromeApi };
    const now = Date.now();
    // A Shorts rule as an older build may have written it, and a rule id this build does not know.
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: [1, 2, 3, 7],
      addRules: ([
        {
          id: 3,
          priority: 1,
          action: { type: 'redirect', redirect: { regexSubstitution: 'https://www.youtube.com/watch?v=\\1' } },
          condition: { regexFilter: '^https://www\\.youtube\\.com/shorts/([\\w-]+)', resourceTypes: ['main_frame'] },
        },
        {
          id: 7,
          priority: 1,
          action: { type: 'block' },
          condition: { urlFilter: '||old-rule.invalid^', resourceTypes: ['image'] },
        },
      ] as never),
    });
    const midnight = new Date(new Date(now).getFullYear(), new Date(now).getMonth(), new Date(now).getDate() + 1).getTime();
    await chrome.storage.local.set({
      usage: {
        schemaVersion: 1,
        dayKey: 'stale',
        dayResetsAt: midnight,
        dailyUsedMs: 20_000,
        session: { usedMs: 20_000, startedAt: now - 600_000, lastActiveAt: now - 400_000, cooldownStartedAt: null },
        visibleTabs: { '999': now - 400_000, '1000': now - 1_000 },
        lastAccrualAt: now - 400_000,
        lastSeenNow: now - 1_000,
        warnings: { firedMs: [300_000, 60_000] },
      },
      devClockOffsetMs: 0,
    });
  });
}

async function openWatched(page: Page, sw: Worker): Promise<void> {
  await page.goto(`${YT}/`);
  await expect.poll(async () => Object.keys((await getState(sw)).usage.visibleTabs).length).toBeGreaterThan(0);
}

test('real-Chrome flow: toast, block in every tab, DNR rules, unblock; old state and worker restarts', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  test.setTimeout(90_000);
  await serveYouTube(context);
  await seedOldState(serviceWorker);
  let sw = await restartWorker(context, extensionId);

  const page = await context.newPage();
  await openWatched(page, sw);
  const other = await context.newPage();
  await other.goto(`${YT}/watch?v=second`);

  // Several worker restarts while the tabs keep beating (new epochs for the stamp gates).
  for (let i = 0; i < 3; i++) sw = await restartWorker(context, extensionId, () => bridge(page, { cmd: 'status' }));

  expect(await bridge(page, { cmd: 'setLimits', limits: { sessionLimitMs: 60_000, dailyLimitMs: 120_000, cooldownMs: 30_000 } })).toMatchObject({ ok: true });
  await expect.poll(async () => (await readToast(page))?.text).toMatch(/left in this session/);

  sw = await restartWorker(context, extensionId, () => bridge(page, { cmd: 'status' }));
  expect(await bridge(page, { cmd: 'setUsage', dailyUsedMs: 50_000, sessionUsedMs: 50_000 })).toMatchObject({ ok: true });

  const blocked = new RegExp(`^chrome-extension://${extensionId}/blocked\\.html`);
  await expect(page).toHaveURL(blocked, { timeout: 20_000 });
  await expect(other).toHaveURL(blocked);
  await expect.poll(() => ruleIds(sw)).toEqual([1]);
  await expect(page.getByTestId('reasons')).toContainText('Session limit reached, cooling down');

  // A fresh navigation while blocked.
  const fresh = await context.newPage();
  await fresh.goto(`${YT}/results?search_query=test`).catch(() => undefined);
  await expect(fresh).toHaveURL(blocked);

  // The cooldown ends by itself (real 30 s; the page re-checks when its countdown reaches zero).
  await expect(page.getByTestId('available')).toBeVisible({ timeout: 40_000 });
  await expect.poll(() => ruleIds(sw)).toEqual([3]);
});
