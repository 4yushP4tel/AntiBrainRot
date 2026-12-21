import { describe, expect, it } from 'vitest';
import type { BuildFlavor } from '@/types/settings';
import { defaultSettings, DEFAULT_SETTINGS } from '@/lib/core/settings';
import {
  cooldownNote,
  formatAmount,
  formatThresholds,
  formToSettings,
  limitsSummary,
  limitToInput,
  mapValidatorErrors,
  parseLimit,
  parseLimits,
  parseThresholds,
  sameSettings,
  settingsToForm,
  unitsFor,
  type SettingsForm,
} from '@/lib/shared/settings-form';
import { usedPercent } from '@/lib/shared/status-text';
import { M, S, settingsWith } from './helpers/core';

const H = 60 * M;
const prod: BuildFlavor = 'production';
const e2e: BuildFlavor = 'e2e';

const formFor = (flavor: BuildFlavor = prod): SettingsForm => settingsToForm(defaultSettings(), flavor);

describe('unitsFor', () => {
  it('production allows minutes only; dev and e2e also seconds', () => {
    expect(unitsFor('production')).toEqual(['min']);
    expect(unitsFor('development')).toEqual(['min', 'sec']);
    expect(unitsFor('e2e')).toEqual(['min', 'sec']);
  });
});

describe('formatAmount', () => {
  it.each([
    [60 * M, '60 min'],
    [M, '1 min'],
    [90 * M, '90 min'],
    [2 * H, '2 h'],
    [H + 31 * M + 60 * M, '2 h 31 min'],
    [24 * H, '24 h'],
    [45 * S, '45 s'],
    [90 * S, '1 min 30 s'],
    [0, '0 min'],
    [-5, '0 min'],
    [Number.NaN, '0 min'],
  ])('%s ms → %s', (ms, text) => {
    expect(formatAmount(ms)).toBe(text);
  });
});

describe('limitToInput / formatThresholds / settingsToForm', () => {
  it('uses minutes for whole minutes and seconds otherwise (non-production only)', () => {
    expect(limitToInput(30 * M, prod)).toEqual({ value: '30', unit: 'min' });
    expect(limitToInput(90 * S, e2e)).toEqual({ value: '90', unit: 'sec' });
    expect(limitToInput(2 * M, e2e)).toEqual({ value: '2', unit: 'min' });
    // Never offers seconds in production (values there are whole minutes anyway).
    expect(limitToInput(90 * S, prod)).toEqual({ value: '1.5', unit: 'min' });
  });

  it('formats thresholds as minutes', () => {
    expect(formatThresholds([5 * M, M])).toBe('5, 1');
    expect(formatThresholds([30 * S])).toBe('0.5');
    expect(formatThresholds([])).toBe('');
  });

  it('maps the defaults', () => {
    expect(formFor()).toEqual({
      limits: {
        dailyLimitMs: { value: '60', unit: 'min' },
        sessionLimitMs: { value: '60', unit: 'min' },
        cooldownMs: { value: '60', unit: 'min' },
      },
      hide: { thumbnails: true, shorts: true, homeFeed: true, related: true },
      thresholds: '5, 1',
      inPageToast: true,
      systemNotification: true,
    });
  });
});

