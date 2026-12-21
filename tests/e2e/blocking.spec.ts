// Blocking end to end: DNR rules, block push + tab redirect, fallbacks, the blocked page and unblocking.
// Probes recorded in docs/PLAN.md: `requestDomains` matches subdomains; `tabs.update` works without the
// `tabs` permission; a DNR redirect to the extension page for a navigation STARTED BY ANOTHER SITE (link,
// window.open on example.com) needs blocked.html web-accessible to that site (hence `<all_urls>`).
// Embeds on other sites are never blocked or counted.
import fs from 'node:fs';
import path from 'node:path';
import type { BrowserContext, Page, Worker } from '@playwright/test';
import { EXTENSION_DIR, expect, test, type ChromeApi } from './fixtures';
import { advanceClock, fireAlarms, getState, resetState, restartWorker, setLimits, setUsage } from './helpers/sw';
import { bridge, dynamicRules, HOST_URL, serveYouTube, type YouTubeServer } from './helpers/youtube';

const YT = 'https://www.youtube.com';
const S = 1_000;
const M = 60_000;

let server: YouTubeServer;

test.beforeEach(async ({ context, serviceWorker }) => {
  server = await serveYouTube(context);
  await resetState(serviceWorker);
  await expect.poll(() => ruleIds(serviceWorker)).toEqual([3]);
});

const ruleIds = async (sw: Worker) => (await dynamicRules(sw)).map((r) => r.id).sort();
const visibleTabCount = async (sw: Worker) => Object.keys((await getState(sw)).usage.visibleTabs).length;
const blockedPage = (extensionId: string) => new RegExp(`^chrome-extension://${extensionId}/blocked\\.html`);

/** Whether the built manifest makes blocked.html web-accessible to every site (see the probe note above). */
const blockedPageOpenToAllSites = (() => {
  const manifest = JSON.parse(fs.readFileSync(path.join(EXTENSION_DIR, 'manifest.json'), 'utf8')) as {
    web_accessible_resources?: { resources: string[]; matches?: string[] }[];
  };
  return (manifest.web_accessible_resources ?? []).some(
    (r) => r.resources.includes('blocked.html') && (r.matches ?? []).some((m) => m === '<all_urls>' || m === '*://*/*'),
  );
})();

/** Blocks right away (daily budget used up) and waits for the block rules. */
async function blockNow(sw: Worker): Promise<void> {
  await setLimits(sw, { dailyLimitMs: M });
  const status = await setUsage(sw, { dailyUsedMs: M });
  expect(status.phase).toBe('blocked');
  await expect.poll(() => ruleIds(sw)).toEqual([1]);
}

/** Navigates and tolerates the navigation being redirected or aborted (the final URL is what matters). */
async function go(page: Page, url: string): Promise<void> {
  await page.goto(url).catch(() => undefined);
}

async function open(context: BrowserContext, url: string): Promise<Page> {
  const page = await context.newPage();
  await go(page, url);
  return page;
}

test('hitting the limit pauses the playing video and sends every YouTube tab to the blocked page', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  await setLimits(serviceWorker, { dailyLimitMs: M });
  const player = await context.newPage();
  const logs: string[] = [];
  player.on('console', (m) => logs.push(m.text()));
  await go(player, `${YT}/watch?v=a&play=1`);
  await expect.poll(() => player.evaluate(() => (document.getElementById('test-video') as HTMLVideoElement | null)?.paused)).toBe(false);
  const home = await open(context, `${YT}/`);
  const mobile = await open(context, 'https://m.youtube.com/results?search_query=x');
  // A youtube-nocookie.com player opened as a tab of its own: counted and blocked like YouTube.
  const embedTab = await open(context, 'https://www.youtube-nocookie.com/embed/top');
  await expect(embedTab.locator('#embed-ok')).toBeVisible();
  await expect.poll(() => visibleTabCount(serviceWorker)).toBe(4);

  await setUsage(serviceWorker, { dailyUsedMs: M - 3 * S });

  for (const page of [player, home, mobile, embedTab]) {
    await expect(page).toHaveURL(blockedPage(extensionId), { timeout: 10_000 });
  }
  expect(logs).toContain('abr-test: video paused');
  expect(new URL(player.url()).searchParams.get('from')).toBe(`${YT}/watch?v=a&play=1`);
  expect(new URL(embedTab.url()).searchParams.get('from')).toBe('https://www.youtube-nocookie.com/embed/top');
  expect(await ruleIds(serviceWorker)).toEqual([1]);
  // Tabs on the blocked page do not count.
  await expect.poll(() => visibleTabCount(serviceWorker)).toBe(0);
  expect((await getState(serviceWorker)).status.dailyUsedMs).toBe(M);
});

