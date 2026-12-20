import { describe, expect, it } from 'vitest';
import type { LimitingKind, RemainingInfo, WarningLedger } from '@/types/state';
import { dueWarnings, warningWindowKey } from '@/lib/core/warnings';
import { deepFreeze, M, S } from './helpers/core';

const TH = deepFreeze([5 * M, M]);
const W = '2027-01-10|1000';

const rem = (effectiveMs: number, limitingKind: LimitingKind = 'daily'): RemainingInfo =>
  deepFreeze({ dailyMs: effectiveMs, sessionMs: effectiveMs + M, effectiveMs, limitingKind });
const ledger = (windowKey = W, firedMs: number[] = []): WarningLedger => deepFreeze({ windowKey, firedMs });

describe('warningWindowKey', () => {
  it('combines day and session start', () => {
    expect(warningWindowKey('2027-01-10', 1000)).toBe('2027-01-10|1000');
    expect(warningWindowKey('2027-01-10', null)).toBe('2027-01-10|null');
  });
});

describe('dueWarnings', () => {
  it('fires nothing above every threshold', () => {
    expect(dueWarnings(ledger(), rem(6 * M), TH, W)).toEqual({ ledger: ledger(), events: [] });
  });

  it('fires each threshold once per window', () => {
    let l = ledger();
    const fired: number[] = [];
    for (const r of [5 * M, 4 * M + 30 * S, 2 * M, M, 30 * S, S]) {
      const out = dueWarnings(l, rem(r), TH, W);
      l = deepFreeze(out.ledger);
      fired.push(...out.events.map((e) => e.thresholdMs));
    }
    expect(fired).toEqual([5 * M, M]);
    expect(l.firedMs).toEqual([5 * M, M]);
  });

  it('a jump past several thresholds fires only the smallest, marking all as fired', () => {
    const out = dueWarnings(ledger(), rem(30 * S, 'session'), TH, W);
    expect(out.events).toEqual([{ thresholdMs: M, limitingKind: 'session', remainingMs: 30 * S }]);
    expect(out.ledger.firedMs.sort()).toEqual([5 * M, M].sort());
    expect(dueWarnings(out.ledger, rem(10 * S), TH, W).events).toEqual([]);
  });

  it('reports the limiting kind and remaining time', () => {
    expect(dueWarnings(ledger(), rem(4 * M, 'daily'), TH, W).events).toEqual([
      { thresholdMs: 5 * M, limitingKind: 'daily', remainingMs: 4 * M },
    ]);
  });

  it('resets the ledger when the window changes', () => {
    const old = ledger('2027-01-09|5', [5 * M, M]);
    const out = dueWarnings(old, rem(4 * M), TH, W);
    expect(out.ledger).toEqual({ windowKey: W, firedMs: [5 * M] });
    expect(out.events).toHaveLength(1);
  });

  it('fires nothing at 0 remaining (that is a block)', () => {
    const out = dueWarnings(ledger('old', [1]), rem(0), TH, W);
    expect(out).toEqual({ ledger: { windowKey: W, firedMs: [] }, events: [] });
  });

  it('handles no thresholds', () => {
    expect(dueWarnings(ledger(), rem(S), [], W).events).toEqual([]);
  });
});