describe('parseLimit', () => {
  it.each([
    [{ value: '30', unit: 'min' }, prod, 30 * M],
    [{ value: ' 1 ', unit: 'min' }, prod, M],
    [{ value: '1440', unit: 'min' }, prod, 24 * H],
    [{ value: '5', unit: 'sec' }, e2e, 5 * S],
    [{ value: '90', unit: 'sec' }, e2e, 90 * S],
  ] as const)('%o (%s) → %s ms', (input, flavor, ms) => {
    expect(parseLimit(input, flavor)).toEqual({ ok: true, ms });
  });

  it.each([
    [{ value: '', unit: 'min' }, prod, 'Enter a number of minutes.'],
    [{ value: 'abc', unit: 'min' }, prod, 'Enter a number of minutes, like 30.'],
    [{ value: '-5', unit: 'min' }, prod, 'Enter a number of minutes, like 30.'],
    [{ value: '1e3', unit: 'min' }, prod, 'Enter a number of minutes, like 30.'],
    [{ value: 'x', unit: 'sec' }, e2e, 'Enter a number of seconds, like 90.'],
    [{ value: '1.5', unit: 'min' }, prod, 'Use whole minutes.'],
    [{ value: '7.5', unit: 'sec' }, e2e, 'Use whole seconds.'],
    [{ value: '0', unit: 'min' }, prod, 'Must be at least 1 min.'],
    [{ value: '4', unit: 'sec' }, e2e, 'Must be at least 5 s.'],
    [{ value: '1441', unit: 'min' }, prod, 'Must be at most 24 hours (1440 minutes).'],
    [{ value: '86401', unit: 'sec' }, e2e, 'Must be at most 24 hours (1440 minutes).'],
    [{ value: '30', unit: 'sec' }, prod, 'Use minutes.'],
  ] as const)('%o (%s) → %s', (input, flavor, error) => {
    expect(parseLimit(input, flavor)).toEqual({ ok: false, error });
  });
});

describe('parseThresholds', () => {
  it('parses, de-duplicates and sorts minutes (commas, spaces or semicolons)', () => {
    expect(parseThresholds('1, 5')).toEqual({ ok: true, thresholdsMs: [5 * M, M] });
    expect(parseThresholds('10 5;5 ,1')).toEqual({ ok: true, thresholdsMs: [10 * M, 5 * M, M] });
    expect(parseThresholds('0.5')).toEqual({ ok: true, thresholdsMs: [30 * S] });
    expect(parseThresholds('  ')).toEqual({ ok: true, thresholdsMs: [] });
  });

  it('rejects bad values with a readable message', () => {
    expect(parseThresholds('5, soon')).toEqual({ ok: false, error: '"soon" is not a number of minutes.' });
    expect(parseThresholds('0')).toEqual({ ok: false, error: 'Each warning must be more than 0 minutes.' });
    expect(parseThresholds('0.001')).toEqual({ ok: false, error: 'Each warning must be more than 0 minutes.' });
    expect(parseThresholds('1440')).toEqual({ ok: false, error: 'Each warning must be less than 24 hours (1440 minutes).' });
    expect(parseThresholds('1 2 3 4 5 6')).toEqual({ ok: false, error: 'Up to 5 warnings.' });
    expect(parseThresholds('1 1 2 3 4 5')).toEqual({ ok: true, thresholdsMs: [5, 4, 3, 2, 1].map((n) => n * M) });
  });
});

describe('formToSettings', () => {
  it('round-trips the defaults', () => {
    const result = formToSettings(formFor(), prod);
    expect(result).toEqual({ ok: true, settings: defaultSettings() });
  });

  it('builds settings from edited values', () => {
    const form = formFor(e2e);
    form.limits.dailyLimitMs = { value: '120', unit: 'sec' };
    form.limits.sessionLimitMs = { value: '30', unit: 'min' };
    form.hide.homeFeed = false;
    form.thresholds = '1';
    form.systemNotification = false;
    const result = formToSettings(form, e2e);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.settings.limits).toEqual({ dailyLimitMs: 120 * S, sessionLimitMs: 30 * M, cooldownMs: 60 * M });
    expect(result.settings.hide.homeFeed).toBe(false);
    expect(result.settings.warnings).toEqual({ thresholdsMs: [M], inPageToast: true, systemNotification: false });
  });

  it('reports every invalid field at once', () => {
    const form = formFor();
    form.limits.dailyLimitMs.value = '0';
    form.limits.cooldownMs.value = '';
    form.thresholds = 'x';
    expect(formToSettings(form, prod)).toEqual({
      ok: false,
      errors: {
        dailyLimitMs: 'Must be at least 1 min.',
        cooldownMs: 'Enter a number of minutes.',
        thresholds: '"x" is not a number of minutes.',
      },
    });
  });

  it('reports a bad thresholds field alone', () => {
    const form = formFor();
    form.thresholds = '0';
    expect(formToSettings(form, prod)).toEqual({ ok: false, errors: { thresholds: 'Each warning must be more than 0 minutes.' } });
  });

  it('maps validator errors that only sanitizeSettings catches (non-boolean toggles)', () => {
    const form = formFor();
    (form.hide as unknown as Record<string, unknown>).shorts = 'yes';
    expect(formToSettings(form, prod)).toEqual({ ok: false, errors: { form: 'hide.shorts must be a boolean.' } });
  });
});

