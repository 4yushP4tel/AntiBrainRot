import { describe, expect, it, vi } from 'vitest';
import type { BackgroundPush } from '@/types/messages';
import {
  createPushQueue,
  pushToPages,
  pushToYouTubeTabs,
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
    expect(a.queryTabs).toHaveBeenCalledWith(['*://*.youtube.com/*']);
    expect(a.sendToTab.mock.calls.map((c) => c[0])).toEqual([1, 2, 3]);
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
