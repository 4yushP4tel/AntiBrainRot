import { describe, expect, it } from 'vitest';
import type { Settings } from '@/types/settings';
import type { UsageState, WarningEvent } from '@/types/state';
import { applyHeartbeat } from '@/lib/core/accounting';
import { applySettingsChange, computeStatus, evaluate, msUntilLimit } from '@/lib/core/evaluate';
import { DEFAULT_SETTINGS } from '@/lib/core/settings';
import { nextLocalMidnight } from '@/lib/core/time';
import { deepFreeze, fresh, M, S, settingsWith, T0, watch } from './helpers/core';

const MIDNIGHT = nextLocalMidnight(T0);
const state = (patch: Partial<UsageState>): UsageState => deepFreeze({ ...fresh(), ...patch });
const status = (s: UsageState, settings: Settings, now = T0) => computeStatus(s, settings, 'production', now);

describe('computeStatus', () => {
  it('reports remaining time and the limiting kind', () => {
    const cfg = settingsWith({ dailyLimitMs: 60 * M, sessionLimitMs: 30 * M });
    const st = status(state({ dailyUsedMs: 40 * M, session: { usedMs: 5 * M, startedAt: T0, lastActiveAt: T0, cooldownStartedAt: null } }), cfg);
    expect(st).toMatchObject({
      phase: 'ok',
      block: null,
      remaining: { dailyMs: 20 * M, sessionMs: 25 * M, effectiveMs: 20 * M, limitingKind: 'daily' },
      dailyUsedMs: 40 * M,
      sessionUsedMs: 5 * M,
      flavor: 'production',
      now: T0,
    });
    expect(status(state({ dailyUsedMs: 10 * M, session: { usedMs: 10 * M, startedAt: T0, lastActiveAt: T0, cooldownStartedAt: null } }), cfg).remaining)
      .toEqual({ dailyMs: 50 * M, sessionMs: 20 * M, effectiveMs: 20 * M, limitingKind: 'session' });
  });

  it('a tie is reported as daily', () => {
    expect(status(fresh(), DEFAULT_SETTINGS).remaining.limitingKind).toBe('daily');
  });

  it('returns a copy of the settings', () => {
    const st = status(fresh(), DEFAULT_SETTINGS);
    expect(st.settings).toEqual(DEFAULT_SETTINGS);
    expect(st.settings).not.toBe(DEFAULT_SETTINGS);
  });

  it('daily exhausted → blocked for "daily" until the next local midnight', () => {
    const st = status(state({ dailyUsedMs: 60 * M }), DEFAULT_SETTINGS);
    expect(st.phase).toBe('blocked');
    expect(st.block).toEqual({ reasons: ['daily'], until: MIDNIGHT, dailyResetsAt: MIDNIGHT, cooldownEndsAt: null });
    expect(st.remaining.effectiveMs).toBe(0);
  });

  it('daily over the limit (limit lowered) clamps remaining at 0', () => {
    expect(status(state({ dailyUsedMs: 90 * M }), DEFAULT_SETTINGS).remaining.dailyMs).toBe(0);
  });

  it('both reasons → both listed, until = the later end (midnight later)', () => {
    const cfg = settingsWith({ dailyLimitMs: 30 * M, sessionLimitMs: 30 * M, cooldownMs: 10 * M });
    const s = state({ dailyUsedMs: 30 * M, session: { usedMs: 30 * M, startedAt: T0 - 30 * M, lastActiveAt: T0, cooldownStartedAt: T0 } });
    expect(status(s, cfg).block).toEqual({ reasons: ['daily', 'cooldown'], until: MIDNIGHT, dailyResetsAt: MIDNIGHT, cooldownEndsAt: T0 + 10 * M });
  });

  it('both reasons → until = the later end (cooldown later)', () => {
    const late = new Date(2027, 0, 10, 23, 30).getTime();
    const s = deepFreeze({
      ...fresh(late),
      dailyUsedMs: 60 * M,
      session: { usedMs: 60 * M, startedAt: late - 60 * M, lastActiveAt: late, cooldownStartedAt: late },
    });
    const st = status(s, DEFAULT_SETTINGS, late);
    expect(st.block).toEqual({
      reasons: ['daily', 'cooldown'],
      until: late + 60 * M,
      dailyResetsAt: nextLocalMidnight(late),
      cooldownEndsAt: late + 60 * M,
    });
  });

  it('with defaults (60/60/60) the daily and session limits are hit at the same moment', () => {
    const s = watch(fresh(), DEFAULT_SETTINGS, T0, 61 * M);
    expect(s.dailyUsedMs).toBe(60 * M);
    expect(s.session.usedMs).toBe(60 * M);
    const st = status(s, DEFAULT_SETTINGS, T0 + 61 * M);
    expect(st.block?.reasons).toEqual(['daily', 'cooldown']);
    expect(st.block?.until).toBe(MIDNIGHT);
  });

  it('does not change its input and applies day rollover lazily', () => {
    const s = state({ dailyUsedMs: 60 * M });
    expect(status(s, DEFAULT_SETTINGS, MIDNIGHT).phase).toBe('ok');
    expect(s.dailyUsedMs).toBe(60 * M);
  });
});

