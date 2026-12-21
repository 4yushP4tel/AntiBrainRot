// Leaving a YouTube page when a limit is hit. `block()` pauses and mutes every <video>/<audio>, keeps
// pausing anything that starts playing afterwards (a capture listener on `window`, registered at
// document_start before any page listener, for the trusted `play` event of every media element), and
// replaces the page with the extension's blocked page (`?from=` remembers where the tab was).
//
// The content script calls `block()` for a `block` push and for any status (push or heartbeat reply) that
// says blocked, which also covers the start of a page and a page restored from the back/forward cache.

import { blockedPageUrl } from '@/lib/shared/urls';

type Listener = (event: Event) => void;

interface MediaLike {
  muted: boolean;
  pause(): void;
}

export interface BlockerEnv {
  doc: { querySelectorAll(selectors: string): Iterable<unknown> };
  win: {
    addEventListener(type: string, listener: Listener, options?: AddEventListenerOptions | boolean): void;
    removeEventListener(type: string, listener: Listener, options?: EventListenerOptions | boolean): void;
    location: { href: string; replace(url: string): void };
  };
}

export interface BlockerOptions {
  /** Absolute URL of the extension's `blocked.html`. */
  blockedUrl: string;
  env?: BlockerEnv;
}

export interface Blocker {
  block(): void;
  stop(): void;
  readonly blocked: boolean;
}

const CAPTURE = { capture: true } as const;

const isMedia = (value: unknown): value is MediaLike =>
  typeof value === 'object' && value !== null && typeof (value as MediaLike).pause === 'function' && 'muted' in value;

function silence(media: MediaLike): void {
  try {
    media.muted = true;
    media.pause();
  } catch {
    // A detached or broken element: nothing to stop.
  }
}

export function startBlocker({ blockedUrl, env }: BlockerOptions): Blocker {
  const { doc, win } = env ?? { doc: document, win: window as unknown as BlockerEnv['win'] };
  let blocked = false;
  let leaving = false;

  const onPlay: Listener = (event) => {
    if (blocked && isMedia(event.target)) silence(event.target);
  };

  // Restored from the back/forward cache: the earlier navigation away is over. Forget the block; the
  // `pageshow` heartbeat's reply blocks again if the limit is still active.
  const onPageShow: Listener = (event) => {
    if (!event.isTrusted || !(event as PageTransitionEvent).persisted) return;
    blocked = false;
    leaving = false;
  };

  function block(): void {
    blocked = true;
    for (const el of doc.querySelectorAll('video, audio')) if (isMedia(el)) silence(el);
    if (leaving) return;
    leaving = true;
    win.location.replace(blockedPageUrl(blockedUrl, win.location.href));
  }

  win.addEventListener('play', onPlay, CAPTURE);
  win.addEventListener('pageshow', onPageShow, CAPTURE);

  return {
    block,
    stop() {
      win.removeEventListener('play', onPlay, CAPTURE);
      win.removeEventListener('pageshow', onPageShow, CAPTURE);
    },
    get blocked() {
      return blocked;
    },
  };
}
