// Settings defaults, validation and the initial usage state. Pure: no browser APIs.
import type {
  BuildFlavor,
  HideSettings,
  LimitSettings,
  Settings,
  WarningSettings,
} from '@/types/settings';
import { MAX_LIMIT_MS, MAX_WARNING_THRESHOLDS, MINUTE_MS, timingFor } from './constants';
import { formatDuration } from './time';

export const DEFAULT_SETTINGS: Readonly<Settings> = deepFreeze({
  schemaVersion: 1,
  limits: { dailyLimitMs: 60 * MINUTE_MS, sessionLimitMs: 60 * MINUTE_MS, cooldownMs: 60 * MINUTE_MS },
  hide: { thumbnails: true, shorts: true, homeFeed: true, related: true },
  warnings: { thresholdsMs: [5 * MINUTE_MS, MINUTE_MS], inPageToast: true, systemNotification: true },
});

/** A fresh, mutable copy of the defaults. */
export function defaultSettings(): Settings {
  return cloneSettings(DEFAULT_SETTINGS);
}

export function cloneSettings(s: Readonly<Settings>): Settings {
  return {
    schemaVersion: 1,
    limits: { ...s.limits },
    hide: { ...s.hide },
    warnings: { ...s.warnings, thresholdsMs: [...s.warnings.thresholdsMs] },
  };
}

export type SanitizeResult = { ok: true; settings: Settings } | { ok: false; errors: string[] };

const LIMIT_KEYS = ['dailyLimitMs', 'sessionLimitMs', 'cooldownMs'] as const satisfies readonly (keyof LimitSettings)[];
const HIDE_KEYS = ['thumbnails', 'shorts', 'homeFeed', 'related'] as const satisfies readonly (keyof HideSettings)[];
const WARNING_FLAG_KEYS = ['inPageToast', 'systemNotification'] as const satisfies readonly (keyof WarningSettings)[];

type Obj = Record<string, unknown>;
const isObject = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Reads an optional sub-object; missing → `{}` (defaults), wrong type → error. */
function section(input: Obj, key: string, errors: string[]): Obj {
  const v = input[key];
  if (v === undefined) return {};
  if (isObject(v)) return v;
  errors.push(`${key} must be an object`);
  return {};
}

/**
 * Validates untrusted settings (e.g. from the options page or storage). Unknown keys are ignored,
 * missing fields fall back to the defaults. Production limits must be whole minutes ≥ 1 min;
 * dev/e2e accept whole seconds ≥ 5 s; every limit/cooldown is at most 24 h.
 */
export function sanitizeSettings(input: unknown, flavor: BuildFlavor): SanitizeResult {
  if (!isObject(input)) return { ok: false, errors: ['settings must be an object'] };
  const errors: string[] = [];
  const out = defaultSettings();
  const { minLimitMs, limitStepMs } = timingFor(flavor);
  const unit = limitStepMs === MINUTE_MS ? 'minutes' : 'seconds';

  const limits = section(input, 'limits', errors);
  for (const key of LIMIT_KEYS) {
    const v = limits[key];
    if (v === undefined) continue;
    const name = `limits.${key}`;
    if (!isFiniteNumber(v)) errors.push(`${name} must be a finite number`);
    else if (v < 0) errors.push(`${name} must not be negative`);
    else if (v % limitStepMs !== 0) errors.push(`${name} must be whole ${unit}`);
    else if (v < minLimitMs) errors.push(`${name} must be at least ${formatDuration(minLimitMs)}`);
    else if (v > MAX_LIMIT_MS) errors.push(`${name} must be at most 24h`);
    else out.limits[key] = v;
  }

  const hide = section(input, 'hide', errors);
  for (const key of HIDE_KEYS) {
    const v = hide[key];
    if (v === undefined) continue;
    if (typeof v === 'boolean') out.hide[key] = v;
    else errors.push(`hide.${key} must be a boolean`);
  }

  const warnings = section(input, 'warnings', errors);
  for (const key of WARNING_FLAG_KEYS) {
    const v = warnings[key];
    if (v === undefined) continue;
    if (typeof v === 'boolean') out.warnings[key] = v;
    else errors.push(`warnings.${key} must be a boolean`);
  }
  const thresholds = warnings.thresholdsMs;
  if (thresholds !== undefined) {
    if (!Array.isArray(thresholds)) {
      errors.push('warnings.thresholdsMs must be an array');
    } else {
      const valid: number[] = [];
      thresholds.forEach((v: unknown, i) => {
        if (isFiniteNumber(v) && v > 0 && v < MAX_LIMIT_MS) valid.push(v);
        else errors.push(`warnings.thresholdsMs[${i}] must be a number > 0 and < 24h`);
      });
      const normalised = [...new Set(valid)].sort((a, b) => b - a);
      if (normalised.length > MAX_WARNING_THRESHOLDS) {
        errors.push(`warnings.thresholdsMs allows at most ${MAX_WARNING_THRESHOLDS} values`);
      } else {
        out.warnings.thresholdsMs = normalised;
      }
    }
  }

  return errors.length ? { ok: false, errors } : { ok: true, settings: out };
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}

/** `chrome.storage.local` key that holds the user's `Settings` (written only by the background). */
export const SETTINGS_STORAGE_KEY = 'settings';

/**
 * Hide settings from a stored (untrusted) settings value. Fails closed per key: a setting is off only
 * when it is exactly `false`; anything missing or malformed means "hidden".
 */
export function readHideSettings(stored: unknown): HideSettings {
  const hide = isObject(stored) && isObject(stored.hide) ? stored.hide : {};
  const out = { ...DEFAULT_SETTINGS.hide };
  for (const key of HIDE_KEYS) out[key] = hide[key] !== false;
  return out;
}
