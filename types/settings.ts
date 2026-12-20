// Shared settings types (type-only). Step 2 completes these.

/** Build flavour, taken from `import.meta.env.MODE`. */
export type BuildFlavor = 'production' | 'development' | 'e2e';

export interface LimitSettings {
  /** Daily budget in minutes. */
  dailyMinutes: number;
  /** Per-session cap in minutes. */
  sessionMinutes: number;
  /** Cooldown after a session cap is hit, in minutes. */
  cooldownMinutes: number;
}

export interface HideSettings {
  thumbnails: boolean;
  shorts: boolean;
  homeFeed: boolean;
  related: boolean;
}

export interface WarningSettings {
  enabled: boolean;
  /** Minutes-left thresholds at which a warning is shown, e.g. [5, 1]. */
  thresholdsMinutes: number[];
}

export interface Settings {
  version: number;
  limits: LimitSettings;
  hide: HideSettings;
  warnings: WarningSettings;
}
