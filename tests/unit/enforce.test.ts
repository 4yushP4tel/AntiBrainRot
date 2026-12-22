import { describe, expect, it, vi } from 'vitest';
import {
  blockOpenTabs,
  createTabEvictor,
  EVICT_INTERVAL_MS,
  guardNavigation,
  isBlockAck,
  redirectRemainingTabs,
  type BlockPush,
  type EnforceApi,
  type EvictApi,
} from '@/lib/background/enforce';
import { SEND_TIMEOUT_MS, type TabInfo } from '@/lib/background/notify';

const BLOCKED = 'chrome-extension://abc/blocked.html';
const YES = async () => true;
const NO = async () => false;
const PUSH: BlockPush = {
  type: 'block',
  block: { reasons: ['daily'], until: 1, dailyResetsAt: 1, cooldownEndsAt: null },
  stamp: { epoch: 'e', seq: 1 },
};

function fakeApi(tabs: TabInfo[], replies: Record<number, unknown | Error>) {
  const updated: [number, string][] = [];
  const api: EnforceApi = {
    queryTabs: vi.fn(async () => tabs),
    sendToTab: vi.fn(async (id: number) => {
      const reply = replies[id];
      if (reply instanceof Error) throw reply;
      return reply;
    }),
    updateTab: vi.fn(async (id: number, url: string) => {
      if (id === 666) throw new Error('No tab with id');
      updated.push([id, url]);
    }),
  };
  return { api, updated };
}

describe('isBlockAck', () => {
  it.each([
    [{ blocked: true }, true],
    [{ blocked: false }, true],
    [{ ok: true }, false],
    [undefined, false],
    [null, false],
    ['blocked', false],
  ])('%j → %s', (reply, expected) => {
    expect(isBlockAck(reply)).toBe(expected);
  });
});

