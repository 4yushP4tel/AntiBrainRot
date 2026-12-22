// Heartbeats from a YouTube tab to the background. The background counts time only between beats of a
// WATCHED tab (see lib/core/accounting.ts). "Watched" = the page is visible, or one of its videos plays
// in Picture-in-Picture (PiP counts as YouTube use).
//
// Hardened against the page's own scripts (they share the DOM with this content script):
// - A tick runs ALWAYS (every `heartbeatMs`), reads the REAL state (`document.visibilityState` and PiP in
//   this isolated world, which page scripts cannot redefine) and beats while watched, plus one "not
//   watched" beat when that changes. Events only make beats happen sooner; no event can stop the tick.
// - Event listeners ignore untrusted (script-dispatched) events and are registered on `window` in the
//   capture phase at document_start, so they run before any page listener could stop the event.
// - One extra beat exactly when the limit is due (`msUntilLimit` from the last reply, reason 'timer'),
//   so a limit lands on time instead of up to one interval late.
// - While the page is hidden but watched (Picture-in-Picture), Chrome's intensive timer throttling (after
//   5 min in the background) runs the tick only about once a minute, so every gap would exceed MAX_GAP and
//   nothing would count. The playing media's trusted `timeupdate` events (not throttled) then also beat, at
//   most once per `heartbeatMs`.
// After an extension reload the old content script's context is invalidated: it stops quietly.
import type { HeartbeatReason } from '@/types/content';
import type { HeartbeatRequest, HeartbeatResponse } from '@/types/messages';
import { isContextInvalidated } from '@/lib/shared/messaging';

/** Added to `msUntilLimit` so the timer beat lands just after the limit, not just before it. */
export const LIMIT_TIMER_MARGIN_MS = 250;

type Listener = (event: Event) => void;
interface EventTargetLike {
  addEventListener(type: string, listener: Listener, options?: AddEventListenerOptions | boolean): void;
  removeEventListener(type: string, listener: Listener, options?: EventListenerOptions | boolean): void;
}

/** The document state `isWatched` reads. */
export interface WatchDoc {
  readonly visibilityState: DocumentVisibilityState;
  readonly pictureInPictureElement?: Element | null;
}

/** The window state `isWatched` reads (Document Picture-in-Picture, Chrome 116+). */
export interface WatchWin {
  readonly documentPictureInPicture?: ({ readonly window: unknown } & Partial<EventTargetLike>) | null;
}

/** Whether the user is watching this page: visible, or a video / document in Picture-in-Picture. */
export function isWatched(doc: WatchDoc, win: WatchWin = {}): boolean {
  if (doc.visibilityState === 'visible') return true;
  if (doc.pictureInPictureElement) return true;
  return Boolean(win.documentPictureInPicture?.window);
}

/** Events that may change `isWatched` (all reach `window` in the capture phase). */
export const WATCH_EVENTS = [
  'visibilitychange',
  'pageshow',
  'pagehide',
  'enterpictureinpicture',
  'leavepictureinpicture',
] as const;

const REASONS: Readonly<Record<(typeof WATCH_EVENTS)[number], HeartbeatReason>> = {
  visibilitychange: 'visibility',
  pageshow: 'pageshow',
  pagehide: 'pagehide',
  enterpictureinpicture: 'visibility',
  leavepictureinpicture: 'visibility',
};

export interface HeartbeatEnv {
  /** Clock for the `timeupdate` rate limit (defaults to `Date.now`). */
  now?: () => number;
  doc: WatchDoc;
  win: EventTargetLike &
    WatchWin & {
      setTimeout(fn: () => void, ms: number): number;
      clearTimeout(id: number | undefined): void;
      setInterval(fn: () => void, ms: number): number;
      clearInterval(id: number | undefined): void;
    };
}

export interface HeartbeatOptions {
  send(request: HeartbeatRequest): Promise<HeartbeatResponse>;
  /** Initial interval; replaced by `config.heartbeatMs` from each reply. */
  heartbeatMs: number;
  onResponse?(response: HeartbeatResponse): void;
  /** Called once when the heartbeat stops because the extension context was invalidated. */
  onInvalidated?(): void;
  env?: HeartbeatEnv;
}

