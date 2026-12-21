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

/** Registrable domains that are blocked while a limit is active (each with all of its subdomains). */
export const BLOCKED_DOMAINS: readonly string[] = Object.freeze(['youtube.com', 'youtu.be', 'youtube-nocookie.com']);

/** Match patterns of every tab that must leave while blocked (the extension's three host permissions). */
export const BLOCKABLE_TAB_PATTERNS: readonly string[] = Object.freeze([
  '*://*.youtube.com/*',
  '*://youtu.be/*',
  '*://*.youtube-nocookie.com/*',
]);

/** Whether `url` is an http(s) URL on one of `BLOCKED_DOMAINS` (or a subdomain of one). */
export function isBlockableUrl(url: string | undefined | null): boolean {
  if (!url) return false;
  try {
    const { protocol, hostname } = new URL(url);
    if (protocol !== 'https:' && protocol !== 'http:') return false;
    return BLOCKED_DOMAINS.some((d) => hostname === d || hostname.endsWith(`.${d}`));
  } catch {
    return false;
  }
}

/** The blocked page URL, remembering where the tab came from (`?from=`) when that was a blockable URL. */
export function blockedPageUrl(blockedUrl: string, from?: string | null): string {
  return isBlockableUrl(from) ? `${blockedUrl}?from=${encodeURIComponent(from as string)}` : blockedUrl;
}

/** Prefix of the blocked page's query when the DNR rule put the original URL there unencoded. */
const RAW_FROM = /^\?from=(https?:\/\/.*)$/i;

/**
 * The URL the blocked page may link back to: `?from=` of `search`, only when it is an http(s) URL on a
 * blocked domain (never `javascript:`, another site, or anything malformed). Null otherwise. Two forms:
 * percent-encoded (`blockedPageUrl`: content script and `tabs.update`) and raw (the DNR redirect's
 * `?from=\0`, where everything after `?from=` is the URL, its own `&` and `?` included).
 */
export function returnUrlFromSearch(search: string): string | null {
  const raw = RAW_FROM.exec(search)?.[1];
  const from = raw ?? new URLSearchParams(search).get('from');
  if (!from || !isBlockableUrl(from)) return null;
  return new URL(from).href;
}
