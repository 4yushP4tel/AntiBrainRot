import './hide.css';
import { defineContentScript } from '#imports';
import { browser } from 'wxt/browser';
import type { HideSettings } from '@/types/settings';
import type { PushStamp, TabPong } from '@/types/messages';
import { parseFlavor, timingFor } from '@/lib/core/constants';
import { DEFAULT_SETTINGS, readHideSettings } from '@/lib/core/settings';
import { startDevBridge } from '@/lib/content/dev-bridge';
import { applyHideFlags, getHideSettings, OFF_ATTR, onHideSettingsChanged } from '@/lib/content/flags';
import { startHeartbeat } from '@/lib/content/heartbeat';
import { startShortsRedirect } from '@/lib/content/shorts';
import { createStampGate, sendRequest } from '@/lib/shared/messaging';

export default defineContentScript({
  matches: ['*://*.youtube.com/*'],
  runAt: 'document_start',
  main(ctx) {
    // Fail closed: until the real settings arrive everything stays hidden (hide.css default, no tokens).
    let hide: HideSettings = { ...DEFAULT_SETTINGS.hide };
    const root = document.documentElement;

    // The CSS fails closed on its own; the Shorts redirect (a navigation) waits for the real settings so an
    // allowed Short is never redirected. Full page loads are redirected by DNR before this script even runs.
    let settingsKnown = false;

    const apply = (next: HideSettings) => {
      hide = next;
      settingsKnown = true;
      applyHideFlags(hide, root);
      shorts.check();
    };

    const shorts = startShortsRedirect({ isEnabled: () => settingsKnown && hide.shorts });

    // Keep the attribute ours: if the page removes or rewrites it, put the right value back.
    const observer = new MutationObserver(() => applyHideFlags(hide, root));
    observer.observe(root, { attributes: true, attributeFilter: [OFF_ATTR] });

    // Settings come from the background only: an initial request, `config` pushes and every heartbeat
    // reply. Pushes and replies are stamped; anything older than what was applied is dropped.
    const configGate = createStampGate();
    const applyStamped = (next: HideSettings, stamp: PushStamp) => {
      if (configGate.accept(stamp)) apply(next);
    };
    const unsubscribe = onHideSettingsChanged(applyStamped);
    // The (unstamped) initial read only applies if nothing stamped arrived first.
    void getHideSettings().then((initial) => {
      if (!configGate.seen) apply(initial);
    });

    // Liveness ping from the background (lib/background/tabs.ts): an orphaned script cannot answer.
    const onPing = (message: unknown, sender: { id?: string }, sendResponse: (r: TabPong) => void) => {
      if (sender.id === browser.runtime.id && (message as { type?: unknown } | null)?.type === 'abr-ping') {
        sendResponse({ ok: true });
      }
    };
    browser.runtime.onMessage.addListener(onPing);

    const heartbeat = startHeartbeat({
      send: (request) => sendRequest(request),
      heartbeatMs: timingFor(parseFlavor(import.meta.env.MODE)).heartbeatMs,
      onResponse: (response) => applyStamped(readHideSettings(response.config), response.stamp),
      onInvalidated: () => shutdown(),
    });

    let stopBridge = () => {};
    // Non-production only (compiled out of the production bundle).
    if (import.meta.env.MODE !== 'production') {
      stopBridge = startDevBridge({ send: (request) => sendRequest(request) });
    }

    let down = false;
    function shutdown(): void {
      if (down) return;
      down = true;
      heartbeat.stop();
      shorts.stop();
      observer.disconnect();
      unsubscribe();
      stopBridge();
      try {
        browser.runtime.onMessage.removeListener(onPing);
      } catch {
        // The runtime is already gone.
      }
    }

    // WXT invalidates `ctx` on a "newer content script started" DOM event that the PAGE can forge (no
    // isTrusted check), so it must not be able to stop us: only shut down when the extension context is
    // really gone (an orphaned script has no runtime id). Otherwise the heartbeat notices invalidation itself.
    ctx.onInvalidated(() => {
      if (browser.runtime?.id) return;
      shutdown();
    });
  },
});
