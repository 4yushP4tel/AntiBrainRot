import { afterEach, describe, expect, it } from 'vitest';
import type { UsageState } from '@/types/state';
import type { BuildFlavor, Settings } from '@/types/settings';
import {
  applyHeartbeat,
  advanceClock,
  applyTabGone,
  atLimit,
  cooldownEndsAt,
  isCooldownActive,
  maybeResetSession,
  normalizeState,
  rolloverDay,
} from '@/lib/core/accounting';
import { computeStatus, evaluate } from '@/lib/core/evaluate';
import { MIN_DAY_MS, CLOCK_JUMP_MS } from '@/lib/core/constants';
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

describe('clock changes', () => {
  const DAY = 24 * 60 * M;
  const hb = (s: UsageState, now: number, tabId = 1, settings: Settings = DEF) =>
    deepFreeze(applyHeartbeat(s, { tabId, visible: true, now }, settings, 'production'));

  it('clock set back: adds no negative time, then keeps counting at the real rate', () => {
    let s = replay([[1, 0], [1, 15], [1, 30]]);
    const back = T0 + 30 * S - 365 * DAY;
    s = hb(s, back);
    expect(s.dailyUsedMs).toBe(30 * S);
    expect(s.lastSeenNow).toBe(back);
    expect(s.lastAccrualAt).toBe(back);
    expect(s.visibleTabs).toEqual({ '1': back });
    // The clock STAYS back: ten more minutes of beats are counted normally.
    for (let i = 1; i <= 40; i++) s = hb(s, back + i * 15 * S);
    expect(s.dailyUsedMs).toBe(30 * S + 10 * M);
    expect(s.session.usedMs).toBe(30 * S + 10 * M);
    expect(s.dayKey).toBe('2027-01-10');
  });

  it('clock set back across midnight does not reset the day; the reset comes after the same real time', () => {
    const afterMidnight = new Date(2027, 0, 11, 0, 0, 10).getTime();
    const s = deepFreeze({ ...fresh(afterMidnight), dailyUsedMs: 5 * M });
    const back = normalizeState(s, afterMidnight - 30 * S, DEF);
    expect(back.dayKey).toBe('2027-01-11');
    expect(back.dailyUsedMs).toBe(5 * M);
    expect(back.lastSeenNow).toBe(afterMidnight - 30 * S);
    expect(back.dayResetsAt).toBe(s.dayResetsAt - 30 * S);
    // Exhausted budget + clock set back by a day: still blocked until the same real moment.
    const blocked = deepFreeze({ ...fresh(T0), dailyUsedMs: 60 * M });
    const st = computeStatus(blocked, DEF, 'production', T0 - DAY);
    expect(st.block?.reasons).toEqual(['daily']);
    expect(st.block?.until).toBe(blocked.dayResetsAt - DAY);
  });

  it('a cooldown keeps its real remaining length when the clock is set back', () => {
    const cfg = settingsWith({ sessionLimitMs: M, cooldownMs: 10 * M });
    const s = watch(fresh(), cfg, T0, 60 * S);
    expect(s.session.cooldownStartedAt).toBe(T0 + 60 * S);
    const seen = deepFreeze(normalizeState(s, T0 + 3 * M, cfg)); // 2 min into the cooldown
    const back = T0 + 3 * M - DAY;
    const st = computeStatus(seen, cfg, 'production', back);
    expect(st.block?.until).toBe(back + 8 * M);
  });

  it('a forward glitch followed by a correction does not freeze counting', () => {
    let s = replay([[1, 0], [1, 15]]);
    s = hb(s, T0 + 3600 * S + 30 * S); // clock jumps 1 h ahead: gap > MAX_GAP, nothing counted
    expect(s.dailyUsedMs).toBe(15 * S);
    s = hb(s, T0 + 45 * S); // corrected
    s = hb(s, T0 + 60 * S);
    s = hb(s, T0 + 75 * S);
    expect(s.dailyUsedMs).toBe(45 * S);
  });

  it('ignores a non-finite now (no time passes, state stays valid)', () => {
    const s = replay([[1, 0], [1, 15]]);
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const n = hb(s, bad);
      expect(n.lastSeenNow).toBe(T0 + 15 * S);
      expect(n.dayKey).toBe('2027-01-10');
      expect(n.dailyUsedMs).toBe(15 * S);
    }
    expect(hb(hb(s, Number.NaN), T0 + 30 * S).dailyUsedMs).toBe(30 * S);
  });

  it('set back, then restored (network time): the cooldown and the day boundary are exactly where they were', () => {
    const cfg = settingsWith({ dailyLimitMs: 120 * M, sessionLimitMs: 30 * M, cooldownMs: 60 * M });
    const s = deepFreeze(watch(fresh(), cfg, T0, 30 * M)); // session cap reached: 60 min cooldown
    const t = s.lastSeenNow;
    const end = computeStatus(s, cfg, 'production', t).block?.cooldownEndsAt as number;
    expect(end).toBeGreaterThan(t);
    const back = deepFreeze(normalizeState(s, t - 59 * M, cfg)); // e.g. the popup is opened while the clock is back
    expect(back.backShiftMs).toBe(59 * M);
    const restored = deepFreeze(normalizeState(back, t + 5 * S, cfg)); // automatic time restores the clock
    expect(restored.backShiftMs).toBeUndefined();
    expect(restored.session.cooldownStartedAt).toBe(s.session.cooldownStartedAt);
    expect(restored.dayResetsAt).toBe(s.dayResetsAt);
    expect(computeStatus(restored, cfg, 'production', t + 2 * M).phase).toBe('blocked');
    expect(computeStatus(restored, cfg, 'production', end - 1).phase).toBe('blocked');
    expect(computeStatus(restored, cfg, 'production', end).phase).toBe('ok');
  });

  it('a set-back is given back only by jumps larger than CLOCK_JUMP_MS; small steps (beats) keep counting', () => {
    let s = replay([[1, 0], [1, 15], [1, 30]]);
    s = hb(s, T0 + 30 * S - 10 * M);
    expect(s.backShiftMs).toBe(10 * M);
    for (let i = 1; i <= 8; i++) s = hb(s, T0 + 30 * S - 10 * M + i * 15 * S); // beats while the clock is back
    expect(s.backShiftMs).toBe(10 * M);
    expect(s.dailyUsedMs).toBe(30 * S + 2 * M);
    expect(CLOCK_JUMP_MS).toBe(20 * S);
    // A partial restore gives back only what it covers.
    const n = deepFreeze(normalizeState(s, s.lastSeenNow + 4 * M, DEF));
    expect(n.backShiftMs).toBe(6 * M);
  });

  it('sleep after a set-back fails closed: the cooldown ends later, never earlier', () => {
    const cfg = settingsWith({ sessionLimitMs: M, cooldownMs: 30 * M });
    const s = deepFreeze(watch(fresh(), cfg, T0, 60 * S));
    const t = s.lastSeenNow;
    const end = computeStatus(s, cfg, 'production', t).block?.cooldownEndsAt as number;
    const back = deepFreeze(normalizeState(s, t - 10 * M, cfg)); // clock set back 10 min and left there
    // The laptop sleeps 25 real minutes (clock still 10 min behind): the jump gives the set-back back.
    const woke = t - 10 * M + 25 * M;
    const st = computeStatus(back, cfg, 'production', woke);
    expect(st.phase).toBe('blocked');
    // Real elapsed time is 25 min (5 min left), the shown end is 10 min later than real: fails closed.
    expect(st.block?.cooldownEndsAt).toBe(end);
    expect((st.block?.cooldownEndsAt as number) - woke).toBe(15 * M);
  });

  it('advanceClock recovers from a non-finite lastSeenNow and throws when no valid time exists', () => {
    const broken = deepFreeze({ ...fresh(), lastSeenNow: Number.NaN });
    expect(advanceClock(broken, T0 + S).lastSeenNow).toBe(T0 + S);
    expect(() => advanceClock(broken, Number.NaN)).toThrow(/no valid time/);
  });
});

