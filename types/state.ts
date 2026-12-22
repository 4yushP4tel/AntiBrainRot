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
  /** When the first counted time of this session happened (all times are wall-clock epoch ms). */
  startedAt: number | null;
  /** Last time usage was counted in this session. */
  lastActiveAt: number | null;
  /** When the session cap was reached. The cooldown end is always derived from the CURRENT settings. */
  cooldownStartedAt: number | null;
}

export interface WarningLedger {
  /**
   * Thresholds already fired. A threshold is re-armed (removed) as soon as the effective time left is
   * above it again, or whenever the time left GREW since the last evaluation (new session after a
   * cooldown or break, new day, raised limit), so it can fire again only after that.
   */
  firedMs: number[];
  /** Effective time left at the last evaluation (absent in state stored by older builds). */
  lastLeftMs?: number;
}

export interface UsageState {
  schemaVersion: 1;
  /** Local calendar day the daily counter belongs to, `YYYY-MM-DD` (a label; rollover uses `dayResetsAt`). */
  dayKey: string;
  /**
   * Absolute time of the next daily reset (local midnight when the day started). Rollover happens only when
   * `now >= dayResetsAt`, so time-zone changes can only move the NEXT boundary, never reset the budget early.
   */
  dayResetsAt: number;
  dailyUsedMs: number;
  session: SessionState;
  /** Tab id (as string) → time of its last visible heartbeat. */
  visibleTabs: Record<string, number>;
  /** Time up to which usage has been accounted (null before the first beat). */
  lastAccrualAt: number | null;
  /**
   * Wall-clock `now` of the last update. If the clock is set back, every stored timestamp (including
   * `dayResetsAt`) is shifted back by the same amount, so elapsed time keeps being measured at the real rate.
   */
  lastSeenNow: number;
  warnings: WarningLedger;
  /**
   * How far stored timestamps are currently shifted back because the clock was set back (0 normally). A later
   * forward jump (> `CLOCK_JUMP_MS`) shifts them forward again by up to this much, so "set back, then restored"
   * does not end a cooldown or the day early. Absent in state stored by older builds (= 0).
   */
  backShiftMs?: number;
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
  /** Time is being counted right now: not blocked and a YouTube tab beat visibly within MAX_GAP. */
  counting: boolean;
  /**
   * The user withheld the extension's access to YouTube (Chrome's site access menu). The extension can then
   * neither hide, count nor redirect, so YouTube page loads are blocked outright until access returns.
   * Set by the background (the pure core always reports false).
   */
  siteAccessWithheld: boolean;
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
  /** Warnings could fire in this evaluation: not blocked and a tab was watched within MAX_GAP. */
  watching: boolean;
  /** When the background should wake up next (alarm): the earlier of the cooldown end and the daily reset. */
  nextWakeAt: number;
}
