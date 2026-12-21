// Page scripts share the DOM with the content script. These regressions check that nothing a page can
// do from its main world stops time from being counted (adapted from the Step 4 review repros).
import type { BrowserContext, Page, Worker } from '@playwright/test';
import { expect, test } from './fixtures';
import { getState, resetState } from './helpers/sw';
import { serveYouTube, type YouTubeServer } from './helpers/youtube';

const YT = 'https://www.youtube.com';
let server: YouTubeServer;

test.beforeEach(async ({ context, serviceWorker }) => {
  server = await serveYouTube(context);
  await resetState(serviceWorker);
});

const visibleTabCount = async (sw: Worker) => Object.keys((await getState(sw)).usage.visibleTabs).length;

/** Daily usage counted during `ms` of real time. */
async function countedDuring(sw: Worker, ms: number): Promise<number> {
  const before = (await getState(sw)).usage.dailyUsedMs;
  await new Promise((r) => setTimeout(r, ms));
  return (await getState(sw)).usage.dailyUsedMs - before;
}

async function openWatchPage(context: BrowserContext, sw: Worker): Promise<Page> {
  const page = await context.newPage();
  // Records window messages from the start, like a hostile page could (WXT posts its event name there).
  await page.addInitScript(() => {
    const names: string[] = [];
    Object.assign(window, { abrSeenMessages: names });
    addEventListener('message', (e) => {
      if (typeof e.data?.type === 'string') names.push(e.data.type);
    });
  });
  await page.goto(`${YT}/watch?v=a`);
  await expect.poll(() => visibleTabCount(sw)).toBe(1);
  return page;
}

test('a forged WXT "newer content script started" event does not stop counting or the Shorts redirect', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  const page = await openWatchPage(context, serviceWorker);
  const leaked = await page.evaluate(() => (window as unknown as { abrSeenMessages: string[] }).abrSeenMessages);
  const name = leaked.find((n) => n.startsWith(`${extensionId}:`) && n.endsWith(':wxt:content-script-started'));
  expect(name, `WXT event name seen by the page: ${leaked.join(', ')}`).toBeDefined();

  await page.evaluate((n) => {
    document.dispatchEvent(new CustomEvent(n, { detail: { contentScriptName: 'youtube', messageId: 'forged' } }));
  }, name as string);

  // Wait past MAX_GAP (5 s) so a stopped heartbeat would show as 0.
  await new Promise((r) => setTimeout(r, 5_500));
  expect(await countedDuring(serviceWorker, 6_000)).toBeGreaterThanOrEqual(4_000);
  await page.evaluate(() => history.pushState({}, '', '/shorts/still'));
  await expect(page).toHaveURL(`${YT}/watch?v=still`);
});

test('a fake pagehide / visibilitychange from the page does not stop counting', async ({ context, serviceWorker }) => {
  const page = await openWatchPage(context, serviceWorker);
  await page.evaluate(() => {
    dispatchEvent(new PageTransitionEvent('pagehide'));
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
  });
  await new Promise((r) => setTimeout(r, 500));
  expect(await visibleTabCount(serviceWorker)).toBe(1);
  expect(await countedDuring(serviceWorker, 6_000)).toBeGreaterThanOrEqual(4_000);
});

test('page listeners that swallow lifecycle events (capture + stopImmediatePropagation) do not stop counting', async ({
  context,
  serviceWorker,
}) => {
  const page = await openWatchPage(context, serviceWorker);
  await page.evaluate(() => {
    for (const type of ['pageshow', 'pagehide', 'visibilitychange']) {
      addEventListener(type, (e) => e.stopImmediatePropagation(), true);
      document.addEventListener(type, (e) => e.stopImmediatePropagation(), true);
    }
  });
  // Real pagehide/pageshow (possibly a bfcache round trip).
  await page.goto(`${YT}/results?search_query=x`);
  await page.goBack();
  await expect(page).toHaveURL(`${YT}/watch?v=a`);
  await new Promise((r) => setTimeout(r, 5_500));
  expect(await countedDuring(serviceWorker, 6_000)).toBeGreaterThanOrEqual(4_000);
});

// The orphaned-tab reload itself (lib/background/tabs.ts) is unit-tested: under Playwright,
// `chrome.runtime.reload()` unloads the unpacked extension for good, so an orphaned content script cannot
// be produced here. This checks the real ping round trip: live tabs answer and are never reloaded.
test('the orphaned-tab check leaves tabs with a live content script alone', async ({ context, serviceWorker }) => {
  const a = await context.newPage();
  await a.goto(`${YT}/watch?v=a`);
  const b = await context.newPage();
  await b.goto(`${YT}/`);
  await expect.poll(() => visibleTabCount(serviceWorker)).toBe(2);
  const navigations = server.navigations.length;

  const reloaded = await serviceWorker.evaluate(() => (globalThis.__abrTest as NonNullable<typeof globalThis.__abrTest>).reviveTabs());
  expect(reloaded).toEqual([]);
  await new Promise((r) => setTimeout(r, 1_000));
  expect(server.navigations.length).toBe(navigations);
});
