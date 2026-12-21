// Runtime message contracts (type-only: no runtime code in this module).
import type { LimitSettings, Settings } from './settings';
import type { BlockInfo, StatusSnapshot, WarningEvent, WarningLedger } from './state';
import type { ContentConfig, HeartbeatReason, ToastPayload } from './content';

// ---- Requests (content/pages → background) ----

export interface HeartbeatRequest {
  type: 'heartbeat';
  visible: boolean;
  reason: HeartbeatReason;
}

export interface HeartbeatResponse {
  status: StatusSnapshot;
  config: ContentConfig;
  /** Ordering stamp of this answer (same sequence as pushes), so a late reply never overrides a newer push. */
  stamp: PushStamp;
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
  | { type: 'dev:fireAlarms' }
  | { type: 'dev:rules' };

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
  'dev:rules': DevRulesInfo;
}

export type RequestType = RuntimeRequest['type'];

/**
 * Envelope the background router answers every request with. A rejected request (bad sender, invalid
 * payload, handler error) gets `{ ok: false, error }`; `lib/shared/messaging.ts` unwraps it.
 */
export type MessageReply<T = unknown> = { ok: true; value: T } | { ok: false; error: string };
export type RequestOf<T extends RequestType> = Extract<RuntimeRequest, { type: T }>;
export type ResponseOf<T extends RequestType> = ResponseMap[T];

// Compile-time guard: ResponseMap has exactly one entry per request type.
type _Exact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type _Assert<T extends true> = T;
export type _ResponseMapIsComplete = _Assert<_Exact<keyof ResponseMap, RequestType>>;

// ---- Pushes (background → content/pages) ----

/**
 * Orders pushes and heartbeat replies. `epoch` is random per service-worker start, `seq` grows with every
 * evaluation of that worker. Receivers drop anything older than what they already applied (same epoch,
 * lower seq); a new epoch (restarted worker) is always newer.
 */
export interface PushStamp {
  epoch: string;
  seq: number;
}

export type BackgroundPush = (
  | { type: 'status'; status: StatusSnapshot }
  /** `toast` is the text to show (already formatted by the background, which knows the settings). */
  | { type: 'warning'; event: WarningEvent; toast: ToastPayload }
  | { type: 'block'; block: BlockInfo }
  | { type: 'config'; config: ContentConfig }
) & { stamp: PushStamp };

/** Background → tab liveness check (an orphaned content script cannot answer; see lib/background/tabs.ts). */
export interface TabPing {
  type: 'abr-ping';
}

export interface TabPong {
  ok: true;
}

/**
 * A live content script's answer to a `block` push. `blocked: true`: it paused its videos and is leaving
 * the page. `blocked: false`: it already applied a newer status that is not blocked (stale push).
 */
export interface BlockAck {
  blocked: boolean;
}

/** A warning the background emitted, and what became of its toast push and system notification. */
export interface WarningRecord {
  at: number;
  trigger: string;
  event: WarningEvent;
  title: string;
  /** YouTube tabs that accepted the toast push; 'off' (setting), 'pending', or `failed: <message>`. */
  toastTabs: number | string;
  /** 'shown' (notifications.create resolved), 'off' (setting), 'pending', or `failed: <message>`. */
  notification: string;
}

/** The warning check of the last evaluation: why a warning did or did not fire. */
export interface WarningCheck {
  at: number;
  trigger: string;
  phase: StatusSnapshot['phase'];
  effectiveMs: number;
  /** Warnings could fire (not blocked and a tab was watched within MAX_GAP). */
  watching: boolean;
  thresholdsMs: number[];
  /** Ledger AFTER the check (fired thresholds and the time left it saw). */
  ledger: WarningLedger;
  emitted: number;
}

/** Answer of `dev:rules` (bridge command `rules`): what the background is enforcing right now. */
export interface DevRulesInfo {
  /** `CODE_REVISION` of the running background. */
  revision: string;
  phase: StatusSnapshot['phase'];
  /** Installed dynamic DNR rules (`declarativeNetRequest.getDynamicRules()`). */
  rules: unknown[];
  /** Phase the background applied last, effect failures (newest last) and evaluations run. */
  lastPhase: StatusSnapshot['phase'] | null;
  errors: { what: string; message: string; at: number }[];
  evaluations: number;
  /** Most recent warnings emitted (newest last) with the outcome of their toast push and notification. */
  warningLog: WarningRecord[];
  /** The warning check of the last evaluation (time left, whether a tab counted as watched, the ledger). */
  lastWarningCheck: WarningCheck | null;
  /** `chrome.notifications.getPermissionLevel()` (macOS-level settings are not visible to the extension). */
  notificationPermission: string;
  /** Real fire time of the wake alarm (null when none). */
  wakeAlarmAt: number | null;
}

// ---- Dev bridge (non-production builds only) ----

/**
 * Posted by the YouTube page's main world (e.g. from Claude in Chrome or DevTools) and forwarded to the
 * background by `lib/content/dev-bridge.ts`: `window.postMessage({ source: 'abr-dev', cmd: 'setLimits', limits: { sessionLimitMs: 60000 } })`.
 * `cmd` is a dev command name with or without its prefix, or `status`. Replies are posted back as `DevBridgeReply`.
 */
export interface DevBridgeRequest {
  source: 'abr-dev';
  cmd: string;
  /** Echoed in the reply so the caller can match it. */
  id?: string | number;
  [field: string]: unknown;
}

export interface DevBridgeReply {
  source: 'abr-dev-reply';
  id: string | number | null;
  /** `CODE_REVISION` of the content script that answered. */
  contentRevision?: string;
  ok: boolean;
  value?: unknown;
  error?: string;
}
