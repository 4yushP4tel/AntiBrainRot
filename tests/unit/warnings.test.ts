import { describe, expect, it } from 'vitest';
import type { LimitingKind, RemainingInfo, WarningLedger } from '@/types/state';
import { dueWarnings } from '@/lib/core/warnings';
import { deepFreeze, M, S } from './helpers/core';

const TH = deepFreeze([5 * M, M]);

const rem = (effectiveMs: number, limitingKind: LimitingKind = 'daily'): RemainingInfo =>
  deepFreeze({ dailyMs: effectiveMs, sessionMs: effectiveMs + M, effectiveMs, limitingKind });
const ledger = (firedMs: number[] = []): WarningLedger => deepFreeze({ firedMs });

describe('dueWarnings', () => {
  it('fires nothing above every threshold', () => {
    expect(dueWarnings(ledger(), rem(6 * M), TH)).toEqual({ ledger: ledger(), events: [] });
  });

  it('fires each threshold once while the time left keeps falling', () => {
    let l = ledger();
    const fired: number[] = [];
    for (const r of [5 * M, 4 * M + 30 * S, 2 * M, M, 30 * S, S]) {
      const out = dueWarnings(l, rem(r), TH);
      l = deepFreeze(out.ledger);
      fired.push(...out.events.map((e) => e.thresholdMs));
    }
    expect(fired).toEqual([5 * M, M]);
    expect(l.firedMs).toEqual([5 * M, M]);
  });

  it('a jump past several thresholds fires only the smallest, marking all as fired', () => {
    const out = dueWarnings(ledger(), rem(30 * S, 'session'), TH);
    expect(out.events).toEqual([{ thresholdMs: M, limitingKind: 'session', remainingMs: 30 * S }]);
    expect([...out.ledger.firedMs].sort()).toEqual([5 * M, M].sort());
    expect(dueWarnings(out.ledger, rem(10 * S), TH).events).toEqual([]);
  });

  it('reports the limiting kind and remaining time', () => {
    expect(dueWarnings(ledger(), rem(4 * M, 'daily'), TH).events).toEqual([
      { thresholdMs: 5 * M, limitingKind: 'daily', remainingMs: 4 * M },
    ]);
  });

  it('re-arms a threshold once the time left is above it again', () => {
    const fired = ledger([5 * M, M]);
    // 3 min left (e.g. a limit was raised a little): the 1-min warning re-arms, the 5-min one stays fired.
    const out = dueWarnings(fired, rem(3 * M), TH);
    expect(out).toEqual({ ledger: { firedMs: [5 * M] }, events: [] });
    // Fully re-armed after a new day/session, then fires again when crossed.
    expect(dueWarnings(fired, rem(30 * M), TH).ledger.firedMs).toEqual([]);
    expect(dueWarnings(ledger([]), rem(5 * M), TH).events).toHaveLength(1);
  });

  it('forgets thresholds that are no longer configured', () => {
    expect(dueWarnings(ledger([2 * M]), rem(S), [M]).ledger.firedMs).toEqual([M]);
  });

  it('fires nothing at 0 left (that is a block) but keeps crossed thresholds fired', () => {
    const out = dueWarnings(ledger([5 * M]), rem(0), TH);
    expect(out).toEqual({ ledger: { firedMs: [5 * M] }, events: [] });
  });

  it('does not fire (but still re-arms) when firing is not allowed', () => {
    const out = dueWarnings(ledger([M]), rem(4 * M), TH, false);
    expect(out).toEqual({ ledger: { firedMs: [] }, events: [] });
  });

  it('handles no thresholds', () => {
    expect(dueWarnings(ledger([M]), rem(S), []).events).toEqual([]);
  });
});
