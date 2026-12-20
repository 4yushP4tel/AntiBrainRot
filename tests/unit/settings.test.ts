import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS,
  defaultSettings,
  readHideSettings,
  sanitizeSettings,
  SETTINGS_STORAGE_KEY,
} from '@/lib/core/settings';
import type { SanitizeResult } from '@/lib/core/settings';
import { deepFreeze, M, S } from './helpers/core';

function ok(r: SanitizeResult) {
  if (!r.ok) throw new Error(`expected ok, got ${r.errors.join('; ')}`);
  return r.settings;
}
function errs(r: SanitizeResult) {
  if (r.ok) throw new Error('expected errors');
  return r.errors;
}

describe('DEFAULT_SETTINGS', () => {
  it('is 60/60/60 min, everything hidden, warnings at 5 and 1 min', () => {
    expect(DEFAULT_SETTINGS).toEqual({
      schemaVersion: 1,
      limits: { dailyLimitMs: 60 * M, sessionLimitMs: 60 * M, cooldownMs: 60 * M },
      hide: { thumbnails: true, shorts: true, homeFeed: true, related: true },
      warnings: { thresholdsMs: [300_000, 60_000], inPageToast: true, systemNotification: true },
    });
  });

  it('is deeply frozen and defaultSettings() returns an independent copy', () => {
    expect(Object.isFrozen(DEFAULT_SETTINGS.warnings.thresholdsMs)).toBe(true);
    const copy = defaultSettings();
    copy.limits.dailyLimitMs = 1;
    copy.warnings.thresholdsMs.push(1);
    expect(DEFAULT_SETTINGS.limits.dailyLimitMs).toBe(60 * M);
    expect(DEFAULT_SETTINGS.warnings.thresholdsMs).toHaveLength(2);
  });
});