test('while blocked every way to YouTube ends on the blocked page', async ({ context, serviceWorker, extensionId }) => {
  await blockNow(serviceWorker);
  const rules = await dynamicRules(serviceWorker);
  expect(rules.find((r) => r.id === 1)).toMatchObject({
    priority: 2,
    action: { type: 'redirect', redirect: { regexSubstitution: `chrome-extension://${extensionId}/blocked.html?from=\\0` } },
    condition: {
      regexFilter: '^https?://.*',
      requestDomains: ['youtube.com', 'youtu.be', 'youtube-nocookie.com'],
      excludedRequestDomains: ['accounts.youtube.com'],
      resourceTypes: ['main_frame'],
    },
  });
  const page = await context.newPage();

  // Typed / bookmarked URLs, including subdomains (requestDomains matches every subdomain) and youtu.be.
  // The redirect keeps the URL the tab was loading as ?from= (raw), and the return link uses it.
  for (const url of [
    `${YT}/`,
    `${YT}/watch?v=x&list=y`,
    'https://youtube.com/',
    'https://m.youtube.com/',
    'https://music.youtube.com/',
    'https://youtu.be/abc?t=5',
  ]) {
    await go(page, HOST_URL);
    await go(page, url);
    await expect(page, url).toHaveURL(blockedPage(extensionId));
    expect(page.url(), url).toBe(`chrome-extension://${extensionId}/blocked.html?from=${url}`);
    await expect(page.getByTestId('return-link')).toHaveAttribute('href', url);
  }

  // DNR redirected every one of them before the request left the browser.
  expect(server.navigations).toEqual([]);
});

test('while blocked a link or window.open on another site lands on the blocked page', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  await blockNow(serviceWorker);
  // blocked.html is web-accessible to every site, so Chrome allows the redirect for a cross-site initiator.
  expect(blockedPageOpenToAllSites).toBe(true);
  const landing = blockedPage(extensionId);
  const page = await open(context, HOST_URL);
  await page.click('#yt-link');
  await expect(page).toHaveURL(landing);
  await go(page, HOST_URL);
  await page.click('#short-link');
  await expect(page).toHaveURL(landing);

  await go(page, HOST_URL);
  const [popup] = await Promise.all([
    context.waitForEvent('page'),
    page.evaluate((u) => void window.open(u, '_blank'), `${YT}/watch?v=popup`),
  ]);
  await expect(popup).toHaveURL(landing);
  expect(server.navigations).toEqual([]);
});

test('fallbacks when DNR misses a page load: content-script check and the tabs.onUpdated guard', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  await blockNow(serviceWorker);
  const dropBlockRules = () =>
    serviceWorker.evaluate(() =>
      (globalThis as unknown as { chrome: ChromeApi }).chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: [1] }),
    );

  // A YouTube page that loads anyway (as from YouTube's own service worker or the bfcache).
  await dropBlockRules();
  const page = await open(context, `${YT}/watch?v=gap`);
  await expect(page).toHaveURL(blockedPage(extensionId));
  expect(new URL(page.url()).searchParams.get('from')).toBe(`${YT}/watch?v=gap`);
  expect(server.navigations).toEqual([`${YT}/watch?v=gap`]);

  // A page without our content script: only the onUpdated guard (tabs.update) can move it.
  await dropBlockRules();
  const embed = await open(context, 'https://www.youtube-nocookie.com/embed/gap');
  await expect(embed).toHaveURL(blockedPage(extensionId));
  expect(new URL(embed.url()).searchParams.get('from')).toBe('https://www.youtube-nocookie.com/embed/gap');
  await expect.poll(() => visibleTabCount(serviceWorker)).toBe(0);
});

