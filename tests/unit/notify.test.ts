import { describe, expect, it, vi } from 'vitest';
import type { BackgroundPush } from '@/types/messages';
import {
  createPushQueue,
  pushToPages,
  pushToYouTubeTabs,
  SEND_TIMEOUT_MS,
  showWarningNotification,
  WARNING_NOTIFICATION_ID,
  type NotifyApi,
} from '@/lib/background/notify';

const push = (seq: number): BackgroundPush => ({ type: 'config', config: {} as never, stamp: { epoch: 'e', seq } });

function api(overrides: Partial<NotifyApi> = {}) {
  const base = {
    queryTabs: vi.fn(async () => [{ id: 1 }, { id: 2 }, {}, { id: 3 }]),
    sendToTab: vi.fn(async (id: number, _m: unknown) => {
      if (id === 2) throw new Error('Could not establish connection. Receiving end does not exist.');
    }),
    sendToPages: vi.fn(async (_m: unknown) => undefined),
  };
  return { ...base, ...overrides } as typeof base;
}

describe('notify', () => {
  it('queries YouTube tabs by URL and sends to each one with an id, ignoring failures', async () => {
    const a = api();
    expect(await pushToYouTubeTabs(push(1), a)).toBe(2);
    expect(a.queryTabs).toHaveBeenCalledWith(['*://*.youtube.com/*', '*://*.youtube-nocookie.com/*']);
    expect(a.sendToTab.mock.calls.map((c) => c[0])).toEqual([1, 2, 3]);
  });

  it('leaves out tabs on an exempt host (accounts.youtube.com: no content script there)', async () => {
    const a = api({
      queryTabs: vi.fn(async () => [
        { id: 1, url: 'https://www.youtube.com/' },
        { id: 2, url: 'https://accounts.youtube.com/accounts/SetSID' },
        { id: 3 }, // url not visible yet: kept
        { id: 4, url: 'https://www.youtube-nocookie.com/embed/x' },
      ]),
    });
    await pushToYouTubeTabs(push(1), a);
    expect(a.sendToTab.mock.calls.map((c) => c[0])).toEqual([1, 3, 4]);
  });

  it('a frozen tab that never answers does not stall the queue: it times out and later pushes still go out', async () => {
    vi.useFakeTimers();
    try {
      const sent: [number, number][] = [];
      const a = api({
        sendToTab: vi.fn((id: number, m: unknown) => {
          sent.push([id, (m as BackgroundPush).stamp.seq]);
          return id === 1 ? new Promise<undefined>(() => undefined) : Promise.resolve(undefined); // tab 1 is frozen
        }),
      });
      const queue = createPushQueue(a);
      const first = queue.toTabs(push(1));
      const second = queue.toTabs(push(2));
      await vi.advanceTimersByTimeAsync(SEND_TIMEOUT_MS - 1);
      expect(sent.filter(([, seq]) => seq === 2)).toEqual([]); // still waiting on the frozen tab
      await vi.advanceTimersByTimeAsync(1);
      expect(await first).toBe(2); // tabs 2 and 3 accepted, tab 1 timed out
      await vi.advanceTimersByTimeAsync(SEND_TIMEOUT_MS);
      expect(await second).toBe(2);
      expect(sent.filter(([, seq]) => seq === 2).map(([id]) => id)).toEqual([1, 2, 3]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('survives tabs.query failing', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(await pushToYouTubeTabs(push(1), api({ queryTabs: vi.fn(async () => Promise.reject(new Error('no'))) }))).toBe(0);
  });

  it('pushToPages reports whether any page received it', async () => {
    expect(await pushToPages(push(1), api())).toBe(true);
    expect(await pushToPages(push(1), api({ sendToPages: vi.fn(async () => Promise.reject(new Error('none'))) }))).toBe(false);
  });

  it('the push queue delivers in call order even when an earlier push is slow', async () => {
    const delivered: number[] = [];
    let first = true;
    const a = api({
      queryTabs: vi.fn(async () => {
        // The first tabs.query is much slower than the later ones.
        if (first) {
          first = false;
          await new Promise((r) => setTimeout(r, 20));
        }
        return [{ id: 1 }];
      }),
      sendToTab: vi.fn(async (_id: number, m: BackgroundPush) => void delivered.push(m.stamp.seq)),
      sendToPages: vi.fn(async (m: BackgroundPush) => void delivered.push(100 + m.stamp.seq)),
    });
    const q = createPushQueue(a);
    const results = await Promise.all([q.toTabs(push(1)), q.toPages(push(2)), q.toTabs(push(3))]);
    expect(delivered).toEqual([1, 102, 3]);
    expect(results).toEqual([1, true, 1]);
  });

  it('a failing push does not block the queue', async () => {
    const a = api({ queryTabs: vi.fn(async () => [{ id: 1 }]) });
    const q = createPushQueue({ ...a, sendToPages: () => Promise.reject(new Error('x')) });
    expect(await q.toPages(push(1))).toBe(false);
    expect(await q.toTabs(push(2))).toBe(1);
  });

  it('run() executes other tab work in the same order and falls back on failure', async () => {
    const order: string[] = [];
    const a = api({ queryTabs: vi.fn(async () => [{ id: 1 }]) });
    const q = createPushQueue({ ...a, sendToTab: vi.fn(async () => void order.push('push')) });
    const results = await Promise.all([
      q.toTabs(push(1)),
      q.run(async () => {
        order.push('task');
        return 5;
      }, 0),
      q.run(() => Promise.reject(new Error('boom')), -1),
      q.toTabs(push(2)),
    ]);
    expect(order).toEqual(['push', 'task', 'push']);
    expect(results).toEqual([1, 5, -1, 1]);
  });
});

describe('showWarningNotification', () => {
  it('creates one replaceable basic notification with the brain icon and no buttons', async () => {
    const calls: string[] = [];
    const create = vi.fn(async () => {
      calls.push('create');
      return 'id';
    });
    const clear = vi.fn(async () => {
      calls.push('clear');
      return true;
    });
    await showWarningNotification({ title: 'T', body: 'B', level: 'warn' }, { create, clear }, 'chrome-extension://x/icon/128.png');
    // The previous warning is cleared first, so macOS shows the new one as a banner again.
    expect(calls).toEqual(['clear', 'create']);
    expect(clear).toHaveBeenCalledWith(WARNING_NOTIFICATION_ID);
    expect(create).toHaveBeenCalledWith(WARNING_NOTIFICATION_ID, {
      type: 'basic',
      iconUrl: 'chrome-extension://x/icon/128.png',
      title: 'T',
      message: 'B',
      priority: 1,
    });
  });

  it('still creates the notification when clearing the old one fails', async () => {
    const create = vi.fn(async () => 'id');
    const clear = vi.fn(async () => {
      throw new Error('no such notification');
    });
    await showWarningNotification({ title: 'T', body: 'B', level: 'warn' }, { create, clear }, 'icon.png');
    expect(create).toHaveBeenCalledTimes(1);
  });
});