describe('time-zone changes (H1)', () => {
  afterEach(() => {
    process.env.TZ = 'America/New_York';
  });
  const noCap = settingsWith({ sessionLimitMs: 24 * 60 * M });

  it('alternating zones while watching never resets the daily budget early', () => {
    process.env.TZ = 'Asia/Tokyo';
    const start = Date.UTC(2027, 0, 10, 15, 30); // Tokyo 00:30 Jan 11, Los Angeles 07:30 Jan 10
    let s = fresh(start);
    expect(s.dayResetsAt).toBe(Date.UTC(2027, 0, 11, 15)); // Tokyo midnight
    for (let t = start; t <= start + 6 * 60 * M; t += 15 * S) {
      process.env.TZ = Math.floor((t - start) / (60 * M)) % 2 === 0 ? 'America/Los_Angeles' : 'Asia/Tokyo';
      s = deepFreeze(applyHeartbeat(s, { tabId: 1, visible: true, now: t }, noCap, 'production'));
    }
    expect(s.dailyUsedMs).toBe(60 * M);
    expect(computeStatus(s, noCap, 'production', start + 6 * 60 * M).block?.reasons).toEqual(['daily']);
  });

  it('westward (Tokyo → Los Angeles): blocked until the absolute boundary, next boundary in the new zone', () => {
    process.env.TZ = 'Asia/Tokyo';
    const t0 = Date.UTC(2027, 0, 10, 15, 30);
    const s = deepFreeze({ ...fresh(t0), dailyUsedMs: 60 * M });
    process.env.TZ = 'America/Los_Angeles';
    const reset = Date.UTC(2027, 0, 11, 15);
    expect(computeStatus(s, noCap, 'production', t0 + 30 * M).block?.until).toBe(reset);
    expect(computeStatus(s, noCap, 'production', reset - 1).phase).toBe('blocked');
    const after = evaluate(s, noCap, 'production', reset);
    expect(after.status.phase).toBe('ok');
    expect(after.state.dayKey).toBe('2027-01-11'); // 07:00 in Los Angeles
    // Los Angeles midnight (08:00 UTC) would be only 17 h after the Tokyo boundary: the new day lasts at least
    // MIN_DAY_MS (20 h), so the next reset is 03:00 Los Angeles time (fails closed for travellers).
    expect(after.state.dayResetsAt).toBe(Date.UTC(2027, 0, 11, 15) + MIN_DAY_MS);
  });

  it('eastward (New York → Tokyo): no reset at the Tokyo date change', () => {
    const t0 = Date.UTC(2027, 0, 11, 3); // New York 22:00 Jan 10
    const s = deepFreeze({ ...fresh(t0), dailyUsedMs: 60 * M });
    expect(s.dayResetsAt).toBe(Date.UTC(2027, 0, 11, 5));
    process.env.TZ = 'Asia/Tokyo'; // already 12:00 Jan 11 there
    expect(computeStatus(s, noCap, 'production', t0 + M).block?.until).toBe(Date.UTC(2027, 0, 11, 5));
    process.env.TZ = 'America/New_York';
    expect(computeStatus(s, noCap, 'production', t0 + 2 * M).phase).toBe('blocked');
    expect(computeStatus(s, noCap, 'production', Date.UTC(2027, 0, 11, 5)).phase).toBe('ok');
  });
});

