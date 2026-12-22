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

/**
 * Shortest day between two daily resets. A new boundary is never set closer than this to the previous one,
 * so switching the OS time zone at the reset cannot give a second budget an hour later (DST days are
 * at least 23 h, so real days are never shortened).
 */
export const MIN_DAY_MS = 20 * 60 * MINUTE_MS;

/**
 * A forward clock step larger than this (the production MAX_GAP: no heartbeat interval in any flavour
 * reaches it) may give back an earlier clock-set-back (`UsageState.backShiftMs`).
 */
export const CLOCK_JUMP_MS = 20 * SECOND_MS;
/** Most warning thresholds allowed. */
export const MAX_WARNING_THRESHOLDS = 5;

export interface Timing {
  heartbeatMs: number;
  maxGapMs: number;
  minLimitMs: number;
  limitStepMs: number;
}

const FLAVORS: readonly BuildFlavor[] = ['production', 'development', 'e2e'];

/** Maps `import.meta.env.MODE` to a flavour. Anything unknown is treated as (strict) production. */
export function parseFlavor(mode: string | undefined): BuildFlavor {
  return FLAVORS.find((f) => f === mode) ?? 'production';
}

/** Timing for a flavour. Throws on an unknown flavour (use `parseFlavor` first). */
export function timingFor(flavor: BuildFlavor): Timing {
  if (!FLAVORS.includes(flavor)) throw new Error(`Unknown build flavour: ${String(flavor)}`);
  return {
    heartbeatMs: HEARTBEAT_MS[flavor],
    maxGapMs: MAX_GAP_MS[flavor],
    minLimitMs: MIN_LIMIT_MS[flavor],
    limitStepMs: LIMIT_STEP_MS[flavor],
  };
}
