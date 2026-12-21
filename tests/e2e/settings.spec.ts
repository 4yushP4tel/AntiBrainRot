// Options page end to end: defaults, inline validation, immediate effect of saved limits (also while
// blocked), hide toggles on an open YouTube tab, reset to defaults, the Developer panel (dev/e2e builds) and
// its absence from the production build.
// Lesson from real-Chrome testing: set usage BEFORE lowering limits (lowering first triggers a real block).
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { BrowserContext, Page, Worker } from '@playwright/test';
import { expect, test } from './fixtures';
import { getState, resetState, setLimits, setUsage } from './helpers/sw';
import { dynamicRules, serveYouTube } from './helpers/youtube';
import { defaultSettings } from '../../lib/core/settings';
import { PROD_DIR } from '../../scripts/paths.mjs';

const YT = 'https://www.youtube.com';
const S = 1_000;
const M = 60_000;
const SAVED = 'Saved. Changes apply right away.';

const ruleIds = async (sw: Worker) => (await dynamicRules(sw)).map((r) => r.id).sort();
const blockedPage = (extensionId: string) => new RegExp(`^chrome-extension://${extensionId}/blocked\\.html`);

test.beforeEach(async ({ context, serviceWorker }) => {
  await serveYouTube(context);
  await resetState(serviceWorker);
  await expect.poll(() => ruleIds(serviceWorker)).toEqual([3]);
});