describe('time-zone switch at the daily reset (M1)', () => {
  afterEach(() => {
    process.env.TZ = 'America/New_York';
  });
  const cfg = settingsWith({ dailyLimitMs: 60 * M, sessionLimitMs: 30 * M, cooldownMs: 30 * M });

  it('Berlin → London just before midnight: the next day still lasts at least MIN_DAY_MS (no second budget an hour later)', () => {
    process.env.TZ = 'Europe/Berlin';
    const t0 = Date.UTC(2026, 11, 21, 19); // 20:00 Berlin, budget used up
    const used = deepFreeze({ ...fresh(t0), dailyUsedMs: 60 * M });
    const reset1 = used.dayResetsAt;
    expect(reset1).toBe(Date.UTC(2026, 11, 21, 23)); // Berlin midnight
    process.env.TZ = 'Europe/London'; // 23:59 Berlin is 22:59 London
    const r = evaluate(used, cfg, 'production', reset1 + S);
    expect(r.status.phase).toBe('ok');
    const reset2 = r.state.dayResetsAt;
    expect(reset2).toBe(reset1 + MIN_DAY_MS); // not London midnight one hour later
    process.env.TZ = 'Europe/Berlin';
    const again = deepFreeze({ ...r.state, dailyUsedMs: 60 * M });
    expect(evaluate(again, cfg, 'production', reset1 + 2 * 60 * M).status.phase).toBe('blocked');
    expect(evaluate(again, cfg, 'production', reset2 - S).status.phase).toBe('blocked');
    expect(evaluate(again, cfg, 'production', reset2).status.phase).toBe('ok');
  });

  it('DST days (23 h and 25 h) still reset at local midnight', () => {
    process.env.TZ = 'Europe/Berlin';
    for (const [day, hours] of [
      [Date.UTC(2027, 2, 27, 23), 23], // midnight before Sunday 28 March 2027: 23 h day
      [Date.UTC(2027, 9, 30, 22), 25], // midnight before Sunday 31 October 2027: 25 h day
    ] as const) {
      const s = deepFreeze(fresh(day - 60 * M));
      expect(s.dayResetsAt).toBe(day);
      const n = evaluate(s, cfg, 'production', day + S).state;
      expect(n.dayResetsAt - day).toBe(hours * 60 * M);
    }
    expect(MIN_DAY_MS).toBe(20 * 60 * M);
  });

  it('a computer off for days rolls over to the next local midnight', () => {
    const s = deepFreeze({ ...fresh(), dailyUsedMs: 60 * M });
    const later = s.dayResetsAt + 3 * 24 * 60 * M + 5 * 60 * M;
    const n = evaluate(s, cfg, 'production', later).state;
    expect(n.dailyUsedMs).toBe(0);
    expect(n.dayResetsAt).toBe(new Date(2027, 0, 15).getTime());
  });
});

