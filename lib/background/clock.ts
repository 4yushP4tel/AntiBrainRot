// Background time source. `now()` is the wall clock plus a dev-only offset (`dev:advanceClock`), so the
// e2e tests and the dev bridge can jump forward without waiting. Production always uses the plain clock.
import type { BuildFlavor } from '@/types/settings';
import { parseFlavor } from '@/lib/core/constants';

export const FLAVOR: BuildFlavor = parseFlavor(import.meta.env.MODE);

/** The offset that actually applies: 0 in production and for anything that is not a finite number. */
export function effectiveOffset(offsetMs: unknown, flavor: BuildFlavor = FLAVOR): number {
  if (flavor === 'production' || typeof offsetMs !== 'number' || !Number.isFinite(offsetMs)) return 0;
  return offsetMs;
}

/** Background time: `Date.now()` plus the dev offset (non-production only). */
export function now(offsetMs = 0, flavor: BuildFlavor = FLAVOR, wall: () => number = Date.now): number {
  return wall() + effectiveOffset(offsetMs, flavor);
}

/** Converts a background time (with offset) to the real wall-clock time (e.g. for `alarms.create`). */
export function toRealTime(backgroundMs: number, offsetMs = 0, flavor: BuildFlavor = FLAVOR): number {
  return backgroundMs - effectiveOffset(offsetMs, flavor);
}
