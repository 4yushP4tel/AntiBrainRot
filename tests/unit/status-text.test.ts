import { describe, expect, it } from 'vitest';
import type { StatusSnapshot } from '@/types/state';
import { computeStatus } from '@/lib/core/evaluate';
import { BOUNCE_GUARD_MS, shouldBounce, blockedView, endClock, nextPollMs, POLL_MAX_MS, POLL_MIN_MS, type BlockedView } from '@/lib/shared/blocked-view';
import { blockReasonLines, humanTimeLeft, REASON_TEXT, warningToast } from '@/lib/shared/status-text';
import { fresh, M, S, settingsWith, T0 } from './helpers/core';

describe('humanTimeLeft', () => {
  it.each([
    [5 * M, '5 minutes'],
    [5 * M - 2 * S, '5 minutes'],
    [5 * M + 4 * S, '5 minutes'],
    [M, '1 minute'],
    [M - 5 * S, '1 minute'],
    [M - 6 * S, '54s'],
    [4 * M + 30 * S, '4m 30s'],
    [45 * S, '45s'],
    [0, '0s'],
    [-5, '0s'],
    [Number.NaN, '0s'],
  ])('%s ms → %s', (ms, text) => {
    expect(humanTimeLeft(ms)).toBe(text);
  });
});

describe('warningToast', () => {
  const settings = settingsWith({ cooldownMs: 30 * M });

  it('daily', () => {
    expect(warningToast({ thresholdMs: 5 * M, limitingKind: 'daily', remainingMs: 5 * M - 1_000 }, settings)).toEqual({
      title: '5 minutes of YouTube left today',
      body: 'Then YouTube is blocked until midnight.',
      level: 'warn',
    });
  });

  it('session (names the cooldown)', () => {
    expect(warningToast({ thresholdMs: M, limitingKind: 'session', remainingMs: M }, settings)).toEqual({
      title: '1 minute left in this session',
      body: 'Then YouTube takes a 30m 00s break.',
      level: 'warn',
    });
  });

  it('never offers more time', () => {
    for (const kind of ['daily', 'session'] as const) {
      const { title, body } = warningToast({ thresholdMs: M, limitingKind: kind, remainingMs: 37 * S }, settings);
      expect(`${title} ${body}`).not.toMatch(/more time|snooze|extend/i);
      expect(title).toContain('37s');
    }
  });
});

describe('block reasons', () => {
  it('one line per reason, daily first', () => {
    expect(blockReasonLines({ reasons: ['daily'] })).toEqual(['Daily YouTube budget used']);
    expect(blockReasonLines({ reasons: ['cooldown'] })).toEqual(['Session limit reached, cooling down']);
    expect(blockReasonLines({ reasons: ['cooldown', 'daily'] })).toEqual([REASON_TEXT.daily, REASON_TEXT.cooldown]);
  });
});

describe('blocked view', () => {
  const midnight = new Date(2027, 0, 11).getTime();

  it('endClock adds "tomorrow" for a later local day', () => {
    expect(endClock(T0 + 30 * M, T0)).toBe('12:30');
    expect(endClock(midnight, T0)).toBe('00:00 tomorrow');
  });

  const status = (dailyUsed: number, sessionUsed: number, limits = {}): StatusSnapshot => {
    const settings = settingsWith({ dailyLimitMs: 60 * M, sessionLimitMs: 30 * M, cooldownMs: 20 * M, ...limits });
    const state = {
      ...fresh(),
      dailyUsedMs: dailyUsed,
      session: { usedMs: sessionUsed, startedAt: T0 - M, lastActiveAt: T0, cooldownStartedAt: sessionUsed >= 30 * M ? T0 : null },
    };
    return computeStatus(state, settings, 'production', T0);
  };

  it('available', () => {
    expect(blockedView(status(10 * M, 10 * M), T0)).toEqual({ available: true, usedToday: '10m 00s of 1h 00m' });
  });

  it('cooldown: reason, end time and countdown', () => {
    expect(blockedView(status(30 * M, 30 * M), T0 + 5 * M)).toEqual({
      available: false,
      reasons: [{ text: 'Session limit reached, cooling down', ends: '12:20' }],
      until: '12:20',
      countdown: '15m 00s',
      msLeft: 15 * M,
      usedToday: '30m 00s of 1h 00m',
    });
  });

  it('both reasons: lasts until the later end (midnight)', () => {
    const view = blockedView(status(60 * M, 30 * M), T0);
    expect(view).toMatchObject({
      available: false,
      reasons: [
        { text: 'Daily YouTube budget used', ends: '00:00 tomorrow' },
        { text: 'Session limit reached, cooling down', ends: '12:20' },
      ],
      until: '00:00 tomorrow',
      countdown: '12h 00m',
    });
  });

  it('countdown is 0s (and msLeft <= 0) once due', () => {
    const view = blockedView(status(30 * M, 30 * M), T0 + 21 * M);
    expect(view).toMatchObject({ available: false, countdown: '0s' });
    expect(view.available === false && view.msLeft).toBeLessThan(0);
  });
});

describe('nextPollMs (blocked page re-check backoff)', () => {
  const blocked = (msLeft: number): BlockedView => ({ available: false, reasons: [], until: '', countdown: '', msLeft, usedToday: '' });
  it('waits half the time left, between 5 s and 60 s', () => {
    expect([POLL_MIN_MS, POLL_MAX_MS]).toEqual([5_000, 60_000]);
    expect(nextPollMs(blocked(4 * 3_600_000))).toBe(60_000);
    expect(nextPollMs(blocked(120_000))).toBe(60_000);
    expect(nextPollMs(blocked(50_000))).toBe(25_000);
    expect(nextPollMs(blocked(6_000))).toBe(5_000);
    expect(nextPollMs(blocked(0))).toBe(5_000);
    expect(nextPollMs(blocked(-1_000))).toBe(5_000);
  });
  it('retries after 5 s without a status (or after an error); 60 s while YouTube is available', () => {
    expect(nextPollMs(null)).toBe(5_000);
    expect(nextPollMs({ available: true, usedToday: '' })).toBe(60_000);
  });
});

describe('shouldBounce (blocked page reached by a stale redirect)', () => {
  const YT = 'https://www.youtube.com/results?search_query=chess';
  it('goes back when the first status is ok and the origin is known', () => {
    expect(shouldBounce({ phase: 'ok' }, YT, null, 1_000)).toBe(true);
  });
  it('stays while blocked, or with nowhere to go back to', () => {
    expect(shouldBounce({ phase: 'blocked' }, YT, null, 1_000)).toBe(false);
    expect(shouldBounce({ phase: 'ok' }, null, null, 1_000)).toBe(false);
  });
  it('bounces at most once per guard window (no redirect loop)', () => {
    expect(shouldBounce({ phase: 'ok' }, YT, 1_000, 1_000 + BOUNCE_GUARD_MS - 1)).toBe(false);
    expect(shouldBounce({ phase: 'ok' }, YT, 1_000, 1_000 + BOUNCE_GUARD_MS)).toBe(true);
  });
});
