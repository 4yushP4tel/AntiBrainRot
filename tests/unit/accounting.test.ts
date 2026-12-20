import { describe, expect, it } from 'vitest';
import type { UsageState } from '@/types/state';
import type { BuildFlavor, Settings } from '@/types/settings';
import {
  applyHeartbeat,
  applyTabGone,
  clampNow,
  cooldownEndsAt,
  isCooldownActive,
  maybeResetSession,
  normalizeState,
  rolloverDay,
} from '@/lib/core/accounting';
import { computeStatus, evaluate } from '@/lib/core/evaluate';
import { deepFreeze, fresh, M, S, settingsWith, T0, watch } from './helpers/core';

const DEF = settingsWith();

function beat(
  state: UsageState,
  tabId: number,
  at: number,
  visible = true,
  settings: Settings = DEF,
  flavor: BuildFlavor = 'production',
): UsageState {
  return deepFreeze(applyHeartbeat(state, { tabId, visible, now: T0 + at }, settings, flavor));
}

/** Replays `[tabId, seconds, visible?]` beats. */
function replay(beats: [number, number, boolean?][], settings: Settings = DEF, start = fresh()): UsageState {
  return beats.reduce((s, [tab, sec, visible = true]) => beat(s, tab, sec * S, visible, settings), start);
}

describe('applyHeartbeat: basic accrual', () => {
  it('first beat accrues 0; a second beat 15 s later accrues 15 s daily + session', () => {
    const s1 = beat(fresh(), 1, 0);
    expect(s1.dailyUsedMs).toBe(0);
    expect(s1.session).toEqual({ usedMs: 0, startedAt: null, lastActiveAt: null, cooldownStartedAt: null });
    expect(s1.visibleTabs).toEqual({ '1': T0 });
    expect(s1.lastAccrualAt).toBe(T0);

    const s2 = beat(s1, 1, 15 * S);
    expect(s2.dailyUsedMs).toBe(15 * S);
    expect(s2.session.usedMs).toBe(15 * S);
    expect(s2.session.startedAt).toBe(T0 + 15 * S);
    expect(s2.session.lastActiveAt).toBe(T0 + 15 * S);
    expect(s2.lastSeenNow).toBe(T0 + 15 * S);
  });

  it('a gap longer than MAX_GAP accrues nothing, then counting resumes', () => {
    const s = replay([[1, 0], [1, 25]]);
    expect(s.dailyUsedMs).toBe(0);
    expect(replay([[1, 0], [1, 25], [1, 40]]).dailyUsedMs).toBe(15 * S);
  });

  it('a gap of exactly MAX_GAP still counts (capped at MAX_GAP)', () => {
    expect(replay([[1, 0], [1, 20]]).dailyUsedMs).toBe(20 * S);
  });

  it('uses the dev/e2e MAX_GAP of 5 s', () => {
    const s0 = beat(fresh(), 1, 0, true, DEF, 'e2e');
    expect(beat(s0, 1, 2 * S, true, DEF, 'e2e').dailyUsedMs).toBe(2 * S);
    expect(beat(s0, 1, 6 * S, true, DEF, 'e2e').dailyUsedMs).toBe(0);
  });

  it('two tabs beating interleaved count 30 s, not 60 s', () => {
    const s = replay([[1, 0], [2, 7], [1, 15], [2, 22], [1, 30]]);
    expect(s.dailyUsedMs).toBe(30 * S);
    expect(s.session.usedMs).toBe(30 * S);
    expect(Object.keys(s.visibleTabs).sort()).toEqual(['1', '2']);
  });

  it('two tabs beating at the same instant count once', () => {
    expect(replay([[1, 0], [2, 0], [1, 15], [2, 15]]).dailyUsedMs).toBe(15 * S);
  });
});

describe('applyHeartbeat: visibility', () => {
  it('a hidden tab stops counting while another visible tab keeps counting', () => {
    const s = replay([[1, 0], [2, 5], [1, 15], [2, 20], [1, 25, false], [2, 35], [2, 50]]);
    expect(s.visibleTabs).toEqual({ '2': T0 + 50 * S });
    expect(s.dailyUsedMs).toBe(50 * S);
  });

  it('the only visible tab going hidden stops counting', () => {
    const s = replay([[1, 0], [1, 15], [1, 20, false], [1, 30, false], [1, 60], [1, 75]]);
    // 15 + 5 up to the hidden beat; nothing while hidden; 0 on the first visible beat; +15.
    expect(s.dailyUsedMs).toBe(35 * S);
  });

  it('hidden-only beats never count', () => {
    expect(replay([[1, 0, false], [1, 10, false], [2, 15, false]]).dailyUsedMs).toBe(0);
  });

  it('drops stale tabs from visibleTabs', () => {
    const s = replay([[1, 0], [2, 30]]);
    expect(s.visibleTabs).toEqual({ '2': T0 + 30 * S });
  });

  it('applyTabGone counts up to now and forgets the tab', () => {
    const s0 = replay([[1, 0], [2, 3]]);
    const s1 = deepFreeze(applyTabGone(s0, 1, T0 + 10 * S, DEF, 'production'));
    expect(s1.dailyUsedMs).toBe(10 * S);
    expect(s1.visibleTabs).toEqual({ '2': T0 + 3 * S });
    const s2 = applyTabGone(s1, '2', T0 + 12 * S, DEF, 'production');
    expect(s2.dailyUsedMs).toBe(12 * S);
    expect(s2.visibleTabs).toEqual({});
  });
});

