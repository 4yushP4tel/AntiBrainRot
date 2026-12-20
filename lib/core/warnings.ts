// "N minutes left" warnings. Pure.
import type { RemainingInfo, WarningEvent, WarningLedger } from '@/types/state';

export interface DueWarnings {
  ledger: WarningLedger;
  events: WarningEvent[];
}

/** `${dayKey}|${session.startedAt}`: a new day or a new session starts a new warning window. */
export function warningWindowKey(dayKey: string, sessionStartedAt: number | null): string {
  return `${dayKey}|${sessionStartedAt}`;
}

/**
 * Each threshold fires at most once per window. If one jump crosses several thresholds only the
 * smallest crossed one fires (all crossed ones are marked fired). Nothing fires at 0 (that is a block).
 */
export function dueWarnings(
  ledger: WarningLedger,
  remaining: RemainingInfo,
  thresholdsMs: readonly number[],
  windowKey: string,
): DueWarnings {
  const fired = ledger.windowKey === windowKey ? [...ledger.firedMs] : [];
  const next: WarningLedger = { windowKey, firedMs: fired };
  if (remaining.effectiveMs <= 0) return { ledger: next, events: [] };

  const crossed = thresholdsMs.filter((th) => remaining.effectiveMs <= th && !fired.includes(th));
  if (crossed.length === 0) return { ledger: next, events: [] };

  next.firedMs = [...fired, ...crossed];
  const thresholdMs = Math.min(...crossed);
  return {
    ledger: next,
    events: [{ thresholdMs, limitingKind: remaining.limitingKind, remainingMs: remaining.effectiveMs }],
  };
}
