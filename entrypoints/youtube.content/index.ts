import './hide.css';
import { defineContentScript } from '#imports';
import { browser } from 'wxt/browser';
import type { HideSettings } from '@/types/settings';
import type { BlockAck, PushStamp, TabPong } from '@/types/messages';
import type { StatusSnapshot } from '@/types/state';
import { parseFlavor, timingFor } from '@/lib/core/constants';
import { DEFAULT_SETTINGS, readHideSettings } from '@/lib/core/settings';
import { startBlocker } from '@/lib/content/block';
import { startDevBridge } from '@/lib/content/dev-bridge';
import { applyHideFlags, getHideSettings, OFF_ATTR, onHideSettingsChanged } from '@/lib/content/flags';
import { startHeartbeat } from '@/lib/content/heartbeat';
import { startShortsRedirect } from '@/lib/content/shorts';
import { createToaster, isToastPayload } from '@/lib/content/toast';
import { createStampGate, isBackgroundPush, sendRequest } from '@/lib/shared/messaging';

// Same lists as YOUTUBE_TAB_PATTERNS / EXEMPT_TAB_PATTERNS in lib/shared/urls.ts (written out: the build reads
// them statically). Top frame only (no allFrames): a youtube-nocookie.com player opened as its own tab is
// counted and blocked like YouTube; embeds inside other sites never run this script.
export default defineContentScript({
  matches: ['*://*.youtube.com/*', '*://*.youtube-nocookie.com/*'],
  excludeMatches: ['*://accounts.youtube.com/*'],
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

    // Blocking: a `block` push, or any status (push or heartbeat reply, including the first beat at start
    // and the one on `pageshow`) that says blocked, pauses every video and leaves for the blocked page.
    // Status data is stamped like the config, so a late "blocked" never wins over a newer "ok". A PUSH is
    // only acted on after a fresh `getStatus` confirms the block (a queued push can arrive after the block
    // was lifted); this tab's own requests (heartbeat reply, getStatus) are already fresh.
    const blocker = startBlocker({ blockedUrl: browser.runtime.getURL('/blocked.html') });
    const statusGate = createStampGate();
    /**
     * Status from a push (stamped: only a newer one counts) or from this tab's own request (heartbeat
     * reply / getStatus: always current, so a "blocked" answer always blocks, whatever the gate saw).
     */
    const confirmBlock = () =>
      void sendRequest({ type: 'getStatus' })
        .then((fresh) => {
          if (fresh?.phase === 'blocked') blocker.block();
        })
        .catch(() => undefined); // no answer: the background's own sweep handles a tab still here
    const applyStatus = (status: StatusSnapshot | undefined, stamp: PushStamp | null) => {
      if (stamp !== null && !statusGate.accept(stamp)) return; // a push older than one already applied
      if (status?.phase !== 'blocked') return;
      if (stamp === null) blocker.block();
      else confirmBlock();
    };
    // Its own check at start and when the page comes back from the back/forward cache, independent of the
    // heartbeat (which may be delayed by a restarting worker).
    const checkBlocked = () =>
      void sendRequest({ type: 'getStatus' })
        .then((status) => applyStatus(status, null))
        .catch(() => undefined);
    const onPageShow = (event: Event) => {
      if (event.isTrusted) checkBlocked();
    };
    window.addEventListener('pageshow', onPageShow, { capture: true });
    checkBlocked();
    const toaster = createToaster();

    // Messages from the background: liveness ping (lib/background/tabs.ts; an orphaned script cannot
    // answer), block (answered, so the background knows this tab leaves by itself), status, warning.
    type Reply = TabPong | BlockAck;
    const onMessage = (message: unknown, sender: { id?: string }, sendResponse: (r: Reply) => void) => {
      if (sender.id !== browser.runtime.id) return;
      if ((message as { type?: unknown } | null)?.type === 'abr-ping') {
        sendResponse({ ok: true });
        return;
      }
      if (!isBackgroundPush(message)) return;
      switch (message.type) {
        case 'block': {
          // A block push older than a status already applied is stale (e.g. limits were raised meanwhile).
          // A current one is acknowledged at once (this tab handles it, so the background leaves it alone)
          // and acted on once a fresh check confirms it.
          const leaving = statusGate.accept(message.stamp) || blocker.blocked;
          if (leaving) confirmBlock();
          sendResponse({ blocked: leaving });
          return;
        }
        case 'status':
          applyStatus(message.status, message.stamp);
          return;
        case 'warning':
          if (isToastPayload(message.toast)) toaster.show(message.toast);
          return;
      }
    };
    browser.runtime.onMessage.addListener(onMessage);

    const heartbeat = startHeartbeat({
      send: (request) => sendRequest(request),
      heartbeatMs: timingFor(parseFlavor(import.meta.env.MODE)).heartbeatMs,
      onResponse: (response) => {
        applyStamped(readHideSettings(response.config), response.stamp);
        statusGate.accept(response.stamp);
        applyStatus(response.status, null); // the answer to this tab's own beat: always current
      },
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
      blocker.stop();
      toaster.dismiss();
      window.removeEventListener('pageshow', onPageShow, { capture: true });
      try {
        browser.runtime.onMessage.removeListener(onMessage);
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