describe('mapValidatorErrors', () => {
  it('puts each message next to its field with the setting name', () => {
    expect(
      mapValidatorErrors([
        'limits.dailyLimitMs must be whole minutes',
        'limits.sessionLimitMs must be at least 1m 00s',
        'limits.cooldownMs must be at most 24h',
        'warnings.thresholdsMs[2] must be a number > 0 and < 24h',
        'warnings.thresholdsMs allows at most 5 values',
        'saveSettings: only the options page may change settings.',
      ]),
    ).toEqual({
      dailyLimitMs: 'Daily budget must be whole minutes.',
      sessionLimitMs: 'Session length must be at least 1m 00s.',
      cooldownMs: 'Break after a session must be at most 24h.',
      thresholds: 'Warnings must be a number > 0 and < 24h. Warnings allows at most 5 values.',
      form: 'saveSettings: only the options page may change settings.',
    });
    expect(mapValidatorErrors([])).toEqual({});
  });
});

describe('parseLimits / limitsSummary / cooldownNote', () => {
  it('summarises the limits in one sentence', () => {
    expect(limitsSummary(DEFAULT_SETTINGS.limits)).toBe(
      'You can watch up to 60 min a day, in sessions of up to 60 min, with a 60 min break after each session.',
    );
    expect(limitsSummary({ dailyLimitMs: 2 * H, sessionLimitMs: 30 * M, cooldownMs: 90 * S })).toBe(
      'You can watch up to 2 h a day, in sessions of up to 30 min, with a 1 min 30 s break after each session.',
    );
  });

  it('parses all three limits or returns null', () => {
    expect(parseLimits(formFor(), prod)).toEqual(DEFAULT_SETTINGS.limits);
    const form = formFor();
    form.limits.sessionLimitMs.value = 'no';
    expect(parseLimits(form, prod)).toBeNull();
  });

  it('notes when the cooldown can never apply', () => {
    expect(cooldownNote({ dailyLimitMs: 60 * M, sessionLimitMs: 60 * M, cooldownMs: 60 * M })).toMatch(
      /cooldown never applies with these values/,
    );
    expect(cooldownNote({ dailyLimitMs: 60 * M, sessionLimitMs: 90 * M, cooldownMs: 60 * M })).not.toBeNull();
    expect(cooldownNote({ dailyLimitMs: 60 * M, sessionLimitMs: 30 * M, cooldownMs: 60 * M })).toBeNull();
  });
});

describe('sameSettings', () => {
  it('compares by value', () => {
    expect(sameSettings(defaultSettings(), defaultSettings())).toBe(true);
    expect(sameSettings(defaultSettings(), settingsWith({ dailyLimitMs: 30 * M }))).toBe(false);
  });
});

describe('usedPercent', () => {
  it.each([
    [0, 60 * M, 0],
    [30 * M, 60 * M, 50],
    [60 * M, 60 * M, 100],
    [90 * M, 60 * M, 100],
    [M, 3 * M, 33],
    [-1, 60 * M, 0],
    [10, 0, 0],
    [Number.NaN, 60 * M, 0],
  ])('%s of %s → %s%%', (used, limit, percent) => {
    expect(usedPercent(used, limit)).toBe(percent);
  });
});
