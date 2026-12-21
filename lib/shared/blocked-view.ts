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
