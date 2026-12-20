import './hide.css';
import { defineContentScript } from '#imports';
import type { HideSettings } from '@/types/settings';
import { parseFlavor, timingFor } from '@/lib/core/constants';
import { DEFAULT_SETTINGS, readHideSettings } from '@/lib/core/settings';
import { startDevBridge } from '@/lib/content/dev-bridge';
import { applyHideFlags, getHideSettings, OFF_ATTR, onHideSettingsChanged } from '@/lib/content/flags';
import { startHeartbeat } from '@/lib/content/heartbeat';
import { startShortsRedirect } from '@/lib/content/shorts';
import { sendRequest } from '@/lib/shared/messaging';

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
    new MutationObserver(() => applyHideFlags(hide, root)).observe(root, {
      attributes: true,
      attributeFilter: [OFF_ATTR],
    });

    // Settings come from the background only: an initial request, `config` pushes and every heartbeat reply.
    let pushed = false;
    const unsubscribe = onHideSettingsChanged((next) => {
      pushed = true;
      apply(next);
    });
    // A push that arrived first is newer than this initial read.
    void getHideSettings().then((initial) => {
      if (!pushed) apply(initial);
    });

    const heartbeat = startHeartbeat({
      send: (request) => sendRequest(request),
      heartbeatMs: timingFor(parseFlavor(import.meta.env.MODE)).heartbeatMs,
      onResponse: (response) => apply(readHideSettings(response.config)),
      onInvalidated: () => {
        shorts.stop();
        unsubscribe();
      },
    });
    ctx.onInvalidated(() => {
      heartbeat.stop();
      shorts.stop();
    });

    // Non-production only (compiled out of the production bundle).
    if (import.meta.env.MODE !== 'production') {
      const stopBridge = startDevBridge({ send: (request) => sendRequest(request) });
      ctx.onInvalidated(stopBridge);
    }
  },
});
