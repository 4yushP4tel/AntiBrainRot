import { expect, test } from './fixtures';
import { dynamicRules, serveYouTube, setHideSettings } from './helpers/youtube';

const YT = 'https://www.youtube.com';
const SHORTS_RULE = {
  id: 3,
  priority: 1,
  action: { type: 'redirect', redirect: { regexSubstitution: 'https://www.youtube.com/watch?v=\\2' } },
  condition: { regexFilter: '^https://(www|m)\\.youtube\\.com/shorts/([\\w-]+)', resourceTypes: ['main_frame'] },
};

test('the Shorts redirect rule is installed by default and follows the setting', async ({ serviceWorker }) => {
  await expect.poll(() => dynamicRules(serviceWorker)).toEqual([SHORTS_RULE]);

  await setHideSettings(serviceWorker, { shorts: false });
  await expect.poll(() => dynamicRules(serviceWorker)).toEqual([]);

  await setHideSettings(serviceWorker, { shorts: true });
  await expect.poll(() => dynamicRules(serviceWorker)).toEqual([SHORTS_RULE]);
});

test('a /shorts/<id> page load is redirected to /watch?v=<id> by DNR', async ({ context, serviceWorker }) => {
  const server = await serveYouTube(context);
  await expect.poll(() => dynamicRules(serviceWorker)).toHaveLength(1);

  const page = await context.newPage();
  await page.goto(`${YT}/shorts/abc_-1`);
  await expect(page).toHaveURL(`${YT}/watch?v=abc_-1`);
  // DNR redirected before the request reached the (fake) server, so no Shorts page was ever loaded.
  expect(server.navigations).toEqual([`${YT}/watch?v=abc_-1`]);
});

test('an in-page (SPA) navigation to /shorts/<id> is redirected by the content script', async ({ context }) => {
  await serveYouTube(context);
  const page = await context.newPage();
  await page.goto(`${YT}/`);

  await page.evaluate(() => history.pushState({}, '', '/shorts/xyz'));
  await expect(page).toHaveURL(`${YT}/watch?v=xyz`);
});

test('with Shorts allowed nothing is redirected; switching hiding back on redirects the open Short', async ({
  context,
  serviceWorker,
}) => {
  const server = await serveYouTube(context);
  // Wait for the first evaluation's rules first: on a fresh profile "no rules yet" also looks like [].
  await expect.poll(() => dynamicRules(serviceWorker)).toEqual([SHORTS_RULE]);
  await setHideSettings(serviceWorker, { shorts: false });
  await expect.poll(() => dynamicRules(serviceWorker)).toEqual([]);

  const page = await context.newPage();
  await page.goto(`${YT}/shorts/abc`);
  await expect(page.locator('#shorts-player')).toBeVisible();
  await page.evaluate(() => history.pushState({}, '', '/shorts/def'));
  await page.waitForTimeout(1_500); // longer than the content script's 1 s poll
  await expect(page).toHaveURL(`${YT}/shorts/def`);
  expect(server.navigations).toEqual([`${YT}/shorts/abc`]);

  await setHideSettings(serviceWorker, { shorts: true });
  await expect(page).toHaveURL(`${YT}/watch?v=def`);
});
