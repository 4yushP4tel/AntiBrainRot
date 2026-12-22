import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HeartbeatRequest, HeartbeatResponse } from '@/types/messages';
import { isWatched, LIMIT_TIMER_MARGIN_MS, startHeartbeat, WATCH_EVENTS, type HeartbeatEnv } from '@/lib/content/heartbeat';
import { BackgroundReplyError } from '@/lib/shared/messaging';

type L = (e: Event) => void;

class FakeTarget {
  listeners: { type: string; l: L; capture: boolean }[] = [];
  addEventListener(type: string, l: L, o?: boolean | AddEventListenerOptions) {
    this.listeners.push({ type, l, capture: typeof o === 'object' ? !!o.capture : !!o });
  }
  removeEventListener(type: string, l: L, o?: boolean | EventListenerOptions) {
    const capture = typeof o === 'object' ? !!o.capture : !!o;
    this.listeners = this.listeners.filter((x) => !(x.type === type && x.l === l && x.capture === capture));
  }
  emit(type: string, isTrusted = true) {
    const event = { type, isTrusted } as Event;
    for (const x of [...this.listeners]) if (x.type === type) x.l(event);
  }
}

function env() {
  const doc = { visibilityState: 'visible' as DocumentVisibilityState, pictureInPictureElement: null as Element | null };
  const docPip = Object.assign(new FakeTarget(), { window: null as unknown });
  const win = Object.assign(new FakeTarget(), {
    documentPictureInPicture: docPip,
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms) as unknown as number,
    clearTimeout: (id: number | undefined) => clearTimeout(id),
    setInterval: (fn: () => void, ms: number) => setInterval(fn, ms) as unknown as number,
    clearInterval: (id: number | undefined) => clearInterval(id),
  });
  return { doc, win, docPip, env: { doc, win } as unknown as HeartbeatEnv };
}

const reply = (msUntilLimit: number | null, heartbeatMs = 1000): HeartbeatResponse =>
  ({ status: {}, config: { heartbeatMs }, msUntilLimit, stamp: { epoch: 'e', seq: 1 } }) as unknown as HeartbeatResponse;

