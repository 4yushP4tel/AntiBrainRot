import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import type { BackgroundPush } from '@/types/messages';
import { createController } from '@/lib/background/controller';
import { createStore, DEV_CLOCK_OFFSET_KEY, USAGE_STORAGE_KEY } from '@/lib/background/store';
import { defaultSettings, SETTINGS_STORAGE_KEY } from '@/lib/core/settings';
import { M, S, T0 } from './helpers/core';

let clock = T0;
const wall = () => clock;

function setup(flavor: 'production' | 'e2e' = 'production') {
  const store = createStore({ flavor, wall });
  const tabs: BackgroundPush[] = [];
  const pages: BackgroundPush[] = [];
  const deps = {
    store,
    flavor,
    blockedUrl: 'chrome-extension://x/blocked.html',
    wall,
    epoch: 'test',
    syncRules: vi.fn(async () => null),
    scheduleWake: vi.fn(async () => true),
    pushToTabs: vi.fn(async (p: BackgroundPush) => void tabs.push(p)),
    pushToPages: vi.fn(async (p: BackgroundPush) => void pages.push(p)),
  };
  return { controller: createController(deps), deps, tabs, pages, store };
}

const stored = async (key: string) => (await fakeBrowser.storage.local.get(key))[key];

beforeEach(() => {
  fakeBrowser.reset();
  clock = T0;
});

describe('controller: heartbeats', () => {
  it('counts time between visible beats and answers with status, config and msUntilLimit', async () => {
    const { controller } = setup();
    const first = await controller.heartbeat(1, true, 'start');
    expect(first.status.dailyUsedMs).toBe(0);
    expect(first.msUntilLimit).toBe(60 * M);
    expect(first.config).toEqual({
      hide: defaultSettings().hide,
      heartbeatMs: 15 * S,
      devBridge: false,
      blockedUrl: 'chrome-extension://x/blocked.html',
    });
    clock += 15 * S;
    const second = await controller.heartbeat(1, true, 'interval');
    expect(second.status.dailyUsedMs).toBe(15 * S);
    expect(second.msUntilLimit).toBe(60 * M - 15 * S);
    expect(((await stored(USAGE_STORAGE_KEY)) as { dailyUsedMs: number }).dailyUsedMs).toBe(15 * S);
  });

  it('two interleaved visible tabs never double-count', async () => {
    const { controller } = setup();
    await controller.heartbeat(1, true, 'start');
    await controller.heartbeat(2, true, 'start');
    for (let i = 0; i < 4; i++) {
      clock += 7_500;
      await controller.heartbeat(1, true, 'interval');
      clock += 7_500;
      await controller.heartbeat(2, true, 'interval');
    }
    expect((await controller.getStatus()).dailyUsedMs).toBe(60 * S);
  });

  it('a hidden beat gives msUntilLimit null and stops that tab counting', async () => {
    const { controller } = setup();
    await controller.heartbeat(1, true, 'start');
    clock += 10 * S;
    const hidden = await controller.heartbeat(1, false, 'visibility');
    expect(hidden.msUntilLimit).toBeNull();
    expect(hidden.status.dailyUsedMs).toBe(10 * S);
    clock += 10 * S;
    expect((await controller.heartbeat(1, false, 'interval')).status.dailyUsedMs).toBe(10 * S);
  });

  it('concurrent beats from many tabs are all applied (queue)', async () => {
    const { controller, store } = setup();
    await Promise.all(Array.from({ length: 20 }, (_, i) => controller.heartbeat(i, true, 'start')));
    expect(Object.keys((await store.read()).usage.visibleTabs)).toHaveLength(20);
  });

  it('tabGone counts up to now and forgets the tab', async () => {
    const { controller, store } = setup();
    await controller.heartbeat(4, true, 'start');
    clock += 5 * S;
    await controller.tabGone(4);
    const { usage } = await store.read();
    expect(usage.dailyUsedMs).toBe(5 * S);
    expect(usage.visibleTabs).toEqual({});
  });
});