test('embeds on other sites keep working while blocked and are never counted; "Watch on YouTube" is blocked', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  await blockNow(serviceWorker);
  const page = await open(context, HOST_URL);
  for (const id of ['#embed-nocookie', '#embed-yt']) {
    await expect(page.frameLocator(id).locator('#embed-ok')).toHaveText('EMBED OK');
  }
  expect(server.embeds).toHaveLength(2);
  // No content script in embeds: nothing beats, nothing is counted.
  await page.waitForTimeout(2_500);
  const state = await getState(serviceWorker);
  expect(state.usage.visibleTabs).toEqual({});
  expect(state.status.dailyUsedMs).toBe(M);

  // The embed's "Watch on YouTube" link opens youtube.com at top level: the block applies.
  const [tab] = await Promise.all([
    context.waitForEvent('page'),
    page.frameLocator('#embed-yt').locator('#watch-on-youtube').click(),
  ]);
  await expect(tab).toHaveURL(blockedPage(extensionId));
  expect(server.navigations).toEqual([]);
});

test('the blocked page: reason, end time, countdown, usage and nothing to click', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  await setLimits(serviceWorker, { dailyLimitMs: 2 * M, sessionLimitMs: M, cooldownMs: 30 * S });
  await setUsage(serviceWorker, { sessionUsedMs: M, dailyUsedMs: M });
  const page = await open(context, `${YT}/watch?v=x`);
  await expect(page).toHaveURL(blockedPage(extensionId));

  await expect(page.getByTestId('heading')).toHaveText('YouTube is blocked');
  await expect(page.getByTestId('reasons')).toHaveText(/^Session limit reached, cooling down \(until \d\d:\d\d\)$/);
  await expect(page.getByTestId('until')).toHaveText(/^\d\d:\d\d$/);
  await expect(page.getByTestId('countdown')).toHaveText(/^(30|29|28|27)s$/);
  const first = await page.getByTestId('countdown').textContent();
  await expect(page.getByTestId('countdown')).not.toHaveText(first ?? '', { timeout: 3_000 }); // it ticks
  await expect(page.getByTestId('used')).toHaveText('1m 00s of 2m 00s');
  await expect(page.locator('img.logo')).toHaveAttribute('src', '/icon/128.png');

  // No way out from here: no buttons, no inputs, no visible link, nothing pointing at the settings.
  await expect(page.locator('button, input, select, textarea, [role="button"]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /more|snooze|extend|minutes/i })).toHaveCount(0);
  await expect(page.getByRole('link')).toHaveCount(0);
  await expect(page.locator('a[href*="options"], a[href*="popup"]')).toHaveCount(0);

  // Both reasons at once: both lines, and the block lasts until midnight.
  await setUsage(serviceWorker, { dailyUsedMs: 2 * M });
  await expect(page.getByTestId('reasons')).toContainText('Daily YouTube budget used (until 00:00 tomorrow)');
  await expect(page.getByTestId('reasons')).toContainText('Session limit reached, cooling down');
  await expect(page.getByTestId('until')).toHaveText('00:00 tomorrow');
});

test('going back to a YouTube page stays blocked', async ({ context, serviceWorker, extensionId }) => {
  const page = await open(context, `${YT}/watch?v=back`);
  await expect.poll(() => visibleTabCount(serviceWorker)).toBe(1);
  await go(page, HOST_URL);
  await blockNow(serviceWorker);

  await page.goBack().catch(() => undefined);
  await expect(page).toHaveURL(blockedPage(extensionId));
  await page.goBack().catch(() => undefined);
  await page.goForward().catch(() => undefined);
  await expect(page).toHaveURL(blockedPage(extensionId));
});

test('the cooldown ends: rules go, Shorts rule returns, the blocked page says so and links back', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  await setLimits(serviceWorker, { dailyLimitMs: 10 * M, sessionLimitMs: 10 * S, cooldownMs: 30 * S });
  const page = await open(context, `${YT}/watch?v=resume`);
  await expect.poll(() => visibleTabCount(serviceWorker)).toBe(1);
  await setUsage(serviceWorker, { sessionUsedMs: 10 * S });
  await expect(page).toHaveURL(blockedPage(extensionId));
  await expect(page.getByTestId('heading')).toHaveText('YouTube is blocked');
  expect(await ruleIds(serviceWorker)).toEqual([1]);

  await advanceClock(serviceWorker, 31 * S);
  expect((await fireAlarms(serviceWorker)).phase).toBe('ok');
  await expect.poll(() => ruleIds(serviceWorker)).toEqual([3]);

  await expect(page.getByTestId('available')).toHaveText('YouTube is available again');
  await expect(page.getByTestId('heading')).toBeHidden();
  const link = page.getByTestId('return-link');
  await expect(link).toHaveAttribute('href', `${YT}/watch?v=resume`);

  // Sitting on the blocked page after the unblock counts nothing.
  const used = (await getState(serviceWorker)).status.dailyUsedMs;
  await page.waitForTimeout(2_500);
  expect((await getState(serviceWorker)).status.dailyUsedMs).toBe(used);

  await link.click();
  await expect(page).toHaveURL(`${YT}/watch?v=resume`);
  await expect(page.locator('#watch-title')).toBeVisible();
  await expect.poll(() => visibleTabCount(serviceWorker)).toBe(1);
});

