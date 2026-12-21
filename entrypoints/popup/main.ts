// Popup: read-only status (no inputs; limits are changed on the options page only) and a button that
// opens the options page.
import { browser } from 'wxt/browser';
import type { StatusSnapshot } from '@/types/state';
import { formatDuration } from '@/lib/core/time';
import { endClock } from '@/lib/shared/blocked-view';
import { blockReasonLines, usedPercent } from '@/lib/shared/status-text';
import { createStampGate, isBackgroundPush, sendRequest } from '@/lib/shared/messaging';

const REFRESH_MS = 1_000;

const field = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

function render(status: StatusSnapshot): void {
  const phase = field('phase');
  const block = status.phase === 'blocked' ? status.block : null;
  if (phase) {
    phase.dataset.phase = status.phase;
    phase.textContent = block ? `Blocked until ${endClock(block.until, status.now)}` : 'Counting while a YouTube tab is visible';
  }
  const reason = field('reason');
  if (reason) {
    reason.hidden = !block;
    reason.textContent = block ? blockReasonLines(block).join('. ') : '';
  }
  const { limits } = status.settings;
  const set = (id: string, text: string) => {
    const el = field(id);
    if (el) el.textContent = text;
  };
  set('daily-used', `${formatDuration(status.dailyUsedMs)} of ${formatDuration(limits.dailyLimitMs)}`);
  set('daily-left', formatDuration(status.remaining.dailyMs));
  const percent = usedPercent(status.dailyUsedMs, limits.dailyLimitMs);
  const meter = field('daily-meter');
  if (meter) {
    meter.setAttribute('aria-valuenow', String(percent));
    meter.setAttribute('aria-valuetext', `${percent}% of the daily budget used`);
    meter.toggleAttribute('data-full', percent >= 100);
    (meter.firstElementChild as HTMLElement).style.transform = `scaleX(${percent / 100})`;
  }
  set('session-left', formatDuration(status.remaining.sessionMs));
}

async function refresh(): Promise<void> {
  try {
    render(await sendRequest({ type: 'getStatus' }));
  } catch (error) {
    const phase = field('phase');
    if (phase) phase.textContent = `Status unavailable (${error instanceof Error ? error.message : String(error)})`;
  }
}

// Pushes are stamped: a late, older one never overwrites a newer one. (Polls always read the current status.)
const statusGate = createStampGate();
browser.runtime.onMessage.addListener((message, sender) => {
  if (sender.id !== browser.runtime.id || !isBackgroundPush(message) || message.type !== 'status') return;
  if (statusGate.accept(message.stamp)) render(message.status);
});
field('open-settings')?.addEventListener('click', () => {
  void browser.runtime.openOptionsPage().catch((error: unknown) => {
    const phase = field('phase');
    if (phase) phase.textContent = `Could not open the settings (${error instanceof Error ? error.message : String(error)})`;
  });
});

void refresh();
setInterval(() => void refresh(), REFRESH_MS);
