// Options page: the ONLY place where limits and hiding can be changed. Saving applies at once, even while
// YouTube is blocked (raising a limit unblocks, lowering it below today's usage blocks right away).
// Validation runs here first (instant inline errors); the background validates again and its errors are
// shown inline too. "Today" is kept live by stamped status pushes plus a 5 s `getStatus` poll.
import { browser } from 'wxt/browser';
import type { HideSettings, Settings } from '@/types/settings';
import type { StatusSnapshot } from '@/types/state';
import { parseFlavor } from '@/lib/core/constants';
import { DEFAULT_SETTINGS, defaultSettings } from '@/lib/core/settings';
import { formatDuration } from '@/lib/core/time';
import { blockedView } from '@/lib/shared/blocked-view';
import { createStampGate, isBackgroundPush, sendRequest } from '@/lib/shared/messaging';
import {
  cooldownNote,
  FIELD_LABELS,
  formatThresholds,
  formToSettings,
  HIDE_KEYS,
  LIMIT_KEYS,
  limitsSummary,
  mapValidatorErrors,
  parseLimit,
  parseLimits,
  sameSettings,
  settingsToForm,
  unitsFor,
  type FieldErrors,
  type FieldKey,
  type LimitKey,
  type SettingsForm,
  type TimeUnit,
} from '@/lib/shared/settings-form';
import { ACCESS_WITHHELD_HINT, ACCESS_WITHHELD_TEXT, usedPercent } from '@/lib/shared/status-text';

const FLAVOR = parseFlavor(import.meta.env.MODE);
const POLL_MS = 5_000;
const SAVED_TEXT = 'Saved. Changes apply right away.';
const RESET_TEXT = 'Reset to defaults. Changes apply right away.';

const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector) as T;
const byTestId = <T extends HTMLElement = HTMLElement>(id: string) => $<T>(`[data-testid="${id}"]`);

const form = $<HTMLFormElement>('#settings-form');
const saveButton = byTestId<HTMLButtonElement>('save');
const resetButton = byTestId<HTMLButtonElement>('reset');
const confirmBox = byTestId('reset-confirm');
const message = byTestId('form-message');
const errorSummary = byTestId('error-summary');

const limitInput = (key: LimitKey) => $<HTMLInputElement>(`#${key}`);
const unitSelect = (key: LimitKey) => document.querySelector<HTMLSelectElement>(`select[data-unit-for="${key}"]`);
const thresholdsInput = $<HTMLInputElement>('#thresholds');
const hideInput = (key: keyof HideSettings) => $<HTMLInputElement>(`#hide-${key}`);
const toastInput = $<HTMLInputElement>('#warn-toast');
const notificationInput = $<HTMLInputElement>('#warn-notification');

/** Settings as last loaded or saved (what the background enforces), null before the first status. */
let saved: Settings | null = null;
/** The form has edits that are not saved yet (external changes then do not overwrite it). */
let dirty = false;
let saving = false;
/** Bumped by every save: a poll started before a save must not render its older answer afterwards. */
let generation = 0;

// ---- Form <-> DOM ----

function readForm(): SettingsForm {
  const limits = {} as SettingsForm['limits'];
  for (const key of LIMIT_KEYS) {
    limits[key] = { value: limitInput(key).value, unit: (unitSelect(key)?.value as TimeUnit | undefined) ?? 'min' };
  }
  const hide = {} as HideSettings;
  for (const key of HIDE_KEYS) hide[key] = hideInput(key).checked;
  return {
    limits,
    hide,
    thresholds: thresholdsInput.value,
    inPageToast: toastInput.checked,
    systemNotification: notificationInput.checked,
  };
}