describe('msUntilLimit', () => {
  it('is the effective remaining time, or null when blocked', () => {
    expect(msUntilLimit(status(state({ dailyUsedMs: 50 * M }), DEFAULT_SETTINGS))).toBe(10 * M);
    expect(msUntilLimit(status(state({ dailyUsedMs: 60 * M }), DEFAULT_SETTINGS))).toBeNull();
  });
});

describe('applySettingsChange (changes apply immediately)', () => {
  const blockedDaily = state({ dailyUsedMs: 60 * M, session: { usedMs: 20 * M, startedAt: T0 - 20 * M, lastActiveAt: T0, cooldownStartedAt: null } });

  it('raising the daily limit while blocked unblocks', () => {
    const cfg = settingsWith({ dailyLimitMs: 90 * M });
    const s = applySettingsChange(blockedDaily, DEFAULT_SETTINGS, cfg, T0);
    expect(status(s, cfg).phase).toBe('ok');
    expect(status(s, cfg).remaining.dailyMs).toBe(30 * M);
  });

  it('lowering the daily limit below usage blocks', () => {
    const s0 = state({ dailyUsedMs: 40 * M });
    const cfg = settingsWith({ dailyLimitMs: 30 * M });
    const s = applySettingsChange(s0, DEFAULT_SETTINGS, cfg, T0);
    expect(status(s, cfg).block?.reasons).toEqual(['daily']);
  });

  it('lowering the session limit below usage starts the cooldown now', () => {
    const s0 = state({ dailyUsedMs: 20 * M, session: { usedMs: 20 * M, startedAt: T0 - 20 * M, lastActiveAt: T0, cooldownStartedAt: null } });
    const cfg = settingsWith({ sessionLimitMs: 15 * M });
    const s = applySettingsChange(s0, DEFAULT_SETTINGS, cfg, T0 + S);
    expect(s.session.cooldownStartedAt).toBe(T0 + S);
    expect(status(s, cfg, T0 + S).block).toMatchObject({ reasons: ['cooldown'], until: T0 + S + 60 * M });
  });

  const cooling = settingsWith({ sessionLimitMs: 30 * M, cooldownMs: 30 * M });
  const inCooldown = state({ dailyUsedMs: 30 * M, session: { usedMs: 30 * M, startedAt: T0 - 30 * M, lastActiveAt: T0, cooldownStartedAt: T0 } });

  it('raising the session limit during the cooldown clears it', () => {
    const cfg = settingsWith({ sessionLimitMs: 45 * M, cooldownMs: 30 * M });
    const s = applySettingsChange(inCooldown, cooling, cfg, T0 + 5 * M);
    expect(s.session.cooldownStartedAt).toBeNull();
    expect(s.session.usedMs).toBe(30 * M);
    const st = status(s, cfg, T0 + 5 * M);
    expect(st.phase).toBe('ok');
    expect(st.remaining.sessionMs).toBe(15 * M);
  });

  it('shortening the cooldown moves its end earlier', () => {
    expect(status(inCooldown, cooling, T0 + 5 * M).block?.until).toBe(T0 + 30 * M);
    const cfg = settingsWith({ sessionLimitMs: 30 * M, cooldownMs: 10 * M });
    const s = applySettingsChange(inCooldown, cooling, cfg, T0 + 5 * M);
    expect(status(s, cfg, T0 + 5 * M).block?.until).toBe(T0 + 10 * M);
  });

  it('shortening the cooldown below the time already waited ends it at once', () => {
    const cfg = settingsWith({ sessionLimitMs: 30 * M, cooldownMs: M });
    const s = applySettingsChange(inCooldown, cooling, cfg, T0 + 5 * M);
    expect(s.session.usedMs).toBe(0);
    expect(status(s, cfg, T0 + 5 * M).phase).toBe('ok');
  });

  it('resets fired warnings only when limits or thresholds change', () => {
    const s0 = state({ warnings: { windowKey: 'w', firedMs: [5 * M] } });
    expect(applySettingsChange(s0, DEFAULT_SETTINGS, settingsWith(), T0).warnings).toEqual({ windowKey: 'w', firedMs: [5 * M] });
    const hideOnly = { ...settingsWith(), hide: { ...DEFAULT_SETTINGS.hide, shorts: false } };
    expect(applySettingsChange(s0, DEFAULT_SETTINGS, hideOnly, T0).warnings.firedMs).toEqual([5 * M]);
    for (const cfg of [
      settingsWith({ dailyLimitMs: 90 * M }),
      settingsWith({ sessionLimitMs: 90 * M }),
      settingsWith({ cooldownMs: 90 * M }),
      settingsWith({}, [10 * M, M]),
      settingsWith({}, [5 * M]),
    ]) {
      expect(applySettingsChange(s0, DEFAULT_SETTINGS, cfg, T0).warnings).toEqual({ windowKey: 'w', firedMs: [] });
    }
  });
});

