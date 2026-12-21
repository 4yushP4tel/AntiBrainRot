// URL helpers shared by the background and the pages. Pure.

/**
 * Hosts on a YouTube domain that are never blocked or counted: `accounts.youtube.com` serves no videos and
 * Google's sign-in flows (Gmail, Drive, ...) redirect through it, so blocking it would break signing in to
 * Google while YouTube is blocked. (studio.youtube.com stays blocked: it can play videos.)
 */
export const EXEMPT_HOSTS: readonly string[] = Object.freeze(['accounts.youtube.com']);

const onDomain = (hostname: string, domain: string) => hostname === domain || hostname.endsWith(`.${domain}`);
const isExemptHost = (hostname: string) => EXEMPT_HOSTS.some((h) => onDomain(hostname, h));

/**
 * Match patterns of the pages the content script runs on and that are counted: YouTube itself and a
 * youtube-nocookie.com player opened as a tab of its own (top frame only; embeds inside other sites are
 * never counted). Keep in sync with `matches` in entrypoints/youtube.content/index.ts.
 */
export const YOUTUBE_TAB_PATTERNS: readonly string[] = Object.freeze(['*://*.youtube.com/*', '*://*.youtube-nocookie.com/*']);
/** Pages the content script never runs on (`EXEMPT_HOSTS`; keep in sync with its `excludeMatches`). */
export const EXEMPT_TAB_PATTERNS: readonly string[] = Object.freeze(EXEMPT_HOSTS.map((h) => `*://${h}/*`));

/** Whether `url` is a counted page: http(s) on youtube.com or youtube-nocookie.com (any subdomain), not exempt. */
export function isCountedUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const { protocol, hostname } = new URL(url);
    if ((protocol !== 'https:' && protocol !== 'http:') || isExemptHost(hostname)) return false;
    return onDomain(hostname, 'youtube.com') || onDomain(hostname, 'youtube-nocookie.com');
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

/** Whether `url` is an http(s) URL on one of `BLOCKED_DOMAINS` (or a subdomain of one), not an exempt host. */
export function isBlockableUrl(url: string | undefined | null): boolean {
  if (!url) return false;
  try {
    const { protocol, hostname } = new URL(url);
    if ((protocol !== 'https:' && protocol !== 'http:') || isExemptHost(hostname)) return false;
    return BLOCKED_DOMAINS.some((d) => onDomain(hostname, d));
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
