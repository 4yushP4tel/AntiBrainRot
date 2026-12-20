// Status, blocking, warnings and the next wake-up time. Pure: `now` is always a parameter.
import type { BuildFlavor, Settings } from '@/types/settings';
import type {
  BlockInfo,
  BlockReason,
  EvaluateResult,
  LimitingKind,
  RemainingInfo,
  StatusSnapshot,
  UsageState,
  WarningEvent,
} from '@/types/state';
import { cooldownEndsAt, hasRecentVisibleTab, isCooldownActive, normalizeState } from './accounting';
import { timingFor } from './constants';
import { cloneSettings } from './settings';
import { nextLocalMidnight } from './time';
import { dueWarnings, warningWindowKey } from './warnings';

/** Status of an already-normalized state at its effective time `state.lastSeenNow`. */
function statusOf(state: UsageState, settings: Settings, flavor: BuildFlavor): StatusSnapshot {
  const t = state.lastSeenNow;
  const { dailyLimitMs, sessionLimitMs } = settings.limits;
  const dailyBlocked = state.dailyUsedMs >= dailyLimitMs;
  const cooldown = isCooldownActive(state.session, settings, t);

  const dailyMs = Math.max(0, dailyLimitMs - state.dailyUsedMs);
  const sessionMs = cooldown ? 0 : Math.max(0, sessionLimitMs - state.session.usedMs);
  const limitingKind: LimitingKind = dailyMs <= sessionMs ? 'daily' : 'session';
  const remaining: RemainingInfo = { dailyMs, sessionMs, effectiveMs: Math.min(dailyMs, sessionMs), limitingKind };

  let block: BlockInfo | null = null;
  if (dailyBlocked || cooldown) {
    const reasons: BlockReason[] = [];
    const dailyResetsAt = nextLocalMidnight(t);
    const cooldownEnd = cooldown ? cooldownEndsAt(state.session, settings) : null;
    const ends: number[] = [];
    if (dailyBlocked) {
      reasons.push('daily');
      ends.push(dailyResetsAt);
    }
    if (cooldownEnd !== null) {
      reasons.push('cooldown');
      ends.push(cooldownEnd);
    }
    block = { reasons, until: Math.max(...ends), dailyResetsAt, cooldownEndsAt: cooldownEnd };
  }

  return {
    phase: block ? 'blocked' : 'ok',
    block,
    remaining,
    dailyUsedMs: state.dailyUsedMs,
    sessionUsedMs: state.session.usedMs,
    settings: cloneSettings(settings),
    flavor,
    now: t,
  };
}

/** Status at `now` (day rollover / cooldown expiry are taken into account; `state` is not changed). */
export function computeStatus(
  state: UsageState,
  settings: Settings,
  flavor: BuildFlavor,
  now: number,
): StatusSnapshot {
  return statusOf(normalizeState(state, now, settings), settings, flavor);
}

/** Time left before a limit is hit if the user keeps watching, or null when blocked. */
export function msUntilLimit(status: StatusSnapshot): number | null {
  return status.phase === 'ok' ? status.remaining.effectiveMs : null;
}

/**
 * Brings the state up to `now` (rollover, session reset), computes the status, due warnings
 * (only while a session is running and not blocked) and when to wake up next.
 */
export function evaluate(
  state: UsageState,
  settings: Settings,
  flavor: BuildFlavor,
  now: number,
): EvaluateResult {
  const next = normalizeState(state, now, settings);
  const t = next.lastSeenNow;
  const status = statusOf(next, settings, flavor);
  const thresholds = settings.warnings.thresholdsMs;

  const windowKey = warningWindowKey(next.dayKey, next.session.startedAt);
  let warnings: WarningEvent[] = [];
  if (status.phase === 'ok' && next.session.startedAt !== null) {
    const due = dueWarnings(next.warnings, status.remaining, thresholds, windowKey);
    next.warnings = due.ledger;
    warnings = due.events;
  } else if (next.warnings.windowKey !== windowKey) {
    next.warnings = { windowKey, firedMs: [] };
  }

  const wakes = [nextLocalMidnight(t)];
  const cooldownEnd = status.block?.cooldownEndsAt ?? null;
  if (cooldownEnd !== null) wakes.push(cooldownEnd);
  // Next warning, assuming continuous use: only meaningful while a tab is being watched.
  if (status.phase === 'ok' && hasRecentVisibleTab(next, t, timingFor(flavor).maxGapMs)) {
    const effective = status.remaining.effectiveMs;
    for (const th of thresholds) {
      const at = t + effective - th;
      if (at > t && !next.warnings.firedMs.includes(th)) wakes.push(at);
    }
  }

  return { state: next, status, warnings, nextWakeAt: Math.min(...wakes) };
}

const sameLimits = (a: Settings, b: Settings): boolean =>
  a.limits.dailyLimitMs === b.limits.dailyLimitMs &&
  a.limits.sessionLimitMs === b.limits.sessionLimitMs &&
  a.limits.cooldownMs === b.limits.cooldownMs &&
  a.warnings.thresholdsMs.length === b.warnings.thresholdsMs.length &&
  a.warnings.thresholdsMs.every((v, i) => v === b.warnings.thresholdsMs[i]);

/**
 * Adjusts the state so new settings apply immediately (even while blocked): a raised daily/session
 * limit lifts that block, a limit lowered below usage blocks at once (cooldown starts now), a shorter
 * cooldown ends earlier (cooldown end is always derived from the current settings). Changed limits or
 * thresholds reset the warning ledger so warnings are re-evaluated against the new limits.
 */
export function applySettingsChange(
  state: UsageState,
  oldSettings: Settings,
  newSettings: Settings,
  now: number,
): UsageState {
  const next = normalizeState(state, now, newSettings);
  if (!sameLimits(oldSettings, newSettings)) next.warnings = { windowKey: next.warnings.windowKey, firedMs: [] };
  return next;
}