describe('local-midnight rollover', () => {
  const lateEvening = new Date(2027, 0, 10, 23, 59, 50).getTime();

  it('rolloverDay resets daily usage only', () => {
    const s = deepFreeze({
      ...fresh(lateEvening),
      dailyUsedMs: 30 * M,
      session: { usedMs: 30 * M, startedAt: lateEvening - 30 * M, lastActiveAt: lateEvening, cooldownStartedAt: null },
    });
    const same = rolloverDay(s, lateEvening + 5 * S);
    expect(same).toEqual(s);
    expect(same).not.toBe(s);
    const next = rolloverDay(s, lateEvening + 15 * S);
    expect(next.dayKey).toBe('2027-01-11');
    expect(next.dailyUsedMs).toBe(0);
    expect(next.session).toEqual(s.session);
  });

  it('a heartbeat across midnight starts the new day; the session keeps counting', () => {
    const start = deepFreeze({
      ...fresh(lateEvening - 15 * S),
      dailyUsedMs: 30 * M,
      session: { usedMs: 30 * M, startedAt: lateEvening - 30 * M, lastActiveAt: lateEvening - 15 * S, cooldownStartedAt: null },
    });
    let s = deepFreeze(applyHeartbeat(start, { tabId: 1, visible: true, now: lateEvening - 15 * S }, DEF, 'production'));
    s = deepFreeze(applyHeartbeat(s, { tabId: 1, visible: true, now: lateEvening }, DEF, 'production'));
    expect(s.dailyUsedMs).toBe(30 * M + 15 * S);
    s = deepFreeze(applyHeartbeat(s, { tabId: 1, visible: true, now: lateEvening + 15 * S }, DEF, 'production'));
    expect(s.dayKey).toBe('2027-01-11');
    expect(s.dailyUsedMs).toBe(15 * S);
    expect(s.session.usedMs).toBe(30 * M + 30 * S);
  });

  it('a daily block ends at local midnight', () => {
    const settings = settingsWith({ dailyLimitMs: M });
    const evening = new Date(2027, 0, 10, 23, 0).getTime();
    let s = fresh(evening);
    s = watch(s, settings, evening, 60 * S);
    expect(computeStatus(s, settings, 'production', evening + 2 * M).block?.reasons).toEqual(['daily']);
    const midnight = new Date(2027, 0, 11).getTime();
    expect(computeStatus(s, settings, 'production', midnight - 1).phase).toBe('blocked');
    expect(computeStatus(s, settings, 'production', midnight).phase).toBe('ok');
  });
});

