// Local-time helpers. Pure: `now`/timestamps are always parameters.

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** Local calendar day of `now` as `YYYY-MM-DD`. */
export function dayKey(now: number): string {
  const d = new Date(now);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/**
 * Start of the next local day after `now`. Built from calendar fields (not `now + 24h`) so it is
 * correct on 23 h / 25 h DST days.
 */
export function nextLocalMidnight(now: number): number {
  const d = new Date(now);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
}

/**
 * Human duration, rounded up to whole seconds: `1h 05m`, `4m 30s`, `45s`, `0s`.
 * Negative / non-finite input is treated as 0.
 */
export function formatDuration(ms: number): string {
  const totalSec = Number.isFinite(ms) && ms > 0 ? Math.ceil(ms / 1000) : 0;
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}h ${pad2(m)}m`;
  if (m > 0) return `${m}m ${pad2(s)}s`;
  return `${s}s`;
}

/** Local wall-clock time `HH:MM` (24 h). */
export function formatClock(ts: number): string {
  const d = new Date(ts);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
