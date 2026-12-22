import { describe, expect, it, vi } from 'vitest';
import { LEAVE_RETRY_MS, REPAUSE_MS, startBlocker, type BlockerEnv } from '@/lib/content/block';
import { createToaster, HOST_STYLE, isToastPayload, TOAST_HOST_ATTR, TOAST_MS, type ToastEnv } from '@/lib/content/toast';

// ---- Minimal fake DOM (the unit tests run in Node) ----

class FakeEl {
  children: FakeEl[] = [];
  attrs = new Map<string, string>();
  dataset: Record<string, string> = {};
  className = '';
  textContent = '';
  parent: FakeEl | null = null;
  shadow: { mode: string; root: FakeEl } | null = null;
  styles = new Map<string, string>();
  style = {
    setProperty: (prop: string, value: string, priority?: string) => void this.styles.set(prop, `${value}${priority ? ` !${priority}` : ''}`),
  };
  constructor(readonly tag: string) {}
  setAttribute(k: string, v: string) {
    this.attrs.set(k, v);
  }
  attachShadow(init: { mode: string }) {
    const root = new FakeEl('#shadow');
    this.shadow = { mode: init.mode, root };
    return root;
  }
  append(...els: FakeEl[]) {
    for (const el of els) {
      el.parent = this;
      this.children.push(el);
    }
  }
  remove() {
    if (!this.parent) return;
    this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
  }
  text(): string {
    return [this.textContent, ...this.children.map((c) => c.text()), this.shadow?.root.text() ?? ''].join(' ').trim();
  }
}

function fakeTimers() {
  let next = 1;
  const pending = new Map<number, () => void>();
  return {
    setTimeout: (fn: () => void) => {
      pending.set(next, fn);
      return next++;
    },
    clearTimeout: (id: number | undefined) => void pending.delete(id as number),
    runAll: () => {
      const fns = [...pending.values()];
      pending.clear();
      fns.forEach((fn) => fn());
    },
    pending,
  };
}

function toastEnv() {
  const html = new FakeEl('html');
  const timers = fakeTimers();
  const env = {
    doc: { createElement: (tag: string) => new FakeEl(tag), documentElement: html },
    win: timers,
  } as unknown as ToastEnv;
  return { env, html, timers };
}