function fillForm(settings: Settings): void {
  const values = settingsToForm(settings, FLAVOR);
  for (const key of LIMIT_KEYS) {
    limitInput(key).value = values.limits[key].value;
    const select = unitSelect(key);
    if (select) {
      select.value = values.limits[key].unit;
      select.dataset.unit = select.value; // the unit the input's value is in now (see addUnitSelects)
    }
    syncInputConstraints(key);
  }
  for (const key of HIDE_KEYS) hideInput(key).checked = values.hide[key];
  thresholdsInput.value = values.thresholds;
  toastInput.checked = values.inPageToast;
  notificationInput.checked = values.systemNotification;
  dirty = false;
  clearErrors();
  updateSummary();
}

/** `min` / `step` hints of a limit input for its current unit (the real check is `parseLimit`). */
function syncInputConstraints(key: LimitKey): void {
  const unit = unitSelect(key)?.value ?? 'min';
  limitInput(key).min = unit === 'sec' ? '5' : '1';
}

function updateSummary(): void {
  const limits = parseLimits(readForm(), FLAVOR);
  const summary = byTestId('limits-summary');
  const note = byTestId('cooldown-note');
  summary.textContent = limits ? limitsSummary(limits) : 'Fix the limits above to see what they mean.';
  const text = limits ? cooldownNote(limits) : null;
  note.hidden = !text;
  note.textContent = text ?? '';
}

// ---- Errors and messages ----

const errorElement = (key: Exclude<FieldKey, 'form'>) => $(`#${key}-error`);
const fieldInput = (key: Exclude<FieldKey, 'form'>) => (key === 'thresholds' ? thresholdsInput : limitInput(key));

function clearFieldError(key: Exclude<FieldKey, 'form'>): void {
  const el = errorElement(key);
  el.hidden = true;
  el.textContent = '';
  fieldInput(key).removeAttribute('aria-invalid');
}

function clearErrors(): void {
  for (const key of [...LIMIT_KEYS, 'thresholds'] as const) clearFieldError(key);
  errorSummary.hidden = true;
  errorSummary.replaceChildren();
}

function setMessage(text: string, kind: 'success' | 'error' | 'info' = 'info'): void {
  message.dataset.kind = kind;
  message.textContent = text;
}

/** Shows errors next to their fields plus a summary with links to them; focuses the first invalid field. */
function showErrors(errors: FieldErrors): void {
  clearErrors();
  const items: HTMLLIElement[] = [];
  let first: HTMLInputElement | null = null;
  for (const key of [...LIMIT_KEYS, 'thresholds'] as const) {
    const text = errors[key];
    if (!text) continue;
    const el = errorElement(key);
    el.textContent = text;
    el.hidden = false;
    const input = fieldInput(key);
    input.setAttribute('aria-invalid', 'true');
    first ??= input;
    const li = document.createElement('li');
    const link = document.createElement('a');
    link.href = `#${input.id}`;
    link.textContent = `${FIELD_LABELS[key]}: ${text}`;
    link.addEventListener('click', (event) => {
      event.preventDefault();
      input.focus();
    });
    li.append(link);
    items.push(li);
  }
  if (errors.form) {
    const li = document.createElement('li');
    li.textContent = errors.form;
    items.push(li);
  }
  const heading = document.createElement('p');
  heading.textContent = 'Nothing was saved. Please fix:';
  const list = document.createElement('ul');
  list.append(...items);
  errorSummary.replaceChildren(heading, list);
  errorSummary.hidden = false;
  setMessage('Not saved.', 'error');
  first?.focus();
}

// ---- Today ----