export interface Heartbeat {
  beat(reason: HeartbeatReason): Promise<void>;
  stop(): void;
  readonly stopped: boolean;
}

const CAPTURE = { capture: true } as const;

export function startHeartbeat(options: HeartbeatOptions): Heartbeat {
  const { doc, win } = options.env ?? { doc: document, win: window as unknown as HeartbeatEnv['win'] };
  let intervalMs = options.heartbeatMs;
  let tick: number | undefined;
  let limitTimer: number | undefined;
  let stopped = false;
  /** What the last beat told the background (null before the first beat). */
  let lastSentWatched: boolean | null = null;
  const clock = options.env?.now ?? Date.now;
  /** When the last beat was sent (rate limit of the media beats). */
  let lastBeatAt = Number.NEGATIVE_INFINITY;

  const watched = () => isWatched(doc, win);

  const clearLimitTimer = () => {
    win.clearTimeout(limitTimer);
    limitTimer = undefined;
  };
  const startTick = () => {
    win.clearInterval(tick);
    tick = win.setInterval(onTick, intervalMs);
  };

  function handle(response: HeartbeatResponse, sentWatched: boolean): void {
    const next = response.config?.heartbeatMs;
    if (typeof next === 'number' && next > 0 && next !== intervalMs) {
      intervalMs = next;
      startTick();
    }
    clearLimitTimer();
    const ms = response.msUntilLimit;
    if (sentWatched && watched() && typeof ms === 'number' && Number.isFinite(ms) && ms >= 0) {
      limitTimer = win.setTimeout(() => void beat('timer'), ms + LIMIT_TIMER_MARGIN_MS);
    }
    options.onResponse?.(response);
  }

  async function send(reason: HeartbeatReason, visible: boolean): Promise<void> {
    if (stopped) return;
    lastSentWatched = visible;
    lastBeatAt = clock();
    try {
      const response = await options.send({ type: 'heartbeat', visible, reason });
      if (!stopped) handle(response, visible);
    } catch (error) {
      if (isContextInvalidated(error)) {
        stop();
        options.onInvalidated?.();
      }
      // Anything else (worker restarting, request rejected): the next tick retries.
    }
  }

  /** Beats with the REAL current state (a 'pagehide' beat always reports "not watched"). */
  const beat = (reason: HeartbeatReason): Promise<void> =>
    send(reason, reason !== 'pagehide' && watched());

  function onTick(): void {
    const now = watched();
    // Watched: beat every tick. Not watched: one beat to say so, then stay quiet.
    if (now || lastSentWatched !== false) void send('interval', now);
  }

  const onEvent: Listener = (event) => {
    if (!event.isTrusted) return; // page scripts can dispatch look-alike events
    const type = event.type as (typeof WATCH_EVENTS)[number];
    if (type === 'pagehide' || !watched()) clearLimitTimer();
    void beat(REASONS[type]);
  };

  /** A playing video in a hidden but watched page (PiP): beat from its progress, at most once per interval. */
  const onMediaProgress: Listener = (event) => {
    if (!event.isTrusted || doc.visibilityState === 'visible' || !watched()) return;
    if (clock() - lastBeatAt < intervalMs) return;
    void send('interval', true);
  };

  // Document Picture-in-Picture opening (its closing is picked up by the next tick).
  const docPip = win.documentPictureInPicture;
  const onDocPipEnter: Listener = (event) => {
    if (event.isTrusted) void beat('visibility');
  };

  function stop(): void {
    if (stopped) return;
    stopped = true;
    win.clearInterval(tick);
    tick = undefined;
    clearLimitTimer();
    for (const type of WATCH_EVENTS) win.removeEventListener(type, onEvent, CAPTURE);
    win.removeEventListener('timeupdate', onMediaProgress, CAPTURE);
    docPip?.removeEventListener?.('enter', onDocPipEnter);
  }

  for (const type of WATCH_EVENTS) win.addEventListener(type, onEvent, CAPTURE);
  // Media events do not bubble, but they do pass `window` in the capture phase.
  win.addEventListener('timeupdate', onMediaProgress, CAPTURE);
  docPip?.addEventListener?.('enter', onDocPipEnter);
  startTick();
  void beat('start');

  return {
    beat,
    stop,
    get stopped() {
      return stopped;
    },
  };
}
