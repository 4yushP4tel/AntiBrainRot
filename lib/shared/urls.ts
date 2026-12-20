// URL helpers shared by the background and the pages. Pure.

/** Match patterns of the pages the content script runs on (and that are counted). */
export const YOUTUBE_TAB_PATTERNS: readonly string[] = Object.freeze(['*://*.youtube.com/*']);

/** Whether `url` is an http(s) page on youtube.com or one of its subdomains. */
export function isYouTubeUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const { protocol, hostname } = new URL(url);
    return (protocol === 'https:' || protocol === 'http:') && (hostname === 'youtube.com' || hostname.endsWith('.youtube.com'));
  } catch {
    return false;
  }
}

/** Whether `url` is exactly the extension page `pagePath` (e.g. `/options.html`) of extension `extensionId`. */
export function isExtensionPage(url: string | undefined, extensionId: string, pagePath: string): boolean {
  if (!url || !extensionId) return false;
  try {
    const u = new URL(url);
    return u.protocol === 'chrome-extension:' && u.hostname === extensionId && u.pathname === pagePath;
  } catch {
    return false;
  }
}
