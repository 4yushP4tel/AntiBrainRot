import { defineBackground } from '#imports';
import { browser } from 'wxt/browser';
import { parseFlavor } from '@/lib/core/constants';
import { SETTINGS_STORAGE_KEY } from '@/lib/core/settings';
import { syncRules } from '@/lib/background/blocking';
import { readStoredHideSettings } from '@/lib/shared/settings-storage';

const flavor = parseFlavor(import.meta.env.MODE);

/** Step 3: keeps the Shorts redirect rule in sync with the settings. Step 4/5 fold this into evaluateAndApply. */
async function syncDnr(trigger: string): Promise<void> {
  try {
    const hide = await readStoredHideSettings();
    await syncRules({ blocked: false, hideShorts: hide.shorts });
  } catch (error) {
    console.error(`[abr] DNR sync failed (${trigger})`, error);
  }
}

export default defineBackground({
  type: 'module',
  main() {
    console.log(`[abr] background started (mode: ${flavor}, id: ${browser.runtime.id})`);
    // Listeners are registered synchronously at top level so they wake the service worker.
    browser.runtime.onInstalled.addListener(() => void syncDnr('installed'));
    browser.runtime.onStartup.addListener(() => void syncDnr('startup'));
    browser.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && SETTINGS_STORAGE_KEY in changes) void syncDnr('settings');
    });
    // Every service-worker start (cheap and idempotent).
    void syncDnr('worker-start');
  },
});
