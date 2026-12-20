import type { LimitSettings, Settings } from '@/types/settings';
import type { UsageState } from '@/types/state';
import { applyHeartbeat } from '@/lib/core/accounting';
import { MINUTE_MS, SECOND_MS } from '@/lib/core/constants';
import { defaultSettings } from '@/lib/core/settings';
import { initialUsageState } from '@/lib/core/usage';

export const S = SECOND_MS;
export const M = MINUTE_MS;

/** Local noon, 2027-01-10 (America/New_York via vitest.config.ts). */
export const T0 = new Date(2027, 0, 10, 12, 0, 0).getTime();

export function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}

export function settingsWith(limits: Partial<LimitSettings> = {}, thresholdsMs?: number[]): Settings {
  const s = defaultSettings();
  s.limits = { ...s.limits, ...limits };
  if (thresholdsMs) s.warnings.thresholdsMs = thresholdsMs;
  return deepFreeze(s);
}

export function fresh(now = T0): UsageState {
  return deepFreeze(initialUsageState(now));
}

/** Beats one visible tab (production flavour, 15 s interval) from `from` for `durationMs`, inclusive. */
export function watch(
  state: UsageState,
  settings: Settings,
  from: number,
  durationMs: number,
  tabId = 1,
  stepMs = 15 * S,
): UsageState {
  let s = state;
  for (let t = from; t <= from + durationMs; t += stepMs) {
    s = deepFreeze(applyHeartbeat(s, { tabId, visible: true, now: t }, settings, 'production'));
  }
  return s;
}
