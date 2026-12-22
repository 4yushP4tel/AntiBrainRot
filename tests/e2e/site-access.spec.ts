// Site access withheld (Chrome's puzzle menu: "When you click the extension"): the extension cannot hide,
// count or redirect, so it fails closed with a plain DNR block rule and says so. Driven through
// chrome.developerPrivate from a chrome://extensions page (what the menu itself calls).
import type { BrowserContext, Worker } from '@playwright/test';
import { expect, test } from './fixtures';
import { notificationIds, resetState } from './helpers/sw';
import { dynamicRules, serveYouTube } from './helpers/youtube';

const YT = 'https://www.youtube.com';
const TEXT = 'Site access withheld: YouTube is blocked until AntiBrainRot can read youtube.com again';

const ruleIds = async (sw: Worker) => (await dynamicRules(sw)).map((r) => r.id).sort();

async function setHostAccess(context: BrowserContext, extensionId: string, hostAccess: 'ON_CLICK' | 'ON_ALL_SITES'): Promise<void> {
  const page = await context.newPage();
  await page.goto('chrome://extensions/');
  const result = await page.evaluate(
    async ([id, access]) => {
      const dp = (globalThis as unknown as { chrome: { developerPrivate: { updateExtensionConfiguration(c: unknown): Promise<void> } } }).chrome
        .developerPrivate;
      try {
        await dp.updateExtensionConfiguration({ extensionId: id, hostAccess: access });
        return 'ok';
      } catch (error) {
        return String(error);
      }
    },
    [extensionId, hostAccess] as const,
  );
  await page.close();
  expect(result).toBe('ok');
}

const hasAccess = (sw: Worker) =>
  sw.evaluate(() =>
    (globalThis as unknown as { chrome: { permissions: { contains(p: unknown): Promise<boolean> } } }).chrome.permissions.contains({
      origins: ['*://*.youtube.com/*'],
    }),
  );

test.beforeEach(async ({ context, serviceWorker }) => {
  await serveYouTube(context);
  await resetState(serviceWorker);
});

test('site access withheld: YouTube is blocked outright and the popup and options say why; access back lifts it', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  test.setTimeout(60_000);
  await expect.poll(() => ruleIds(serviceWorker)).toEqual([3]);
  await setHostAccess(context, extensionId, 'ON_CLICK');
  expect(await hasAccess(serviceWorker)).toBe(false);
  // permissions.onRemoved (or the next status read) installs the block rule.
  await expect.poll(() => ruleIds(serviceWorker), { timeout: 10_000 }).toEqual([4]);

  const page = await context.newPage();
  const error = await page.goto(`${YT}/watch?v=a`).then(
    () => null,
    (e: Error) => e.message,
  );
  expect(error).toContain('ERR_BLOCKED_BY_CLIENT');
  // Google sign-in through accounts.youtube.com is not blocked.
  const signIn = await context.newPage();
  await signIn.goto('https://accounts.youtube.com/accounts/SetSID');
  await expect(signIn.locator('#accounts-ok')).toBeVisible();

  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(popup.getByTestId('phase')).toHaveText('Blocked: site access withheld');
  await expect(popup.getByTestId('access')).toContainText(TEXT);
  const options = await context.newPage();
  await options.goto(`chrome-extension://${extensionId}/options.html`);
  await expect(options.getByTestId('today-access')).toContainText(TEXT);
  await expect(options.getByTestId('today-badge')).toHaveText('Blocked');
  await expect.poll(() => notificationIds(serviceWorker)).toContain('abr-access');

  await setHostAccess(context, extensionId, 'ON_ALL_SITES');
  await expect.poll(() => ruleIds(serviceWorker), { timeout: 10_000 }).toEqual([3]);
  await expect(popup.getByTestId('access')).toBeHidden({ timeout: 10_000 });
  await expect(options.getByTestId('today-access')).toBeHidden();
  const again = await context.newPage();
  await again.goto(`${YT}/watch?v=a`);
  expect(again.url()).toBe(`${YT}/watch?v=a`);
});