describe('sanitizeSettings', () => {
  it('fills every missing field from the defaults', () => {
    expect(ok(sanitizeSettings({}, 'production'))).toEqual(DEFAULT_SETTINGS);
    expect(ok(sanitizeSettings({ limits: { dailyLimitMs: 30 * M } }, 'production')).limits).toEqual({
      dailyLimitMs: 30 * M,
      sessionLimitMs: 60 * M,
      cooldownMs: 60 * M,
    });
  });

  it('accepts a full valid object and does not mutate (frozen) input', () => {
    const input = deepFreeze({
      schemaVersion: 1,
      limits: { dailyLimitMs: 120 * M, sessionLimitMs: 30 * M, cooldownMs: 15 * M },
      hide: { thumbnails: false, shorts: true, homeFeed: false, related: true },
      warnings: { thresholdsMs: [M, 10 * M], inPageToast: false, systemNotification: false },
    });
    const out = ok(sanitizeSettings(input, 'production'));
    expect(out).toEqual({ ...input, warnings: { ...input.warnings, thresholdsMs: [10 * M, M] } });
    expect(out.limits).not.toBe(input.limits);
  });

  it('ignores unknown keys at every level', () => {
    const out = ok(
      sanitizeSettings(
        { evil: true, schemaVersion: 99, limits: { foo: 1 }, hide: { bar: 'x' }, warnings: { baz: [] } },
        'production',
      ),
    );
    expect(out).toEqual(DEFAULT_SETTINGS);
    expect(out).not.toHaveProperty('evil');
    expect(out.limits).not.toHaveProperty('foo');
  });

  it('rejects non-objects', () => {
    for (const bad of [null, undefined, 42, 'x', [], true]) {
      expect(errs(sanitizeSettings(bad, 'production'))).toEqual(['settings must be an object']);
    }
    expect(errs(sanitizeSettings({ limits: [], hide: 1, warnings: 'no' }, 'production'))).toEqual([
      'limits must be an object',
      'hide must be an object',
      'warnings must be an object',
    ]);
  });

  it('rejects NaN, infinities, strings and negative limits', () => {
    const e = errs(
      sanitizeSettings(
        { limits: { dailyLimitMs: Number.NaN, sessionLimitMs: Number.POSITIVE_INFINITY, cooldownMs: -M } },
        'production',
      ),
    );
    expect(e).toEqual([
      'limits.dailyLimitMs must be a finite number',
      'limits.sessionLimitMs must be a finite number',
      'limits.cooldownMs must not be negative',
    ]);
    expect(errs(sanitizeSettings({ limits: { dailyLimitMs: '60' } }, 'production'))).toHaveLength(1);
  });

  it('production: whole minutes, at least 1 minute', () => {
    expect(errs(sanitizeSettings({ limits: { dailyLimitMs: 90 * S } }, 'production'))).toEqual([
      'limits.dailyLimitMs must be whole minutes',
    ]);
    expect(errs(sanitizeSettings({ limits: { sessionLimitMs: 0 } }, 'production'))).toEqual([
      'limits.sessionLimitMs must be at least 1m 00s',
    ]);
    expect(errs(sanitizeSettings({ limits: { cooldownMs: 30 * S } }, 'production'))).toEqual([
      'limits.cooldownMs must be whole minutes',
    ]);
    expect(ok(sanitizeSettings({ limits: { cooldownMs: M } }, 'production')).limits.cooldownMs).toBe(M);
  });

  it.each(['development', 'e2e'] as const)('%s: whole seconds, at least 5 seconds', (flavor) => {
    expect(ok(sanitizeSettings({ limits: { dailyLimitMs: 5 * S, sessionLimitMs: 61 * S } }, flavor)).limits).toEqual({
      dailyLimitMs: 5 * S,
      sessionLimitMs: 61 * S,
      cooldownMs: 60 * M,
    });
    expect(errs(sanitizeSettings({ limits: { dailyLimitMs: 4 * S } }, flavor))).toEqual([
      'limits.dailyLimitMs must be at least 5s',
    ]);
    expect(errs(sanitizeSettings({ limits: { dailyLimitMs: 5500 } }, flavor))).toEqual([
      'limits.dailyLimitMs must be whole seconds',
    ]);
  });

  it('caps daily, session and cooldown at 24 h', () => {
    const day = 24 * 60 * M;
    expect(ok(sanitizeSettings({ limits: { dailyLimitMs: day, sessionLimitMs: day, cooldownMs: day } }, 'production')).limits)
      .toEqual({ dailyLimitMs: day, sessionLimitMs: day, cooldownMs: day });
    expect(
      errs(sanitizeSettings({ limits: { dailyLimitMs: day + M, sessionLimitMs: day + M, cooldownMs: day + M } }, 'production')),
    ).toEqual([
      'limits.dailyLimitMs must be at most 24h',
      'limits.sessionLimitMs must be at most 24h',
      'limits.cooldownMs must be at most 24h',
    ]);
  });

  it('validates hide and warning flags as booleans', () => {
    expect(ok(sanitizeSettings({ hide: { shorts: false } }, 'production')).hide).toEqual({
      thumbnails: true,
      shorts: false,
      homeFeed: true,
      related: true,
    });
    expect(
      errs(sanitizeSettings({ hide: { thumbnails: 'yes' }, warnings: { inPageToast: 1, systemNotification: null } }, 'production')),
    ).toEqual([
      'hide.thumbnails must be a boolean',
      'warnings.inPageToast must be a boolean',
      'warnings.systemNotification must be a boolean',
    ]);
  });

  it('normalises thresholds: dedupe, sort descending, empty allowed', () => {
    expect(ok(sanitizeSettings({ warnings: { thresholdsMs: [M, 5 * M, M, 2 * M] } }, 'production')).warnings.thresholdsMs)
      .toEqual([5 * M, 2 * M, M]);
    expect(ok(sanitizeSettings({ warnings: { thresholdsMs: [] } }, 'production')).warnings.thresholdsMs).toEqual([]);
  });

  it('rejects invalid thresholds and more than 5', () => {
    expect(errs(sanitizeSettings({ warnings: { thresholdsMs: 5 } }, 'production'))).toEqual([
      'warnings.thresholdsMs must be an array',
    ]);
    expect(
      errs(sanitizeSettings({ warnings: { thresholdsMs: [0, -1, Number.NaN, 24 * 60 * M, 'x', M] } }, 'production')),
    ).toEqual([0, 1, 2, 3, 4].map((i) => `warnings.thresholdsMs[${i}] must be a number > 0 and < 24h`));
    expect(errs(sanitizeSettings({ warnings: { thresholdsMs: [1, 2, 3, 4, 5, 6].map((n) => n * M) } }, 'production')))
      .toEqual(['warnings.thresholdsMs allows at most 5 values']);
    // Duplicates collapse before the count check.
    expect(ok(sanitizeSettings({ warnings: { thresholdsMs: [1, 2, 3, 4, 5, 5].map((n) => n * M) } }, 'production'))
      .warnings.thresholdsMs).toHaveLength(5);
  });

  it('collects every error at once', () => {
    expect(
      errs(sanitizeSettings({ limits: { dailyLimitMs: -1, sessionLimitMs: Number.NaN }, hide: { related: 0 } }, 'production')),
    ).toHaveLength(3);
  });
});

describe('readHideSettings (fail closed)', () => {
  const ALL_ON = { thumbnails: true, shorts: true, homeFeed: true, related: true };

  it.each([undefined, null, 'x', 42, [], {}, { hide: null }, { hide: 'off' }, { hide: [] }])(
    'hides everything for %j',
    (stored) => {
      expect(readHideSettings(stored)).toEqual(ALL_ON);
    },
  );

  it('switches a setting off only for an explicit false', () => {
    expect(
      readHideSettings({ hide: { thumbnails: false, shorts: 0, homeFeed: 'false', related: false, extra: false } }),
    ).toEqual({ thumbnails: false, shorts: true, homeFeed: true, related: false });
  });

  it('uses the "settings" storage key', () => {
    expect(SETTINGS_STORAGE_KEY).toBe('settings');
  });
});
