// Timing constants per build flavour. Pure: no browser APIs.
import type { BuildFlavor } from '@/types/settings';

export const SECOND_MS = 1_000;
export const MINUTE_MS = 60 * SECOND_MS;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;

/** Heartbeat interval of a visible YouTube tab. */
export const HEARTBEAT_MS: Readonly<Record<BuildFlavor, number>> = Object.freeze({
  production: 15 * SECOND_MS,
  development: 2 * SECOND_MS,
  e2e: 2 * SECOND_MS,
});

/** Longest gap between beats that still counts as continuous watching. */
export const MAX_GAP_MS: Readonly<Record<BuildFlavor, number>> = Object.freeze({
  production: 20 * SECOND_MS,
  development: 5 * SECOND_MS,
  e2e: 5 * SECOND_MS,
});

/** Smallest limit / cooldown accepted by the settings validator. */
export const MIN_LIMIT_MS: Readonly<Record<BuildFlavor, number>> = Object.freeze({
  production: MINUTE_MS,
  development: 5 * SECOND_MS,
  e2e: 5 * SECOND_MS,
});

/** Granularity of limits / cooldown (production: whole minutes; dev/e2e: whole seconds). */
export const LIMIT_STEP_MS: Readonly<Record<BuildFlavor, number>> = Object.freeze({
  production: MINUTE_MS,
  development: SECOND_MS,
  e2e: SECOND_MS,
});

/** Largest daily budget, session cap or cooldown. */
export const MAX_LIMIT_MS = DAY_MS;
/** Most warning thresholds allowed. */
export const MAX_WARNING_THRESHOLDS = 5;

export interface Timing {
  heartbeatMs: number;
  maxGapMs: number;
  minLimitMs: number;
  limitStepMs: number;
}

export function timingFor(flavor: BuildFlavor): Timing {
  return {
    heartbeatMs: HEARTBEAT_MS[flavor],
    maxGapMs: MAX_GAP_MS[flavor],
    minLimitMs: MIN_LIMIT_MS[flavor],
    limitStepMs: LIMIT_STEP_MS[flavor],
  };
}
