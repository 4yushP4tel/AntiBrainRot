// A YouTube page whose own scripts fight the block: they cancel every navigation off the site (Navigation
// API) and play a video inside a closed shadow root. The background moves (and mutes) a blocked tab that
// keeps sending heartbeats, and the content script silences shadow-root media while blocked.
import { expect, test, type ChromeApi } from './fixtures';
import { getState, resetState, setLimits, setUsage } from './helpers/sw';
import { serveYouTube } from './helpers/youtube';

const YT = 'https://www.youtube.com';
const M = 60_000;

declare global {
  interface Window {
    abrCancelled?: string[];
    abrShadowVideo?: HTMLVideoElement;
  }
}

test.beforeEach(async ({ context, serviceWorker }) => {
  await serveYouTube(context);
  await resetState(serviceWorker);
});

test('a page that cancels the content-script redirect is still moved to the blocked page by the background', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  const page = await context.newPage();
  await page.goto(`${YT}/watch?v=a`);
  await expect.poll(async () => Object.keys((await getState(serviceWorker)).usage.visibleTabs).length).toBe(1);
  await page.evaluate(() => {
    window.abrCancelled = [];
    const nav = (window as unknown as { navigation: EventTarget }).navigation;
    nav.addEventListener('navigate', (event) => {
      const e = event as Event & { destination: { url: string }; cancelable: boolean };
      if (!e.destination.url.startsWith('https://www.youtube.com') && e.cancelable) {
        window.abrCancelled?.push(e.destination.url);
        e.preventDefault();
      }
    });
  });
  await setLimits(serviceWorker, { dailyLimitMs: M });
  await setUsage(serviceWorker, { dailyUsedMs: M });
  await expect(page).toHaveURL(new RegExp(`^chrome-extension://${extensionId}/blocked\\.html`), { timeout: 15_000 });
});

test('a page that stays ("Leave site?" answered with Stay) is muted while blocked and unmuted when the block ends', async ({
  context,
  serviceWorker,
}) => {
  const page = await context.newPage();
  const dialogs: string[] = [];
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.type());
    void dialog.dismiss(); // "Stay on page"
  });
  await page.goto(`${YT}/watch?v=a`);
  await expect.poll(async () => Object.keys((await getState(serviceWorker)).usage.visibleTabs).length).toBe(1);
  await page.evaluate(() => {
    const nav = (window as unknown as { navigation: EventTarget }).navigation;
    nav.addEventListener('navigate', (event) => {
      const e = event as Event & { destination: { url: string }; cancelable: boolean };
      if (!e.destination.url.startsWith('https://www.youtube.com') && e.cancelable) e.preventDefault();
    });
    addEventListener('beforeunload', (e) => e.preventDefault());
  });
  await page.mouse.click(5, 5); // a "Leave site?" prompt needs a user gesture on the page first
  const muted = () =>
    serviceWorker.evaluate(async () => {
      const { chrome } = globalThis as unknown as { chrome: ChromeApi };
      const [tab] = await chrome.tabs.query({ url: '*://www.youtube.com/*' });
      return tab ? `${tab.mutedInfo?.muted}:${tab.mutedInfo?.reason ?? ''}` : 'gone';
    });
  await setLimits(serviceWorker, { dailyLimitMs: M });
  await setUsage(serviceWorker, { dailyUsedMs: M });
  await expect.poll(muted, { timeout: 15_000 }).toBe('true:extension');
  expect(dialogs).toContain('beforeunload');
  await setLimits(serviceWorker, { dailyLimitMs: 10 * M });
  await expect.poll(muted, { timeout: 15_000 }).toBe('false:extension');
});

test('when the block lands, a video in a closed shadow root is paused', async ({ context, serviceWorker }) => {
  const page = await context.newPage();
  const logs: string[] = [];
  page.on('console', (msg) => logs.push(msg.text()));
  await page.goto(`${YT}/watch?v=a`);
  await expect.poll(async () => Object.keys((await getState(serviceWorker)).usage.visibleTabs).length).toBe(1);
  // Keep the page here (cancel every navigation the page itself starts) to observe the content script.
  await page.evaluate(async () => {
    const nav = (window as unknown as { navigation: EventTarget }).navigation;
    nav.addEventListener('navigate', (event) => {
      const e = event as Event & { destination: { url: string }; cancelable: boolean };
      if (!e.destination.url.startsWith('https://www.youtube.com') && e.cancelable) e.preventDefault();
    });
    const canvas = document.createElement('canvas');
    canvas.width = 32;
    canvas.height = 18;
    const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
    setInterval(() => {
      ctx.fillStyle = `hsl(${Date.now() % 360} 80% 50%)`;
      ctx.fillRect(0, 0, 32, 18);
    }, 50);
    const host = document.createElement('div');
    document.body.append(host);
    const root = host.attachShadow({ mode: 'closed' });
    const video = document.createElement('video');
    video.muted = true;
    video.srcObject = canvas.captureStream(20);
    root.append(video);
    window.abrShadowVideo = video;
    await video.play();
    // Logged from the page itself, so it is seen even if the background moves the tab right after.
    video.addEventListener('pause', () => console.log('abr-shadow-paused'));
  });
  expect(await page.evaluate(() => window.abrShadowVideo?.paused)).toBe(false);
  await setLimits(serviceWorker, { dailyLimitMs: M });
  await setUsage(serviceWorker, { dailyUsedMs: M });
  // The content script pauses it (the background then also moves the tab; the periodic re-pause is unit-tested).
  await expect.poll(() => logs.includes('abr-shadow-paused'), { timeout: 10_000 }).toBe(true);
});
