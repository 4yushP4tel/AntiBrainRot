// Usage-state construction and validation. Pure: `now` is always a parameter.
import type { SessionState, UsageState } from '@/types/state';
import { MAX_LIMIT_MS } from './constants';
import { dayKey, nextLocalMidnight } from './time';

const IDLE: Readonly<SessionState> = Object.freeze({
  usedMs: 0,
  startedAt: null,
  lastActiveAt: null,
  cooldownStartedAt: null,
});

export const idleSession = (): SessionState => ({ ...IDLE });

/** Usage state for a brand-new install (or after a reset). */
export function initialUsageState(now: number): UsageState {
  return {
    schemaVersion: 1,
    dayKey: dayKey(now),
    dayResetsAt: nextLocalMidnight(now),
    dailyUsedMs: 0,
    session: idleSession(),
    visibleTabs: {},
    lastAccrualAt: null,
    lastSeenNow: now,
    warnings: { firedMs: [] },
  };
}

type Obj = Record<string, unknown>;
const isObject = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isDuration = (v: unknown): v is number => isTime(v) && v >= 0;
const timeOrNull = (v: unknown): number | null => (isTime(v) ? v : null);
const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A counter that cannot be read counts as used up (`MAX_LIMIT_MS`, at or above every allowed limit), so a
 * corrupted store blocks until the next daily reset (daily) or a cooldown (session) instead of handing out a
 * fresh budget.
 */
export const CORRUPT_COUNTER_MS = MAX_LIMIT_MS;

/**
 * A stored state of another schema version (e.g. after a downgrade): keeps today's daily usage when it can be
 * read and its day has not ended yet, otherwise starts fresh.
 */
function migrate(raw: Obj, base: UsageState, now: number): UsageState {
  const sameDay = isTime(raw.dayResetsAt) && now < raw.dayResetsAt && raw.dayResetsAt <= base.dayResetsAt;
  if (!sameDay || !isDuration(raw.dailyUsedMs)) return base;
  return { ...base, dayResetsAt: raw.dayResetsAt as number, dailyUsedMs: raw.dailyUsedMs };
}

/**
 * Validates a usage state read from storage. Timestamps and other fields that are not valid values (wrong
 * type, NaN, ±Infinity) fall back to the value of `initialUsageState(now)`; valid fields are kept and unknown
 * keys dropped. Usage COUNTERS that cannot be read fail closed (`CORRUPT_COUNTER_MS`): the daily one blocks
 * until the day's reset, the session one starts a cooldown. Nothing stored (a new install) or a non-object
 * gives a fresh state; another `schemaVersion` keeps same-day daily usage (`migrate`).
 */
export function sanitizeUsageState(raw: unknown, now: number): UsageState {
  const base = initialUsageState(now);
  if (!isObject(raw)) return base;
  if (raw.schemaVersion !== 1) return migrate(raw, base, now);

  const s = isObject(raw.session) ? raw.session : {};
  const sessionReadable = isDuration(s.usedMs) || (!isObject(raw.session) && raw.session === undefined);
  const session: SessionState = sessionReadable
    ? {
        usedMs: isDuration(s.usedMs) ? s.usedMs : 0,
        startedAt: timeOrNull(s.startedAt),
        lastActiveAt: timeOrNull(s.lastActiveAt),
        cooldownStartedAt: timeOrNull(s.cooldownStartedAt),
      }
    : {
        usedMs: CORRUPT_COUNTER_MS,
        startedAt: timeOrNull(s.startedAt) ?? now,
        lastActiveAt: now,
        cooldownStartedAt: timeOrNull(s.cooldownStartedAt),
      };

  const visibleTabs: Record<string, number> = {};
  if (isObject(raw.visibleTabs)) {
    for (const [id, beat] of Object.entries(raw.visibleTabs)) if (isTime(beat)) visibleTabs[id] = beat;
  }

  const w = isObject(raw.warnings) ? raw.warnings : {};
  const firedMs = Array.isArray(w.firedMs) ? w.firedMs.filter((v): v is number => isDuration(v) && v > 0) : [];
  const warnings: UsageState['warnings'] = isDuration(w.lastLeftMs) ? { firedMs, lastLeftMs: w.lastLeftMs } : { firedMs };

  return {
    schemaVersion: 1,
    dayKey: typeof raw.dayKey === 'string' && DAY_KEY.test(raw.dayKey) ? raw.dayKey : base.dayKey,
    dayResetsAt: isTime(raw.dayResetsAt) ? raw.dayResetsAt : base.dayResetsAt,
    dailyUsedMs: isDuration(raw.dailyUsedMs) ? raw.dailyUsedMs : CORRUPT_COUNTER_MS,
    session: session.usedMs === 0 ? idleSession() : session,
    visibleTabs,
    lastAccrualAt: timeOrNull(raw.lastAccrualAt),
    lastSeenNow: isTime(raw.lastSeenNow) ? raw.lastSeenNow : base.lastSeenNow,
    warnings,
    ...(isDuration(raw.backShiftMs) && raw.backShiftMs > 0 ? { backShiftMs: raw.backShiftMs } : {}),
  };
}
