// Blocked page: why YouTube is blocked, until when (local time), a live countdown and today's usage.
// Deliberately NO buttons: no "more time", no snooze, no link to the settings. When the countdown reaches
// zero it asks the background (`getStatus` re-evaluates lazily, so a late alarm never keeps anyone
// blocked); once unblocked it offers a link back to where the tab was (`?from=`, YouTube URLs only).
import { browser } from 'wxt/browser';
import type { StatusSnapshot } from '@/types/state';
import { blockedView } from '@/lib/shared/blocked-view';
import { createStampGate, isBackgroundPush, sendRequest } from '@/lib/shared/messaging';
import { returnUrlFromSearch } from '@/lib/shared/urls';

const TICK_MS = 1_000;
/** Regular re-check (pushes normally arrive first; this covers a missed push). */
const POLL_MS = 5_000;

const card = document.querySelector<HTMLElement>('[data-testid="blocked"]') as HTMLElement;
const field = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`) as HTMLElement;

const returnUrl = returnUrlFromSearch(location.search);
if (returnUrl) (field('return-link') as HTMLAnchorElement).href = returnUrl;

let status: StatusSnapshot | null = null;
/** Background time minus page time when `status` arrived (the dev clock may be ahead). */
let skewMs = 0;
let asking = false;

const bgNow = () => Date.now() + skewMs;

function render(): void {
  if (!status) return;
  const view = blockedView(status, bgNow());
  card.dataset.state = view.available ? 'available' : 'blocked';
  field('used').textContent = view.usedToday;
  document.title = view.available ? 'YouTube available - AntiBrainRot' : 'YouTube blocked - AntiBrainRot';
  if (view.available) return;

  const list = field('reasons');
  const items = view.reasons.map(({ text, ends }) => {
    const li = document.createElement('li');
    const strong = document.createElement('strong');
    strong.textContent = text;
    li.append(strong, ` (until ${ends})`);
    return li;
  });
  list.replaceChildren(...items);
  field('until').textContent = view.until;
  field('countdown').textContent = view.countdown;
  if (view.msLeft <= 0) void ask();
}

function accept(next: StatusSnapshot): void {
  status = next;
  skewMs = next.now - Date.now();
  field('error').hidden = true;
  render();
}

async function ask(): Promise<void> {
  if (asking) return;
  asking = true;
  try {
    accept(await sendRequest({ type: 'getStatus' }));
  } catch (error) {
    const el = field('error');
    el.hidden = false;
    el.textContent = `Status unavailable (${error instanceof Error ? error.message : String(error)})`;
  } finally {
    asking = false;
  }
}

// Stamped pushes: an older one never overwrites a newer one.
const gate = createStampGate();
browser.runtime.onMessage.addListener((message, sender) => {
  if (sender.id !== browser.runtime.id || !isBackgroundPush(message) || message.type !== 'status') return;
  if (gate.accept(message.stamp)) accept(message.status);
});

void ask();
setInterval(render, TICK_MS);
setInterval(() => void ask(), POLL_MS);

// Non-production builds only (compiled out of production): `blocked.html#abr-reset` runs the dev reset,
// so a manual test in the real browser can get out of a block without the YouTube dev bridge.
if (import.meta.env.MODE !== 'production') {
  const devReset = () => {
    if (location.hash !== '#abr-reset') return;
    history.replaceState(null, '', location.pathname + location.search);
    void sendRequest({ type: 'dev:reset' }).then(accept);
  };
  addEventListener('hashchange', devReset);
  devReset();
}
