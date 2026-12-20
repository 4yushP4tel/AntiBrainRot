import { describe, expect, it } from 'vitest';
import { dayKey, formatClock, formatDuration, nextLocalMidnight } from '@/lib/core/time';
import type { BuildFlavor } from '@/types/settings';
import { HEARTBEAT_MS, MAX_GAP_MS, parseFlavor, timingFor } from '@/lib/core/constants';

const H = 3_600_000;

describe('time zone fixture', () => {
  it('runs in America/New_York', () => {
    expect(process.env.TZ).toBe('America/New_York');
    expect(new Date(Date.UTC(2024, 6, 1, 4)).getHours()).toBe(0);
  });
});

describe('dayKey', () => {
  it('formats the local calendar day with zero padding', () => {
    expect(dayKey(new Date(2027, 0, 5, 0, 0).getTime())).toBe('2027-01-05');
    expect(dayKey(new Date(2027, 11, 31, 23, 59, 59, 999).getTime())).toBe('2027-12-31');
  });

  it('uses local time, not UTC', () => {
    // 2027-01-10 03:00 UTC is still Jan 9 in New York.
    expect(dayKey(Date.UTC(2027, 0, 10, 3))).toBe('2027-01-09');
  });
});

describe('nextLocalMidnight', () => {
  it('returns the start of the next local day', () => {
    const noon = new Date(2027, 0, 10, 12).getTime();
    expect(nextLocalMidnight(noon)).toBe(new Date(2027, 0, 11).getTime());
  });

  it('at exactly midnight returns the following midnight', () => {
    const midnight = new Date(2027, 0, 10).getTime();
    expect(nextLocalMidnight(midnight)).toBe(new Date(2027, 0, 11).getTime());
  });

  it('handles month and year boundaries', () => {
    expect(nextLocalMidnight(new Date(2027, 11, 31, 18).getTime())).toBe(new Date(2028, 0, 1).getTime());
    expect(nextLocalMidnight(new Date(2028, 1, 28, 18).getTime())).toBe(new Date(2028, 1, 29).getTime());
  });

  it('is correct on the 23 h spring-forward day (2027-03-14)', () => {
    const start = new Date(2027, 2, 14).getTime();
    const next = nextLocalMidnight(start + 60_000);
    expect(next - start).toBe(23 * H);
    expect(new Date(next).getHours()).toBe(0);
    expect(dayKey(next)).toBe('2027-03-15');
    // After the jump (03:30 EDT) as well.
    expect(nextLocalMidnight(new Date(2027, 2, 14, 3, 30).getTime())).toBe(next);
  });

  it('is correct on the 25 h fall-back day (2027-11-07)', () => {
    const start = new Date(2027, 10, 7).getTime();
    const next = nextLocalMidnight(start + 60_000);
    expect(next - start).toBe(25 * H);
    expect(dayKey(next)).toBe('2027-11-08');
    // Both 01:30s (EDT and EST) belong to the same day.
    const firstOneThirty = start + 1.5 * H;
    const secondOneThirty = firstOneThirty + H;
    expect(new Date(secondOneThirty).getHours()).toBe(1);
    expect(nextLocalMidnight(firstOneThirty)).toBe(next);
    expect(nextLocalMidnight(secondOneThirty)).toBe(next);
  });
});

describe('formatDuration', () => {
  it.each([
    [0, '0s'],
    [-5000, '0s'],
    [Number.NaN, '0s'],
    [1, '1s'],
    [45_000, '45s'],
    [59_001, '1m 00s'],
    [270_000, '4m 30s'],
    [65_000, '1m 05s'],
    [3_600_000, '1h 00m'],
    [3_900_000, '1h 05m'],
    [86_400_000, '24h 00m'],
  ])('%d ms → %s', (ms, text) => {
    expect(formatDuration(ms)).toBe(text);
  });
});

describe('formatClock', () => {
  it('formats local HH:MM (24 h)', () => {
    expect(formatClock(new Date(2027, 0, 10, 7, 5).getTime())).toBe('07:05');
    expect(formatClock(new Date(2027, 0, 10, 23, 59).getTime())).toBe('23:59');
    expect(formatClock(new Date(2027, 0, 10).getTime())).toBe('00:00');
  });
});

describe('timingFor', () => {
  it('uses 15 s / 20 s in production and 2 s / 5 s in dev and e2e', () => {
    expect(timingFor('production')).toMatchObject({ heartbeatMs: 15_000, maxGapMs: 20_000, minLimitMs: 60_000 });
    expect(timingFor('development')).toMatchObject({ heartbeatMs: 2_000, maxGapMs: 5_000, minLimitMs: 5_000 });
    expect(timingFor('e2e')).toEqual(timingFor('development'));
    expect(HEARTBEAT_MS.production).toBeLessThan(MAX_GAP_MS.production);
    expect(HEARTBEAT_MS.e2e).toBeLessThan(MAX_GAP_MS.e2e);
  });
});

describe('parseFlavor', () => {
  it('maps known modes and treats anything else as production', () => {
    expect(parseFlavor('production')).toBe('production');
    expect(parseFlavor('development')).toBe('development');
    expect(parseFlavor('e2e')).toBe('e2e');
    for (const mode of ['staging', '', 'PRODUCTION', undefined]) expect(parseFlavor(mode)).toBe('production');
  });

  it('timingFor throws on an unknown flavour instead of returning undefined timings', () => {
    expect(() => timingFor('staging' as BuildFlavor)).toThrow(/Unknown build flavour/);
  });
});
