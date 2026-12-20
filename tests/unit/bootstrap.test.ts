import { describe, expect, it } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import type { LimitSettings } from '@/types/settings';

describe('bootstrap', () => {
  it('runs in the fixed test time zone', () => {
    expect(process.env.TZ).toBe('America/New_York');
    // 2024-07-01T04:00:00Z is local midnight in New York (EDT, UTC-4).
    expect(new Date(Date.UTC(2024, 6, 1, 4)).getHours()).toBe(0);
  });

  it('resolves the @/types alias', () => {
    const limits: LimitSettings = { dailyMinutes: 60, sessionMinutes: 60, cooldownMinutes: 60 };
    expect(limits.dailyMinutes).toBe(60);
  });

  it('provides the WXT fake browser storage', async () => {
    await fakeBrowser.storage.local.set({ hello: 'world' });
    expect(await fakeBrowser.storage.local.get('hello')).toEqual({ hello: 'world' });
  });
});
