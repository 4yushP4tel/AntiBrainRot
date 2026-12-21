// Developer panel of the options page. Non-production builds only: `main.ts` calls `mountDevPanel` behind
// `import.meta.env.MODE !== 'production'`, so this module is dropped from the production bundle
// (scripts/check-prod-bundle.mjs fails the build if any dev command name leaks).
import './dev-panel.css';
import type { StatusSnapshot } from '@/types/state';
import { sendRequest } from '@/lib/shared/messaging';

const S = 1_000;

/** `document.createElement(tag)` with plain string properties (`textContent`, `className`, `type`...) and children. */
function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, string> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  Object.assign(node as HTMLElement, props);
  node.append(...children);
  return node;
}

function numberField(label: string, testId: string, value: string): { wrap: HTMLLabelElement; input: HTMLInputElement } {
  const input = el('input', { type: 'number', min: '0', step: '1', value });
  input.dataset.testid = testId;
  return { wrap: el('label', {}, label, input), input };
}

function button(text: string, testId: string): HTMLButtonElement {
  const b = el('button', { type: 'button', className: 'btn secondary', textContent: text });
  b.dataset.testid = testId;
  return b;
}

/** Appends the Developer panel to `host`; `onStatus` gets the status every command answers with. */
export function mountDevPanel(host: HTMLElement, onStatus: (status: StatusSnapshot) => void): void {
  const output = el('pre', { textContent: 'Results of the commands appear here.' });
  output.dataset.testid = 'dev-output';
  output.setAttribute('aria-live', 'polite');

  const show = (label: string, value: unknown) => {
    output.textContent = `${label}\n${JSON.stringify(value, null, 2)}`;
  };
  const run = (label: string, command: () => Promise<unknown>, isStatus = true) => async () => {
    try {
      const value = await command();
      if (isStatus) onStatus(value as StatusSnapshot);
      show(`${label}: ok`, value);
    } catch (error) {
      output.textContent = `${label} failed: ${error instanceof Error ? error.message : String(error)}`;
    }
  };

  const daily = numberField('Used today (seconds)', 'dev-daily-used', '0');
  const session = numberField('Used this session (seconds)', 'dev-session-used', '0');
  const setUsage = button('Set usage', 'dev-set-usage');
  setUsage.addEventListener(
    'click',
    run('Set usage', () =>
      sendRequest({
        type: 'dev:setUsage',
        dailyUsedMs: Math.max(0, Number(daily.input.value) || 0) * S,
        sessionUsedMs: Math.max(0, Number(session.input.value) || 0) * S,
      }),
    ),
  );

  const advance = numberField('Advance clock by (seconds)', 'dev-advance-seconds', '60');
  const advanceButton = button('Advance clock', 'dev-advance');
  advanceButton.addEventListener(
    'click',
    run('Advance clock', () => sendRequest({ type: 'dev:advanceClock', ms: (Number(advance.input.value) || 0) * S })),
  );

  const fire = button('Fire alarms', 'dev-fire-alarms');
  fire.addEventListener('click', run('Fire alarms', () => sendRequest({ type: 'dev:fireAlarms' })));
  const resetToday = button('Reset today (usage to 0)', 'dev-reset-today');
  resetToday.addEventListener('click', run('Reset today', () => sendRequest({ type: 'dev:setUsage', dailyUsedMs: 0, sessionUsedMs: 0 })));
  const resetAll = button('Reset everything (defaults, clock)', 'dev-reset-all');
  resetAll.addEventListener('click', run('Reset everything', () => sendRequest({ type: 'dev:reset' })));
  const rules = button('Show rules and diagnostics', 'dev-rules');
  rules.addEventListener('click', run('Rules', () => sendRequest({ type: 'dev:rules' }), false));
  const reload = button('Reload extension', 'dev-reload');
  reload.addEventListener('click', run('Reload extension (this page loses its connection; refresh it)', () => sendRequest({ type: 'dev:reload' }), false));

  const section = el(
    'section',
    { className: 'card dev-panel' },
    el('h2', { id: 'dev-h', textContent: 'Developer' }),
    el('p', { className: 'hint', textContent: 'Development and test builds only. Not part of the production extension.' }),
    el('div', { className: 'dev-row' }, daily.wrap, session.wrap, setUsage),
    el('div', { className: 'dev-row' }, advance.wrap, advanceButton),
    el('div', { className: 'dev-row' }, fire, resetToday, resetAll, rules, reload),
    output,
  );
  section.dataset.testid = 'dev-panel';
  section.setAttribute('aria-labelledby', 'dev-h');
  host.append(section);
}
