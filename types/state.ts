// Shared runtime-state types (type-only). Step 2 completes these.

export type BlockReason = 'session' | 'daily';

export type SessionPhase = 'IDLE' | 'ACTIVE' | 'COOLDOWN';

export interface SessionState {
  phase: SessionPhase;
  usedMs: number;
  startedAt: number | null;
  cooldownUntil: number | null;
}

export interface WarningLedger {
  /** Keys of warnings already shown, e.g. `daily:5`. */
  shown: string[];
}

export interface UsageState {
  /** Local calendar day the counters belong to, `YYYY-MM-DD`. */
  day: string;
  dailyUsedMs: number;
  lastAccrualAt: number | null;
  lastVisibleBeatAt: number | null;
  session: SessionState;
  warnings: WarningLedger;
}

export interface BlockInfo {
  reasons: BlockReason[];
  /** Epoch ms when the block ends (null if unknown). */
  until: number | null;
}

export interface RemainingInfo {
  dailyMs: number;
  sessionMs: number;
}

export interface StatusSnapshot {
  now: number;
  blocked: BlockInfo | null;
  remaining: RemainingInfo;
}

export interface EvaluateResult {
  state: UsageState;
  status: StatusSnapshot;
  nextWakeAt: number | null;
}
