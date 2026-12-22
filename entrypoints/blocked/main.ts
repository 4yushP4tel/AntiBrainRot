// Blocked page: why YouTube is blocked, until when (local time), a live countdown and today's usage.
// Deliberately NO buttons: no "more time", no snooze, no link to the settings. When the countdown reaches
// zero it asks the background (`getStatus` re-evaluates lazily, so a late alarm never keeps anyone
// blocked); once unblocked it offers a link back to where the tab was (`?from=`, YouTube URLs only).
// A tab that lands here while nothing is blocked (the first status says ok: a stale redirect) is sent
// straight back to `?from=` (at most once per `BOUNCE_GUARD_MS`, so a stuck rule cannot loop).
// Inside a frame (any site can frame it: it is web-accessible) it shows a neutral message only and never
// asks for the status or navigates, so the embedding site cannot learn whether YouTube is blocked (e.g. by
// counting load events of a bounce) or read the usage.
import { browser } from 'wxt/browser';
import type { StatusSnapshot } from '@/types/state';
import { blockedView, nextPollMs, shouldBounce } from '@/lib/shared/blocked-view';
import { createStampGate, isBackgroundPush, sendRequest } from '@/lib/shared/messaging';
import { returnUrlFromSearch } from '@/lib/shared/urls';

const TICK_MS = 1_000;

const card = document.querySelector<HTMLElement>('[data-testid="blocked"]') as HTMLElement;
const field = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`) as HTMLElement;

const returnUrl = returnUrlFromSearch(location.search);
if (returnUrl) (field('return-link') as HTMLAnchorElement).href = returnUrl;

/** `sessionStorage` key (per tab) of the last time this page sent the tab back. */
const BOUNCE_KEY = 'abrBounceAt';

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

function lastBounceAt(): number | null {
  try {
    const v = Number(sessionStorage.getItem(BOUNCE_KEY));
    return Number.isFinite(v) && v > 0 ? v : null;
  } catch {
    return null;
  }
}

/** On the first status only: leave at once if nothing is blocked (see `shouldBounce`). */
function bounced(first: StatusSnapshot): boolean {
  if (!shouldBounce(first, returnUrl, lastBounceAt(), Date.now()) || !returnUrl) return false;
  try {
    sessionStorage.setItem(BOUNCE_KEY, String(Date.now()));
  } catch {
    return false; // no loop guard available: stay
  }
  location.replace(returnUrl);
  return true;
}

function accept(next: StatusSnapshot): void {
  if (status === null && bounced(next)) return;
  status = next;
  skewMs = next.now - Date.now();
  field('error').hidden = true;
  render();
}

/** Asks the background for the status; false when that failed. */
async function ask(): Promise<boolean> {
  if (asking) return true;
  asking = true;
  try {
    accept(await sendRequest({ type: 'getStatus' }));
    return true;
  } catch (error) {
    const el = field('error');
    el.hidden = false;
    el.textContent = `Status unavailable (${error instanceof Error ? error.message : String(error)})`;
    return false;
  } finally {
    asking = false;
  }
}

/** Whether this page is framed by another page (a cross-origin `top` still compares fine; fail closed). */
function isFramed(): boolean {
  try {
    return window.top !== window.self;
  } catch {
    return true;
  }
}

const framed = isFramed();

if (framed) {
  card.dataset.state = 'framed';
  const note = document.createElement('p');
  note.dataset.testid = 'framed';
  note.textContent = 'AntiBrainRot';
  card.replaceChildren(note);
  document.title = 'AntiBrainRot';
} else {
  // Stamped pushes: an older one never overwrites a newer one.
  const gate = createStampGate();
  browser.runtime.onMessage.addListener((message, sender) => {
    if (sender.id !== browser.runtime.id || !isBackgroundPush(message) || message.type !== 'status') return;
    if (gate.accept(message.stamp)) accept(message.status);
  });

  // Re-check with a backoff (see `nextPollMs`); `render` asks at once when the countdown reaches zero.
  const poll = async () => {
    const ok = await ask();
    setTimeout(() => void poll(), nextPollMs(ok && status ? blockedView(status, bgNow()) : null));
  };
  void poll();
  setInterval(render, TICK_MS);
}

// Non-production builds only (compiled out of production): `blocked.html#abr-reset` runs the dev reset,
// so a manual test in the real browser can get out of a block without the YouTube dev bridge.
if (import.meta.env.MODE !== 'production' && !framed) {
  const devReset = () => {
    if (location.hash !== '#abr-reset') return;
    history.replaceState(null, '', location.pathname + location.search);
    void sendRequest({ type: 'dev:reset' }).then(accept);
  };
  addEventListener('hashchange', devReset);
  devReset();
}