describe('toast', () => {
  const payload = { title: '5 minutes of YouTube left today', body: 'Then YouTube is blocked until midnight.', level: 'warn' as const };

  it('isToastPayload validates pushes', () => {
    expect(isToastPayload(payload)).toBe(true);
    expect(isToastPayload({ ...payload, level: 'error' })).toBe(false);
    expect(isToastPayload({ title: 1, body: '', level: 'info' })).toBe(false);
    expect(isToastPayload(null)).toBe(false);
  });

  it('renders the text in a closed shadow root on <html>, with no buttons or links', () => {
    const { env, html } = toastEnv();
    const toaster = createToaster(env);
    toaster.show(payload);
    expect(toaster.visible).toBe(true);
    const host = html.children[0] as FakeEl;
    expect(host.attrs.has(TOAST_HOST_ATTR)).toBe(true);
    expect(host.shadow?.mode).toBe('closed');
    expect(host.text()).toContain('5 minutes of YouTube left today');
    expect(host.text()).toContain('Then YouTube is blocked until midnight.');
    const tags = (el: FakeEl): string[] => [el.tag, ...el.children.flatMap(tags), ...(el.shadow ? tags(el.shadow.root) : [])];
    expect(tags(host)).not.toContain('button');
    expect(tags(host)).not.toContain('a');
  });

  it('the host itself is a fixed box at the bottom right, on top of everything, styled !important inline', () => {
    const { env, html } = toastEnv();
    createToaster(env).show(payload);
    const host = html.children[0] as FakeEl;
    expect(host.styles.get('position')).toBe('fixed !important');
    expect(host.styles.get('z-index')).toBe('2147483647 !important');
    expect(host.styles.get('inset')).toBe('auto 24px 24px auto !important');
    expect(host.styles.get('pointer-events')).toBe('none !important');
    expect(host.styles.get('display')).toBe('block !important');
    expect([...host.styles.keys()]).toEqual(Object.keys(HOST_STYLE));
    expect([...host.styles.keys()][0]).toBe('all'); // reset first, then every property set again
  });

  it('enters the top layer as a manual popover where the Popover API exists (and survives it failing)', () => {
    const { env, html } = toastEnv();
    const shown: FakeEl[] = [];
    const proto = FakeEl.prototype as unknown as { showPopover?: () => void; popover?: string };
    proto.showPopover = function (this: FakeEl) {
      shown.push(this);
    };
    try {
      createToaster(env).show(payload);
      const host = html.children[0] as FakeEl & { popover?: string };
      expect(shown).toEqual([host]);
      expect(host.popover).toBe('manual');
      proto.showPopover = () => {
        throw new Error('InvalidStateError');
      };
      const second = toastEnv();
      createToaster(second.env).show(payload);
      expect(second.html.children).toHaveLength(1);
    } finally {
      delete proto.showPopover;
    }
  });

  it('dismisses itself after TOAST_MS; a new toast replaces the visible one', () => {
    const { env, html, timers } = toastEnv();
    const toaster = createToaster(env);
    toaster.show(payload);
    toaster.show({ ...payload, title: '1 minute left in this session' });
    expect(html.children).toHaveLength(1);
    expect(html.children[0]?.text()).toContain('1 minute left in this session');
    expect(timers.pending.size).toBe(1);
    expect(TOAST_MS).toBe(8_000);
    timers.runAll();
    expect(html.children).toHaveLength(0);
    expect(toaster.visible).toBe(false);
    toaster.dismiss(); // idempotent
  });

  it('caps very long texts', () => {
    const { env, html } = toastEnv();
    createToaster(env).show({ ...payload, title: 'x'.repeat(1_000) });
    const find = (el: FakeEl): FakeEl[] => [
      ...(el.className === 'title' ? [el] : []),
      ...el.children.flatMap(find),
      ...(el.shadow ? find(el.shadow.root) : []),
    ];
    expect(find(html.children[0] as FakeEl)[0]?.textContent).toHaveLength(200);
  });
});

// ---- Blocker ----

interface FakeMedia {
  muted: boolean;
  paused: boolean;
  pause(): void;
  play(): void;
}

function fakeMedia(): FakeMedia {
  const m: FakeMedia = {
    muted: false,
    paused: false,
    pause() {
      m.paused = true;
    },
    play() {
      m.paused = false;
      listeners.get('play')?.forEach((l) => l({ type: 'play', target: m, isTrusted: true } as unknown as Event));
    },
  };
  return m;
}

const listeners = new Map<string, Set<(e: Event) => void>>();

function blockerEnv(media: unknown[], href = 'https://www.youtube.com/watch?v=a&t=1') {
  listeners.clear();
  const replace = vi.fn();
  const timers = fakeTimers();
  const intervals = new Map<number, () => void>();
  let nextInterval = 1;
  const env: BlockerEnv = {
    doc: { querySelectorAll: () => media },
    win: {
      addEventListener: (type, l) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)?.add(l);
      },
      removeEventListener: (type, l) => void listeners.get(type)?.delete(l),
      location: { href, replace },
      setTimeout: timers.setTimeout,
      clearTimeout: timers.clearTimeout,
      setInterval: (fn: () => void) => {
        intervals.set(nextInterval, fn);
        return nextInterval++;
      },
      clearInterval: (id: number | undefined) => void intervals.delete(id as number),
    },
  };
  return { env, replace, timers, intervals, tick: () => [...intervals.values()].forEach((fn) => fn()) };
}

const BLOCKED = 'chrome-extension://abc/blocked.html';

