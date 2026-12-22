// Leaving a YouTube page when a limit is hit. `block()` pauses and mutes every <video>/<audio>, keeps
// pausing anything that starts playing afterwards (a capture listener on `window`, registered at
// document_start before any page listener, for the trusted `play` event of every media element), and
// replaces the page with the extension's blocked page (`?from=` remembers where the tab was).
//
// The content script calls `block()` for a `block` push and for any status (push or heartbeat reply) that
// says blocked, which also covers the start of a page and a page restored from the back/forward cache.
// The page leaves at most once per `LEAVE_RETRY_MS`: if it is still here after that (the navigation was
// cancelled, e.g. a "Leave site?" prompt answered with Stay), the next blocked answer tries again.
// While blocked, every `REPAUSE_MS` it silences all media again, including media inside shadow roots (open
// or closed, via `chrome.dom.openOrClosedShadowRoot`), which a page could use to hide a player. (The
// background also navigates and mutes a blocked tab that keeps talking to it: lib/background/enforce.ts.)

import { blockedPageUrl } from '@/lib/shared/urls';

type Listener = (event: Event) => void;

/** After this long on a page that should have left, the next `block()` navigates again. */
export const LEAVE_RETRY_MS = 3_000;
/** While blocked, media is silenced again this often (a page may start or add players). */
export const REPAUSE_MS = 1_000;

interface MediaLike {
  muted: boolean;
  pause(): void;
}

interface QueryRoot {
  querySelectorAll(selectors: string): Iterable<unknown>;
}

export interface BlockerEnv {
  doc: QueryRoot;
  /** The shadow root (open or closed) of an element, if any (`chrome.dom.openOrClosedShadowRoot`). */
  shadowRootOf?: (element: unknown) => QueryRoot | null | undefined;
  win: {
    addEventListener(type: string, listener: Listener, options?: AddEventListenerOptions | boolean): void;
    removeEventListener(type: string, listener: Listener, options?: EventListenerOptions | boolean): void;
    location: { href: string; replace(url: string): void };
    setTimeout(fn: () => void, ms: number): number;
    clearTimeout(id: number | undefined): void;
    setInterval(fn: () => void, ms: number): number;
    clearInterval(id: number | undefined): void;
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

/** `chrome.dom.openOrClosedShadowRoot` where the content script has it. */
function defaultShadowRootOf(): BlockerEnv['shadowRootOf'] {
  const dom = (globalThis as { chrome?: { dom?: { openOrClosedShadowRoot?(el: HTMLElement): ShadowRoot | null } } }).chrome?.dom;
  const open = dom?.openOrClosedShadowRoot;
  if (typeof open !== 'function') return (el) => (el as Element).shadowRoot;
  return (el) => {
    try {
      return open.call(dom, el as HTMLElement);
    } catch {
      return null;
    }
  };
}

/** Every <video>/<audio> under `root`, descending into shadow roots. */
function allMedia(root: QueryRoot, shadowRootOf: BlockerEnv['shadowRootOf'], depth = 0): unknown[] {
  const found = [...root.querySelectorAll('video, audio')];
  if (!shadowRootOf || depth > 32) return found;
  for (const el of root.querySelectorAll('*')) {
    const shadow = shadowRootOf(el);
    if (shadow) found.push(...allMedia(shadow, shadowRootOf, depth + 1));
  }
  return found;
}

export function startBlocker({ blockedUrl, env }: BlockerOptions): Blocker {
  const { doc, win, shadowRootOf } = env ?? {
    doc: document,
    win: window as unknown as BlockerEnv['win'],
    shadowRootOf: defaultShadowRootOf(),
  };
  let repause: number | undefined;
  const silenceAll = () => {
    for (const el of allMedia(doc, shadowRootOf)) if (isMedia(el)) silence(el);
  };
  let blocked = false;
  let leaving = false;
  let retryTimer: number | undefined;
  const stayed = () => {
    win.clearTimeout(retryTimer);
    retryTimer = undefined;
    leaving = false;
  };

  const onPlay: Listener = (event) => {
    if (blocked && isMedia(event.target)) silence(event.target);
  };

  // Restored from the back/forward cache: the earlier navigation away is over. Forget the block; the
  // `pageshow` heartbeat's reply blocks again if the limit is still active.
  const onPageShow: Listener = (event) => {
    if (!event.isTrusted || !(event as PageTransitionEvent).persisted) return;
    blocked = false;
    stayed();
    win.clearInterval(repause);
    repause = undefined;
  };

  function block(): void {
    blocked = true;
    silenceAll();
    if (repause === undefined) repause = win.setInterval(silenceAll, REPAUSE_MS);
    if (leaving) return;
    leaving = true;
    retryTimer = win.setTimeout(stayed, LEAVE_RETRY_MS);
    win.location.replace(blockedPageUrl(blockedUrl, win.location.href));
  }

  win.addEventListener('play', onPlay, CAPTURE);
  win.addEventListener('pageshow', onPageShow, CAPTURE);

  return {
    block,
    stop() {
      win.clearTimeout(retryTimer);
      win.clearInterval(repause);
      win.removeEventListener('play', onPlay, CAPTURE);
      win.removeEventListener('pageshow', onPageShow, CAPTURE);
    },
    get blocked() {
      return blocked;
    },
  };
}
