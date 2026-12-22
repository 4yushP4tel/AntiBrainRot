import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import {
  createStore,
  DEV_CLOCK_OFFSET_KEY,
  loadSettings,
  restrictStorageToTrustedContexts,
  USAGE_STORAGE_KEY,
} from '@/lib/background/store';
import { defaultSettings, SETTINGS_STORAGE_KEY } from '@/lib/core/settings';
import { CORRUPT_COUNTER_MS, initialUsageState } from '@/lib/core/usage';
import { M, S, T0 } from './helpers/core';

const wall = () => T0;
const local = () => fakeBrowser.storage.local;
const stored = async (key: string) => (await local().get(key))[key];

beforeEach(() => fakeBrowser.reset());

describe('createStore: load + sanitize', () => {
  it('gives defaults and a fresh usage state when storage is empty, writing nothing', async () => {
    const store = createStore({ flavor: 'production', wall });
    const s = await store.read();
    expect(s.settings).toEqual(defaultSettings());
    expect(s.settingsValid).toBe(true);
    expect(s.usage).toEqual(initialUsageState(T0));
    expect(s.devClockOffsetMs).toBe(0);
    expect(s.now).toBe(T0);
    expect(await local().get(null)).toEqual({});
  });

  it('sanitizes corrupted usage and invalid settings on load', async () => {
    await local().set({
      [SETTINGS_STORAGE_KEY]: { limits: { dailyLimitMs: -5 } },
      [USAGE_STORAGE_KEY]: { ...initialUsageState(T0), dailyUsedMs: 'lots', session: null, extra: 1 },
    });
    const s = await createStore({ flavor: 'production', wall }).read();
    expect(s.settingsValid).toBe(false);
    expect(s.settings).toEqual(defaultSettings());
    // Unreadable counters fail closed: today's budget counts as used up, the session as at its cap.
    expect(s.usage.dailyUsedMs).toBe(CORRUPT_COUNTER_MS);
    expect(s.usage.session.usedMs).toBe(CORRUPT_COUNTER_MS);
    expect(s.usage).not.toHaveProperty('extra');
  });

  it('keeps valid stored settings', async () => {
    const custom = defaultSettings();
    custom.limits.sessionLimitMs = 30 * M;
    custom.hide.homeFeed = false;
    await local().set({ [SETTINGS_STORAGE_KEY]: custom });
    expect((await createStore({ flavor: 'production', wall }).read()).settings).toEqual(custom);
  });

  it('loadSettings: missing → defaults (valid), seconds-based limits are invalid in production', () => {
    expect(loadSettings(undefined, 'production')).toEqual({ settings: defaultSettings(), valid: true });
    const dev = { limits: { sessionLimitMs: 30 * S } };
    expect(loadSettings(dev, 'production').valid).toBe(false);
    expect(loadSettings(dev, 'e2e').settings.limits.sessionLimitMs).toBe(30 * S);
  });

  it('applies the dev clock offset only outside production', async () => {
    await local().set({ [DEV_CLOCK_OFFSET_KEY]: 5 * M });
    expect((await createStore({ flavor: 'e2e', wall }).read()).now).toBe(T0 + 5 * M);
    const prod = await createStore({ flavor: 'production', wall }).read();
    expect(prod.now).toBe(T0);
    expect(prod.devClockOffsetMs).toBe(0);
    await local().set({ [DEV_CLOCK_OFFSET_KEY]: 'x' });
    expect((await createStore({ flavor: 'e2e', wall }).read()).devClockOffsetMs).toBe(0);
  });
});

