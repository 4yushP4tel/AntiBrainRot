// Shared runtime-state types (type-only: no runtime code in this module).
// All times are epoch milliseconds, all durations milliseconds.
import type { BuildFlavor, Settings } from './settings';

/**
 * Session state machine (derived from the fields, no explicit phase):
 * - IDLE:     usedMs === 0 (all other fields null)
 * - ACTIVE:   0 < usedMs < sessionLimitMs, startedAt/lastActiveAt set
 * - COOLDOWN: usedMs >= sessionLimitMs and cooldownStartedAt set, until cooldownStartedAt + cooldownMs
 */
export interface SessionState {
  usedMs: number;
  /** When the first counted time of this session happened. */
  startedAt: number | null;
  /** Last time usage was counted in this session. */
  lastActiveAt: number | null;
  /** When the session cap was reached. The cooldown end is always derived from the CURRENT settings. */
  cooldownStartedAt: number | null;
}

export interface WarningLedger {
  /** `${dayKey}|${session.startedAt}`; the ledger resets when this changes. */
  windowKey: string;
  /** Thresholds already fired in this window. */
  firedMs: number[];
}

export interface UsageState {
  schemaVersion: 1;
  /** Local calendar day the daily counter belongs to, `YYYY-MM-DD`. */
  dayKey: string;
  dailyUsedMs: number;
  session: SessionState;
  /** Tab id (as string) → time of its last visible heartbeat. */
  visibleTabs: Record<string, number>;
  /** Time up to which usage has been accounted (null before the first beat). */
  lastAccrualAt: number | null;
  /** Largest `now` ever seen; the clock is clamped to this so it never runs backwards. */
  lastSeenNow: number;
  warnings: WarningLedger;
}

export type BlockReason = 'daily' | 'cooldown';

export interface BlockInfo {
  reasons: BlockReason[];
  /** When every current reason has ended (the later end if both apply). */
  until: number;
  /** Next local midnight (daily budget reset). */
  dailyResetsAt: number;
  /** Cooldown end, or null when no cooldown is active. */
  cooldownEndsAt: number | null;
}

export type LimitingKind = 'daily' | 'session';

export interface RemainingInfo {
  dailyMs: number;
  sessionMs: number;
  /** min(dailyMs, sessionMs). */
  effectiveMs: number;
  /** Which limit is the smaller one (tie → 'daily'). */
  limitingKind: LimitingKind;
}

export type Phase = 'ok' | 'blocked';

export interface StatusSnapshot {
  phase: Phase;
  block: BlockInfo | null;
  remaining: RemainingInfo;
  dailyUsedMs: number;
  sessionUsedMs: number;
  settings: Settings;
  flavor: BuildFlavor;
  now: number;
}

export interface WarningEvent {
  thresholdMs: number;
  limitingKind: LimitingKind;
  remainingMs: number;
}

export interface EvaluateResult {
  state: UsageState;
  status: StatusSnapshot;
  warnings: WarningEvent[];
  /** When the background should wake up next (alarm), or null. */
  nextWakeAt: number | null;
}