function renderToday(status: StatusSnapshot): void {
  const view = blockedView(status, status.now);
  const { limits } = status.settings;
  const badge = byTestId('today-badge');
  const withheld = status.siteAccessWithheld;
  badge.dataset.phase = withheld ? 'blocked' : status.phase;
  badge.textContent = view.available && !withheld ? 'Available' : 'Blocked';
  const access = byTestId('today-access');
  access.hidden = !withheld;
  access.textContent = withheld ? `${ACCESS_WITHHELD_TEXT}. ${ACCESS_WITHHELD_HINT}` : '';
  byTestId('today-phase').textContent = view.available
    ? 'YouTube is available. Time counts while a YouTube tab is visible.'
    : `YouTube is blocked until ${view.until} (${view.countdown} left).`;
  const reasons = byTestId('today-reasons');
  reasons.hidden = view.available;
  reasons.replaceChildren(
    ...(view.available ? [] : view.reasons).map(({ text, ends }) => {
      const li = document.createElement('li');
      li.textContent = `${text} (until ${ends})`;
      return li;
    }),
  );
  const percent = usedPercent(status.dailyUsedMs, limits.dailyLimitMs);
  const meter = byTestId('today-meter');
  meter.setAttribute('aria-valuenow', String(percent));
  meter.setAttribute('aria-valuetext', `${percent}% of the daily budget used`);
  meter.toggleAttribute('data-full', percent >= 100);
  (meter.firstElementChild as HTMLElement).style.transform = `scaleX(${percent / 100})`;
  byTestId('today-used').textContent = view.usedToday;
  byTestId('today-left').textContent = formatDuration(status.remaining.dailyMs);
  byTestId('today-session').textContent = `${formatDuration(status.sessionUsedMs)} of ${formatDuration(limits.sessionLimitMs)}`;
  byTestId('today-session-left').textContent = formatDuration(status.remaining.sessionMs);
  byTestId('today-error').hidden = true;
}

function showStatusError(error: unknown): void {
  const el = byTestId('today-error');
  el.hidden = false;
  el.textContent = `Status unavailable (${error instanceof Error ? error.message : String(error)}).`;
}

/** A status from the background: render it; adopt its settings unless the user is editing. */
function acceptStatus(status: StatusSnapshot): void {
  renderToday(status);
  if (saved && sameSettings(saved, status.settings)) return;
  if (saved === null || !dirty) {
    saved = status.settings;
    fillForm(saved);
  } else {
    saved = status.settings;
    setMessage('Settings were changed somewhere else. Saving now replaces them with this form.', 'info');
  }
}

async function poll(): Promise<void> {
  const started = generation;
  try {
    const status = await sendRequest({ type: 'getStatus' });
    if (started !== generation || saving) return;
    // Polls only refresh "Today" (plus the very first fill); settings changes arrive as stamped pushes.
    if (saved === null) acceptStatus(status);
    else renderToday(status);
  } catch (error) {
    if (started === generation) showStatusError(error);
  }
}

// ---- Save / reset ----

async function save(settings: Settings, successText: string): Promise<void> {
  if (saving) return;
  saving = true;
  generation++;
  saveButton.disabled = true;
  resetButton.disabled = true;
  form.setAttribute('aria-busy', 'true');
  setMessage('Saving...');
  try {
    const result = await sendRequest({ type: 'saveSettings', settings });
    if (result.ok) {
      saved = result.status.settings;
      fillForm(saved);
      renderToday(result.status);
      setMessage(successText, 'success');
    } else {
      showErrors(mapValidatorErrors(result.errors));
    }
  } catch (error) {
    showErrors({ form: error instanceof Error ? error.message : String(error) });
  } finally {
    saving = false;
    generation++;
    saveButton.disabled = false;
    resetButton.disabled = false;
    form.removeAttribute('aria-busy');
  }
}

function submit(): void {
  hideConfirm(false);
  const result = formToSettings(readForm(), FLAVOR);
  if (!result.ok) {
    showErrors(result.errors);
    return;
  }
  clearErrors();
  void save(result.settings, SAVED_TEXT);
}

function showConfirm(): void {
  confirmBox.hidden = false;
  resetButton.setAttribute('aria-expanded', 'true');
  byTestId<HTMLButtonElement>('reset-confirm-no').focus();
}

function hideConfirm(restoreFocus: boolean): void {
  if (confirmBox.hidden) return;
  confirmBox.hidden = true;
  resetButton.setAttribute('aria-expanded', 'false');
  if (restoreFocus) resetButton.focus();
}

// ---- Wiring ----

