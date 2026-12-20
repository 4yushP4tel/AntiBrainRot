// Time accounting: heartbeats → daily/session usage, day rollover and the session state machine.
// Pure: `now` is always a parameter and every function returns a NEW state (inputs are never mutated).
import type { BuildFlavor, Settings } from '@/types/settings';
import type { SessionState, UsageState } from '@/types/state';
import { timingFor } from './constants';
import { dayKey } from './time';

export interface HeartbeatInput {
  tabId: string | number;
  visible: boolean;
  now: number;
}

const IDLE_SESSION: Readonly<SessionState> = Object.freeze({
  usedMs: 0,
  startedAt: null,
  lastActiveAt: null,
  cooldownStartedAt: null,
});

const copyState = (s: UsageState): UsageState => ({
  ...s,
  session: { ...s.session },
  visibleTabs: { ...s.visibleTabs },
  warnings: { ...s.warnings, firedMs: [...s.warnings.firedMs] },
});

/** Monotonic clock: a `now` earlier than anything seen before is treated as the last seen time. */
export function clampNow(state: UsageState, now: number): number {
  return Math.max(now, state.lastSeenNow);
}

/** New local day → daily usage back to 0. Session and cooldown are untouched. */
export function rolloverDay(state: UsageState, t: number): UsageState {
  const next = copyState(state);
  const key = dayKey(t);
  if (key !== state.dayKey) {
    next.dayKey = key;
    next.dailyUsedMs = 0;
  }
  return next;
}

/** End of the current cooldown, derived from CURRENT settings; null when not in cooldown. */
export function cooldownEndsAt(session: SessionState, settings: Settings): number | null {
  if (session.cooldownStartedAt === null || session.usedMs < settings.limits.sessionLimitMs) return null;
  return session.cooldownStartedAt + settings.limits.cooldownMs;
}

/** Whether a cooldown is running at `t` (session cap reached and the cooldown has not elapsed). */
export function isCooldownActive(session: SessionState, settings: Settings, t: number): boolean {
  const end = cooldownEndsAt(session, settings);
  return end !== null && t < end;
}

/**
 * Session state machine at time `t` (IDLE → ACTIVE → COOLDOWN → IDLE):
 * - cooldown elapsed → IDLE;
 * - cooldown set but the session cap was raised above the usage → cooldown cleared (session continues);
 * - ACTIVE and a break ≥ cooldownMs since the last counted time → IDLE;
 * - usage ≥ cap without a cooldown (e.g. cap lowered) → cooldown starts at `t`.
 */
export function maybeResetSession(state: UsageState, t: number, settings: Settings): UsageState {
  const next = copyState(state);
  const { sessionLimitMs, cooldownMs } = settings.limits;
  let s = next.session;

  if (s.cooldownStartedAt !== null) {
    if (s.usedMs >= sessionLimitMs) {
      next.session = t >= s.cooldownStartedAt + cooldownMs ? { ...IDLE_SESSION } : s;
      return next;
    }
    s = { ...s, cooldownStartedAt: null };
  }
  if (s.usedMs > 0 && s.lastActiveAt !== null && t - s.lastActiveAt >= cooldownMs) {
    s = { ...IDLE_SESSION };
  } else if (s.usedMs > 0 && s.usedMs >= sessionLimitMs) {
    s = { ...s, cooldownStartedAt: t };
  }
  next.session = s;
  return next;
}

/**
 * Clamp the clock, roll the day over and advance the session state machine.
 * The returned state's `lastSeenNow` is the effective (clamped) time.
 */
export function normalizeState(state: UsageState, now: number, settings: Settings): UsageState {
  const t = clampNow(state, now);
  const next = maybeResetSession(rolloverDay(state, t), t, settings);
  next.lastSeenNow = t;
  return next;
}

/** Daily budget used up or cooldown running. Expects a normalized state. */
export function isBlocked(state: UsageState, settings: Settings, t: number): boolean {
  return state.dailyUsedMs >= settings.limits.dailyLimitMs || isCooldownActive(state.session, settings, t);
}

/** Whether some tab beat visibly within MAX_GAP of `t`. */
export function hasRecentVisibleTab(state: UsageState, t: number, maxGapMs: number): boolean {
  return Object.values(state.visibleTabs).some((beat) => t - beat <= maxGapMs);
}

/**
 * Adds the time since the last accrual (at most MAX_GAP) if any tab was visible within MAX_GAP.
 * Never counts while blocked, and never pushes usage past a limit. Mutates `next` (a private copy).
 */
function accrue(next: UsageState, t: number, settings: Settings, maxGapMs: number): void {
  if (next.lastAccrualAt === null || !hasRecentVisibleTab(next, t, maxGapMs)) return;
  if (isBlocked(next, settings, t)) return;
  const delta = Math.min(t - next.lastAccrualAt, maxGapMs);
  if (delta <= 0) return;
  const { dailyLimitMs, sessionLimitMs } = settings.limits;
  const added = Math.min(delta, dailyLimitMs - next.dailyUsedMs, sessionLimitMs - next.session.usedMs);
  next.dailyUsedMs += added;
  const usedMs = next.session.usedMs + added;
  next.session = {
    ...next.session,
    usedMs,
    startedAt: next.session.startedAt ?? t,
    lastActiveAt: t,
    cooldownStartedAt:
      usedMs >= sessionLimitMs ? (next.session.cooldownStartedAt ?? t) : next.session.cooldownStartedAt,
  };
}

function track(next: UsageState, tabId: string, visible: boolean, t: number, maxGapMs: number): void {
  if (visible) next.visibleTabs[tabId] = t;
  else delete next.visibleTabs[tabId];
  for (const [id, beat] of Object.entries(next.visibleTabs)) {
    if (t - beat > maxGapMs) delete next.visibleTabs[id];
  }
  next.lastAccrualAt = t;
}

/**
 * Applies one tab heartbeat. Time between beats is counted once no matter how many tabs beat,
 * so interleaved tabs never double-count.
 */
export function applyHeartbeat(
  state: UsageState,
  input: HeartbeatInput,
  settings: Settings,
  flavor: BuildFlavor,
): UsageState {
  const { maxGapMs } = timingFor(flavor);
  const next = normalizeState(state, input.now, settings);
  const t = next.lastSeenNow;
  accrue(next, t, settings, maxGapMs);
  track(next, String(input.tabId), input.visible, t, maxGapMs);
  return next;
}

/** A tab closed or navigated away: count up to now, then forget the tab. */
export function applyTabGone(
  state: UsageState,
  tabId: string | number,
  now: number,
  settings: Settings,
  flavor: BuildFlavor,
): UsageState {
  return applyHeartbeat(state, { tabId, visible: false, now }, settings, flavor);
}
