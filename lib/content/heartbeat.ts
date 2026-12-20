// Heartbeats from a YouTube tab to the background. The background counts time only between beats of a
// VISIBLE tab (see lib/core/accounting.ts), so this module beats:
// - at start, and every `heartbeatMs` while `document.visibilityState === 'visible'`;
// - on visibilitychange / pageshow, and on pagehide (as not visible: the page is going away);
// - once more exactly when the limit is due (`msUntilLimit` from the last reply, reason 'timer'), so a
//   limit lands on time instead of up to one interval late.
// After an extension reload the old content script's context is invalidated: it stops quietly.
import type { HeartbeatReason } from '@/types/content';
import type { HeartbeatRequest, HeartbeatResponse } from '@/types/messages';
import { isContextInvalidated } from '@/lib/shared/messaging';

/** Added to `msUntilLimit` so the timer beat lands just after the limit, not just before it. */
export const LIMIT_TIMER_MARGIN_MS = 250;

type Listener = () => void;
interface EventTargetLike {
  addEventListener(type: string, listener: Listener): void;
  removeEventListener(type: string, listener: Listener): void;
}

export interface HeartbeatEnv {
  doc: EventTargetLike & { readonly visibilityState: DocumentVisibilityState };
  win: EventTargetLike & {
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

export function startHeartbeat(options: HeartbeatOptions): Heartbeat {
  const { doc, win } = options.env ?? { doc: document, win: window as unknown as HeartbeatEnv['win'] };
  let intervalMs = options.heartbeatMs;
  let interval: number | undefined;
  let limitTimer: number | undefined;
  let stopped = false;

  const isVisible = () => doc.visibilityState === 'visible';

  const clearLimitTimer = () => {
    win.clearTimeout(limitTimer);
    limitTimer = undefined;
  };
  const stopInterval = () => {
    win.clearInterval(interval);
    interval = undefined;
  };
  const startInterval = () => {
    stopInterval();
    interval = win.setInterval(() => void beat('interval'), intervalMs);
  };

  function handle(response: HeartbeatResponse, visible: boolean): void {
    const next = response.config?.heartbeatMs;
    if (typeof next === 'number' && next > 0 && next !== intervalMs) {
      intervalMs = next;
      if (interval !== undefined) startInterval();
    }
    clearLimitTimer();
    const ms = response.msUntilLimit;
    if (visible && isVisible() && typeof ms === 'number' && Number.isFinite(ms) && ms >= 0) {
      limitTimer = win.setTimeout(() => void beat('timer'), ms + LIMIT_TIMER_MARGIN_MS);
    }
    options.onResponse?.(response);
  }

  async function beat(reason: HeartbeatReason): Promise<void> {
    if (stopped) return;
    const visible = reason !== 'pagehide' && isVisible();
    try {
      const response = await options.send({ type: 'heartbeat', visible, reason });
      if (!stopped) handle(response, visible);
    } catch (error) {
      if (isContextInvalidated(error)) {
        stop();
        options.onInvalidated?.();
      }
      // Anything else (e.g. the worker is restarting): the next beat retries.
    }
  }

  const onVisibility = () => {
    if (isVisible()) startInterval();
    else {
      stopInterval();
      clearLimitTimer();
    }
    void beat('visibility');
  };
  const onPageShow = () => {
    if (isVisible()) startInterval();
    void beat('pageshow');
  };
  const onPageHide = () => {
    stopInterval();
    clearLimitTimer();
    void beat('pagehide');
  };

  function stop(): void {
    if (stopped) return;
    stopped = true;
    stopInterval();
    clearLimitTimer();
    doc.removeEventListener('visibilitychange', onVisibility);
    win.removeEventListener('pageshow', onPageShow);
    win.removeEventListener('pagehide', onPageHide);
  }

  doc.addEventListener('visibilitychange', onVisibility);
  win.addEventListener('pageshow', onPageShow);
  win.addEventListener('pagehide', onPageHide);
  if (isVisible()) startInterval();
  void beat('start');

  return {
    beat,
    stop,
    get stopped() {
      return stopped;
    },
  };
}