/** Developer builds: a minutes/seconds selector per limit (compiled out of production). */
function addUnitSelects(): void {
  const units = unitsFor(FLAVOR);
  if (units.length < 2) return;
  for (const key of LIMIT_KEYS) {
    const span = document.querySelector(`span[data-unit-for="${key}"]`);
    if (!span) continue;
    const select = document.createElement('select');
    select.dataset.unitFor = key;
    select.dataset.testid = `${key.replace(/LimitMs$|Ms$/, '')}-unit`;
    select.setAttribute('aria-label', `${FIELD_LABELS[key]} unit`);
    for (const unit of units) select.add(new Option(unit === 'min' ? 'minutes' : 'seconds', unit));
    // `data-unit` is the unit the input's value is in. `fillForm` sets it too (a save or a push may
    // change the unit), so a later change converts from the right unit.
    select.dataset.unit = select.value;
    select.addEventListener('change', () => {
      // Convert the value when it is valid in the old unit and exact in the new one.
      const input = limitInput(key);
      const previous = (select.dataset.unit ?? 'min') as TimeUnit;
      const parsed = parseLimit({ value: input.value, unit: previous }, FLAVOR);
      const next = select.value as TimeUnit;
      if (parsed.ok) {
        const factor = next === 'sec' ? 1_000 : 60_000;
        if (parsed.ms % factor === 0) input.value = String(parsed.ms / factor);
      }
      select.dataset.unit = next;
      syncInputConstraints(key);
    });
    span.replaceWith(select);
  }
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  submit();
});
form.addEventListener('input', (event) => {
  dirty = true;
  if (message.dataset.kind === 'success') setMessage('');
  const target = event.target as HTMLElement;
  const key = (target.dataset.unitFor ?? target.id) as Exclude<FieldKey, 'form'>;
  if ((LIMIT_KEYS as readonly string[]).includes(key) || key === 'thresholds') clearFieldError(key);
  updateSummary();
});
form.addEventListener('change', () => updateSummary());

resetButton.addEventListener('click', () => (confirmBox.hidden ? showConfirm() : hideConfirm(true)));
byTestId('reset-confirm-no').addEventListener('click', () => hideConfirm(true));
byTestId('reset-confirm-yes').addEventListener('click', () => {
  hideConfirm(false);
  resetButton.focus();
  void save(defaultSettings(), RESET_TEXT);
});

document.addEventListener('keydown', (event) => {
  if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 's') {
    event.preventDefault();
    submit();
  } else if (event.key === 'Escape' && !confirmBox.hidden) {
    hideConfirm(true);
  }
});

const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
byTestId('shortcut').textContent = `Tip: ${isMac ? 'Cmd+S' : 'Ctrl+S'} saves.`;
$('#reset-confirm-text').textContent =
  `Reset every setting to the defaults? ${limitsSummary(DEFAULT_SETTINGS.limits)} ` +
  `Everything is hidden again and warnings come at ${formatThresholds(DEFAULT_SETTINGS.warnings.thresholdsMs)} min left. ` +
  'This applies right away.';

// Stamped pushes: an older one never overwrites a newer one.
const statusGate = createStampGate();
browser.runtime.onMessage.addListener((msg, sender) => {
  if (sender.id !== browser.runtime.id || !isBackgroundPush(msg) || msg.type !== 'status') return;
  if (statusGate.accept(msg.stamp) && !saving) acceptStatus(msg.status);
});

// Developer builds only: the build-time condition drops the unit selectors and the whole Developer panel
// from the production bundle. The panel module (and its stylesheet) is imported dynamically inside the
// condition, so production does not even emit it (scripts/check-prod-bundle.mjs verifies that).
if (import.meta.env.MODE !== 'production') {
  addUnitSelects();
  void import('./dev-panel').then(({ mountDevPanel }) => mountDevPanel($('#app'), (status) => acceptStatus(status)));
}

updateSummary();
void poll();
setInterval(() => void poll(), POLL_MS);