function sender(next: () => HeartbeatResponse = () => reply(null)) {
  const sent: HeartbeatRequest[] = [];
  const send = vi.fn(async (r: HeartbeatRequest) => {
    sent.push(r);
    return next();
  });
  return { sent, send, reasons: () => sent.map((r) => `${r.reason}:${r.visible ? 'v' : 'h'}`) };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('isWatched', () => {
  it('is true when visible, or when a video or document is in Picture-in-Picture', () => {
    expect(isWatched({ visibilityState: 'visible' })).toBe(true);
    expect(isWatched({ visibilityState: 'hidden' })).toBe(false);
    expect(isWatched({ visibilityState: 'hidden', pictureInPictureElement: null })).toBe(false);
    expect(isWatched({ visibilityState: 'hidden', pictureInPictureElement: {} as Element })).toBe(true);
    expect(isWatched({ visibilityState: 'hidden' }, { documentPictureInPicture: { window: {} } })).toBe(true);
    expect(isWatched({ visibilityState: 'hidden' }, { documentPictureInPicture: { window: null } })).toBe(false);
    expect(isWatched({ visibilityState: 'hidden' }, { documentPictureInPicture: null })).toBe(false);
  });
});

describe('startHeartbeat', () => {
  it('beats at start and every heartbeatMs while visible', async () => {
    const e = env();
    const s = sender();
    startHeartbeat({ send: s.send, heartbeatMs: 1000, env: e.env });
    await vi.advanceTimersByTimeAsync(3000);
    expect(s.reasons()).toEqual(['start:v', 'interval:v', 'interval:v', 'interval:v']);
  });

  it('registers every listener on window in the capture phase', () => {
    const e = env();
    startHeartbeat({ send: sender().send, heartbeatMs: 1000, env: e.env });
    expect(e.win.listeners.map((x) => [x.type, x.capture])).toEqual([...WATCH_EVENTS, 'timeupdate'].map((t) => [t, true]));
  });

  it('PiP in a background tab under intensive timer throttling: the playing video timeupdate keeps beating (rate-limited)', async () => {
    const e = env();
    // Intensive throttling: the interval tick (almost) never runs.
    e.win.setInterval = () => 0;
    const s = sender();
    startHeartbeat({ send: s.send, heartbeatMs: 1000, env: e.env });
    await vi.advanceTimersByTimeAsync(0);
    e.doc.visibilityState = 'hidden';
    e.doc.pictureInPictureElement = {} as Element;
    for (let i = 0; i < 16; i++) {
      await vi.advanceTimersByTimeAsync(250); // timeupdate fires about 4 times a second while playing
      e.win.emit('timeupdate');
    }
    // 4 s of playback: one beat per heartbeatMs (plus the start beat), all "watched".
    expect(s.reasons()).toEqual(['start:v', 'interval:v', 'interval:v', 'interval:v', 'interval:v']);
    e.win.emit('timeupdate', false); // forged: ignored
    await vi.advanceTimersByTimeAsync(1000);
    e.win.emit('timeupdate', false);
    expect(s.sent).toHaveLength(5);
  });

  it('timeupdate never beats while visible (the tick does) or while hidden and not in PiP', async () => {
    const e = env();
    const s = sender();
    startHeartbeat({ send: s.send, heartbeatMs: 10_000, env: e.env });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(5_000);
    e.win.emit('timeupdate'); // visible: the regular tick handles it
    e.doc.visibilityState = 'hidden';
    await vi.advanceTimersByTimeAsync(20_000);
    const before = s.sent.length;
    e.win.emit('timeupdate'); // hidden, no PiP: not watched, nothing to count
    expect(s.sent.length).toBe(before);
    expect(s.reasons()[0]).toBe('start:v');
  });

  it('while hidden says so once, then stays quiet; the tick notices visibility without any event', async () => {
    const e = env();
    e.doc.visibilityState = 'hidden';
    const s = sender();
    startHeartbeat({ send: s.send, heartbeatMs: 1000, env: e.env });
    await vi.advanceTimersByTimeAsync(5000);
    expect(s.reasons()).toEqual(['start:h']);

    e.doc.visibilityState = 'visible'; // no event at all (e.g. a page listener swallowed it)
    await vi.advanceTimersByTimeAsync(2000);
    e.doc.visibilityState = 'hidden';
    await vi.advanceTimersByTimeAsync(3000);
    expect(s.reasons()).toEqual(['start:h', 'interval:v', 'interval:v', 'interval:h']);
  });

  it('trusted events beat at once with the real state', async () => {
    const e = env();
    const s = sender();
    startHeartbeat({ send: s.send, heartbeatMs: 10_000, env: e.env });
    await vi.advanceTimersByTimeAsync(0);
    e.doc.visibilityState = 'hidden';
    e.win.emit('visibilitychange');
    e.doc.visibilityState = 'visible';
    e.win.emit('pageshow');
    e.win.emit('pagehide');
    await vi.advanceTimersByTimeAsync(0);
    expect(s.reasons()).toEqual(['start:v', 'visibility:h', 'pageshow:v', 'pagehide:h']);
  });

  it('ignores untrusted (page-dispatched) events: a fake pagehide cannot stop counting', async () => {
    const e = env();
    const s = sender();
    startHeartbeat({ send: s.send, heartbeatMs: 1000, env: e.env });
    await vi.advanceTimersByTimeAsync(0);
    for (const type of WATCH_EVENTS) e.win.emit(type, false);
    e.docPip.emit('enter', false);
    await vi.advanceTimersByTimeAsync(2000);
    expect(s.reasons()).toEqual(['start:v', 'interval:v', 'interval:v']);
  });

  it('after a trusted pagehide the tick keeps going (bfcache restore without a pageshow still counts)', async () => {
    const e = env();
    const s = sender();
    startHeartbeat({ send: s.send, heartbeatMs: 1000, env: e.env });
    await vi.advanceTimersByTimeAsync(0);
    e.win.emit('pagehide');
    await vi.advanceTimersByTimeAsync(1000);
    expect(s.reasons()).toEqual(['start:v', 'pagehide:h', 'interval:v']);
  });

  it('Picture-in-Picture counts: hidden tab with a PiP video beats as watched', async () => {
    const e = env();
    const s = sender();
    startHeartbeat({ send: s.send, heartbeatMs: 1000, env: e.env });
    await vi.advanceTimersByTimeAsync(0);
    e.doc.visibilityState = 'hidden';
    e.doc.pictureInPictureElement = {} as Element;
    e.win.emit('visibilitychange');
    await vi.advanceTimersByTimeAsync(1000);
    e.doc.pictureInPictureElement = null;
    e.win.emit('leavepictureinpicture');
    await vi.advanceTimersByTimeAsync(2000);
    e.docPip.window = {};
    e.docPip.emit('enter');
    await vi.advanceTimersByTimeAsync(0);
    expect(s.reasons()).toEqual(['start:v', 'visibility:v', 'interval:v', 'visibility:h', 'visibility:v']);
  });

  it('fires a one-off timer beat when the limit is due', async () => {
    const e = env();
    let left: number | null = 400;
    const s = sender(() => {
      const r = reply(left, 10_000);
      left = null;
      return r;
    });
    startHeartbeat({ send: s.send, heartbeatMs: 10_000, env: e.env });
    await vi.advanceTimersByTimeAsync(400 + LIMIT_TIMER_MARGIN_MS - 1);
    expect(s.reasons()).toEqual(['start:v']);
    await vi.advanceTimersByTimeAsync(1);
    expect(s.reasons()).toEqual(['start:v', 'timer:v']);
    await vi.advanceTimersByTimeAsync(5000);
    expect(s.reasons()).toEqual(['start:v', 'timer:v']);
  });

  it('cancels the limit timer when the tab is hidden or the page hides', async () => {
    const e = env();
    const s = sender(() => reply(500, 10_000));
    startHeartbeat({ send: s.send, heartbeatMs: 10_000, env: e.env });
    await vi.advanceTimersByTimeAsync(0);
    e.doc.visibilityState = 'hidden';
    e.win.emit('visibilitychange');
    await vi.advanceTimersByTimeAsync(5000);
    expect(s.reasons()).toEqual(['start:v', 'visibility:h']);
  });

  it('no limit timer from a reply to a not-watched beat', async () => {
    const e = env();
    const s = sender(() => reply(100, 10_000));
    startHeartbeat({ send: s.send, heartbeatMs: 10_000, env: e.env });
    await vi.advanceTimersByTimeAsync(0);
    e.win.emit('pagehide');
    await vi.advanceTimersByTimeAsync(1000);
    expect(s.reasons()).toEqual(['start:v', 'pagehide:h']);
  });

  it('follows the heartbeat interval from the config', async () => {
    const e = env();
    const s = sender(() => reply(null, 500));
    const onResponse = vi.fn();
    startHeartbeat({ send: s.send, heartbeatMs: 2000, env: e.env, onResponse });
    await vi.advanceTimersByTimeAsync(1000);
    expect(s.reasons()).toEqual(['start:v', 'interval:v', 'interval:v']);
    expect(onResponse).toHaveBeenCalledTimes(3);
  });

  it('stops quietly when the extension context is invalidated', async () => {
    const e = env();
    const onInvalidated = vi.fn();
    const send = vi.fn(async () => {
      throw new Error('Extension context invalidated.');
    });
    const hb = startHeartbeat({ send, heartbeatMs: 1000, env: e.env, onInvalidated });
    await vi.advanceTimersByTimeAsync(5000);
    expect(send).toHaveBeenCalledTimes(1);
    expect(onInvalidated).toHaveBeenCalledOnce();
    expect(hb.stopped).toBe(true);
    expect(e.win.listeners.length + e.docPip.listeners.length).toBe(0);
    await hb.beat('start');
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('a rejected request whose text looks like invalidation does not stop it', async () => {
    const e = env();
    const send = vi.fn(async () => {
      throw new BackgroundReplyError('Extension context invalidated');
    });
    const hb = startHeartbeat({ send, heartbeatMs: 1000, env: e.env });
    await vi.advanceTimersByTimeAsync(2000);
    expect(send).toHaveBeenCalledTimes(3);
    expect(hb.stopped).toBe(false);
    hb.stop();
  });

  it('keeps beating after other errors (worker restarting)', async () => {
    const e = env();
    const send = vi.fn(async () => {
      throw new Error('Could not establish connection');
    });
    const hb = startHeartbeat({ send, heartbeatMs: 1000, env: e.env });
    await vi.advanceTimersByTimeAsync(2000);
    expect(send).toHaveBeenCalledTimes(3);
    hb.stop();
    hb.stop();
    await vi.advanceTimersByTimeAsync(2000);
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('ignores a reply that arrives after stop', async () => {
    const e = env();
    let resolve: (r: HeartbeatResponse) => void = () => undefined;
    const send = vi.fn(() => new Promise<HeartbeatResponse>((r) => (resolve = r)));
    const onResponse = vi.fn();
    const hb = startHeartbeat({ send, heartbeatMs: 1000, env: e.env, onResponse });
    hb.stop();
    resolve(reply(10));
    await vi.advanceTimersByTimeAsync(1000);
    expect(onResponse).not.toHaveBeenCalled();
  });

  it('uses document/window by default', () => {
    vi.stubGlobal('document', { visibilityState: 'hidden' });
    vi.stubGlobal('window', Object.assign(new FakeTarget(), { setTimeout, clearTimeout, setInterval, clearInterval }));
    const s = sender();
    const hb = startHeartbeat({ send: s.send, heartbeatMs: 1000 });
    expect(s.reasons()).toEqual(['start:h']);
    hb.stop();
    vi.unstubAllGlobals();
  });
});
