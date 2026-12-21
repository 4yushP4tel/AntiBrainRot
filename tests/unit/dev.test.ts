import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import type { DevCommand } from '@/types/messages';
import { createController } from '@/lib/background/controller';
import { createDevHandler, createTestHook, type DevDeps } from '@/lib/background/dev';
import { createStore, DEV_CLOCK_OFFSET_KEY } from '@/lib/background/store';
import { defaultSettings } from '@/lib/core/settings';
import { DEV_BRIDGE_REPLY_SOURCE, startDevBridge, toBridgeRequest } from '@/lib/content/dev-bridge';
import { CODE_REVISION } from '@/lib/shared/revision';
import { M, S, T0 } from './helpers/core';

let clock = T0;
const wall = () => clock;

function setup() {
  const store = createStore({ flavor: 'e2e', wall });
  const controller = createController({
    store,
    flavor: 'e2e',
    blockedUrl: 'b',
    wall,
    syncRules: async () => null,
    scheduleWake: async () => true,
    pushToTabs: async () => 0,
    pushToPages: async () => true,
    enforceBlock: async () => 0,
    showNotification: async () => undefined,
  });
  const deps: DevDeps = { controller, store, flavor: 'e2e', wakeAlarmAt: async () => 123, reload: vi.fn(), reviveTabs: vi.fn(async () => [7]),
    notificationPermission: async () => 'granted', dynamicRules: async () => [{ id: 3 }] };
  return { deps, handle: createDevHandler(deps), hook: createTestHook(deps), store };
}

beforeEach(() => {
  fakeBrowser.reset();
  clock = T0;
});

describe('dev commands', () => {
  it('advanceClock moves background time (stored offset) without touching the wall clock', async () => {
    const { hook } = setup();
    const status = await hook.advanceClock(90 * M);
    expect(status.now).toBe(T0 + 90 * M);
    const state = await hook.getState();
    expect(state.devClockOffsetMs).toBe(90 * M);
    expect((await fakeBrowser.storage.local.get(DEV_CLOCK_OFFSET_KEY))[DEV_CLOCK_OFFSET_KEY]).toBe(90 * M);
    expect(state.wakeAlarmAt).toBe(123);
    await expect(hook.dev({ type: 'dev:advanceClock', ms: Number.NaN })).rejects.toThrow('finite');
  });

  it('setUsage sets the counters; a session at the cap starts a cooldown now', async () => {
    const { hook } = setup();
    await hook.setLimits({ sessionLimitMs: 60 * S, cooldownMs: 30 * S, dailyLimitMs: 120 * S });
    let status = await hook.setUsage({ dailyUsedMs: 20 * S, sessionUsedMs: 10 * S });
    expect(status).toMatchObject({ phase: 'ok', dailyUsedMs: 20 * S, sessionUsedMs: 10 * S });
    status = await hook.setUsage({ sessionUsedMs: 60 * S });
    expect(status.phase).toBe('blocked');
    expect(status.block).toMatchObject({ reasons: ['cooldown'], cooldownEndsAt: T0 + 30 * S });
    status = await hook.setUsage({ sessionUsedMs: 0 });
    expect(status.phase).toBe('ok');
    expect((await hook.getState()).usage.session.startedAt).toBeNull();
    await expect(hook.setUsage({ dailyUsedMs: -1 })).rejects.toThrow('dailyUsedMs must be a number >= 0');
  });

  it('setLimits validates with the flavour rules and applies immediately', async () => {
    const { hook } = setup();
    await hook.setUsage({ dailyUsedMs: 30 * S });
    const status = await hook.setLimits({ dailyLimitMs: 30 * S });
    expect(status.phase).toBe('blocked');
    await expect(hook.setLimits({ dailyLimitMs: 1 })).rejects.toThrow('dev:setLimits');
    await expect(hook.dev({ type: 'dev:setLimits', limits: null } as unknown as DevCommand)).rejects.toThrow('object');
    expect((await hook.getState()).settings.limits.dailyLimitMs).toBe(30 * S);
  });

  it('reset restores defaults, fresh usage and a zero offset', async () => {
    const { hook } = setup();
    await hook.setLimits({ dailyLimitMs: 30 * S });
    await hook.advanceClock(M);
    await hook.setUsage({ dailyUsedMs: 10 * S });
    const status = await hook.reset();
    expect(status).toMatchObject({ phase: 'ok', dailyUsedMs: 0, now: T0 });
    const state = await hook.getState();
    expect(state.settings).toEqual(defaultSettings());
    expect(state.devClockOffsetMs).toBe(0);
  });

  it('reset keeps the daily reset exactly at the next local midnight, even when the clock ticks meanwhile', async () => {
    const store = createStore({ flavor: 'e2e', wall: () => (clock += 3) }); // every read is 3 ms later
    const controller = createController({
      store,
      flavor: 'e2e',
      blockedUrl: 'b',
      wall: () => (clock += 3),
      syncRules: async () => null,
      scheduleWake: async () => true,
      pushToTabs: async () => 0,
      pushToPages: async () => true,
      enforceBlock: async () => 0,
      showNotification: async () => undefined,
    });
    const hook = createTestHook({ controller, store, flavor: 'e2e', wakeAlarmAt: async () => null, reload: vi.fn(), reviveTabs: vi.fn(async () => []),
      notificationPermission: async () => 'granted', dynamicRules: async () => [] });
    await hook.reset();
    await hook.advanceClock(M);
    await hook.reset();
    expect((await hook.getState()).usage.dayResetsAt).toBe(new Date(2027, 0, 11).getTime());
  });

  it('rules reports the revision, installed rules, phase and effect diagnostics', async () => {
    const { hook, handle } = setup();
    await hook.setLimits({ dailyLimitMs: 10 * S });
    await hook.setUsage({ dailyUsedMs: 10 * S });
    const info = await hook.rules();
    expect(info).toEqual({
      revision: CODE_REVISION,
      phase: 'blocked',
      rules: [{ id: 3 }],
      lastPhase: 'blocked',
      errors: [],
      evaluations: expect.any(Number),
      wakeAlarmAt: 123,
      notificationPermission: 'granted',
      warningLog: [],
      lastWarningCheck: expect.objectContaining({ phase: 'blocked', watching: false, emitted: 0 }),
    });
    expect(await handle({ type: 'dev:rules' })).toEqual(info);
  });

  it('fireAlarms re-evaluates (e.g. a cooldown that ended)', async () => {
    const { hook } = setup();
    await hook.setLimits({ sessionLimitMs: 10 * S, cooldownMs: 10 * S });
    expect((await hook.setUsage({ sessionUsedMs: 10 * S })).phase).toBe('blocked');
    clock += 10 * S;
    expect((await hook.fireAlarms()).phase).toBe('ok');
  });

  it('reload answers first, then reloads', async () => {
    vi.useFakeTimers();
    const { handle, deps } = setup();
    expect(await handle({ type: 'dev:reload' })).toEqual({ ok: true });
    expect(deps.reload).not.toHaveBeenCalled();
    vi.advanceTimersByTime(200);
    expect(deps.reload).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });

  it('reviveTabs delegates to the tab check', async () => {
    const { hook } = setup();
    expect(await hook.reviveTabs()).toEqual([7]);
  });

  it('rejects unknown dev commands', async () => {
    const { handle } = setup();
    await expect(handle({ type: 'dev:explode' } as unknown as DevCommand)).rejects.toThrow('unknown dev command');
  });
});