test('a late alarm never keeps the page blocked: the countdown reaching zero asks again', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  await setLimits(serviceWorker, { dailyLimitMs: 10 * M, sessionLimitMs: 10 * S, cooldownMs: 5 * S });
  await setUsage(serviceWorker, { sessionUsedMs: 10 * S });
  const page = await open(context, `${YT}/`);
  await expect(page).toHaveURL(blockedPage(extensionId));
  // Kill the alarm: only the page's own re-check (getStatus → lazy re-evaluation) can unblock.
  await serviceWorker.evaluate(() => (globalThis as unknown as { chrome: ChromeApi }).chrome.alarms.clearAll());
  await expect(page.getByTestId('available')).toBeVisible({ timeout: 10_000 });
  await expect.poll(() => ruleIds(serviceWorker)).toEqual([3]);
  // No `from`: the link goes to the YouTube home page.
  await expect(page.getByTestId('return-link')).toHaveAttribute('href', `${YT}/`);
});

test('raising the daily limit on the options page while blocked unblocks immediately', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  await blockNow(serviceWorker);
  const blocked = await open(context, `${YT}/watch?v=later`);
  await expect(blocked).toHaveURL(blockedPage(extensionId));

  const options = await context.newPage();
  await options.goto(`chrome-extension://${extensionId}/options.html`);
  const reply = await options.evaluate(
    (m) => (globalThis as unknown as { chrome: ChromeApi }).chrome.runtime.sendMessage(m),
    { type: 'saveSettings', settings: { limits: { dailyLimitMs: 2 * M } } },
  );
  expect(reply).toMatchObject({ ok: true, value: { ok: true, status: { phase: 'ok' } } });

  await expect.poll(() => ruleIds(serviceWorker)).toEqual([3]);
  await expect(blocked.getByTestId('available')).toBeVisible();
  await go(blocked, `${YT}/watch?v=later`);
  await expect(blocked).toHaveURL(`${YT}/watch?v=later`);
});

/** Whether the page's content script answers a dev-bridge `status` command within 1.5 s. */
async function bridgeAnswers(page: Page): Promise<boolean> {
  return Promise.race([bridge(page, { cmd: 'status' }).then((r) => r.ok), page.waitForTimeout(1_500).then(() => false)]);
}