describe('corrupted counters fail closed (L2)', () => {
  it('NaN daily usage blocks and is never added to', () => {
    const s = deepFreeze({ ...fresh(), dailyUsedMs: Number.NaN });
    expect(computeStatus(s, DEF, 'production', T0).block?.reasons).toEqual(['daily']);
    expect(computeStatus(s, DEF, 'production', T0).remaining.dailyMs).toBe(0);
    const n = replay([[1, 0], [1, 15]], DEF, s);
    expect(n.dailyUsedMs).toBeNaN();
    expect(atLimit(Number.NaN, 1)).toBe(true);
    // The next daily reset heals it.
    expect(evaluate(n, DEF, 'production', s.dayResetsAt).state.dailyUsedMs).toBe(0);
  });

  it('NaN session usage starts a cooldown, which then resets the session', () => {
    const s = deepFreeze({ ...fresh(), session: { usedMs: Number.NaN, startedAt: null, lastActiveAt: null, cooldownStartedAt: null } });
    const st = computeStatus(s, DEF, 'production', T0);
    expect(st.block).toMatchObject({ reasons: ['cooldown'], until: T0 + 60 * M });
    expect(evaluate(normalizeState(s, T0, DEF), DEF, 'production', T0 + 60 * M).state.session.usedMs).toBe(0);
  });

  it('drops non-finite tab beats and a NaN dayResetsAt rolls over to a valid day', () => {
    const s = deepFreeze({ ...fresh(), visibleTabs: { '9': Number.NaN }, dayResetsAt: Number.NaN, dailyUsedMs: 10 * M });
    const n = beat(s, 1, 0);
    expect(n.visibleTabs).toEqual({ '1': T0 });
    expect(n.dayResetsAt).toBe(new Date(2027, 0, 11).getTime());
    expect(n.dailyUsedMs).toBe(0);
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
