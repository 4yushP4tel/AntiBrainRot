import type { Locator } from '@playwright/test';
import { expect, test } from './fixtures';
import { offAttr, serveYouTube, setHideSettings } from './helpers/youtube';

const YT = 'https://www.youtube.com';

async function expectThumbHidden(img: Locator, box: Locator) {
  await expect(img).toHaveCSS('visibility', 'hidden');
  // Layout is kept: the thumbnail box still has its full size.
  const size = await box.boundingBox();
  expect(size?.width).toBeGreaterThan(100);
  expect(size?.height).toBeGreaterThan(50);
}

test.beforeEach(async ({ context }) => {
  await serveYouTube(context);
});

test('home: feed replaced by an empty state, Shorts nav hidden, search still works', async ({ context }) => {
  const page = await context.newPage();
  await page.goto(`${YT}/`);

  await expect(page.locator('#home-grid')).toBeHidden();
  const emptyState = await page
    .locator('#home-browse')
    .evaluate((el) => getComputedStyle(el, '::before').content);
  expect(emptyState).toContain('Home feed hidden by AntiBrainRot');
  await expect(page.locator('#hover-preview')).toBeHidden();
  await expect(page.locator('#mini-shorts')).toBeHidden();
  await expect(page.locator('#guide-shorts')).toBeHidden();
  await expect(page.locator('#mini-home')).toBeVisible();
  await expect(page.locator('#guide-home')).toBeVisible();

  await page.locator('#search-input').fill('cats');
  await page.locator('#search-button').click();
  await expect(page).toHaveURL(`${YT}/results?search_query=cats`);
});

test('home: with the home feed allowed, thumbnails and Shorts stay hidden; toggling thumbnails applies live', async ({
  context,
  serviceWorker,
}) => {
  await setHideSettings(serviceWorker, { homeFeed: false });
  const page = await context.newPage();
  await page.goto(`${YT}/`);

  await expect.poll(() => offAttr(page)).toBe('home');
  await expect(page.locator('#home-grid')).toBeVisible();
  const firstItem = page.locator('ytd-rich-item-renderer').first();
  await expectThumbHidden(firstItem.locator('img'), firstItem.locator('yt-thumbnail-view-model'));
  await expect(page.locator('ytd-rich-item-renderer').nth(1).locator('img')).toHaveCSS('visibility', 'hidden');
  await expect(firstItem.locator('.title')).toBeVisible();
  await expect(firstItem.locator('.duration')).toBeVisible();
  await expect(page.locator('#home-shorts-section')).toBeHidden();

  await setHideSettings(serviceWorker, { homeFeed: false, thumbnails: false });
  await expect.poll(() => offAttr(page)).toBe('thumbs home');
  await expect(firstItem.locator('img')).toHaveCSS('visibility', 'visible');
  await expect(page.locator('#home-shorts-section')).toBeHidden();

  await setHideSettings(serviceWorker, { homeFeed: false, thumbnails: false, shorts: false });
  await expect(page.locator('#home-shorts-section')).toBeVisible();
  await expect(page.locator('#mini-shorts')).toBeVisible();
});

test('search: thumbnails hidden with layout kept, titles/durations/avatars visible, Shorts hidden, links clickable', async ({
  context,
}) => {
  const page = await context.newPage();
  await page.goto(`${YT}/results?search_query=cats`);

  const result1 = page.locator('#result1');
  await expectThumbHidden(result1.locator('img').first(), page.locator('#result1-thumb'));
  await expect(page.locator('#result2 img')).toHaveCSS('visibility', 'hidden'); // i9.ytimg.com an_webp
  await expect(result1.locator('#video-title')).toBeVisible();
  await expect(page.locator('#result1-duration')).toBeVisible();
  await expect(page.locator('#result1-avatar')).toHaveCSS('visibility', 'visible');
  await expect(page.locator('#result1-channel')).toBeVisible();

  await expect(page.locator('#search-shorts-shelf')).toBeHidden();
  await expect(page.locator('ytm-shorts-lockup-view-model').first()).toBeHidden();
  await expect(page.locator('#result-short')).toBeHidden();

  await page.locator('#result1-thumb a#thumbnail').click();
  await expect(page).toHaveURL(`${YT}/watch?v=search1`);
});

test('watch: related sidebar and end screens hidden, playlist kept; toggles apply live', async ({
  context,
  serviceWorker,
}) => {
  const page = await context.newPage();
  await page.goto(`${YT}/watch?v=watch1`);

  await expect(page.locator('#related')).toBeHidden();
  await expect(page.locator('#related-results')).toBeHidden();
  for (const id of ['#endscreen', '#fullscreen-grid', '#ce-card']) await expect(page.locator(id)).toBeHidden();
  await expect(page.locator('#poster')).toHaveCSS('background-image', 'none');
  await expect(page.locator('#watch-title')).toBeVisible();
  await expect(page.locator('#playlist')).toBeVisible();
  await expect(page.locator('#playlist-title')).toBeVisible();
  await expectThumbHidden(page.locator('#playlist-thumb img'), page.locator('#playlist-thumb'));

  await setHideSettings(serviceWorker, { related: false });
  await expect(page.locator('#related-results')).toBeVisible();
  await expect(page.locator('#endscreen')).toBeVisible();
  await expect(page.locator('#related-results img').first()).toHaveCSS('visibility', 'hidden');
  await expect(page.locator('#wall-still')).toHaveCSS('background-image', 'none');

  await setHideSettings(serviceWorker, { related: false, thumbnails: false });
  await expect(page.locator('#related-results img').first()).toHaveCSS('visibility', 'visible');
  await expect(page.locator('#poster')).toHaveCSS('background-image', /i\.ytimg\.com\/vi\/watch1/);
  await expect(page.locator('#wall-still')).toHaveCSS('background-image', /i\.ytimg\.com\/vi\/wall1/);

  await setHideSettings(serviceWorker, {});
  await expect(page.locator('#related-results')).toBeHidden();
  await expect(page.locator('#poster')).toHaveCSS('background-image', 'none');
});

test('channel: video grid stays (only thumbnails hidden), Shorts hidden', async ({ context, serviceWorker }) => {
  const page = await context.newPage();
  await page.goto(`${YT}/@chan/videos`);

  await expect(page.locator('#channel-grid')).toBeVisible();
  await expectThumbHidden(page.locator('#channel-item1 img'), page.locator('#channel-item1 yt-thumbnail-view-model'));
  await expect(page.locator('#channel-title1')).toBeVisible();
  await expect(page.locator('#channel-avatar')).toHaveCSS('visibility', 'visible');
  await expect(page.locator('#channel-short-item')).toBeHidden();
  await expect(page.locator('#channel-reel-shelf')).toBeHidden();

  await setHideSettings(serviceWorker, { shorts: false });
  await expect(page.locator('#channel-reel-shelf')).toBeVisible();
  await expect(page.locator('#channel-short-item')).toBeVisible();
});

test('fails closed: opt-out tokens written by the page are reverted', async ({ context }) => {
  const page = await context.newPage();
  await page.goto(`${YT}/results?search_query=cats`);
  await expect(page.locator('#result1-thumb img')).toHaveCSS('visibility', 'hidden');

  await page.evaluate(() => document.documentElement.setAttribute('data-abr-off', 'thumbs shorts home related'));
  await expect.poll(() => offAttr(page)).toBeNull();
  await expect(page.locator('#result1-thumb img')).toHaveCSS('visibility', 'hidden');
  await expect(page.locator('#search-shorts-shelf')).toBeHidden();
});
