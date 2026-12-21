// Options page form model: Settings <-> form values, inline validation messages, the limits summary.
// Pure (no DOM, no browser APIs) so it is unit-tested; the page only reads and writes inputs.
import type { BuildFlavor, HideSettings, LimitSettings, Settings } from '@/types/settings';
import { MAX_LIMIT_MS, MAX_WARNING_THRESHOLDS, MINUTE_MS, SECOND_MS, timingFor } from '@/lib/core/constants';
import { sanitizeSettings } from '@/lib/core/settings';

export type LimitKey = keyof LimitSettings;
export type TimeUnit = 'min' | 'sec';

export const LIMIT_KEYS: readonly LimitKey[] = ['dailyLimitMs', 'sessionLimitMs', 'cooldownMs'];
export const HIDE_KEYS: readonly (keyof HideSettings)[] = ['thumbnails', 'shorts', 'homeFeed', 'related'];

/** Human names of the fields (used in error summaries and in rewritten validator messages). */
export const FIELD_LABELS: Readonly<Record<LimitKey | 'thresholds', string>> = Object.freeze({
  dailyLimitMs: 'Daily budget',
  sessionLimitMs: 'Session length',
  cooldownMs: 'Break after a session',
  thresholds: 'Warnings',
});

export interface LimitInput {
  /** Raw text of the number input. */
  value: string;
  unit: TimeUnit;
}

export interface SettingsForm {
  limits: Record<LimitKey, LimitInput>;
  hide: HideSettings;
  /** Warning thresholds as typed: minutes separated by commas, e.g. `5, 1`. */
  thresholds: string;
  inPageToast: boolean;
  systemNotification: boolean;
}

/** Where an error is shown: next to a field, or in the form-level message (`form`). */
export type FieldKey = LimitKey | 'thresholds' | 'form';
export type FieldErrors = Partial<Record<FieldKey, string>>;

export type FormResult = { ok: true; settings: Settings } | { ok: false; errors: FieldErrors };
type Parsed = { ok: true; ms: number } | { ok: false; error: string };

const UNIT_MS: Readonly<Record<TimeUnit, number>> = Object.freeze({ min: MINUTE_MS, sec: SECOND_MS });
const NUMBER_RE = /^\d+(\.\d+)?$/;

/** Units offered by the page: production limits are whole minutes; dev/e2e builds may also use seconds. */
export function unitsFor(flavor: BuildFlavor): TimeUnit[] {
  return timingFor(flavor).limitStepMs === MINUTE_MS ? ['min'] : ['min', 'sec'];
}

/**
 * `60 min`, `2 h`, `1 h 30 min`, `45 s`, `1 min 30 s`. Up to 90 minutes stays in minutes (reads better
 * for typical limits); longer whole-minute values use hours. Rounded to whole seconds.
 */