describe('controller: effects', () => {
  it('syncs DNR with the real blocked flag and schedules the wake alarm', async () => {
    const { controller, deps } = setup();
    await controller.getStatus();
    expect(deps.syncRules).toHaveBeenLastCalledWith({ blocked: false, hideShorts: true });
    expect(deps.scheduleWake).toHaveBeenLastCalledWith(new Date(2027, 0, 11).getTime()); // next local midnight

    const settings = defaultSettings();
    settings.limits.dailyLimitMs = M;
    settings.hide.shorts = false;
    const { state } = await controller.evaluateAndApply('x');
    await fakeBrowser.storage.local.set({ [SETTINGS_STORAGE_KEY]: settings, [USAGE_STORAGE_KEY]: { ...state, dailyUsedMs: M } });
    const blocked = await controller.getStatus();
    expect(blocked.phase).toBe('blocked');
    expect(deps.syncRules).toHaveBeenLastCalledWith({ blocked: true, hideShorts: false });
  });

  it('pushes status/config only when they change, not on every beat', async () => {
    const { controller, tabs, pages } = setup();
    await controller.heartbeat(1, true, 'start');
    clock += 15 * S;
    await controller.heartbeat(1, true, 'interval');
    await new Promise((r) => setTimeout(r, 0));
    expect(tabs.map((p) => p.type)).toEqual(['config', 'status']);
    expect(pages.map((p) => p.type)).toEqual(['status']);

    const save = await controller.saveSettings({ hide: { homeFeed: false } });
    expect(save.ok).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(tabs.map((p) => p.type)).toEqual(['config', 'status', 'config', 'status']);
    const pushed = tabs[2] as Extract<BackgroundPush, { type: 'config' }>;
    expect(pushed.config.hide.homeFeed).toBe(false);
  });

  it('pushes due warnings to the tabs', async () => {
    const { controller, tabs } = setup();
    await controller.saveSettings({ limits: { dailyLimitMs: 6 * M } });
    await controller.heartbeat(1, true, 'start');
    for (let i = 0; i < 4; i++) {
      clock += 15 * S;
      await controller.heartbeat(1, true, 'interval');
    }
    await new Promise((r) => setTimeout(r, 0));
    expect(tabs.filter((p) => p.type === 'warning')).toEqual([
      {
        type: 'warning',
        event: { thresholdMs: 5 * M, limitingKind: 'daily', remainingMs: 5 * M },
        stamp: { epoch: 'test', seq: expect.any(Number) },
      },
    ]);
  });

  it('keeps going (and logs) when DNR, alarms or pushes fail', async () => {
    const { controller, deps } = setup();
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    deps.syncRules.mockRejectedValueOnce(new Error('dnr'));
    deps.scheduleWake.mockRejectedValueOnce(new Error('alarm'));
    deps.pushToTabs.mockRejectedValue(new Error('push'));
    expect((await controller.getStatus()).phase).toBe('ok');
    await new Promise((r) => setTimeout(r, 0));
    expect(error).toHaveBeenCalledWith('[abr] DNR sync failed', expect.any(Error));
    expect(error).toHaveBeenCalledWith('[abr] wake alarm failed', expect.any(Error));
  });

  it('converts the wake time to real time when a dev clock offset is set', async () => {
    const { controller, deps } = setup('e2e');
    await fakeBrowser.storage.local.set({ [DEV_CLOCK_OFFSET_KEY]: 60 * M });
    const result = await controller.evaluateAndApply('x');
    expect(result.status.now).toBe(T0 + 60 * M);
    expect(deps.scheduleWake).toHaveBeenLastCalledWith(result.nextWakeAt - 60 * M);
  });
});