describe('blocker', () => {
  it('pauses and mutes every media element and replaces the page with the blocked page (?from=)', () => {
    const a = fakeMedia();
    const b = fakeMedia();
    const { env, replace } = blockerEnv([a, b, { not: 'media' }]);
    const blocker = startBlocker({ blockedUrl: BLOCKED, env });
    expect(blocker.blocked).toBe(false);
    blocker.block();
    expect(blocker.blocked).toBe(true);
    expect([a.paused, a.muted, b.paused, b.muted]).toEqual([true, true, true, true]);
    expect(replace).toHaveBeenCalledWith(`${BLOCKED}?from=${encodeURIComponent('https://www.youtube.com/watch?v=a&t=1')}`);
  });

  it('keeps pausing anything that starts playing afterwards; navigates only once', () => {
    const a = fakeMedia();
    const { env, replace } = blockerEnv([a]);
    const blocker = startBlocker({ blockedUrl: BLOCKED, env });
    a.play(); // before the block: allowed
    expect(a.paused).toBe(false);
    blocker.block();
    a.muted = false;
    a.play();
    expect(a.paused).toBe(true);
    expect(a.muted).toBe(true);
    blocker.block();
    expect(replace).toHaveBeenCalledTimes(1);
  });

  it('a page restored from the back/forward cache can be blocked (navigated) again', () => {
    const { env, replace } = blockerEnv([]);
    const blocker = startBlocker({ blockedUrl: BLOCKED, env });
    blocker.block();
    const fire = (e: Partial<PageTransitionEvent>) =>
      listeners.get('pageshow')?.forEach((l) => l({ type: 'pageshow', ...e } as unknown as Event));
    fire({ isTrusted: false, persisted: true }); // forged: ignored
    fire({ isTrusted: true, persisted: false }); // first load: ignored
    blocker.block();
    expect(replace).toHaveBeenCalledTimes(1);
    fire({ isTrusted: true, persisted: true });
    expect(blocker.blocked).toBe(false);
    blocker.block();
    expect(replace).toHaveBeenCalledTimes(2);
  });

  it('a cancelled navigation (page still here after LEAVE_RETRY_MS) lets the next block try again', () => {
    const { env, replace, timers } = blockerEnv([]);
    const blocker = startBlocker({ blockedUrl: BLOCKED, env });
    blocker.block();
    blocker.block(); // still leaving: no second navigation
    expect(replace).toHaveBeenCalledTimes(1);
    expect(timers.pending.size).toBe(1);
    expect(LEAVE_RETRY_MS).toBe(3_000);
    timers.runAll(); // the page is still here: "Leave site?" was answered with Stay
    blocker.block();
    expect(replace).toHaveBeenCalledTimes(2);
    blocker.stop();
    expect(timers.pending.size).toBe(0);
  });

  it('silences media inside (closed) shadow roots, and re-pauses everything every REPAUSE_MS while blocked', () => {
    const light = fakeMedia();
    const hidden = fakeMedia();
    const host = { host: true };
    const shadow = { querySelectorAll: (sel: string) => (sel === 'video, audio' ? [hidden] : []) };
    const { env, intervals, tick } = blockerEnv([]);
    env.doc = { querySelectorAll: (sel: string) => (sel === 'video, audio' ? [light] : [host, light]) };
    env.shadowRootOf = (el) => (el === host ? shadow : null);
    const blocker = startBlocker({ blockedUrl: BLOCKED, env });
    blocker.block();
    expect([light.paused, hidden.paused, hidden.muted]).toEqual([true, true, true]);
    expect(intervals.size).toBe(1);
    expect(REPAUSE_MS).toBe(1_000);
    // The page resumes the hidden player without a trusted play event reaching us: the next pass stops it.
    hidden.paused = false;
    hidden.muted = false;
    tick();
    expect([hidden.paused, hidden.muted]).toEqual([true, true]);
    blocker.block(); // no second interval
    expect(intervals.size).toBe(1);
    blocker.stop();
    expect(intervals.size).toBe(0);
  });

  it('a broken media element does not stop the block; stop() removes the listeners', () => {
    const broken = {
      muted: false,
      pause() {
        throw new Error('detached');
      },
    };
    const { env, replace } = blockerEnv([broken]);
    const blocker = startBlocker({ blockedUrl: BLOCKED, env });
    blocker.block();
    expect(replace).toHaveBeenCalled();
    blocker.stop();
    expect(listeners.get('play')?.size).toBe(0);
    expect(listeners.get('pageshow')?.size).toBe(0);
  });
});
