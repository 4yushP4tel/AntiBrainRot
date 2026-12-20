import { describe, expect, it } from 'vitest';
import { effectiveOffset, FLAVOR, now, toRealTime } from '@/lib/background/clock';

describe('clock', () => {
  const wall = () => 1_000_000;

  it('adds the dev offset outside production only', () => {
    expect(now(500, 'development', wall)).toBe(1_000_500);
    expect(now(500, 'e2e', wall)).toBe(1_000_500);
    expect(now(500, 'production', wall)).toBe(1_000_000);
    expect(now(undefined, 'e2e', wall)).toBe(1_000_000);
  });

  it('ignores non-finite offsets', () => {
    expect(effectiveOffset(Number.NaN, 'e2e')).toBe(0);
    expect(effectiveOffset('5', 'e2e')).toBe(0);
    expect(effectiveOffset(Infinity, 'e2e')).toBe(0);
  });

  it('converts background time back to real time for alarms', () => {
    expect(toRealTime(10_000, 4_000, 'e2e')).toBe(6_000);
    expect(toRealTime(10_000, 4_000, 'production')).toBe(10_000);
  });

  it('uses Date.now and the strict production flavour under vitest (MODE "test")', () => {
    expect(FLAVOR).toBe('production');
    const t = now();
    expect(Math.abs(t - Date.now())).toBeLessThan(50);
    expect(toRealTime(t, 99)).toBe(t);
  });
});
