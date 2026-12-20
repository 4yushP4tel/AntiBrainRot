// Shared settings types (type-only: no runtime code in this module).
// All durations are milliseconds.

/** Build flavour, taken from `import.meta.env.MODE`. */
export type BuildFlavor = 'production' | 'development' | 'e2e';

export interface LimitSettings {
  /** Daily budget; resets at local midnight. */
  dailyLimitMs: number;
  /** Per-session cap; reaching it starts the cooldown. */
  sessionLimitMs: number;
  /** Cooldown after the session cap is hit (also: a break this long starts a fresh session). */
  cooldownMs: number;
}

export interface HideSettings {
  thumbnails: boolean;
  shorts: boolean;
  homeFeed: boolean;
  related: boolean;
}

export interface WarningSettings {
  /** Time-left thresholds, unique and sorted descending, e.g. `[300000, 60000]` (5 min, 1 min). */
  thresholdsMs: number[];
  inPageToast: boolean;
  systemNotification: boolean;
}

export interface Settings {
  schemaVersion: 1;
  limits: LimitSettings;
  hide: HideSettings;
  warnings: WarningSettings;
}
