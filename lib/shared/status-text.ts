// User-facing texts for warnings and blocks (toast, system notification, blocked page, popup). Pure.
import type { ToastPayload } from '@/types/content';
import type { Settings } from '@/types/settings';
import type { BlockInfo, BlockReason, WarningEvent } from '@/types/state';
import { formatDuration } from '@/lib/core/time';

const MINUTE = 60_000;
/** A time left this close to a whole number of minutes is said as "N minutes". */
const ROUND_TOLERANCE_MS = 5_000;

/** "5 minutes", "1 minute", or `formatDuration` when not close to whole minutes ("4m 30s", "45s"). */
export function humanTimeLeft(ms: number): string {
  const safe = Number.isFinite(ms) && ms > 0 ? ms : 0;
  const minutes = Math.round(safe / MINUTE);
  if (minutes >= 1 && Math.abs(safe - minutes * MINUTE) <= ROUND_TOLERANCE_MS) {
    return minutes === 1 ? '1 minute' : `${minutes} minutes`;
  }
  return formatDuration(safe);
}

/** Toast / notification text for a "time almost up" warning. Never offers more time. */
export function warningToast(event: WarningEvent, settings: Pick<Settings, 'limits'>): ToastPayload {
  const left = humanTimeLeft(event.remainingMs);
  if (event.limitingKind === 'session') {
    return {
      title: `${left} left in this session`,
      body: `Then YouTube takes a ${formatDuration(settings.limits.cooldownMs)} break.`,
      level: 'warn',
    };
  }
  return {
    title: `${left} of YouTube left today`,
    body: 'Then YouTube is blocked until midnight.',
    level: 'warn',
  };
}

export const REASON_TEXT: Readonly<Record<BlockReason, string>> = Object.freeze({
  daily: 'Daily YouTube budget used',
  cooldown: 'Session limit reached, cooling down',
});

/** One line per block reason, daily first. */
export function blockReasonLines(block: Pick<BlockInfo, 'reasons'>): string[] {
  return (['daily', 'cooldown'] as const).filter((r) => block.reasons.includes(r)).map((r) => REASON_TEXT[r]);
}

/** Share of a limit used, as a whole percentage clamped to 0..100 (for the daily budget progress bars). */
export function usedPercent(usedMs: number, limitMs: number): number {
  if (!Number.isFinite(usedMs) || !Number.isFinite(limitMs) || limitMs <= 0 || usedMs <= 0) return 0;
  return Math.min(100, Math.round((usedMs / limitMs) * 100));
}

/** Shown in the popup and on the options page (and once as a notification) while site access is withheld. */
export const ACCESS_WITHHELD_TEXT = 'Site access withheld: YouTube is blocked until AntiBrainRot can read youtube.com again';
/** How to give the access back (Chrome's puzzle menu or the extension's details page). */
export const ACCESS_WITHHELD_HINT =
  'Click the puzzle icon in the toolbar, then AntiBrainRot, and allow it on youtube.com (or set Site access to "On all sites" in chrome://extensions).';
