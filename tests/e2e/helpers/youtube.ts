import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BrowserContext, Page, Worker } from '@playwright/test';
import type { ChromeApi } from '../fixtures';
import { DEFAULT_SETTINGS, SETTINGS_STORAGE_KEY } from '../../../lib/core/settings';
import type { HideSettings, Settings } from '../../../types/settings';

const PAGES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'pages');
const COMMON_CSS = fs.readFileSync(path.join(PAGES_DIR, '_common.css'), 'utf8');

/** 16×9 grey PNG served for every i.ytimg.com / yt3 image request. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAJCAIAAAC0SDtlAAAAEUlEQVR4nGNoIBEwjGoYFBoAGJ/YAfh07lQAAAAASUVORK5CYII=',
  'base64',
);

function fixtureFor(pathname: string): string {
  if (pathname === '/') return 'home.html';
  if (pathname === '/results') return 'search.html';
  if (pathname === '/watch') return 'watch.html';
  if (pathname.startsWith('/shorts/')) return 'shorts.html';
  if (pathname.startsWith('/@')) return 'channel.html';
  return 'home.html';
}

export interface YouTubeServer {
  /** Every main-frame navigation URL the fake YouTube server received, in order. */
  navigations: string[];
}

/**
 * Serves the HTML fixtures at real YouTube URLs (so the content script matches) and a placeholder image
 * for thumbnail/avatar hosts. Any other request is aborted: tests never touch the network.
 */
export async function serveYouTube(context: BrowserContext): Promise<YouTubeServer> {
  const server: YouTubeServer = { navigations: [] };
  await context.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.hostname === 'www.youtube.com' || url.hostname === 'm.youtube.com') {
      if (request.isNavigationRequest()) server.navigations.push(url.href);
      const html = fs.readFileSync(path.join(PAGES_DIR, fixtureFor(url.pathname)), 'utf8');
      await route.fulfill({ contentType: 'text/html; charset=utf-8', body: html.replace('/*COMMON*/', COMMON_CSS) });
    } else if (/(^|\.)ytimg\.com$|^yt3\.(ggpht|googleusercontent)\.com$/.test(url.hostname)) {
      await route.fulfill({ contentType: 'image/png', body: PNG });
    } else if (url.protocol === 'chrome-extension:') {
      await route.continue();
    } else {
      await route.abort();
    }
  });
  return server;
}

/** Writes settings with the given hide flags (everything else default) as the background would. */
export async function setHideSettings(serviceWorker: Worker, hide: Partial<HideSettings>): Promise<void> {
  const settings: Settings = {
    ...structuredClone(DEFAULT_SETTINGS) as Settings,
    hide: { ...DEFAULT_SETTINGS.hide, ...hide },
  };
  await serviceWorker.evaluate(
    async ([key, value]) => {
      const { chrome } = globalThis as unknown as { chrome: ChromeApi };
      await chrome.storage.local.set({ [key]: value });
    },
    [SETTINGS_STORAGE_KEY, settings] as const,
  );
}

/** The current dynamic DNR rules of the extension. */
export function dynamicRules(serviceWorker: Worker) {
  return serviceWorker.evaluate(() => {
    const { chrome } = globalThis as unknown as { chrome: ChromeApi };
    return chrome.declarativeNetRequest.getDynamicRules();
  });
}

/** `data-abr-off` on <html> (null when absent). */
export function offAttr(page: Page) {
  return page.evaluate(() => document.documentElement.getAttribute('data-abr-off'));
}