describe('dev bridge (content script, non-production)', () => {
  it('maps allowed commands to background requests and copies only known payload keys', () => {
    expect(toBridgeRequest({ source: 'abr-dev', cmd: 'setLimits', limits: { dailyLimitMs: 1 }, evil: 1 })).toEqual({
      type: 'dev:setLimits',
      limits: { dailyLimitMs: 1 },
    });
    expect(toBridgeRequest({ source: 'abr-dev', cmd: 'dev:advanceClock', ms: 5 })).toEqual({ type: 'dev:advanceClock', ms: 5 });
    expect(toBridgeRequest({ source: 'abr-dev', cmd: 'status' })).toEqual({ type: 'getStatus' });
    expect(toBridgeRequest({ source: 'abr-dev', cmd: 'rules' })).toEqual({ type: 'dev:rules' });
  });

  it('ignores everything else', () => {
    expect(toBridgeRequest({ source: 'abr-dev', cmd: 'saveSettings' })).toBeNull();
    expect(toBridgeRequest({ source: 'abr-dev', cmd: 'heartbeat' })).toBeNull();
    expect(toBridgeRequest({ source: 'abr-dev', cmd: 'toString' })).toBeNull();
    expect(toBridgeRequest({ source: 'other', cmd: 'reset' })).toBeNull();
    expect(toBridgeRequest({ source: 'abr-dev' })).toBeNull();
    expect(toBridgeRequest('reset')).toBeNull();
    expect(toBridgeRequest(null)).toBeNull();
  });

  it('forwards same-window messages and posts the reply back', async () => {
    const listeners = new Set<(e: MessageEvent) => void>();
    const posted: unknown[] = [];
    const win = {
      addEventListener: (_t: string, l: (e: MessageEvent) => void) => void listeners.add(l),
      removeEventListener: (_t: string, l: (e: MessageEvent) => void) => void listeners.delete(l),
      postMessage: (m: unknown) => void posted.push(m),
    } as unknown as Window;
    const send = vi.fn(async (r: { type: string }) => {
      if (r.type === 'dev:reset') throw new Error('nope');
      return 'value';
    });
    const stop = startDevBridge({ send: send as never, win });
    const emit = (data: unknown, source: unknown = win) => listeners.forEach((l) => l({ data, source } as MessageEvent));

    emit({ source: 'abr-dev', cmd: 'status', id: 1 });
    emit({ source: 'abr-dev', cmd: 'reset', id: 'r' });
    emit({ source: 'abr-dev', cmd: 'status', id: { bad: true } });
    emit({ source: 'abr-dev', cmd: 'status' }, {}); // from another window: ignored
    emit({ source: DEV_BRIDGE_REPLY_SOURCE, id: 1, ok: true }); // our own reply: ignored
    await new Promise((r) => setTimeout(r, 0));
    expect(send).toHaveBeenCalledTimes(3);
    expect(posted).toEqual([
      { source: 'abr-dev-reply', contentRevision: CODE_REVISION, id: 1, ok: true, value: 'value' },
      { source: 'abr-dev-reply', contentRevision: CODE_REVISION, id: 'r', ok: false, error: 'nope' },
      { source: 'abr-dev-reply', contentRevision: CODE_REVISION, id: null, ok: true, value: 'value' },
    ]);
    stop();
    expect(listeners.size).toBe(0);
  });
});
