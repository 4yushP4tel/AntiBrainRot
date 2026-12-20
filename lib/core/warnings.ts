// "N minutes left" warnings. Pure.
import type { RemainingInfo, WarningEvent, WarningLedger } from '@/types/state';

export interface DueWarnings {
  ledger: WarningLedger;
  events: WarningEvent[];
}

/**
 * Re-arms every fired threshold the effective time left is above again (raised limit, new day, new
 * session) and drops thresholds no longer configured. Then, if `canFire`, fires the threshold(s) just
 * crossed: each fires at most once until re-armed; if one step crosses several only the SMALLEST fires
 * (all crossed ones are marked fired). Nothing fires at 0 left (that is a block).
 */
export function dueWarnings(
  ledger: WarningLedger,
  remaining: RemainingInfo,
  thresholdsMs: readonly number[],
  canFire = true,
): DueWarnings {
  const left = remaining.effectiveMs;
  const fired = ledger.firedMs.filter((th) => thresholdsMs.includes(th) && left <= th);
  const crossed = thresholdsMs.filter((th) => left <= th && !fired.includes(th));
  if (!canFire || left <= 0 || crossed.length === 0) return { ledger: { firedMs: fired }, events: [] };

  const thresholdMs = Math.min(...crossed);
  return {
    ledger: { firedMs: [...fired, ...crossed] },
    events: [{ thresholdMs, limitingKind: remaining.limitingKind, remainingMs: left }],
  };
}
