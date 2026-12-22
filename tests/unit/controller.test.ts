import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import type { ToastPayload } from '@/types/content';
import type { BackgroundPush } from '@/types/messages';
import { createController, EFFECT_TIMEOUT_MS, MAX_EFFECT_ERRORS } from '@/lib/background/controller';
import { createStore, DEV_CLOCK_OFFSET_KEY, USAGE_STORAGE_KEY } from '@/lib/background/store';
import { defaultSettings, SETTINGS_STORAGE_KEY } from '@/lib/core/settings';
import { M, S, T0 } from './helpers/core';

let clock = T0;
const wall = () => clock;

function setup(flavor: 'production' | 'e2e' = 'production') {
  const store = createStore({ flavor, wall });
  const tabs: BackgroundPush[] = [];
  const pages: BackgroundPush[] = [];
  const blocks: BackgroundPush[] = [];
  const notifications: ToastPayload[] = [];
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
    enforceBlock: vi.fn(async (p: BackgroundPush) => void blocks.push(p)),
    showNotification: vi.fn(async (t: ToastPayload) => void notifications.push(t)),
  };
  return { controller: createController(deps), deps, tabs, pages, blocks, notifications, store };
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
    expect(deps.syncRules).toHaveBeenLastCalledWith({ blocked: false, hideShorts: true, blockedUrl: 'chrome-extension://x/blocked.html', accessWithheld: false });
    expect(deps.scheduleWake).toHaveBeenLastCalledWith(new Date(2027, 0, 11).getTime()); // next local midnight

    const settings = defaultSettings();
    settings.limits.dailyLimitMs = M;
    settings.hide.shorts = false;
    const { state } = await controller.evaluateAndApply('x');
    await fakeBrowser.storage.local.set({ [SETTINGS_STORAGE_KEY]: settings, [USAGE_STORAGE_KEY]: { ...state, dailyUsedMs: M } });
    const blocked = await controller.getStatus();
    expect(blocked.phase).toBe('blocked');
    expect(deps.syncRules).toHaveBeenLastCalledWith({ blocked: true, hideShorts: false, blockedUrl: 'chrome-extension://x/blocked.html', accessWithheld: false });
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

  /** Watches one tab for `beats` × 15 s. */
  async function watchFor(controller: ReturnType<typeof setup>['controller'], beats: number) {
    await controller.heartbeat(1, true, 'start');
    for (let i = 0; i < beats; i++) {
      clock += 15 * S;
      await controller.heartbeat(1, true, 'interval');
    }
    await new Promise((r) => setTimeout(r, 0));
  }

  it('pushes due warnings to the tabs (with the toast text) and shows a system notification', async () => {
    const { controller, tabs, notifications } = setup();
    await controller.saveSettings({ limits: { dailyLimitMs: 6 * M } });
    await watchFor(controller, 4);
    const toast = { title: '5 minutes of YouTube left today', body: 'Then YouTube is blocked until midnight.', level: 'warn' };
    expect(tabs.filter((p) => p.type === 'warning')).toEqual([
      {
        type: 'warning',
        event: { thresholdMs: 5 * M, limitingKind: 'daily', remainingMs: 5 * M },
        toast,
        stamp: { epoch: 'test', seq: expect.any(Number) },
      },
    ]);
    expect(notifications).toEqual([toast]);
  });

  it('respects the warning settings (toast and notification each switchable)', async () => {
    const { controller, tabs, notifications } = setup();
    await controller.saveSettings({
      limits: { dailyLimitMs: 6 * M },
      warnings: { thresholdsMs: [5 * M], inPageToast: false, systemNotification: true },
    });
    await watchFor(controller, 4);
    expect(tabs.filter((p) => p.type === 'warning')).toEqual([]);
    expect(notifications).toHaveLength(1);

    const second = setup();
    fakeBrowser.reset();
    await second.controller.saveSettings({
      limits: { dailyLimitMs: 6 * M },
      warnings: { thresholdsMs: [5 * M], inPageToast: true, systemNotification: false },
    });
    await watchFor(second.controller, 4);
    expect(second.tabs.filter((p) => p.type === 'warning')).toHaveLength(1);
    expect(second.notifications).toEqual([]);
  });

  it('a session-limited warning names the session and the cooldown', async () => {
    const { controller, tabs } = setup();
    await controller.saveSettings({ limits: { sessionLimitMs: 2 * M, cooldownMs: 10 * M } });
    await watchFor(controller, 4);
    const warnings = tabs.filter((p) => p.type === 'warning') as Extract<BackgroundPush, { type: 'warning' }>[];
    // 5 min threshold already crossed at the first beat (2 min left), then the 1 min threshold.
    expect(warnings.map((w) => w.toast.title)).toEqual(['2 minutes left in this session', '1 minute left in this session']);
    expect(warnings[1]?.toast).toEqual({ title: '1 minute left in this session', body: 'Then YouTube takes a 10m 00s break.', level: 'warn' });
  });

  it('warns again in the next session even when the session cap equals a threshold (60 s cap, 1 min warning)', async () => {
    const { controller, tabs } = setup();
    await controller.saveSettings({ limits: { sessionLimitMs: M, cooldownMs: 10 * M } });
    await watchFor(controller, 5); // 60 s used: warned at the start (60 s left), then blocked
    expect((await controller.getStatus()).phase).toBe('blocked');
    clock += 10 * M; // the cooldown ends
    await watchFor(controller, 1); // the new session starts at exactly 60 s left
    const titles = tabs.filter((p) => p.type === 'warning').map((p) => (p as Extract<BackgroundPush, { type: 'warning' }>).toast.title);
    expect(titles).toEqual(['1 minute left in this session', '1 minute left in this session']);
  });

  it('records emitted warnings and the outcome of their toast push and notification (dev diagnostics)', async () => {
    const { controller, deps } = setup();
    deps.pushToTabs.mockImplementation(async () => 2 as never);
    deps.showNotification.mockImplementationOnce(async () => {
      throw new Error('notifications are off');
    });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await controller.saveSettings({ limits: { dailyLimitMs: 6 * M } });
    await watchFor(controller, 4);
    const { warningLog, lastWarningCheck } = controller.diagnostics();
    expect(warningLog).toEqual([
      {
        at: expect.any(Number),
        trigger: 'heartbeat:interval',
        event: { thresholdMs: 5 * M, limitingKind: 'daily', remainingMs: 5 * M },
        title: '5 minutes of YouTube left today',
        toastTabs: 2,
        notification: 'failed: notifications are off',
      },
    ]);
    expect(lastWarningCheck).toEqual({
      at: clock,
      trigger: 'heartbeat:interval',
      phase: 'ok',
      effectiveMs: 5 * M,
      watching: true,
      thresholdsMs: [5 * M, M],
      ledger: { firedMs: [5 * M], lastLeftMs: 5 * M },
      emitted: 1,
    });
    vi.restoreAllMocks();
  });

  it('records a warning whose toast is off and whose notification was shown', async () => {
    const { controller } = setup();
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await controller.saveSettings({
      limits: { dailyLimitMs: 6 * M },
      warnings: { thresholdsMs: [5 * M], inPageToast: false, systemNotification: true },
    });
    await watchFor(controller, 4);
    expect(controller.diagnostics().warningLog.map((r) => [r.toastTabs, r.notification])).toEqual([['off', 'shown']]);
    vi.restoreAllMocks();
  });

  it('enforces the block once per transition to blocked (not on every evaluation while blocked)', async () => {
    const { controller, blocks, deps } = setup();
    await controller.saveSettings({ limits: { dailyLimitMs: M } });
    await watchFor(controller, 4);
    expect(blocks).toEqual([
      {
        type: 'block',
        block: { reasons: ['daily'], until: new Date(2027, 0, 11).getTime(), dailyResetsAt: new Date(2027, 0, 11).getTime(), cooldownEndsAt: null },
        stamp: { epoch: 'test', seq: expect.any(Number) },
      },
    ]);
    // Still blocked: more evaluations do not push again.
    clock += 15 * S;
    await controller.heartbeat(1, true, 'interval');
    await controller.evaluateAndApply('alarm');
    expect(deps.enforceBlock).toHaveBeenCalledTimes(1);

    // Unblocked by a raised limit, then blocked again: a second transition.
    await controller.saveSettings({ limits: { dailyLimitMs: 2 * M } });
    expect(deps.enforceBlock).toHaveBeenCalledTimes(1);
    await watchFor(controller, 4);
    expect(deps.enforceBlock).toHaveBeenCalledTimes(2);
  });

  it('calls onUnblock once per transition from blocked to not blocked', async () => {
    const { deps, store } = setup();
    const onUnblock = vi.fn(async () => undefined);
    const controller = createController({ ...deps, store, onUnblock });
    await controller.saveSettings({ limits: { dailyLimitMs: M } });
    await watchFor(controller, 4);
    await controller.evaluateAndApply('alarm');
    expect(onUnblock).not.toHaveBeenCalled();
    await controller.saveSettings({ limits: { dailyLimitMs: 2 * M } });
    await controller.evaluateAndApply('alarm');
    expect(onUnblock).toHaveBeenCalledTimes(1);
  });

  it('a tab whose heartbeat is answered "blocked" is forgotten at once (it leaves for the blocked page)', async () => {
    const { controller, store } = setup();
    await controller.saveSettings({ limits: { dailyLimitMs: M } });
    await watchFor(controller, 4);
    const reply = await controller.heartbeat(2, true, 'start');
    expect(reply.status.phase).toBe('blocked');
    await new Promise((r) => setTimeout(r, 0));
    expect((await store.read()).usage.visibleTabs).toEqual({});
  });

  it('a fresh worker that starts while blocked enforces the block once', async () => {
    const { controller, deps } = setup();
    await controller.saveSettings({ limits: { dailyLimitMs: M } });
    await watchFor(controller, 4);
    expect(deps.enforceBlock).toHaveBeenCalledTimes(1);

    const fresh = setup(); // same storage, new worker
    await fresh.controller.evaluateAndApply('worker-start');
    await fresh.controller.evaluateAndApply('alarm');
    expect(fresh.deps.enforceBlock).toHaveBeenCalledTimes(1);
  });

  it('keeps going (and logs) when DNR, alarms or pushes fail', async () => {
    const { controller, deps } = setup();
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    deps.syncRules.mockRejectedValueOnce(new Error('dnr'));
    deps.scheduleWake.mockRejectedValueOnce(new Error('alarm'));
    deps.pushToTabs.mockRejectedValue(new Error('push'));
    expect((await controller.getStatus()).phase).toBe('ok');
    await new Promise((r) => setTimeout(r, 0));
    expect(error).toHaveBeenCalledWith('[abr] DNR sync failed: dnr', expect.any(Error));
    expect(error).toHaveBeenCalledWith('[abr] wake alarm failed: alarm', expect.any(Error));
    expect(controller.diagnostics().errors.map((e) => e.what)).toEqual(
      expect.arrayContaining(['DNR sync', 'wake alarm', 'config push', 'status push']),
    );
  });

  it('a failing (even synchronously throwing) DNR sync and alarm never skip the block push or warnings', async () => {
    const { controller, deps, blocks, notifications, tabs } = setup();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    deps.syncRules.mockImplementation(() => {
      throw new Error('updateDynamicRules: invalid rule');
    });
    deps.scheduleWake.mockRejectedValue(new Error('alarm'));
    await controller.saveSettings({ limits: { dailyLimitMs: 6 * M } });
    await watchFor(controller, 4); // 5 min warning
    expect(tabs.filter((p) => p.type === 'warning')).toHaveLength(1);
    expect(notifications).toHaveLength(1);
    await controller.saveSettings({ limits: { dailyLimitMs: M } });
    await new Promise((r) => setTimeout(r, 0));
    expect(blocks).toHaveLength(1);
    expect(controller.diagnostics()).toMatchObject({ lastPhase: 'blocked' });
    expect(controller.diagnostics().errors.at(-1)).toMatchObject({ what: expect.any(String), message: expect.any(String) });
  });

  it('a hanging effect times out instead of stalling every later evaluation', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { controller, deps, blocks } = setup();
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      deps.syncRules.mockImplementationOnce(() => new Promise(() => undefined)); // never settles
      const first = controller.evaluateAndApply('x');
      await vi.advanceTimersByTimeAsync(EFFECT_TIMEOUT_MS + 1);
      await first;
      await controller.saveSettings({ limits: { dailyLimitMs: M } });
      expect((await controller.saveSettings({ limits: { dailyLimitMs: M, sessionLimitMs: M } })).ok).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      expect(controller.diagnostics().errors[0]).toMatchObject({ what: 'DNR sync', message: `timed out after ${EFFECT_TIMEOUT_MS} ms` });
      expect(blocks).toHaveLength(0); // nothing used yet: limits of 1 min are not reached
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps at most MAX_EFFECT_ERRORS errors', async () => {
    const { controller, deps } = setup();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    deps.scheduleWake.mockRejectedValue(new Error('alarm'));
    for (let i = 0; i < MAX_EFFECT_ERRORS + 3; i++) await controller.evaluateAndApply('x');
    expect(controller.diagnostics().errors).toHaveLength(MAX_EFFECT_ERRORS);
    expect(controller.diagnostics().evaluations).toBe(MAX_EFFECT_ERRORS + 3);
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
        enforceBlock: async () => 0,
        showNotification: async () => undefined,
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
    expect(deps.syncRules).toHaveBeenLastCalledWith({ blocked: true, hideShorts: true, blockedUrl: 'chrome-extension://x/blocked.html', accessWithheld: false });
    clock += M; // cooldown over, but no alarm ran
    expect((await controller.getStatus()).phase).toBe('ok');
    expect(deps.syncRules).toHaveBeenLastCalledWith({ blocked: false, hideShorts: true, blockedUrl: 'chrome-extension://x/blocked.html', accessWithheld: false });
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

describe('controller: site access', () => {
  it('withheld: status says so, DNR gets the access rule input, the user is told once; granted again: all lifted', async () => {
    const { deps, store } = setup();
    let granted = false;
    const onAccessWithheld = vi.fn(async () => undefined);
    const onAccessRestored = vi.fn(async () => undefined);
    const controller = createController({ ...deps, store, siteAccess: async () => granted, onAccessWithheld, onAccessRestored });
    const first = await controller.evaluateAndApply('worker-start');
    expect(first.status.siteAccessWithheld).toBe(true);
    expect(deps.syncRules).toHaveBeenLastCalledWith(expect.objectContaining({ accessWithheld: true }));
    expect((await controller.getStatus()).siteAccessWithheld).toBe(true);
    await controller.evaluateAndApply('alarm');
    expect(onAccessWithheld).toHaveBeenCalledTimes(1);
    expect(deps.pushToPages).toHaveBeenCalledWith(expect.objectContaining({ type: 'status', status: expect.objectContaining({ siteAccessWithheld: true }) }));

    granted = true;
    const back = await controller.evaluateAndApply('permissions-added');
    expect(back.status.siteAccessWithheld).toBe(false);
    expect(deps.syncRules).toHaveBeenLastCalledWith(expect.objectContaining({ accessWithheld: false }));
    expect(onAccessRestored).toHaveBeenCalledTimes(1);
    expect(deps.pushToPages).toHaveBeenLastCalledWith(expect.objectContaining({ status: expect.objectContaining({ siteAccessWithheld: false }) }));
  });

  it('a failing access check fails closed (withheld); no siteAccess dep means granted', async () => {
    const { deps, store, controller: plain } = setup();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const controller = createController({ ...deps, store, siteAccess: async () => Promise.reject(new Error('boom')) });
    expect((await controller.evaluateAndApply('x')).status.siteAccessWithheld).toBe(true);
    expect((await plain.evaluateAndApply('x')).status.siteAccessWithheld).toBe(false);
    vi.restoreAllMocks();
  });
});
