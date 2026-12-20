// Shared content-script types (type-only). Step 2 completes these.
import type { HideSettings } from './settings';

export type HeartbeatReason = 'interval' | 'visibilitychange' | 'pageshow' | 'pagehide' | 'start';

export interface ContentConfig {
  hide: HideSettings;
  heartbeatMs: number;
}

export interface ToastPayload {
  message: string;
  minutesLeft: number;
}