describe('blockOpenTabs', () => {
  it('queries all three blocked domains and sends the block push to each tab', async () => {
    const { api } = fakeApi([{ id: 1, url: 'https://www.youtube.com/' }], { 1: { blocked: true } });
    await blockOpenTabs(PUSH, BLOCKED, YES, api);
    expect(api.queryTabs).toHaveBeenCalledWith(['*://*.youtube.com/*', '*://youtu.be/*', '*://*.youtube-nocookie.com/*']);
    expect(api.sendToTab).toHaveBeenCalledWith(1, PUSH);
  });

  it('acknowledging tabs leave by themselves; the rest are navigated with tabs.update (keeping ?from=)', async () => {
    const tabs: TabInfo[] = [
      { id: 1, url: 'https://www.youtube.com/watch?v=a&t=5' }, // live content script
      { id: 2, url: 'https://www.youtube.com/watch?v=b' }, // orphaned: no receiver
      { id: 3, url: 'https://www.youtube-nocookie.com/embed/x' }, // no content script there
      { id: 4, url: 'https://music.youtube.com/' }, // answers something unexpected
      { id: 5, url: 'https://m.youtube.com/' }, // stale push: knows a newer, unblocked status
      { url: 'https://www.youtube.com/' }, // no id: ignored
    ];
    const { api, updated } = fakeApi(tabs, {
      1: { blocked: true },
      2: new Error('Could not establish connection. Receiving end does not exist.'),
      3: new Error('Could not establish connection. Receiving end does not exist.'),
      4: { ok: true },
      5: { blocked: false },
    });
    const outcome = await blockOpenTabs(PUSH, BLOCKED, YES, api);
    expect(outcome).toEqual({ acked: [1, 5], redirected: [2, 3, 4] });
    expect(updated.sort((a, b) => a[0] - b[0])).toEqual([
      [2, `${BLOCKED}?from=${encodeURIComponent('https://www.youtube.com/watch?v=b')}`],
      [3, `${BLOCKED}?from=${encodeURIComponent('https://www.youtube-nocookie.com/embed/x')}`],
      [4, `${BLOCKED}?from=${encodeURIComponent('https://music.youtube.com/')}`],
    ]);
  });

  it('never navigates a tab whose url it cannot see; a loading tab keeps its pendingUrl as ?from=', async () => {
    const { api, updated } = fakeApi(
      [{ id: 7 }, { id: 8, pendingUrl: 'https://www.youtube.com/results?search_query=chess' }, { id: 666, url: 'https://www.youtube.com/' }],
      { 7: new Error('x'), 8: new Error('x'), 666: new Error('x') },
    );
    expect(await blockOpenTabs(PUSH, BLOCKED, YES, api)).toEqual({ acked: [], redirected: [8] });
    expect(updated).toEqual([[8, `${BLOCKED}?from=${encodeURIComponent('https://www.youtube.com/results?search_query=chess')}`]]);
    // Every tabs.update target carries ?from= (a bare blocked.html never comes from tabs.update).
    expect(updated.every(([, url]) => url.startsWith(`${BLOCKED}?from=`))).toBe(true);
  });

  it('a tab that never answers the block push (frozen page) is moved with tabs.update after the timeout', async () => {
    vi.useFakeTimers();
    try {
      const { api, updated } = fakeApi([{ id: 4, url: 'https://www.youtube.com/watch?v=f' }], {});
      vi.mocked(api.sendToTab).mockImplementation(() => new Promise(() => undefined));
      const outcome = blockOpenTabs(PUSH, BLOCKED, YES, api);
      await vi.advanceTimersByTimeAsync(SEND_TIMEOUT_MS);
      expect(await outcome).toEqual({ acked: [], redirected: [4] });
      expect(updated).toEqual([[4, `${BLOCKED}?from=${encodeURIComponent('https://www.youtube.com/watch?v=f')}`]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does nothing at all when a fresh check says the block is over (a queued block push ran late)', async () => {
    const { api, updated } = fakeApi([{ id: 1, url: 'https://www.youtube.com/' }], { 1: new Error('x') });
    expect(await blockOpenTabs(PUSH, BLOCKED, NO, api)).toEqual({ acked: [], redirected: [] });
    expect(api.queryTabs).not.toHaveBeenCalled();
    expect(api.sendToTab).not.toHaveBeenCalled();
    expect(updated).toEqual([]);
  });

  it('re-checks before each tabs.update: a block lifted while the push was out moves no tab', async () => {
    const { api, updated } = fakeApi([{ id: 2, url: 'https://www.youtube.com/watch?v=b' }], { 2: new Error('x') });
    const checks = [true, false];
    const stillBlocked = vi.fn(async () => checks.shift() ?? false);
    expect(await blockOpenTabs(PUSH, BLOCKED, stillBlocked, api)).toEqual({ acked: [], redirected: [] });
    expect(stillBlocked).toHaveBeenCalledTimes(2);
    expect(updated).toEqual([]);
  });

  it('resolves with nothing when tabs.query fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { api } = fakeApi([], {});
    vi.mocked(api.queryTabs).mockRejectedValueOnce(new Error('nope'));
    expect(await blockOpenTabs(PUSH, BLOCKED, YES, api)).toEqual({ acked: [], redirected: [] });
    expect(warn).toHaveBeenCalled();
  });
});

describe('redirectRemainingTabs', () => {
  it('navigates only tabs still on a blocked domain', async () => {
    const { api, updated } = fakeApi(
      [
        { id: 1, url: 'https://www.youtube.com/watch?v=a' },
        { id: 2, url: BLOCKED },
        { id: 3 },
        { id: 4, url: 'https://youtu.be/xyz' },
        { id: 666, url: 'https://www.youtube.com/' },
      ],
      {},
    );
    expect(await redirectRemainingTabs(BLOCKED, YES, api)).toEqual([1, 4]);
    expect(updated.map(([id]) => id)).toEqual([1, 4]);
    expect(api.sendToTab).not.toHaveBeenCalled();
  });

  it('stops as soon as a fresh check says not blocked', async () => {
    const { api, updated } = fakeApi([{ id: 1, url: 'https://www.youtube.com/' }, { id: 2, url: 'https://www.youtube.com/' }], {});
    const checks = [true, false];
    expect(await redirectRemainingTabs(BLOCKED, async () => checks.shift() ?? false, api)).toEqual([1]);
    expect(updated.map(([id]) => id)).toEqual([1]);
    expect(await redirectRemainingTabs(BLOCKED, NO, api)).toEqual([]);
  });
});

describe('guardNavigation', () => {
  const deps = (blocked: boolean) => ({
    isBlocked: vi.fn(async () => blocked),
    blockedUrl: BLOCKED,
    updateTab: vi.fn(async () => undefined),
    tabGone: vi.fn(async () => undefined),
  });

  it('while blocked, a navigation to YouTube is sent to the blocked page and the tab stops counting', async () => {
    const d = deps(true);
    expect(await guardNavigation(9, 'https://www.youtube.com/watch?v=z', d)).toBe(true);
    expect(d.updateTab).toHaveBeenCalledWith(9, `${BLOCKED}?from=${encodeURIComponent('https://www.youtube.com/watch?v=z')}`);
    expect(d.tabGone).toHaveBeenCalledWith(9);
  });

  it('does nothing when not blocked', async () => {
    const d = deps(false);
    expect(await guardNavigation(9, 'https://www.youtube.com/', d)).toBe(false);
    expect(d.updateTab).not.toHaveBeenCalled();
    expect(d.tabGone).not.toHaveBeenCalled();
  });

  it.each([undefined, BLOCKED, 'https://example.com/?u=youtube.com', 'chrome://newtab/'])(
    'ignores non-YouTube urls without asking for the status (%s)',
    async (url) => {
      const d = deps(true);
      expect(await guardNavigation(9, url, d)).toBe(false);
      expect(d.isBlocked).not.toHaveBeenCalled();
    },
  );

  it('a tab closed meanwhile is still forgotten', async () => {
    const d = deps(true);
    d.updateTab.mockRejectedValueOnce(new Error('No tab'));
    expect(await guardNavigation(9, 'https://youtu.be/a', d)).toBe(false);
    expect(d.tabGone).toHaveBeenCalledWith(9);
  });
});

describe('createTabEvictor (a blocked tab that keeps talking to the background)', () => {
  function evictApi(urls: Record<number, string | undefined> = {}) {
    const calls: string[] = [];
    const api: EvictApi = {
      updateTab: vi.fn(async (id: number, url: string) => void calls.push(`go ${id} ${url}`)),
      setMuted: vi.fn(async (id: number, muted: boolean) => void calls.push(`${muted ? 'mute' : 'unmute'} ${id}`)),
      tabUrl: vi.fn(async (id: number) => {
        if (!(id in urls)) throw new Error('No tab');
        return urls[id];
      }),
    };
    return { api, calls };
  }
  const WATCH = 'https://www.youtube.com/watch?v=a';

  it('mutes and navigates the tab, at most once per EVICT_INTERVAL_MS per tab', async () => {
    let t = 1_000;
    const { api, calls } = evictApi();
    const evictor = createTabEvictor(BLOCKED, api, () => t);
    expect(await evictor.evict(7, WATCH)).toBe(true);
    expect(calls).toEqual([`mute 7`, `go 7 ${BLOCKED}?from=${encodeURIComponent(WATCH)}`]);
    t += EVICT_INTERVAL_MS - 1;
    expect(await evictor.evict(7, WATCH)).toBe(false); // rate-limited
    expect(await evictor.evict(8, WATCH)).toBe(true); // other tabs are independent
    t += 1;
    expect(await evictor.evict(7, WATCH)).toBe(true);
    expect(evictor.muted).toEqual([7, 8]);
    expect(EVICT_INTERVAL_MS).toBe(3_000);
  });

  it('never touches a tab that is not on a blocked domain (or whose url is hidden)', async () => {
    const { api, calls } = evictApi();
    const evictor = createTabEvictor(BLOCKED, api);
    expect(await evictor.evict(1, 'https://example.com/')).toBe(false);
    expect(await evictor.evict(2, undefined)).toBe(false);
    expect(await evictor.evict(3, 'https://accounts.youtube.com/')).toBe(false);
    expect(calls).toEqual([]);
  });

  it('a tab closed meanwhile is not remembered as muted and is not an error', async () => {
    const { api } = evictApi();
    api.setMuted = vi.fn(async () => {
      throw new Error('No tab');
    });
    api.updateTab = vi.fn(async () => {
      throw new Error('No tab');
    });
    const evictor = createTabEvictor(BLOCKED, api);
    expect(await evictor.evict(5, WATCH)).toBe(false);
    expect(evictor.muted).toEqual([]);
  });

  it('on unblock unmutes only the tabs it muted that are still on YouTube or the blocked page', async () => {
    let t = 0;
    const { api, calls } = evictApi({
      1: WATCH,
      2: `${BLOCKED}?from=x`,
      3: 'https://example.com/', // moved on: its mute state is the user's now
      // 4: closed
    });
    const evictor = createTabEvictor(BLOCKED, api, () => (t += EVICT_INTERVAL_MS));
    for (const id of [1, 2, 3, 4]) await evictor.evict(id, WATCH);
    calls.length = 0;
    await evictor.unblocked();
    expect(calls).toEqual(['unmute 1', 'unmute 2']);
    expect(evictor.muted).toEqual([]);
  });

  it('on unblock also unmutes tabs an earlier worker muted (Chrome remembers who muted a tab)', async () => {
    const { api, calls } = evictApi({ 11: WATCH, 12: 'https://example.com/' });
    api.mutedByUs = vi.fn(async () => [11, 12]);
    const evictor = createTabEvictor(BLOCKED, api);
    await evictor.unblocked();
    expect(calls).toEqual(['unmute 11']);
    api.mutedByUs = vi.fn(async () => Promise.reject(new Error('query failed')));
    await expect(evictor.unblocked()).resolves.toBeUndefined();
  });

  it('left() unmutes a tab that reached the blocked page and resets its rate limit', async () => {
    const { api, calls } = evictApi();
    const evictor = createTabEvictor(BLOCKED, api, () => 0);
    await evictor.evict(9, WATCH);
    await evictor.left(9);
    await evictor.left(9); // not muted any more: nothing to do
    expect(calls.filter((c) => c.startsWith('unmute'))).toEqual(['unmute 9']);
    expect(await evictor.evict(9, WATCH)).toBe(true); // the rate limit was reset
  });
});
