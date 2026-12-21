// Popup: read-only status with a daily progress bar. No inputs and no buttons at all.
import type { BrowserContext, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { resetState, setUsage } from './helpers/sw';

const M = 60_000;

test.beforeEach(async ({ serviceWorker }) => {
  await resetState(serviceWorker);
});

async function openPopup(context: BrowserContext, extensionId: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(page.getByTestId('daily-used')).not.toHaveText('-');
  return page;
}

test('shows status and a progress bar, and has no inputs', async ({ context, extensionId, serviceWorker }) => {
  await setUsage(serviceWorker, { dailyUsedMs: 30 * M, sessionUsedMs: 30 * M });
  const page = await openPopup(context, extensionId);
  await expect(page.getByTestId('phase')).toHaveText('Counting while a YouTube tab is visible');
  await expect(page.getByTestId('daily-used')).toHaveText('30m 00s of 1h 00m');
  await expect(page.getByTestId('daily-left')).toHaveText('30m 00s');
  await expect(page.getByTestId('session-left')).toHaveText('30m 00s');
  await expect(page.getByTestId('daily-meter')).toHaveAttribute('aria-valuenow', '50');
  await expect(page.getByTestId('reason')).toBeHidden();
  expect(await page.locator('input, select, textarea, [contenteditable]').count()).toBe(0);
  // Settings are reachable only from the extension options, never from the popup.
  await expect(page.locator('button, a[href], [role="button"]')).toHaveCount(0);

  // Blocked: reason and end time.
  await setUsage(serviceWorker, { dailyUsedMs: 60 * M });
  await expect(page.getByTestId('phase')).toContainText('Blocked until');
  await expect(page.getByTestId('reason')).toHaveText('Daily YouTube budget used');
  await expect(page.getByTestId('daily-meter')).toHaveAttribute('aria-valuenow', '100');
  expect(await page.locator('input, select, textarea, [contenteditable]').count()).toBe(0);
});

test('the options page is still reachable at its extension URL', async ({ context, extensionId }) => {
  const options = await context.newPage();
  await options.goto(`chrome-extension://${extensionId}/options.html`);
  await expect(options.locator('h1')).toHaveText('AntiBrainRot settings');
});