/** Lets the stored block expire WITHOUT any evaluation (as while the extension is being reloaded). */
async function expireSilently(sw: Worker, byMs: number): Promise<void> {
  await sw.evaluate(async (ms) => {
    const { chrome } = globalThis as unknown as { chrome: ChromeApi };
    const { devClockOffsetMs } = (await chrome.storage.local.get('devClockOffsetMs')) as { devClockOffsetMs?: number };
    await chrome.storage.local.set({ devClockOffsetMs: (devClockOffsetMs ?? 0) + ms });
  }, byMs);
}

test('a block that expired while nothing evaluated: a fresh worker never leaves a YouTube tab on the blocked page', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  test.setTimeout(60_000);
  // The real-Chrome report: blocked (cooldown), the cooldown expired, the extension was reloaded (new worker,
  // storage.session cleared). The redirect rule (dynamic rules survive a reload) was still installed.
  await setLimits(serviceWorker, { sessionLimitMs: 10 * S, cooldownMs: 30 * S, dailyLimitMs: 10 * M });
  expect((await setUsage(serviceWorker, { sessionUsedMs: 10 * S })).phase).toBe('blocked');
  await expect.poll(() => ruleIds(serviceWorker)).toEqual([1]);
  await expireSilently(serviceWorker, 31 * S);
  await serviceWorker.evaluate(() => (globalThis as unknown as { chrome: ChromeApi }).chrome.storage.session.clear());
  expect(await ruleIds(serviceWorker)).toEqual([1]); // stale: nothing has evaluated since

  // The worker is gone (reload) and the tab loads YouTube before any evaluation removed the rule.
  const page = await context.newPage();
  const landed: string[] = [];
  page.on('framenavigated', (f) => {
    if (f === page.mainFrame()) landed.push(f.url());
  });
  const sw = await restartWorker(context, extensionId, () => go(page, `${YT}/results?search_query=chess`));

  // The fresh check sends it straight back: it ends on YouTube and stays there.
  await expect(page).toHaveURL(`${YT}/results?search_query=chess`, { timeout: 10_000 });
  await expect.poll(() => ruleIds(sw)).toEqual([3]);
  await page.waitForTimeout(4_000);
  expect(page.url()).toBe(`${YT}/results?search_query=chess`);
  expect((await getState(sw)).status.phase).toBe('ok');
  // Any stop on the blocked page carried ?from= (never a bare blocked.html).
  for (const url of landed.filter((u) => u.startsWith(`chrome-extension://${extensionId}/`))) {
    expect(url).toContain('blocked.html?from=https://www.youtube.com/results?search_query=chess');
  }

  // Another YouTube tab opened now and a reload of this one stay put (the rule is gone).
  const other = await open(context, `${YT}/watch?v=after`);
  await page.reload();
  await page.waitForTimeout(3_000);
  expect(other.url()).toBe(`${YT}/watch?v=after`);
  expect(page.url()).toBe(`${YT}/results?search_query=chess`);
});

test('a block push that arrives after the block was lifted moves no tab', async ({ context, serviceWorker }) => {
  const page = await open(context, `${YT}/watch?v=a`);
  await expect.poll(() => visibleTabCount(serviceWorker)).toBe(1);
  // Blocked and unblocked again before the queued block push and the sweep run.
  await setLimits(serviceWorker, { dailyLimitMs: M });
  await Promise.all([setUsage(serviceWorker, { dailyUsedMs: M }), setLimits(serviceWorker, { dailyLimitMs: 10 * M })]);
  expect((await getState(serviceWorker)).status.phase).toBe('ok');
  await page.waitForTimeout(4_000); // past SWEEP_DELAY_MS
  expect(page.url()).toBe(`${YT}/watch?v=a`);
});

