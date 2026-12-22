import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { PING, reviveOrphanedTabs, reviveOrphanedTabsOnce, TABS_CHECKED_KEY, type ReviveApi } from '@/lib/background/tabs';

function api(tabs: { id?: number; status?: string; discarded?: boolean; active?: boolean; audible?: boolean }[], live: number[]) {
  return {
    queryTabs: vi.fn(async () => tabs),
    sendToTab: vi.fn(async (id: number) => {
      if (!live.includes(id)) throw new Error('Could not establish connection. Receiving end does not exist.');
      return { ok: true };
    }),
    reloadTab: vi.fn(async (id: number) => {
      if (id === 99) throw new Error('No tab with id: 99');
    }),
  } satisfies ReviveApi;
}

beforeEach(() => fakeBrowser.reset());

describe('reviveOrphanedTabs', () => {
  it('pings loaded YouTube tabs and reloads only those without a live content script', async () => {
    const a = api(
      [
        { id: 1, status: 'complete' },
        { id: 2, status: 'complete' },
        { id: 3, status: 'loading' },
        { id: 4, status: 'complete', discarded: true },
        { status: 'complete' },
        { id: 99, status: 'complete' },
      ],
      [1],
    );
    expect(await reviveOrphanedTabs(a)).toEqual([2]);
    expect(a.queryTabs).toHaveBeenCalledWith(['*://*.youtube.com/*', '*://*.youtube-nocookie.com/*']);
    expect(a.sendToTab.mock.calls).toEqual([
      [1, PING],
      [2, PING],
      [99, PING],
    ]);
    expect(a.reloadTab.mock.calls.map((c) => c[0])).toEqual([2, 99]);
  });

  it('never reloads the tab the user is looking at (active in its window) or listening to (audible)', async () => {
    const a = api(
      [
        { id: 1, status: 'complete', active: true },
        { id: 2, status: 'complete', audible: true },
        { id: 3, status: 'complete', active: false, audible: false },
      ],
      [],
    );
    expect(await reviveOrphanedTabs(a)).toEqual([3]);
    expect(a.sendToTab.mock.calls.map((c) => c[0])).toEqual([3]);
  });

  it('runs once per extension session (flag in storage.session)', async () => {
    const a = api([{ id: 5, status: 'complete' }], []);
    expect(await reviveOrphanedTabsOnce(fakeBrowser.storage.session, a)).toEqual([5]);
    expect((await fakeBrowser.storage.session.get(TABS_CHECKED_KEY))[TABS_CHECKED_KEY]).toBe(true);
    expect(await reviveOrphanedTabsOnce(fakeBrowser.storage.session, a)).toBeNull();
    expect(a.reloadTab).toHaveBeenCalledTimes(1);
  });
});