describe('evaluate: warnings', () => {
  const cfg = settingsWith({ sessionLimitMs: 10 * M, cooldownMs: 10 * M }, [5 * M, M]);

  /** Watches with one tab, evaluating after each beat like the background will. */
  function run(start: UsageState, from: number, durationMs: number, settings = cfg) {
    let s = start;
    const events: (WarningEvent & { at: number })[] = [];
    for (let t = from; t <= from + durationMs; t += 15 * S) {
      s = deepFreeze(applyHeartbeat(s, { tabId: 1, visible: true, now: t }, settings, 'production'));
      const r = evaluate(s, settings, 'production', t);
      s = deepFreeze(r.state);
      events.push(...r.warnings.map((w) => ({ ...w, at: t })));
    }
    return { s, events };
  }

  it('fires each threshold once, with the limiting kind', () => {
    const { s, events } = run(fresh(), T0, 12 * M);
    expect(events).toEqual([
      { thresholdMs: 5 * M, limitingKind: 'session', remainingMs: 5 * M, at: T0 + 5 * M },
      { thresholdMs: M, limitingKind: 'session', remainingMs: M, at: T0 + 9 * M },
    ]);
    expect(s.warnings.firedMs).toEqual([5 * M, M]);
  });

  it('reports daily as the limiting kind when the daily budget is smaller', () => {
    const daily = settingsWith({ dailyLimitMs: 3 * M, sessionLimitMs: 10 * M }, [5 * M, M]);
    const { events } = run(fresh(), T0, 4 * M, daily);
    // The first counted beat crosses 5 min already (3 min budget): fires immediately, then 1 min.
    expect(events.map((e) => [e.thresholdMs, e.limitingKind])).toEqual([
      [5 * M, 'daily'],
      [M, 'daily'],
    ]);
  });

  it('a jump past both thresholds fires only the smallest', () => {
    const s = state({ dailyUsedMs: 0, session: { usedMs: 9.5 * M, startedAt: T0 - 9.5 * M, lastActiveAt: T0, cooldownStartedAt: null } });
    const r = evaluate(s, cfg, 'production', T0);
    expect(r.warnings).toEqual([{ thresholdMs: M, limitingKind: 'session', remainingMs: 30 * S }]);
  });

  it('a new session (after the cooldown) starts a new warning window', () => {
    const first = run(fresh(), T0, 11 * M);
    expect(first.events).toHaveLength(2);
    const second = run(first.s, T0 + 30 * M, 11 * M);
    expect(second.events.map((e) => e.thresholdMs)).toEqual([5 * M, M]);
    expect(second.s.warnings.windowKey).not.toBe(first.s.warnings.windowKey);
  });

  it('a new day starts a new warning window', () => {
    const daily = settingsWith({ dailyLimitMs: 6 * M, sessionLimitMs: 60 * M, cooldownMs: 10 * M }, [5 * M]);
    const late = new Date(2027, 0, 10, 23, 50).getTime();
    const day1 = run(fresh(late), late, 2 * M, daily);
    expect(day1.events).toHaveLength(1);
    // Keep watching across midnight: daily resets, the session continues, the 5-min warning fires again.
    const day2 = run(day1.s, late + 2 * M + 15 * S, 15 * M, daily);
    expect(day2.events.map((e) => [e.thresholdMs, e.limitingKind])).toEqual([[5 * M, 'daily']]);
    expect(day2.events[0]?.at).toBeGreaterThanOrEqual(nextLocalMidnight(late));
  });

  it('no warnings while idle or blocked', () => {
    const idle = state({ dailyUsedMs: 58 * M });
    const r = evaluate(idle, DEFAULT_SETTINGS, 'production', T0);
    expect(r.warnings).toEqual([]);
    expect(r.state.warnings).toEqual({ windowKey: '2027-01-10|null', firedMs: [] });
    // Same window again: ledger untouched.
    expect(evaluate(r.state, DEFAULT_SETTINGS, 'production', T0).state.warnings).toEqual(r.state.warnings);

    const blocked = state({ dailyUsedMs: 60 * M, session: { usedMs: 60 * M, startedAt: T0 - 60 * M, lastActiveAt: T0, cooldownStartedAt: T0 } });
    expect(evaluate(blocked, DEFAULT_SETTINGS, 'production', T0).warnings).toEqual([]);
  });
});