test('while blocked, Google sign-in through accounts.youtube.com keeps working (never blocked or counted)', async ({
  context,
  serviceWorker,
}) => {
  await blockNow(serviceWorker);
  const setSid = 'https://accounts.youtube.com/accounts/SetSID?continue=https://mail.google.com/';
  const page = await open(context, setSid);
  await expect(page.locator('#accounts-ok')).toBeVisible();
  expect(page.url()).toBe(setSid);
  // Also when the sign-in flow is reached from another site, and after the sweep and guard had their chance.
  await go(page, HOST_URL);
  await go(page, setSid);
  await page.waitForTimeout(3_000);
  expect(page.url()).toBe(setSid);
  // studio.youtube.com can play videos: it stays blocked.
  const studio = await open(context, 'https://studio.youtube.com/');
  await expect(studio).toHaveURL(/blocked\.html\?from=https:\/\/studio\.youtube\.com\//);
});

test('accounts.youtube.com is never counted and has no content script; a top-level nocookie player is counted', async ({
  context,
  serviceWorker,
}) => {
  const accounts = await open(context, 'https://accounts.youtube.com/accounts/SetSID');
  await accounts.waitForTimeout(2_500);
  expect(await visibleTabCount(serviceWorker)).toBe(0);
  // No content script there: the dev bridge (part of it) never answers.
  expect(await bridgeAnswers(accounts)).toBe(false);
  const player = await open(context, 'https://www.youtube-nocookie.com/embed/top');
  await expect.poll(() => visibleTabCount(serviceWorker)).toBe(1);
  expect(await bridgeAnswers(player)).toBe(true);
  await player.waitForTimeout(1_500); // the Shorts check runs every second: a nocookie path is never a Short
  expect(player.url()).toBe('https://www.youtube-nocookie.com/embed/top');
});

test('a site framing the blocked page learns nothing (no status, no bounce, same load count blocked or not)', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  const framedUrl = `${HOST_URL}frame?src=${encodeURIComponent(`chrome-extension://${extensionId}/blocked.html?from=https://www.youtube.com/watch?v=x`)}`;
  const page = await open(context, framedUrl);
  await page.waitForTimeout(2_500);
  const loadsOk = await page.evaluate(() => (window as unknown as { loads: number }).loads);
  const frame = page.frameLocator('#f');
  await expect(frame.getByTestId('framed')).toHaveText('AntiBrainRot');
  await expect(frame.getByTestId('used')).toHaveCount(0);

  await blockNow(serviceWorker);
  await page.reload();
  await page.waitForTimeout(2_500);
  expect(await page.evaluate(() => (window as unknown as { loads: number }).loads)).toBe(loadsOk);
  expect(loadsOk).toBe(1);
  await expect(frame.getByTestId('framed')).toHaveText('AntiBrainRot');
  expect(server.navigations).toEqual([]);
});

test('a malicious ?from= is never linked', async ({ context, serviceWorker, extensionId }) => {
  const page = await open(context, `chrome-extension://${extensionId}/blocked.html?from=${encodeURIComponent('javascript:alert(1)')}`);
  await expect(page.getByTestId('available')).toBeVisible();
  await expect(page.getByTestId('return-link')).toHaveAttribute('href', `${YT}/`);
  await go(page, `chrome-extension://${extensionId}/blocked.html?from=${encodeURIComponent('https://evil.example/')}`);
  await expect(page.getByTestId('return-link')).toHaveAttribute('href', `${YT}/`);
  expect((await getState(serviceWorker)).status.phase).toBe('ok');
});

test('the popup shows the block reason and end time', async ({ context, serviceWorker, extensionId }) => {
  await blockNow(serviceWorker);
  const popup = await open(context, `chrome-extension://${extensionId}/popup.html`);
  await expect(popup.getByTestId('phase')).toHaveText('Blocked until 00:00 tomorrow');
  await expect(popup.getByTestId('reason')).toHaveText('Daily YouTube budget used');
  // Status only: no inputs and no buttons (no "more time", no way to the settings).
  await expect(popup.locator('input, select, textarea')).toHaveCount(0);
  await expect(popup.locator('button')).toHaveCount(0);
});