export function formatAmount(ms: number): string {
  const totalSec = Number.isFinite(ms) && ms > 0 ? Math.round(ms / SECOND_MS) : 0;
  const s = totalSec % 60;
  const totalMin = (totalSec - s) / 60;
  if (s !== 0) return totalMin ? `${totalMin} min ${s} s` : `${s} s`;
  if (totalMin <= 90) return `${totalMin} min`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** A limit as form input: whole minutes when it is a whole number of minutes (always in production), else seconds. */
export function limitToInput(ms: number, flavor: BuildFlavor): LimitInput {
  if (ms % MINUTE_MS === 0 || !unitsFor(flavor).includes('sec')) return { value: String(ms / MINUTE_MS), unit: 'min' };
  return { value: String(ms / SECOND_MS), unit: 'sec' };
}

/** Thresholds as minutes, largest first: `5, 1` (fractions for second-based ones: `0.5`). */
export function formatThresholds(thresholdsMs: readonly number[]): string {
  return thresholdsMs.map((ms) => String(Number((ms / MINUTE_MS).toFixed(3)))).join(', ');
}

export function settingsToForm(settings: Settings, flavor: BuildFlavor): SettingsForm {
  return {
    limits: {
      dailyLimitMs: limitToInput(settings.limits.dailyLimitMs, flavor),
      sessionLimitMs: limitToInput(settings.limits.sessionLimitMs, flavor),
      cooldownMs: limitToInput(settings.limits.cooldownMs, flavor),
    },
    hide: { ...settings.hide },
    thresholds: formatThresholds(settings.warnings.thresholdsMs),
    inPageToast: settings.warnings.inPageToast,
    systemNotification: settings.warnings.systemNotification,
  };
}

/** Parses one limit input with the same rules as `sanitizeSettings`, but with messages meant for a person. */
export function parseLimit(input: LimitInput, flavor: BuildFlavor): Parsed {
  const units = unitsFor(flavor);
  const text = input.value.trim();
  const unitWord = input.unit === 'sec' ? 'seconds' : 'minutes';
  if (!units.includes(input.unit)) return { ok: false, error: 'Use minutes.' };
  if (text === '') return { ok: false, error: `Enter a number of ${unitWord}.` };
  if (!NUMBER_RE.test(text)) return { ok: false, error: `Enter a number of ${unitWord}, like ${input.unit === 'sec' ? 90 : 30}.` };
  const n = Number(text);
  if (!Number.isInteger(n)) return { ok: false, error: `Use whole ${unitWord}.` };
  const ms = n * UNIT_MS[input.unit];
  const { minLimitMs } = timingFor(flavor);
  if (ms < minLimitMs) return { ok: false, error: `Must be at least ${formatAmount(minLimitMs)}.` };
  if (ms > MAX_LIMIT_MS) return { ok: false, error: 'Must be at most 24 hours (1440 minutes).' };
  return { ok: true, ms };
}

/** Parses the thresholds text (minutes, commas or spaces between them; empty = no warnings). */
export function parseThresholds(text: string): { ok: true; thresholdsMs: number[] } | { ok: false; error: string } {
  const parts = text.split(/[\s,;]+/).filter(Boolean);
  const values: number[] = [];
  for (const part of parts) {
    if (!NUMBER_RE.test(part)) return { ok: false, error: `"${part.slice(0, 12)}" is not a number of minutes.` };
    const ms = Math.round(Number(part) * 60) * SECOND_MS;
    if (ms <= 0) return { ok: false, error: 'Each warning must be more than 0 minutes.' };
    if (ms >= MAX_LIMIT_MS) return { ok: false, error: 'Each warning must be less than 24 hours (1440 minutes).' };
    values.push(ms);
  }
  const unique = [...new Set(values)].sort((a, b) => b - a);
  if (unique.length > MAX_WARNING_THRESHOLDS) return { ok: false, error: `Up to ${MAX_WARNING_THRESHOLDS} warnings.` };
  return { ok: true, thresholdsMs: unique };
}

/** All three limits when every input is valid, else null (for the live summary). */
export function parseLimits(form: Pick<SettingsForm, 'limits'>, flavor: BuildFlavor): LimitSettings | null {
  const out: Partial<LimitSettings> = {};
  for (const key of LIMIT_KEYS) {
    const parsed = parseLimit(form.limits[key], flavor);
    if (!parsed.ok) return null;
    out[key] = parsed.ms;
  }
  return out as LimitSettings;
}

/**
 * Validates the form. Field errors are shown inline; a valid form is also run through `sanitizeSettings`
 * (the background's own check), whose messages are mapped onto the fields as well.
 */
export function formToSettings(form: SettingsForm, flavor: BuildFlavor): FormResult {
  const errors: FieldErrors = {};
  const limits: Partial<LimitSettings> = {};
  for (const key of LIMIT_KEYS) {
    const parsed = parseLimit(form.limits[key], flavor);
    if (parsed.ok) limits[key] = parsed.ms;
    else errors[key] = parsed.error;
  }
  const thresholds = parseThresholds(form.thresholds);
  if (!thresholds.ok) errors.thresholds = thresholds.error;
  if (Object.keys(errors).length || !thresholds.ok) return { ok: false, errors };

  const checked = sanitizeSettings(
    {
      schemaVersion: 1,
      limits,
      hide: { ...form.hide },
      warnings: {
        thresholdsMs: thresholds.thresholdsMs,
        inPageToast: form.inPageToast,
        systemNotification: form.systemNotification,
      },
    },
    flavor,
  );
  return checked.ok ? checked : { ok: false, errors: mapValidatorErrors(checked.errors) };
}

const PATH_TO_FIELD: readonly [RegExp, FieldKey][] = [
  [/^limits\.dailyLimitMs\b/, 'dailyLimitMs'],
  [/^limits\.sessionLimitMs\b/, 'sessionLimitMs'],
  [/^limits\.cooldownMs\b/, 'cooldownMs'],
  [/^warnings\.thresholdsMs(\[\d+\])?/, 'thresholds'],
];

/**
 * Maps `sanitizeSettings` messages (from this page or from the background's rejection) onto fields, with the
 * setting path replaced by its name: `limits.dailyLimitMs must be whole minutes` becomes
 * `Daily budget must be whole minutes.` next to the daily budget. Anything else goes to `form`.
 */
export function mapValidatorErrors(messages: readonly string[]): FieldErrors {
  const errors: FieldErrors = {};
  const add = (key: FieldKey, text: string) => {
    const sentence = /[.!?]$/.test(text) ? text : `${text}.`;
    errors[key] = errors[key] ? `${errors[key]} ${sentence}` : sentence;
  };
  for (const message of messages) {
    const hit = PATH_TO_FIELD.find(([re]) => re.test(message));
    if (!hit) {
      add('form', message);
      continue;
    }
    const [re, key] = hit;
    add(key, message.replace(re, FIELD_LABELS[key as Exclude<FieldKey, 'form'>]));
  }
  return errors;
}

/** "You can watch up to 60 min a day, in sessions of up to 60 min, with a 60 min break after each session." */
export function limitsSummary(limits: LimitSettings): string {
  return (
    `You can watch up to ${formatAmount(limits.dailyLimitMs)} a day, ` +
    `in sessions of up to ${formatAmount(limits.sessionLimitMs)}, ` +
    `with a ${formatAmount(limits.cooldownMs)} break after each session.`
  );
}

/** A gentle note when the session is not shorter than the daily budget (the cooldown can never start). */
export function cooldownNote(limits: LimitSettings): string | null {
  if (limits.sessionLimitMs < limits.dailyLimitMs) return null;
  return (
    'A session is as long as your whole daily budget, so the cooldown never applies with these values. ' +
    'Make the session shorter than the daily budget to get breaks.'
  );
}

/** Whether two settings values are the same (all fields are plain data). */
export function sameSettings(a: Settings, b: Settings): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
