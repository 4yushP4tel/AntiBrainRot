// What the blocked page (and the popup) show for a status. Pure: `now` is the background's time.
import type { StatusSnapshot } from '@/types/state';
import { dayKey, formatClock, formatDuration } from '@/lib/core/time';
import { REASON_TEXT } from './status-text';

/** `14:05`, or `00:00 tomorrow` when `ts` falls on a later local day than `now`. */
export function endClock(ts: number, now: number): string {
  return dayKey(ts) === dayKey(now) ? formatClock(ts) : `${formatClock(ts)} tomorrow`;
}

export interface ReasonLine {
  text: string;
  /** When this reason ends (`endClock`). */
  ends: string;
}

export type BlockedView =
  | { available: true; usedToday: string }
  | {
      available: false;
      reasons: ReasonLine[];
      /** When every reason has ended. */
      until: string;
      /** Time left until then (`formatDuration`, `0s` once due). */
      countdown: string;
      /** Milliseconds left (<= 0 once due: time to ask the background again). */
      msLeft: number;
      usedToday: string;
    };

export function blockedView(status: StatusSnapshot, now: number): BlockedView {
  const usedToday = `${formatDuration(status.dailyUsedMs)} of ${formatDuration(status.settings.limits.dailyLimitMs)}`;
  const block = status.phase === 'blocked' ? status.block : null;
  if (!block) return { available: true, usedToday };
  const reasons: ReasonLine[] = [];
  if (block.reasons.includes('daily')) reasons.push({ text: REASON_TEXT.daily, ends: endClock(block.dailyResetsAt, now) });
  if (block.reasons.includes('cooldown') && block.cooldownEndsAt !== null) {
    reasons.push({ text: REASON_TEXT.cooldown, ends: endClock(block.cooldownEndsAt, now) });
  }
  const msLeft = block.until - now;
  return {
    available: false,
    reasons,
    until: endClock(block.until, now),
    countdown: formatDuration(msLeft),
    msLeft,
    usedToday,
  };
}

/** Shortest and longest wait between the blocked page's status re-checks. */
export const POLL_MIN_MS = 5_000;
export const POLL_MAX_MS = 60_000;

/**
 * How long the blocked page waits before its next `getStatus` (pushes normally arrive first; this only
 * covers a missed push): half the time left, between `POLL_MIN_MS` and `POLL_MAX_MS`. The end of the
 * countdown is not left to this: the page asks again the moment it reaches zero. Without a status yet (or
 * after an error) it retries after `POLL_MIN_MS`; while YouTube is available it re-checks every
 * `POLL_MAX_MS`.
 */
export function nextPollMs(view: BlockedView | null): number {
  if (!view) return POLL_MIN_MS;
  if (view.available) return POLL_MAX_MS;
  return Math.min(POLL_MAX_MS, Math.max(POLL_MIN_MS, view.msLeft / 2));
}

/** The blocked page sends a tab back at most once in this window (guards against a redirect loop). */
export const BOUNCE_GUARD_MS = 10_000;

/**
 * Whether the blocked page should send the tab straight back to `returnUrl`: its FIRST status says
 * nothing is blocked (it was reached by a stale redirect, e.g. a DNR rule left from a block that expired
 * while the worker was not running), it knows where the tab came from, and it did not already bounce
 * within `BOUNCE_GUARD_MS` (a rule that keeps redirecting must not loop).
 */
export function shouldBounce(
  firstStatus: Pick<StatusSnapshot, 'phase'>,
  returnUrl: string | null,
  lastBounceAt: number | null,
  wallNow: number,
): boolean {
  if (firstStatus.phase !== 'ok' || !returnUrl) return false;
  return lastBounceAt === null || !(wallNow - lastBounceAt < BOUNCE_GUARD_MS);
}
