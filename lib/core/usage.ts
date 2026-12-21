// Usage-state construction and validation. Pure: `now` is always a parameter.
import type { SessionState, UsageState } from '@/types/state';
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
 * Validates a usage state read from storage. Anything that is not a valid value (wrong type, NaN,
 * ±Infinity, negative duration) falls back to the value of `initialUsageState(now)`; valid fields are
 * kept and unknown keys dropped. A wrong `schemaVersion` or a non-object gives a fresh state.
 */
export function sanitizeUsageState(raw: unknown, now: number): UsageState {
  const base = initialUsageState(now);
  if (!isObject(raw) || raw.schemaVersion !== 1) return base;

  const s = isObject(raw.session) ? raw.session : {};
  const session: SessionState = {
    usedMs: isDuration(s.usedMs) ? s.usedMs : 0,
    startedAt: timeOrNull(s.startedAt),
    lastActiveAt: timeOrNull(s.lastActiveAt),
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
    dailyUsedMs: isDuration(raw.dailyUsedMs) ? raw.dailyUsedMs : 0,
    session: session.usedMs === 0 ? idleSession() : session,
    visibleTabs,
    lastAccrualAt: timeOrNull(raw.lastAccrualAt),
    lastSeenNow: isTime(raw.lastSeenNow) ? raw.lastSeenNow : base.lastSeenNow,
    warnings,
  };
}