describe('controller: stamps and the read-only status', () => {
  it('stamps every evaluation in queue order; replies and pushes share the stamp', async () => {
    const { controller, tabs } = setup();
    const replies = await Promise.all([1, 2, 3].map((id) => controller.heartbeat(id, true, 'start')));
    expect(replies.map((r) => r.stamp)).toEqual([
      { epoch: 'test', seq: 1 },
      { epoch: 'test', seq: 2 },
      { epoch: 'test', seq: 3 },
    ]);
    await new Promise((r) => setTimeout(r, 0));
    expect(tabs[0]?.stamp).toEqual({ epoch: 'test', seq: 1 });
  });

  it('a random epoch by default', async () => {
    const store = createStore({ flavor: 'production', wall });
    const mk = () =>
      createController({
        store,
        flavor: 'production',
        blockedUrl: 'b',
        wall,
        syncRules: async () => null,
        scheduleWake: async () => true,
        pushToTabs: async () => 0,
        pushToPages: async () => true,
      });
    const a = (await mk().evaluateAndApply('x')).stamp.epoch;
    const b = (await mk().evaluateAndApply('x')).stamp.epoch;
    expect(a).not.toBe(b);
  });

  it('getStatus is read-only once the status was applied (no write, no DNR/alarm work)', async () => {
    const { controller, deps } = setup();
    await controller.heartbeat(1, true, 'start');
    clock += 10 * S;
    const set = vi.spyOn(fakeBrowser.storage.local, 'set');
    deps.syncRules.mockClear();
    deps.scheduleWake.mockClear();
    const status = await controller.getStatus();
    expect(status.now).toBe(T0 + 10 * S);
    expect(status.dailyUsedMs).toBe(0); // usage is only counted by beats
    expect(set).not.toHaveBeenCalled();
    expect(deps.syncRules).not.toHaveBeenCalled();
    expect(deps.scheduleWake).not.toHaveBeenCalled();
  });

  it('getStatus evaluates fully when the status changed since it was applied (late alarm, fresh worker)', async () => {
    const { controller, deps } = setup();
    expect((await controller.getStatus()).phase).toBe('ok'); // fresh worker: nothing applied yet
    expect(deps.syncRules).toHaveBeenCalledTimes(1);

    await controller.saveSettings({ limits: { sessionLimitMs: M, cooldownMs: M } });
    await controller.heartbeat(1, true, 'start');
    for (let i = 0; i < 4; i++) {
      clock += 15 * S;
      await controller.heartbeat(1, true, 'interval');
    }
    expect(deps.syncRules).toHaveBeenLastCalledWith({ blocked: true, hideShorts: true });
    clock += M; // cooldown over, but no alarm ran
    expect((await controller.getStatus()).phase).toBe('ok');
    expect(deps.syncRules).toHaveBeenLastCalledWith({ blocked: false, hideShorts: true });
  });
});

describe('controller: settings', () => {
  it('saveSettings validates, stores and applies immediately (even while blocked)', async () => {
    const { controller } = setup();
    expect(await controller.saveSettings({ limits: { dailyLimitMs: 30 * S } })).toMatchObject({ ok: false });
    expect(await controller.saveSettings('nope')).toEqual({ ok: false, errors: ['settings must be an object'] });

    await controller.heartbeat(1, true, 'start');
    const lowered = await controller.saveSettings({ limits: { dailyLimitMs: M } });
    expect(lowered.ok).toBe(true);
    clock += 15 * S;
    await controller.heartbeat(1, true, 'interval');
    clock += 15 * S;
    await controller.heartbeat(1, true, 'interval');
    clock += 15 * S;
    await controller.heartbeat(1, true, 'interval');
    clock += 15 * S;
    const blocked = await controller.heartbeat(1, true, 'interval');
    expect(blocked.status.phase).toBe('blocked');
    expect(blocked.msUntilLimit).toBeNull();

    const raised = await controller.saveSettings({ limits: { dailyLimitMs: 2 * M } });
    expect(raised).toMatchObject({ ok: true, status: { phase: 'ok' } });
    expect(((await stored(SETTINGS_STORAGE_KEY)) as { limits: { dailyLimitMs: number } }).limits.dailyLimitMs).toBe(2 * M);
  });

  it('getContentConfig reflects the stored settings; dev builds enable the bridge', async () => {
    const { controller } = setup('e2e');
    await fakeBrowser.storage.local.set({ [SETTINGS_STORAGE_KEY]: { ...defaultSettings(), hide: { ...defaultSettings().hide, related: false } } });
    expect(await controller.getContentConfig()).toEqual({
      hide: { thumbnails: true, shorts: true, homeFeed: true, related: false },
      heartbeatMs: 2 * S,
      devBridge: true,
      blockedUrl: 'chrome-extension://x/blocked.html',
    });
  });
});
