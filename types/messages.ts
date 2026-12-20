// Runtime message contracts (type-only). Step 2 completes these.
import type { Settings } from './settings';
import type { StatusSnapshot } from './state';
import type { ContentConfig, HeartbeatReason, ToastPayload } from './content';

export type DevCommand = { type: 'dev:reset' } | { type: 'dev:setNow'; now: number };

export type RuntimeRequest =
  | { type: 'heartbeat'; visible: boolean; reason: HeartbeatReason }
  | { type: 'getStatus' }
  | { type: 'getSettings' }
  | { type: 'saveSettings'; settings: Settings }
  | { type: 'getContentConfig' }
  | DevCommand;

export interface ResponseMap {
  heartbeat: StatusSnapshot;
  getStatus: StatusSnapshot;
  getSettings: Settings;
  saveSettings: Settings;
  getContentConfig: ContentConfig;
  'dev:reset': StatusSnapshot;
  'dev:setNow': StatusSnapshot;
}

export type BackgroundPush =
  | { type: 'status'; status: StatusSnapshot }
  | { type: 'warn'; toast: ToastPayload }
  | { type: 'block'; status: StatusSnapshot };
