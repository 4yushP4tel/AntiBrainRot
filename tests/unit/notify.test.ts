import { describe, expect, it, vi } from 'vitest';
import type { BackgroundPush } from '@/types/messages';
import type { StatusSnapshot } from '@/types/state';
import { broadcastStatus, pushToPages, pushToYouTubeTabs, type NotifyApi } from '@/lib/background/notify';

const push: BackgroundPush = { type: 'config', config: {} as never };

function api(overrides: Partial<NotifyApi> = {}) {
  const base = {
    queryTabs: vi.fn(async () => [{ id: 1 }, { id: 2 }, {}, { id: 3 }]),
    sendToTab: vi.fn(async (id: number) => {
      if (id === 2) throw new Error('Could not establish connection. Receiving end does not exist.');
    }),
    sendToPages: vi.fn(async () => undefined),
  };
  return { ...base, ...overrides } as typeof base;
}

describe('notify', () => {
  it('queries YouTube tabs by URL and sends to each one with an id, ignoring failures', async () => {
    const a = api();
    expect(await pushToYouTubeTabs(push, a)).toBe(2);
    expect(a.queryTabs).toHaveBeenCalledWith(['*://*.youtube.com/*']);
    expect(a.sendToTab.mock.calls.map((c) => c[0])).toEqual([1, 2, 3]);
  });

  it('survives tabs.query failing', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(await pushToYouTubeTabs(push, api({ queryTabs: vi.fn(async () => Promise.reject(new Error('no'))) }))).toBe(0);
  });

  it('pushToPages reports whether any page received it', async () => {
    expect(await pushToPages(push, api())).toBe(true);
    expect(await pushToPages(push, api({ sendToPages: vi.fn(async () => Promise.reject(new Error('none'))) }))).toBe(false);
  });

  it('broadcastStatus goes to tabs and pages', async () => {
    const a = api();
    const status = { phase: 'ok' } as StatusSnapshot;
    await broadcastStatus(status, a);
    expect(a.sendToTab).toHaveBeenCalledWith(1, { type: 'status', status });
    expect(a.sendToPages).toHaveBeenCalledWith({ type: 'status', status });
  });
});
