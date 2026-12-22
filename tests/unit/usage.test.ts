import { describe, expect, it } from 'vitest';
import { CORRUPT_COUNTER_MS, initialUsageState, sanitizeUsageState } from '@/lib/core/usage';
import { MAX_LIMIT_MS } from '@/lib/core/constants';
import { deepFreeze, M, T0 } from './helpers/core';

const MIDNIGHT = new Date(2027, 0, 11).getTime();

describe('initialUsageState', () => {
  it('starts idle with nothing counted and the next reset at local midnight', () => {
    expect(initialUsageState(T0)).toEqual({
      schemaVersion: 1,
      dayKey: '2027-01-10',
      dayResetsAt: MIDNIGHT,
      dailyUsedMs: 0,
      session: { usedMs: 0, startedAt: null, lastActiveAt: null, cooldownStartedAt: null },
      visibleTabs: {},
      lastAccrualAt: null,
      lastSeenNow: T0,
      warnings: { firedMs: [] },
    });
  });
});

describe('sanitizeUsageState', () => {
  const valid = deepFreeze({
    schemaVersion: 1 as const,
    dayKey: '2027-01-09',
    dayResetsAt: MIDNIGHT - 24 * 60 * M,
    dailyUsedMs: 12 * M,
    session: { usedMs: 10 * M, startedAt: T0 - 10 * M, lastActiveAt: T0, cooldownStartedAt: null },
    visibleTabs: { '3': T0 },
    lastAccrualAt: T0,
    lastSeenNow: T0,
    warnings: { firedMs: [5 * M] },
  });

  it('keeps a valid state unchanged (as a copy) and drops unknown keys', () => {
    const out = sanitizeUsageState({ ...valid, extra: 1, session: { ...valid.session, junk: true } }, T0 + M);
    expect(out).toEqual(valid);
    expect(out.session).not.toBe(valid.session);
  });

  it('returns a fresh state for non-objects and wrong schema versions', () => {
    for (const bad of [null, undefined, 'x', 42, [], { ...valid, schemaVersion: 2 }, { ...valid, schemaVersion: undefined }]) {
      expect(sanitizeUsageState(bad, T0)).toEqual(initialUsageState(T0));
    }
  });

  it('another schema version keeps same-day daily usage (downgrade), otherwise starts fresh', () => {
    const today = { schemaVersion: 2, dayResetsAt: MIDNIGHT, dailyUsedMs: 40 * M, somethingNew: { x: 1 } };
    expect(sanitizeUsageState(today, T0)).toEqual({ ...initialUsageState(T0), dailyUsedMs: 40 * M });
    expect(sanitizeUsageState({ ...today, dailyUsedMs: 'x' }, T0)).toEqual(initialUsageState(T0));
    expect(sanitizeUsageState({ ...today, dayResetsAt: T0 - 1 }, T0)).toEqual(initialUsageState(T0)); // day over
    expect(sanitizeUsageState({ ...today, dayResetsAt: MIDNIGHT + 48 * 60 * M }, T0)).toEqual(initialUsageState(T0)); // not today
  });

  it('keeps a positive backShiftMs and drops an invalid one', () => {
    expect(sanitizeUsageState({ ...valid, backShiftMs: 5 * M }, T0).backShiftMs).toBe(5 * M);
    for (const backShiftMs of [0, -1, Number.NaN, 'x']) {
      expect(sanitizeUsageState({ ...valid, backShiftMs }, T0)).not.toHaveProperty('backShiftMs');
    }
  });

  it('replaces each invalid field with its fresh value and keeps the valid ones', () => {
    const out = sanitizeUsageState(
      {
        ...valid,
        dayKey: 'NaN-NaN-NaN',
        dayResetsAt: Number.NaN,
        dailyUsedMs: 12 * M,
        visibleTabs: { '1': Number.NaN, '2': 'x', '3': T0 },
        lastAccrualAt: Number.POSITIVE_INFINITY,
        lastSeenNow: null,
        warnings: { firedMs: [Number.NaN, -1, 0, M, 'x'] },
      },
      T0,
    );
    expect(out).toEqual({
      ...valid,
      dayKey: '2027-01-10',
      dayResetsAt: MIDNIGHT,
      dailyUsedMs: 12 * M,
      visibleTabs: { '3': T0 },
      lastAccrualAt: null,
      lastSeenNow: T0,
      warnings: { firedMs: [M] },
    });
  });

  it('an unreadable daily counter fails closed (used up until the day resets)', () => {
    expect(CORRUPT_COUNTER_MS).toBe(MAX_LIMIT_MS);
    for (const dailyUsedMs of [-5, Number.NaN, 'lots', null, undefined]) {
      expect(sanitizeUsageState({ ...valid, dailyUsedMs }, T0).dailyUsedMs).toBe(CORRUPT_COUNTER_MS);
    }
  });

  it('an unreadable session counter fails closed (at the cap, so a cooldown starts); a missing session is idle', () => {
    const corrupt = { usedMs: CORRUPT_COUNTER_MS, startedAt: T0, lastActiveAt: T0, cooldownStartedAt: null };
    expect(sanitizeUsageState({ ...valid, session: 'oops' }, T0).session).toEqual(corrupt);
    expect(sanitizeUsageState({ ...valid, session: null }, T0).session).toEqual(corrupt);
    expect(
      sanitizeUsageState({ ...valid, session: { usedMs: Number.NaN, startedAt: 1, lastActiveAt: 2, cooldownStartedAt: 3 } }, T0).session,
    ).toEqual({ usedMs: CORRUPT_COUNTER_MS, startedAt: 1, lastActiveAt: T0, cooldownStartedAt: 3 });
    expect(sanitizeUsageState({ ...valid, session: undefined }, T0).session).toEqual(initialUsageState(T0).session);
    expect(
      sanitizeUsageState({ ...valid, session: { usedMs: M, startedAt: 'a', lastActiveAt: Number.NaN, cooldownStartedAt: T0 } }, T0).session,
    ).toEqual({ usedMs: M, startedAt: null, lastActiveAt: null, cooldownStartedAt: T0 });
  });

  it('keeps a valid lastLeftMs in the warning ledger and drops a corrupted one', () => {
    expect(sanitizeUsageState({ ...valid, warnings: { firedMs: [M], lastLeftMs: 30_000 } }, T0).warnings).toEqual({
      firedMs: [M],
      lastLeftMs: 30_000,
    });
    for (const lastLeftMs of [Number.NaN, -1, 'x', null]) {
      expect(sanitizeUsageState({ ...valid, warnings: { firedMs: [M], lastLeftMs } }, T0).warnings).toEqual({ firedMs: [M] });
    }
  });

  it('handles missing containers (a missing daily counter fails closed)', () => {
    const out = sanitizeUsageState({ schemaVersion: 1 }, T0);
    expect(out).toEqual({ ...initialUsageState(T0), dailyUsedMs: CORRUPT_COUNTER_MS });
    expect(sanitizeUsageState({ ...valid, visibleTabs: [], warnings: { firedMs: 'no' } }, T0)).toMatchObject({
      visibleTabs: {},
      warnings: { firedMs: [] },
    });
  });
});