/** Opens the options page and waits until it shows the first status. */
async function openOptions(context: BrowserContext, extensionId: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/options.html`);
  await expect(page.getByTestId('today-badge')).not.toHaveAttribute('data-phase', 'loading');
  await expect(page.getByTestId('daily-value')).not.toHaveValue('');
  return page;
}

async function save(page: Page, text = SAVED): Promise<void> {
  await page.getByTestId('save').click();
  await expect(page.getByTestId('form-message')).toHaveText(text);
}

test('shows the defaults, the summary, the cooldown note and live status', async ({ context, extensionId, serviceWorker }) => {
  const page = await openOptions(context, extensionId);
  for (const id of ['daily', 'session', 'cooldown']) {
    await expect(page.getByTestId(`${id}-value`)).toHaveValue('60');
    // Non-production build: minutes/seconds selector per limit.
    await expect(page.getByTestId(`${id}-unit`)).toHaveValue('min');
  }
  for (const id of ['hide-thumbnails', 'hide-shorts', 'hide-homeFeed', 'hide-related', 'warn-toast', 'warn-notification']) {
    await expect(page.getByTestId(id)).toBeChecked();
  }
  await expect(page.getByTestId('thresholds')).toHaveValue('5, 1');
  await expect(page.getByTestId('limits-summary')).toHaveText(
    'You can watch up to 60 min a day, in sessions of up to 60 min, with a 60 min break after each session.',
  );
  await expect(page.getByTestId('cooldown-note')).toContainText('the cooldown never applies with these values');
  await expect(page.getByTestId('today-badge')).toHaveText('Available');
  await expect(page.getByTestId('today-used')).toHaveText('0s of 1h 00m');
  await expect(page.getByTestId('dev-panel')).toBeVisible();

  // Usage changes show up live (5 s poll) and limit changes made elsewhere refill the untouched form (push).
  await setUsage(serviceWorker, { dailyUsedMs: 15 * M });
  await expect(page.getByTestId('today-used')).toHaveText('15m 00s of 1h 00m', { timeout: 8_000 });
  await expect(page.getByTestId('today-meter')).toHaveAttribute('aria-valuenow', '25');
  await setLimits(serviceWorker, { sessionLimitMs: 20 * M });
  await expect(page.getByTestId('session-value')).toHaveValue('20');
  await expect(page.getByTestId('cooldown-note')).toBeHidden();

  // The live summary follows typing.
  await page.getByTestId('daily-value').fill('120');
  await expect(page.getByTestId('limits-summary')).toHaveText(
    'You can watch up to 2 h a day, in sessions of up to 20 min, with a 60 min break after each session.',
  );
});

test('invalid input shows inline errors and saves nothing', async ({ context, extensionId, serviceWorker }) => {
  const page = await openOptions(context, extensionId);
  const before = (await getState(serviceWorker)).settings;

  await page.getByTestId('daily-value').fill('0');
  await page.getByTestId('cooldown-value').fill('');
  await page.getByTestId('thresholds').fill('5, soon');
  await page.getByTestId('save').click();

  // The e2e build's minimum is 5 s (production: 1 min, covered by the unit tests).
  await expect(page.getByTestId('daily-error')).toHaveText('Must be at least 5 s.');
  await expect(page.getByTestId('cooldown-error')).toHaveText('Enter a number of minutes.');
  await expect(page.getByTestId('thresholds-error')).toHaveText('"soon" is not a number of minutes.');
  await expect(page.getByTestId('session-error')).toBeHidden();
  await expect(page.getByTestId('daily-value')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByTestId('daily-value')).toBeFocused();
  await expect(page.getByTestId('error-summary')).toContainText('Nothing was saved');
  await expect(page.getByTestId('error-summary')).toContainText('Daily budget: Must be at least 5 s.');
  await expect(page.getByTestId('form-message')).toHaveText('Not saved.');
  await expect(page.getByTestId('limits-summary')).toHaveText('Fix the limits above to see what they mean.');

  // Whole minutes only (also via the keyboard shortcut).
  await page.getByTestId('daily-value').fill('1.5');
  await page.getByTestId('cooldown-value').fill('60');
  await page.getByTestId('thresholds').fill('5, 1');
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page.getByTestId('daily-error')).toHaveText('Use whole minutes.');
  await expect(page.getByTestId('cooldown-error')).toBeHidden();

  // Seconds (dev/e2e builds): at least 5 s.
  await page.getByTestId('daily-unit').selectOption('sec');
  await page.getByTestId('daily-value').fill('4');
  await page.getByTestId('save').click();
  await expect(page.getByTestId('daily-error')).toHaveText('Must be at least 5 s.');

  expect((await getState(serviceWorker)).settings).toEqual(before);
  // Editing a field clears its error.
  await page.getByTestId('daily-value').fill('30');
  await expect(page.getByTestId('daily-error')).toBeHidden();
  await expect(page.getByTestId('daily-value')).not.toHaveAttribute('aria-invalid', 'true');
});

test('saving new limits updates storage and status at once', async ({ context, extensionId, serviceWorker }) => {
  const page = await openOptions(context, extensionId);
  await page.getByTestId('daily-value').fill('120');
  await page.getByTestId('session-value').fill('30');
  await page.getByTestId('cooldown-unit').selectOption('sec');
  await expect(page.getByTestId('cooldown-value')).toHaveValue('3600'); // converted from 60 min
  await page.getByTestId('cooldown-value').fill('90');
  await page.getByTestId('thresholds').fill('1, 3');
  await page.getByTestId('warn-notification').uncheck();
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page.getByTestId('form-message')).toHaveText(SAVED);

  const { settings, status } = await getState(serviceWorker);
  expect(settings.limits).toEqual({ dailyLimitMs: 120 * M, sessionLimitMs: 30 * M, cooldownMs: 90 * S });
  expect(settings.warnings).toEqual({ thresholdsMs: [3 * M, M], inPageToast: true, systemNotification: false });
  expect(status.remaining.sessionMs).toBe(30 * M);
  await expect(page.getByTestId('today-used')).toHaveText('0s of 2h 00m');
  await expect(page.getByTestId('today-session')).toHaveText('0s of 30m 00s');
  // The form shows what was saved (thresholds normalised, cooldown kept in seconds).
  await expect(page.getByTestId('thresholds')).toHaveValue('3, 1');
  await expect(page.getByTestId('cooldown-value')).toHaveValue('90');
  await expect(page.getByTestId('cooldown-unit')).toHaveValue('sec');
  await expect(page.getByTestId('cooldown-note')).toBeHidden();
  await expect(page.getByTestId('limits-summary')).toHaveText(
    'You can watch up to 2 h a day, in sessions of up to 30 min, with a 1 min 30 s break after each session.',
  );
});

test('while blocked, raising the daily limit unblocks immediately', async ({ context, extensionId, serviceWorker }) => {
  // Usage over the (default 60 min) limit FIRST, then open the options page.
  const blocked = await setUsage(serviceWorker, { dailyUsedMs: 61 * M });
  expect(blocked.phase).toBe('blocked');
  await expect.poll(() => ruleIds(serviceWorker)).toContain(1);

  const page = await openOptions(context, extensionId);
  await expect(page.getByTestId('today-badge')).toHaveText('Blocked');
  await expect(page.getByTestId('today-reasons')).toContainText('Daily YouTube budget used');
  await expect(page.getByTestId('today-phase')).toContainText('YouTube is blocked until');

  await page.getByTestId('daily-value').fill('90');
  await save(page);

  expect((await getState(serviceWorker)).status.phase).toBe('ok');
  await expect.poll(() => ruleIds(serviceWorker)).not.toContain(1);
  await expect(page.getByTestId('today-badge')).toHaveText('Available');
  await expect(page.getByTestId('today-left')).toHaveText('29m 00s');

  const yt = await context.newPage();
  await yt.goto(`${YT}/watch?v=a&play=1`);
  await expect(yt).toHaveURL(`${YT}/watch?v=a&play=1`);
  await expect(yt.locator('#test-video')).toBeAttached();
});

test('lowering the daily limit below today\'s usage blocks immediately', async ({ context, extensionId, serviceWorker }) => {
  // Usage first, then lower the limit (the order matters, see the header).
  await setUsage(serviceWorker, { dailyUsedMs: 3 * M });
  const page = await openOptions(context, extensionId);
  const yt = await context.newPage();
  await yt.goto(`${YT}/watch?v=a`);
  await expect(yt).toHaveURL(`${YT}/watch?v=a`);
  await page.bringToFront();

  await page.getByTestId('daily-value').fill('2');
  await save(page);

  expect((await getState(serviceWorker)).status.phase).toBe('blocked');
  await expect.poll(() => ruleIds(serviceWorker)).toContain(1);
  await expect(page.getByTestId('today-badge')).toHaveText('Blocked');
  await expect(page.getByTestId('today-reasons')).toContainText('Daily YouTube budget used');
  await expect(yt).toHaveURL(blockedPage(extensionId), { timeout: 10_000 });
});

test('turning a hide setting off shows that element on an open YouTube tab', async ({ context, extensionId }) => {
  const yt = await context.newPage();
  await yt.goto(`${YT}/`);
  await expect(yt.locator('#home-grid')).toBeHidden();

  const page = await openOptions(context, extensionId);
  await page.getByTestId('hide-homeFeed').uncheck();
  await save(page);

  await expect(yt.locator('#home-grid')).toBeVisible();
  // Thumbnails stay hidden (their setting is still on).
  await expect(yt.locator('ytd-rich-item-renderer img').first()).toHaveCSS('visibility', 'hidden');
});

test('reset to defaults asks first (in the page) and then restores every default', async ({ context, extensionId, serviceWorker }) => {
  await setLimits(serviceWorker, { sessionLimitMs: 30 * M, cooldownMs: 10 * M });
  const page = await openOptions(context, extensionId);
  await page.getByTestId('hide-shorts').uncheck();
  await save(page);
  await expect(page.getByTestId('session-value')).toHaveValue('30');

  await page.getByTestId('reset').click();
  await expect(page.getByTestId('reset-confirm')).toBeVisible();
  await expect(page.getByTestId('reset')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId('reset-confirm-no')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('reset-confirm')).toBeHidden();
  await expect(page.getByTestId('reset')).toBeFocused();
  expect((await getState(serviceWorker)).settings.limits.sessionLimitMs).toBe(30 * M);

  await page.getByTestId('reset').click();
  await page.getByTestId('reset-confirm-yes').click();
  await expect(page.getByTestId('form-message')).toHaveText('Reset to defaults. Changes apply right away.');
  expect((await getState(serviceWorker)).settings).toEqual(defaultSettings());
  await expect(page.getByTestId('session-value')).toHaveValue('60');
  await expect(page.getByTestId('cooldown-value')).toHaveValue('60');
  await expect(page.getByTestId('hide-shorts')).toBeChecked();
});

test('Developer panel (dev/e2e builds): set usage and rules diagnostics', async ({ context, extensionId }) => {
  const page = await openOptions(context, extensionId);
  await page.getByTestId('dev-daily-used').fill('120');
  await page.getByTestId('dev-set-usage').click();
  await expect(page.getByTestId('today-used')).toHaveText('2m 00s of 1h 00m');
  await page.getByTestId('dev-rules').click();
  await expect(page.getByTestId('dev-output')).toContainText('"revision"');
  await page.getByTestId('dev-reset-today').click();
  await expect(page.getByTestId('today-used')).toHaveText('0s of 1h 00m');
});

test('switching minutes/seconds after a save converts from the unit the value is really in', async ({
  context,
  extensionId,
}) => {
  const page = await openOptions(context, extensionId);
  await page.getByTestId('session-value').fill('60');
  await page.getByTestId('session-unit').selectOption('sec');
  await expect(page.getByTestId('session-value')).toHaveValue('3600');
  await page.getByTestId('session-value').fill('180');
  await save(page);
  // The saved form shows 3 minutes; switching to seconds must give 180 again (not 3).
  await expect(page.getByTestId('session-unit')).toHaveValue('min');
  await expect(page.getByTestId('session-value')).toHaveValue('3');
  await page.getByTestId('session-unit').selectOption('sec');
  await expect(page.getByTestId('session-value')).toHaveValue('180');
  await page.getByTestId('session-unit').selectOption('min');
  await expect(page.getByTestId('session-value')).toHaveValue('3');
});

test('the production build has no Developer panel', () => {
  test.setTimeout(120_000);
  if (!fs.existsSync(path.join(PROD_DIR, 'options.html'))) execSync('npx wxt build', { stdio: 'ignore' });
  const html = fs.readFileSync(path.join(PROD_DIR, 'options.html'), 'utf8');
  const scripts = [...html.matchAll(/src="\/?([^"]+\.js)"/g)].map((m) => m[1] as string);
  expect(scripts.length).toBeGreaterThan(0);
  const chunks = fs.readdirSync(path.join(PROD_DIR, 'chunks')).map((f) => `chunks/${f}`);
  const styles = fs.readdirSync(path.join(PROD_DIR, 'assets')).map((f) => `assets/${f}`);
  // The panel's stylesheet is imported only by the panel module: production CSS has none of it.
  expect(styles.some((f) => f.includes('dev-panel'))).toBe(false);
  for (const file of ['options.html', ...new Set([...scripts, ...chunks, ...styles])]) {
    const text = fs.readFileSync(path.join(PROD_DIR, file), 'utf8');
    for (const needle of ['dev-panel', 'Developer', 'dev:', '__abrTest', 'abr-dev', 'abr-reset']) {
      expect(text, `${file} contains "${needle}"`).not.toContain(needle);
    }
  }
});
