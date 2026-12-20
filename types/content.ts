// Shared content-script types (type-only: no runtime code in this module).
import type { HideSettings } from './settings';

export interface ContentConfig {
  hide: HideSettings;
  /** Heartbeat interval while the tab is visible. */
  heartbeatMs: number;
  /** Whether the non-production dev bridge is enabled. */
  devBridge: boolean;
  /** Absolute URL of the extension's blocked page. */
  blockedUrl: string;
}

export type HeartbeatReason = 'start' | 'interval' | 'visibility' | 'pageshow' | 'pagehide' | 'timer';

export interface ToastPayload {
  title: string;
  body: string;
  level: 'info' | 'warn';
}
