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
} from '@/types/state';
import {
  atLimit,
  cooldownEndsAt,
  hasRecentVisibleTab,
  isCooldownActive,
  normalizeState,
  remainingOf,
} from './accounting';
import { timingFor } from './constants';
import { cloneSettings } from './settings';
import { dueWarnings } from './warnings';

/** Status of an already-normalized state at its effective time `state.lastSeenNow`. */
function statusOf(state: UsageState, settings: Settings, flavor: BuildFlavor): StatusSnapshot {
  const t = state.lastSeenNow;
  const { dailyLimitMs, sessionLimitMs } = settings.limits;
  const dailyBlocked = atLimit(state.dailyUsedMs, dailyLimitMs);
  const cooldown = isCooldownActive(state.session, settings, t);

  const dailyMs = remainingOf(state.dailyUsedMs, dailyLimitMs);
  const sessionMs = cooldown ? 0 : remainingOf(state.session.usedMs, sessionLimitMs);
  const limitingKind: LimitingKind = dailyMs <= sessionMs ? 'daily' : 'session';
  const remaining: RemainingInfo = { dailyMs, sessionMs, effectiveMs: Math.min(dailyMs, sessionMs), limitingKind };

  let block: BlockInfo | null = null;
  if (dailyBlocked || cooldown) {
    const reasons: BlockReason[] = [];
    const dailyResetsAt = state.dayResetsAt;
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
    counting: !block && hasRecentVisibleTab(state, t, timingFor(flavor).maxGapMs),
    siteAccessWithheld: false,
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
 * Brings the state up to `now` (clock, rollover, session reset), computes the status and the due
 * warnings (fired only while a tab is being watched and not blocked; re-armed whenever the time left
 * rises above a threshold again) and when to wake up next: the earlier of the daily reset and the
 * cooldown end. Warnings are driven by heartbeats (and the content script's limit timer), not alarms.
 */
export function evaluate(
  state: UsageState,
  settings: Settings,
  flavor: BuildFlavor,
  now: number,
): EvaluateResult {
  const next = normalizeState(state, now, settings);
  const status = statusOf(next, settings, flavor);

  const watching = status.counting;
  const due = dueWarnings(next.warnings, status.remaining, settings.warnings.thresholdsMs, watching);
  next.warnings = due.ledger;

  const cooldownEnd = status.block?.cooldownEndsAt ?? null;
  const nextWakeAt = cooldownEnd === null ? next.dayResetsAt : Math.min(next.dayResetsAt, cooldownEnd);

  return { state: next, status, warnings: due.events, watching, nextWakeAt };
}

/**
 * Adjusts the state so new settings apply immediately (even while blocked): a raised daily/session
 * limit lifts that block, a limit lowered below usage blocks at once (cooldown starts now), a shorter
 * cooldown ends earlier (cooldown end is always derived from the current settings). Warnings need no
 * reset: a threshold re-arms by itself when the new limits put the time left above it again.
 */
export function applySettingsChange(
  state: UsageState,
  _oldSettings: Settings,
  newSettings: Settings,
  now: number,
): UsageState {
  return normalizeState(state, now, newSettings);
}
