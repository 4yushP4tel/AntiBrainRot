// Runtime message contracts (type-only: no runtime code in this module).
import type { LimitSettings, Settings } from './settings';
import type { BlockInfo, StatusSnapshot, WarningEvent } from './state';
import type { ContentConfig, HeartbeatReason } from './content';

// ---- Requests (content/pages → background) ----

export interface HeartbeatRequest {
  type: 'heartbeat';
  visible: boolean;
  reason: HeartbeatReason;
}

export interface HeartbeatResponse {
  status: StatusSnapshot;
  config: ContentConfig;
  /** Time until the effective limit is reached if this tab keeps watching; null when blocked/not counting. */
  msUntilLimit: number | null;
}

export interface GetContentConfigRequest {
  type: 'getContentConfig';
}

export interface GetStatusRequest {
  type: 'getStatus';
}

export interface SaveSettingsRequest {
  type: 'saveSettings';
  settings: Settings;
}

export type SaveSettingsResponse = { ok: true; status: StatusSnapshot } | { ok: false; errors: string[] };

// ---- Dev commands (non-production builds only; compiled out of prod) ----

export type DevCommand =
  | { type: 'dev:advanceClock'; ms: number }
  | { type: 'dev:setUsage'; dailyUsedMs?: number; sessionUsedMs?: number }
  | { type: 'dev:setLimits'; limits: Partial<LimitSettings> }
  | { type: 'dev:reset' }
  | { type: 'dev:reload' }
  | { type: 'dev:fireAlarms' };

export type AppRequest = HeartbeatRequest | GetContentConfigRequest | GetStatusRequest | SaveSettingsRequest;

export type RuntimeRequest = AppRequest | DevCommand;

export interface ResponseMap {
  heartbeat: HeartbeatResponse;
  getContentConfig: ContentConfig;
  getStatus: StatusSnapshot;
  saveSettings: SaveSettingsResponse;
  'dev:advanceClock': StatusSnapshot;
  'dev:setUsage': StatusSnapshot;
  'dev:setLimits': StatusSnapshot;
  'dev:reset': StatusSnapshot;
  'dev:reload': { ok: true };
  'dev:fireAlarms': StatusSnapshot;
}

export type RequestType = RuntimeRequest['type'];
export type RequestOf<T extends RequestType> = Extract<RuntimeRequest, { type: T }>;
export type ResponseOf<T extends RequestType> = ResponseMap[T];

// Compile-time guard: ResponseMap has exactly one entry per request type.
type _Exact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type _Assert<T extends true> = T;
export type _ResponseMapIsComplete = _Assert<_Exact<keyof ResponseMap, RequestType>>;

// ---- Pushes (background → content/pages) ----

export type BackgroundPush =
  | { type: 'status'; status: StatusSnapshot }
  | { type: 'warning'; event: WarningEvent }
  | { type: 'block'; block: BlockInfo }
  | { type: 'config'; config: ContentConfig };
