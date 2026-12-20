import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HeartbeatRequest, HeartbeatResponse } from '@/types/messages';
import { LIMIT_TIMER_MARGIN_MS, startHeartbeat, type HeartbeatEnv } from '@/lib/content/heartbeat';

class FakeTarget {
  listeners = new Map<string, Set<() => void>>();
  addEventListener(type: string, l: () => void) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)?.add(l);
  }
  removeEventListener(type: string, l: () => void) {
    this.listeners.get(type)?.delete(l);
  }
  emit(type: string) {
    this.listeners.get(type)?.forEach((l) => l());
  }
  count() {
    return [...this.listeners.values()].reduce((n, s) => n + s.size, 0);
  }
}

function env() {
  const doc = Object.assign(new FakeTarget(), { visibilityState: 'visible' as DocumentVisibilityState });
  const win = Object.assign(new FakeTarget(), {
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms) as unknown as number,
    clearTimeout: (id: number | undefined) => clearTimeout(id),
    setInterval: (fn: () => void, ms: number) => setInterval(fn, ms) as unknown as number,
    clearInterval: (id: number | undefined) => clearInterval(id),
  });
  return { doc, win, env: { doc, win } as HeartbeatEnv };
}

const reply = (msUntilLimit: number | null, heartbeatMs = 1000): HeartbeatResponse =>
  ({ status: {}, config: { heartbeatMs }, msUntilLimit }) as unknown as HeartbeatResponse;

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

describe('startHeartbeat', () => {
  it('beats at start and every heartbeatMs while visible', async () => {
    const e = env();
    const s = sender();
    startHeartbeat({ send: s.send, heartbeatMs: 1000, env: e.env });
    await vi.advanceTimersByTimeAsync(3000);
    expect(s.reasons()).toEqual(['start:v', 'interval:v', 'interval:v', 'interval:v']);
  });

  it('does not beat on an interval while hidden; beats on visibility changes', async () => {
    const e = env();
    e.doc.visibilityState = 'hidden';
    const s = sender();
    startHeartbeat({ send: s.send, heartbeatMs: 1000, env: e.env });
    await vi.advanceTimersByTimeAsync(5000);
    expect(s.reasons()).toEqual(['start:h']);

    e.doc.visibilityState = 'visible';
    e.doc.emit('visibilitychange');
    await vi.advanceTimersByTimeAsync(2000);
    e.doc.visibilityState = 'hidden';
    e.doc.emit('visibilitychange');
    await vi.advanceTimersByTimeAsync(5000);
    expect(s.reasons()).toEqual(['start:h', 'visibility:v', 'interval:v', 'interval:v', 'visibility:h']);
  });

  it('pagehide beats as not visible and stops the interval; pageshow resumes', async () => {
    const e = env();
    const s = sender();
    startHeartbeat({ send: s.send, heartbeatMs: 1000, env: e.env });
    await vi.advanceTimersByTimeAsync(0);
    e.win.emit('pagehide');
    await vi.advanceTimersByTimeAsync(3000);
    e.win.emit('pageshow');
    await vi.advanceTimersByTimeAsync(1000);
    expect(s.reasons()).toEqual(['start:v', 'pagehide:h', 'pageshow:v', 'interval:v']);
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

  it('cancels the limit timer when the tab is hidden', async () => {
    const e = env();
    const s = sender(() => reply(500, 10_000));
    startHeartbeat({ send: s.send, heartbeatMs: 10_000, env: e.env });
    await vi.advanceTimersByTimeAsync(0);
    e.doc.visibilityState = 'hidden';
    e.doc.emit('visibilitychange');
    await vi.advanceTimersByTimeAsync(5000);
    expect(s.reasons()).toEqual(['start:v', 'visibility:h']);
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
    expect(e.doc.count() + e.win.count()).toBe(0);
    await hb.beat('start');
    expect(send).toHaveBeenCalledTimes(1);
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
    vi.stubGlobal('document', Object.assign(new FakeTarget(), { visibilityState: 'hidden' }));
    vi.stubGlobal('window', Object.assign(new FakeTarget(), {
      setTimeout, clearTimeout, setInterval, clearInterval,
    }));
    const s = sender();
    const hb = startHeartbeat({ send: s.send, heartbeatMs: 1000 });
    expect(s.reasons()).toEqual(['start:h']);
    hb.stop();
    vi.unstubAllGlobals();
  });
});