describe('session cap and cooldown', () => {
  const settings = settingsWith({ sessionLimitMs: M, cooldownMs: 10 * M });

  it('hitting the session cap starts the cooldown; until = start + cooldown; afterwards the session resets', () => {
    const s = watch(fresh(), settings, T0, 75 * S);
    expect(s.session.usedMs).toBe(M);
    expect(s.session.cooldownStartedAt).toBe(T0 + 60 * S);
    expect(s.session.startedAt).toBe(T0 + 15 * S);

    const blocked = computeStatus(s, settings, 'production', T0 + 2 * M);
    expect(blocked.phase).toBe('blocked');
    expect(blocked.block).toMatchObject({ reasons: ['cooldown'], until: T0 + 60 * S + 10 * M, cooldownEndsAt: T0 + 60 * S + 10 * M });
    expect(blocked.remaining.sessionMs).toBe(0);

    const end = T0 + 60 * S + 10 * M;
    expect(computeStatus(s, settings, 'production', end - 1).phase).toBe('blocked');
    const after = evaluate(s, settings, 'production', end);
    expect(after.status.phase).toBe('ok');
    expect(after.state.session).toEqual({ usedMs: 0, startedAt: null, lastActiveAt: null, cooldownStartedAt: null });
    expect(after.state.dailyUsedMs).toBe(M);
  });

  it('does not accrue while blocked (cooldown)', () => {
    const s = watch(fresh(), settings, T0, 5 * M);
    expect(s.session.usedMs).toBe(M);
    expect(s.dailyUsedMs).toBe(M);
    expect(s.lastAccrualAt).toBe(T0 + 5 * M);
  });

  it('does not accrue while blocked (daily), and caps usage at the limit exactly', () => {
    const daily = settingsWith({ dailyLimitMs: M });
    const s = replay([[1, 0], [1, 20], [1, 40], [1, 55], [1, 70], [1, 85], [1, 100]], daily);
    expect(s.dailyUsedMs).toBe(M);
    expect(s.session.usedMs).toBe(M);
  });

  it('a break at least as long as the cooldown resets the session; a shorter one does not', () => {
    const cfg = settingsWith({ sessionLimitMs: 30 * M, cooldownMs: 10 * M });
    const s = watch(fresh(), cfg, T0, 5 * M);
    expect(s.session.usedMs).toBe(5 * M);
    const lastActive = s.session.lastActiveAt as number;

    const short = beat(s, 1, lastActive - T0 + 10 * M - 1, true, cfg);
    expect(short.session.usedMs).toBe(5 * M);
    expect(short.session.startedAt).toBe(s.session.startedAt);

    const long = beat(s, 1, lastActive - T0 + 10 * M, true, cfg);
    expect(long.session).toEqual({ usedMs: 0, startedAt: null, lastActiveAt: null, cooldownStartedAt: null });
    expect(long.dailyUsedMs).toBe(5 * M);
    // The new session starts on the next counted time.
    const resumed = beat(long, 1, lastActive - T0 + 10 * M + 15 * S, true, cfg);
    expect(resumed.session.usedMs).toBe(15 * S);
    expect(resumed.session.startedAt).toBe(lastActive + 10 * M + 15 * S);
  });

  it('maybeResetSession: raised cap clears the cooldown; usage ≥ cap without cooldown starts one', () => {
    const inCooldown = watch(fresh(), settings, T0, 60 * S);
    const t = T0 + 2 * M;
    const raised = maybeResetSession(inCooldown, t, settingsWith({ sessionLimitMs: 2 * M, cooldownMs: 10 * M }));
    expect(raised.session.cooldownStartedAt).toBeNull();
    expect(raised.session.usedMs).toBe(M);

    const active = watch(fresh(), settingsWith({ sessionLimitMs: 30 * M }), T0, 2 * M);
    const lowered = maybeResetSession(active, T0 + 3 * M, settingsWith({ sessionLimitMs: M }));
    expect(lowered.session.cooldownStartedAt).toBe(T0 + 3 * M);

    const idle = maybeResetSession(fresh(), T0, settings);
    expect(idle.session).toEqual(fresh().session);
  });

  it('cooldownEndsAt / isCooldownActive derive from current settings', () => {
    const s = watch(fresh(), settings, T0, 60 * S);
    expect(cooldownEndsAt(s.session, settings)).toBe(T0 + 11 * M);
    expect(cooldownEndsAt(s.session, settingsWith({ sessionLimitMs: 2 * M }))).toBeNull();
    expect(cooldownEndsAt(fresh().session, settings)).toBeNull();
    expect(isCooldownActive(s.session, settings, T0 + 11 * M - 1)).toBe(true);
    expect(isCooldownActive(s.session, settings, T0 + 11 * M)).toBe(false);
  });
});

describe('clock going backwards', () => {
  it('adds no (negative) time and keeps lastSeenNow', () => {
    const s = replay([[1, 0], [1, 15], [1, 30]]);
    const back = beat(s, 1, -3600 * S);
    expect(back.dailyUsedMs).toBe(30 * S);
    expect(back.lastSeenNow).toBe(T0 + 30 * S);
    expect(back.lastAccrualAt).toBe(T0 + 30 * S);
    expect(clampNow(s, T0)).toBe(T0 + 30 * S);
    // Real time continues afterwards.
    expect(beat(back, 1, 45 * S).dailyUsedMs).toBe(45 * S);
  });

  it('does not reset the day when the clock jumps back across midnight', () => {
    const afterMidnight = new Date(2027, 0, 11, 0, 0, 10).getTime();
    const s = deepFreeze({ ...fresh(afterMidnight), dailyUsedMs: 5 * M });
    const back = normalizeState(s, afterMidnight - 30 * S, DEF);
    expect(back.dayKey).toBe('2027-01-11');
    expect(back.dailyUsedMs).toBe(5 * M);
    expect(back.lastSeenNow).toBe(afterMidnight);
  });
});

describe('immutability', () => {
  it('never mutates its inputs', () => {
    const s0 = replay([[1, 0], [2, 7], [1, 15]]);
    const snapshot = JSON.stringify(s0);
    const s1 = applyHeartbeat(s0, { tabId: 3, visible: true, now: T0 + 20 * S }, DEF, 'production');
    applyTabGone(s0, 1, T0 + 20 * S, DEF, 'production');
    rolloverDay(s0, T0 + 86_400_000);
    maybeResetSession(s0, T0 + 86_400_000, DEF);
    expect(JSON.stringify(s0)).toBe(snapshot);
    expect(s1).not.toBe(s0);
    expect(s1.visibleTabs).not.toBe(s0.visibleTabs);
    expect(s1.session).not.toBe(s0.session);
    expect(s1.warnings.firedMs).not.toBe(s0.warnings.firedMs);
  });
});
