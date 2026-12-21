// Time accounting: heartbeats → daily/session usage, day rollover and the session state machine.
// Pure: `now` is always a parameter and every function returns a NEW state (inputs are never mutated).
//
// Limit checks are written so that a corrupted (NaN) counter BLOCKS: `!(used < limit)`.
import type { BuildFlavor, Settings } from '@/types/settings';
import type { SessionState, UsageState } from '@/types/state';
import { timingFor } from './constants';
import { dayKey, nextLocalMidnight } from './time';
import { idleSession } from './usage';

export interface HeartbeatInput {
  tabId: string | number;
  visible: boolean;
  now: number;
}

const copyState = (s: UsageState): UsageState => ({
  ...s,
  session: { ...s.session },
  visibleTabs: { ...s.visibleTabs },
  warnings: { ...s.warnings, firedMs: [...s.warnings.firedMs] },
});

/** `used` has reached `limit` (NaN counts as reached, so corruption fails closed). */
export const atLimit = (used: number, limit: number): boolean => !(used < limit);

/** Time left before `limit` (0 when reached or corrupted). */
export const remainingOf = (used: number, limit: number): number => (used < limit ? limit - used : 0);

const shift = (v: number | null, by: number): number | null => (v === null ? null : v - by);

/**
 * Brings the state's clock to `now`. A non-finite `now` is ignored (no time passes). If the clock went
 * backwards by `d`, every stored timestamp (including the `dayResetsAt` guard) is shifted back by `d`,
 * so durations keep being measured at the real rate and setting the clock back neither freezes counting
 * nor resets the day. Forward jumps cannot be told apart from real time passing.
 */
export function advanceClock(state: UsageState, now: number): UsageState {
  const next = copyState(state);
  const last = Number.isFinite(state.lastSeenNow) ? state.lastSeenNow : now;
  const t = Number.isFinite(now) ? now : last;
  if (!Number.isFinite(t)) throw new Error('advanceClock: no valid time (now and lastSeenNow are not finite)');
  const back = last - t;
  if (back > 0) {
    next.dayResetsAt -= back;
    next.lastAccrualAt = shift(next.lastAccrualAt, back);
    for (const id of Object.keys(next.visibleTabs)) next.visibleTabs[id] = (next.visibleTabs[id] as number) - back;
    const s = next.session;
    next.session = {
      usedMs: s.usedMs,
      startedAt: shift(s.startedAt, back),
      lastActiveAt: shift(s.lastActiveAt, back),
      cooldownStartedAt: shift(s.cooldownStartedAt, back),
    };
  }
  next.lastSeenNow = t;
  return next;
}

/**
 * Daily rollover: only once `t >= dayResetsAt` (an absolute time fixed when the day started), then daily
 * usage goes back to 0 and the next boundary is the next local midnight in the CURRENT time zone.
 * Session and cooldown are untouched.
 */
export function rolloverDay(state: UsageState, t: number): UsageState {
  const next = copyState(state);
  if (!(t < state.dayResetsAt)) {
    next.dayKey = dayKey(t);
    next.dayResetsAt = nextLocalMidnight(t);
    next.dailyUsedMs = 0;
  }
  return next;
}

/** End of the current cooldown, derived from CURRENT settings; null when not in cooldown. */
export function cooldownEndsAt(session: SessionState, settings: Settings): number | null {
  if (session.cooldownStartedAt === null || !atLimit(session.usedMs, settings.limits.sessionLimitMs)) return null;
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
 * - a break ≥ cooldownMs since the last counted time → IDLE;
 * - usage ≥ cap without a cooldown (e.g. cap lowered) → cooldown starts at `t`.
 */
export function maybeResetSession(state: UsageState, t: number, settings: Settings): UsageState {
  const next = copyState(state);
  const { sessionLimitMs, cooldownMs } = settings.limits;
  let s = next.session;
  const capped = atLimit(s.usedMs, sessionLimitMs);

  if (s.cooldownStartedAt !== null) {
    if (capped) {
      if (!(t < s.cooldownStartedAt + cooldownMs)) next.session = idleSession();
      return next;
    }
    s = { ...s, cooldownStartedAt: null };
  }
  if (s.lastActiveAt !== null && !(t - s.lastActiveAt < cooldownMs)) {
    s = idleSession();
  } else if (capped) {
    s = { ...s, cooldownStartedAt: t };
  }
  next.session = s;
  return next;
}

/**
 * Advance the clock, roll the day over and advance the session state machine.
 * The returned state's `lastSeenNow` is the effective time.
 */
export function normalizeState(state: UsageState, now: number, settings: Settings): UsageState {
  const clocked = advanceClock(state, now);
  const t = clocked.lastSeenNow;
  const next = maybeResetSession(rolloverDay(clocked, t), t, settings);
  next.lastSeenNow = t;
  return next;
}

/** Daily budget used up or cooldown running. Expects a normalized state. */
export function isBlocked(state: UsageState, settings: Settings, t: number): boolean {
  return atLimit(state.dailyUsedMs, settings.limits.dailyLimitMs) || isCooldownActive(state.session, settings, t);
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
  const from = next.lastAccrualAt;
  if (from === null || !hasRecentVisibleTab(next, t, maxGapMs)) return;
  if (isBlocked(next, settings, t)) return;
  const delta = Math.min(t - from, maxGapMs);
  if (!(delta > 0)) return;
  const { dailyLimitMs, sessionLimitMs } = settings.limits;
  const added = Math.min(delta, dailyLimitMs - next.dailyUsedMs, sessionLimitMs - next.session.usedMs);
  next.dailyUsedMs += added;
  const usedMs = next.session.usedMs + added;
  next.session = {
    ...next.session,
    usedMs,
    startedAt: next.session.startedAt ?? t,
    lastActiveAt: t,
    // The cooldown starts at the moment the cap was actually crossed.
    cooldownStartedAt: atLimit(usedMs, sessionLimitMs)
      ? (next.session.cooldownStartedAt ?? from + added)
      : next.session.cooldownStartedAt,
  };
}

function track(next: UsageState, tabId: string, visible: boolean, t: number, maxGapMs: number): void {
  if (visible) next.visibleTabs[tabId] = t;
  else delete next.visibleTabs[tabId];
  for (const [id, beat] of Object.entries(next.visibleTabs)) {
    if (!(t - beat <= maxGapMs)) delete next.visibleTabs[id];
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
