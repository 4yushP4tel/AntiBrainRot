// Redirects YouTube Shorts (`/shorts/<id>`) to the normal watch page (`/watch?v=<id>`) inside the page.
// Full page loads are already redirected by the background's DNR rule; this catches YouTube's SPA
// navigations (which never hit the network as a main_frame request).

const SHORTS_PATH = /^\/shorts\/([\w-]+)\/?$/;

/** Fallback pathname check for navigations no event reported. */
export const SHORTS_POLL_MS = 1_000;

/** The video id of a `/shorts/<id>` path, or null. */
export function shortsIdFromPath(pathname: string): string | null {
  return SHORTS_PATH.exec(pathname)?.[1] ?? null;
}

/** The same-origin watch URL a Shorts URL should go to, or null when `href` is not a Shorts URL. */
export function watchUrlForShorts(href: string): string | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  // Only on YouTube itself (the content script also runs on youtube-nocookie.com players).
  const { hostname } = url;
  if (hostname !== 'youtube.com' && !hostname.endsWith('.youtube.com')) return null;
  const id = shortsIdFromPath(url.pathname);
  return id ? `${url.origin}/watch?v=${id}` : null;
}

export interface ShortsRedirectOptions {
  /** Whether Shorts hiding is currently on (read on every check, so toggles apply at once). */
  isEnabled: () => boolean;
  /** Test seam; defaults to `window`. */
  win?: Window;
}

/**
 * Starts watching for Shorts URLs. Checks immediately, on YouTube's `yt-navigate-finish`, after every
 * Navigation API `navigate` event (if available), on `pageshow` (bfcache) and every second as a fallback.
 * Returns `{ check, stop }`; call `check()` after the setting changes.
 */
export function startShortsRedirect({ isEnabled, win = window }: ShortsRedirectOptions) {
  let redirecting = false;

  const check = () => {
    if (redirecting || !isEnabled()) return;
    const target = watchUrlForShorts(win.location.href);
    if (!target) return;
    redirecting = true;
    win.location.replace(target);
  };
  // The navigate event fires before the URL changes; look once the navigation has been committed.
  const checkSoon = () => win.setTimeout(check, 0);

  // Restored from the back/forward cache: a redirect started before may never have completed.
  const onPageShow = () => {
    redirecting = false;
    check();
  };

  const doc = win.document;
  doc.addEventListener('yt-navigate-finish', check);
  win.addEventListener('pageshow', onPageShow);
  const navigation = 'navigation' in win ? win.navigation : undefined;
  navigation?.addEventListener('navigate', checkSoon);
  const poll = win.setInterval(check, SHORTS_POLL_MS);
  check();

  return {
    check,
    stop() {
      doc.removeEventListener('yt-navigate-finish', check);
      win.removeEventListener('pageshow', onPageShow);
      navigation?.removeEventListener('navigate', checkSoon);
      win.clearInterval(poll);
    },
  };
}