describe('evaluate: nextWakeAt', () => {
  const wake = (s: UsageState, settings: Settings = DEFAULT_SETTINGS, now = T0) =>
    evaluate(s, settings, 'production', now).nextWakeAt;

  it('idle → next local midnight', () => {
    expect(wake(fresh())).toBe(MIDNIGHT);
  });

  it('in cooldown → the cooldown end when it is earlier than midnight', () => {
    const cfg = settingsWith({ sessionLimitMs: 30 * M, cooldownMs: 10 * M });
    const s = state({ dailyUsedMs: 30 * M, session: { usedMs: 30 * M, startedAt: T0 - 30 * M, lastActiveAt: T0, cooldownStartedAt: T0 } });
    expect(wake(s, cfg)).toBe(T0 + 10 * M);
  });

  it('cooldown ending after midnight → midnight first', () => {
    const late = new Date(2027, 0, 10, 23, 30).getTime();
    const s = deepFreeze({ ...fresh(late), session: { usedMs: 60 * M, startedAt: late - 60 * M, lastActiveAt: late, cooldownStartedAt: late } });
    expect(wake(s, DEFAULT_SETTINGS, late)).toBe(nextLocalMidnight(late));
  });

  it('daily blocked → midnight', () => {
    expect(wake(state({ dailyUsedMs: 60 * M }))).toBe(MIDNIGHT);
  });

  it('while watching → when the next unfired warning would be crossed', () => {
    let s = watch(fresh(), DEFAULT_SETTINGS, T0, 30 * M);
    const t = T0 + 30 * M;
    expect(s.dailyUsedMs).toBe(30 * M);
    expect(wake(s, DEFAULT_SETTINGS, t)).toBe(t + 30 * M - 5 * M);
    // Once the 5-min warning has fired, the next wake is for the 1-min one.
    s = deepFreeze({ ...s, warnings: { windowKey: `2027-01-10|${s.session.startedAt}`, firedMs: [5 * M] } });
    expect(wake(s, DEFAULT_SETTINGS, t)).toBe(t + 30 * M - M);
  });

  it('ignores thresholds already behind and tabs that stopped beating', () => {
    const s = watch(fresh(), settingsWith({}, [5 * M]), T0, 57 * M);
    const t = T0 + 57 * M;
    // 3 min left: the 5-min threshold is behind (at ≤ now) → only midnight.
    expect(wake(s, settingsWith({}, [5 * M]), t)).toBe(MIDNIGHT);
    // A tab that stopped beating (beyond MAX_GAP) does not schedule warnings.
    const w = watch(fresh(), DEFAULT_SETTINGS, T0, 10 * M);
    expect(wake(w, DEFAULT_SETTINGS, T0 + 11 * M)).toBe(MIDNIGHT);
  });

  it('picks the earliest wake', () => {
    const late = new Date(2027, 0, 10, 23, 58).getTime();
    const s = watch(fresh(late), DEFAULT_SETTINGS, late, 30 * S);
    // Next warning would be ~55 min away, midnight is ~2 min away.
    expect(wake(s, DEFAULT_SETTINGS, late + 30 * S)).toBe(nextLocalMidnight(late));
  });
});

describe('evaluate: state', () => {
  it('rolls the day over, clamps the clock and does not mutate its input', () => {
    const s = state({ dailyUsedMs: 60 * M, lastSeenNow: T0 });
    const snap = JSON.stringify(s);
    const r = evaluate(s, DEFAULT_SETTINGS, 'production', MIDNIGHT + 1);
    expect(r.state.dayKey).toBe('2027-01-11');
    expect(r.state.dailyUsedMs).toBe(0);
    expect(r.state.lastSeenNow).toBe(MIDNIGHT + 1);
    expect(JSON.stringify(s)).toBe(snap);

    const back = evaluate(r.state, DEFAULT_SETTINGS, 'production', T0);
    expect(back.status.now).toBe(MIDNIGHT + 1);
    expect(back.state.dayKey).toBe('2027-01-11');
  });
});
