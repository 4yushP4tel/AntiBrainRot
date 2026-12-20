import './hide.css';
import { defineContentScript } from '#imports';
import type { HideSettings } from '@/types/settings';
import { DEFAULT_SETTINGS } from '@/lib/core/settings';
import { applyHideFlags, getHideSettings, OFF_ATTR, onHideSettingsChanged } from '@/lib/content/flags';
import { startShortsRedirect } from '@/lib/content/shorts';

export default defineContentScript({
  matches: ['*://*.youtube.com/*'],
  runAt: 'document_start',
  main() {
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

    let changed = false;
    onHideSettingsChanged((next) => {
      changed = true;
      apply(next);
    });
    // A change event that arrived first is newer than this initial read.
    void getHideSettings().then((initial) => {
      if (!changed) apply(initial);
    });
  },
});
