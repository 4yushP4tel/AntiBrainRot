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
  if (pathname.startsWith('/embed/')) return 'embed.html';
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
  /** Every embed (`/embed/...`) request on youtube.com / youtube-nocookie.com, in order. */
  embeds: string[];
}

/** The fake third-party site (links to YouTube and two embeds), served at https://example.com/. */
export const HOST_URL = 'https://example.com/';

/**
 * Serves the HTML fixtures at real YouTube URLs (so the content script matches) and a placeholder image
 * for thumbnail/avatar hosts. Any other request is aborted: tests never touch the network.
 */
export async function serveYouTube(context: BrowserContext): Promise<YouTubeServer> {
  const server: YouTubeServer = { navigations: [], embeds: [] };
  await context.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const host = url.hostname;
    if (/^(www\.|m\.|music\.)?youtube(-nocookie)?\.com$/.test(host) && url.pathname.startsWith('/embed/')) {
      server.embeds.push(url.href);
      await route.fulfill({ contentType: 'text/html; charset=utf-8', body: fs.readFileSync(path.join(PAGES_DIR, 'embed.html'), 'utf8') });
    } else if (host === 'youtu.be') {
      if (request.isNavigationRequest()) server.navigations.push(url.href);
      await route.fulfill({ status: 301, headers: { location: `https://www.youtube.com/watch?v=${url.pathname.slice(1)}` } });
    } else if (host === 'accounts.youtube.com') {
      // Google sign-in hops through accounts.youtube.com (never blocked or counted).
      if (request.isNavigationRequest()) server.navigations.push(url.href);
      await route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><title>Sign in</title><p id="accounts-ok">accounts</p>' });
    } else if (host === 'example.com' && url.pathname === '/frame') {
      // A site that frames the blocked page and counts its load events (blocked-state probe).
      const target = url.searchParams.get('src') ?? '';
      await route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><script>window.loads = 0</script><iframe id="f" onload="window.loads++" src="${target.replace(/"/g, '&quot;')}"></iframe>`,
      });
    } else if (host === 'example.com') {
      await route.fulfill({ contentType: 'text/html; charset=utf-8', body: fs.readFileSync(path.join(PAGES_DIR, 'host.html'), 'utf8') });
    } else if (host === 'www.youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com' || host === 'studio.youtube.com') {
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

interface CdpNode {
  nodeType: number;
  nodeName: string;
  nodeValue?: string;
  attributes?: string[];
  children?: CdpNode[];
  shadowRoots?: (CdpNode & { shadowRootType?: string })[];
}

/**
 * Text of the warning toast, read through the DevTools protocol (which, unlike the page and Playwright
 * locators, can see into a CLOSED shadow root). Null when no toast is shown. `mode` is the shadow root type.
 */
export async function readToast(page: Page): Promise<{ text: string; mode: string | undefined } | null> {
  const cdp = await page.context().newCDPSession(page);
  try {
    const { root } = (await cdp.send('DOM.getDocument', { depth: -1, pierce: true })) as { root: CdpNode };
    const find = (node: CdpNode): CdpNode | null => {
      if (node.attributes?.includes('data-abr-toast')) return node;
      for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? [])]) {
        const hit = find(child);
        if (hit) return hit;
      }
      return null;
    };
    const host = find(root);
    if (!host) return null;
    const texts: string[] = [];
    const collect = (node: CdpNode) => {
      if (node.nodeName === 'STYLE') return;
      if (node.nodeType === 3 && node.nodeValue?.trim()) texts.push(node.nodeValue.trim());
      for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? [])]) collect(child);
    };
    collect(host);
    return { text: texts.join(' '), mode: host.shadowRoots?.[0]?.shadowRootType };
  } finally {
    await cdp.detach();
  }
}

/** Runs a dev-bridge command from the page's main world (as DevTools / Claude in Chrome would). */
export function bridge(page: Page, data: Record<string, unknown>): Promise<{ ok: boolean; value?: unknown; error?: string }> {
  return page.evaluate(
    (d) =>
      new Promise<{ ok: boolean; value?: unknown; error?: string }>((resolve) => {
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
}

/**
 * Where the toast host is on screen (null when there is none): its box, the viewport size and whether it
 * is in the top layer. The host itself is the fixed box, so its rect IS the toast as rendered.
 */
export function toastBox(page: Page) {
  return page.evaluate(() => {
    const host = document.querySelector('[data-abr-toast]');
    if (!host) return null;
    const r = host.getBoundingClientRect();
    const css = getComputedStyle(host);
    return {
      x: r.x,
      y: r.y,
      width: r.width,
      height: r.height,
      viewport: { width: innerWidth, height: innerHeight },
      position: css.position,
      zIndex: css.zIndex,
      topLayer: host.matches(':popover-open'),
    };
  });
}