describe('createStore: mutate', () => {
  it('writes only the keys that were returned and changed', async () => {
    const store = createStore({ flavor: 'e2e', wall });
    const set = vi.spyOn(fakeBrowser.storage.local, 'set');
    const r = await store.mutate((s) => ({ usage: { ...s.usage, dailyUsedMs: 7 }, result: 'done' }));
    expect(r).toBe('done');
    expect(set).toHaveBeenCalledTimes(1);
    expect(Object.keys(set.mock.calls[0]?.[0] ?? {})).toEqual([USAGE_STORAGE_KEY]);

    // Same value again → no write; settings equal to stored → no write.
    await store.mutate((s) => ({ usage: s.usage, result: null }));
    expect(set).toHaveBeenCalledTimes(1);
    await store.mutate((s) => ({ settings: s.settings, result: null }));
    expect(set).toHaveBeenCalledTimes(2); // nothing stored before: the defaults are written once
    await store.mutate((s) => ({ settings: s.settings, result: null }));
    expect(set).toHaveBeenCalledTimes(2);
  });

  it('never writes the dev clock offset in production', async () => {
    const store = createStore({ flavor: 'production', wall });
    await store.mutate(() => ({ devClockOffsetMs: 10 * M, result: null }));
    expect(await stored(DEV_CLOCK_OFFSET_KEY)).toBeUndefined();

    const dev = createStore({ flavor: 'development', wall });
    await dev.mutate(() => ({ devClockOffsetMs: 10 * M, result: null }));
    expect(await stored(DEV_CLOCK_OFFSET_KEY)).toBe(10 * M);
    expect((await dev.read()).now).toBe(T0 + 10 * M);
  });

  it('50 concurrent mutations lose nothing', async () => {
    const store = createStore({ flavor: 'production', wall });
    // Make every storage call async with jitter, so unqueued read-modify-write would interleave.
    const realGet = fakeBrowser.storage.local.get.bind(fakeBrowser.storage.local);
    vi.spyOn(fakeBrowser.storage.local, 'get').mockImplementation(async (keys) => {
      await new Promise((r) => setTimeout(r, Math.random() * 3));
      return realGet(keys as never);
    });
    const results = await Promise.all(
      Array.from({ length: 50 }, (_, i) =>
        store.mutate(async (s) => {
          await new Promise((r) => setTimeout(r, Math.random() * 2));
          return { usage: { ...s.usage, dailyUsedMs: s.usage.dailyUsedMs + 1 }, result: i };
        }),
      ),
    );
    expect(results).toEqual(Array.from({ length: 50 }, (_, i) => i));
    expect(((await stored(USAGE_STORAGE_KEY)) as { dailyUsedMs: number }).dailyUsedMs).toBe(50);
  });

  it('a failing mutation rejects, writes nothing and does not block the queue', async () => {
    const store = createStore({ flavor: 'production', wall });
    const bad = store.mutate(() => {
      throw new Error('nope');
    });
    const good = store.mutate((s) => ({ usage: { ...s.usage, dailyUsedMs: 1 }, result: 'ok' }));
    await expect(bad).rejects.toThrow('nope');
    await expect(good).resolves.toBe('ok');
    expect(((await stored(USAGE_STORAGE_KEY)) as { dailyUsedMs: number }).dailyUsedMs).toBe(1);
  });

  it('runs `after` inside the queue, after the write', async () => {
    const store = createStore({ flavor: 'production', wall });
    const order: string[] = [];
    const first = store.mutate((s) => ({
      usage: { ...s.usage, dailyUsedMs: 1 },
      result: 1,
      after: async () => {
        order.push(`after1:${((await stored(USAGE_STORAGE_KEY)) as { dailyUsedMs: number }).dailyUsedMs}`);
        await new Promise((r) => setTimeout(r, 5));
        order.push('after1-done');
      },
    }));
    const second = store.mutate(() => {
      order.push('fn2');
      return { result: 2 };
    });
    await Promise.all([first, second]);
    expect(order).toEqual(['after1:1', 'after1-done', 'fn2']);
  });
});

describe('restrictStorageToTrustedContexts', () => {
  it('reports unsupported when the API is missing', async () => {
    expect(await restrictStorageToTrustedContexts({})).toBe('unsupported');
  });

  it('calls setAccessLevel with TRUSTED_CONTEXTS', async () => {
    const setAccessLevel = vi.fn(async () => undefined);
    expect(await restrictStorageToTrustedContexts({ setAccessLevel })).toBe('restricted');
    expect(setAccessLevel).toHaveBeenCalledWith({ accessLevel: 'TRUSTED_CONTEXTS' });
  });

  it('reports a failure instead of throwing', async () => {
    const setAccessLevel = vi.fn(async () => {
      throw new Error('not allowed');
    });
    expect(await restrictStorageToTrustedContexts({ setAccessLevel })).toBe('failed: not allowed');
    expect(await restrictStorageToTrustedContexts({ setAccessLevel: () => Promise.reject('x') })).toBe('failed: x');
  });
});
