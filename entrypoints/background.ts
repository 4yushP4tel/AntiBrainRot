import { defineBackground } from '#imports';
import { browser } from 'wxt/browser';
import { SETTINGS_STORAGE_KEY } from '@/lib/core/settings';
import { syncRules } from '@/lib/background/blocking';
import { scheduleWake, WAKE_ALARM } from '@/lib/background/alarms';
import { FLAVOR } from '@/lib/background/clock';
import { createController } from '@/lib/background/controller';
import { createDevHandler, createTestHook, type DevDeps } from '@/lib/background/dev';
import { createPushQueue } from '@/lib/background/notify';
import { createRouter, type DevHandler, type MessageSender } from '@/lib/background/router';
import { createStore, restrictStorageToTrustedContexts } from '@/lib/background/store';
import { reviveOrphanedTabs, reviveOrphanedTabsOnce } from '@/lib/background/tabs';

const OPTIONS_PATH = '/options.html';

export default defineBackground({
  type: 'module',
  main() {
    const store = createStore({ flavor: FLAVOR });
    const pushes = createPushQueue();
    const controller = createController({
      store,
      flavor: FLAVOR,
      blockedUrl: browser.runtime.getURL('/blocked.html'),
      syncRules,
      scheduleWake: (when) => scheduleWake(when),
      pushToTabs: (push) => pushes.toTabs(push),
      pushToPages: (push) => pushes.toPages(push),
    });

    // Dev commands and the `__abrTest` hook exist only in non-production builds. The condition is a
    // build-time constant, so the dev module is dropped from the production bundle.
    let dev: DevHandler | undefined;
    if (import.meta.env.MODE !== 'production') {
      const devDeps: DevDeps = {
        controller,
        store,
        flavor: FLAVOR,
        wakeAlarmAt: async () => (await browser.alarms.get(WAKE_ALARM))?.scheduledTime ?? null,
        reload: () => browser.runtime.reload(),
        reviveTabs: () => reviveOrphanedTabs(),
      };
      dev = createDevHandler(devDeps);
      globalThis.__abrTest = createTestHook(devDeps, dev);
    }

    const route = createRouter({
      extensionId: browser.runtime.id,
      optionsPath: OPTIONS_PATH,
      handlers: {
        heartbeat: (request, tabId) => controller.heartbeat(tabId, request.visible, request.reason),
        getContentConfig: () => controller.getContentConfig(),
        getStatus: () => controller.getStatus(),
        saveSettings: (settings) => controller.saveSettings(settings),
      },
      dev,
    });

    const evaluate = (trigger: string) =>
      void controller.evaluateAndApply(trigger).catch((error: unknown) => console.error(`[abr] ${trigger} failed`, error));

    // Listeners are registered synchronously at top level so events wake the service worker.
    browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
      void route(message, sender as MessageSender).then(sendResponse);
      return true;
    });
    browser.alarms.onAlarm.addListener((alarm) => {
      if (alarm.name === WAKE_ALARM) evaluate('alarm');
    });
    // YouTube tabs left without a live content script (install/update/reload/re-enable) are reloaded once.
    const revive = (trigger: string) =>
      void reviveOrphanedTabsOnce()
        .then((reloaded) => {
          if (reloaded?.length) console.log(`[abr] reloaded ${reloaded.length} orphaned YouTube tab(s) (${trigger})`);
        })
        .catch((error: unknown) => console.error('[abr] tab revive failed', error));
    browser.runtime.onInstalled.addListener(({ reason }) => {
      evaluate('installed');
      if (reason === 'install' || reason === 'update') revive('installed');
    });
    browser.runtime.onStartup.addListener(() => evaluate('startup'));
    browser.tabs.onRemoved.addListener((tabId) => {
      void controller.tabGone(tabId).catch((error: unknown) => console.error('[abr] tab-removed failed', error));
    });
    // Settings written by this worker (saveSettings) or by hand/tests: re-apply and push the new config.
    browser.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && SETTINGS_STORAGE_KEY in changes) evaluate('settings-changed');
    });

    void restrictStorageToTrustedContexts().then((result) => {
      console.log(`[abr] background started (mode: ${FLAVOR}, storage access level: ${result})`);
    });
    // Every service-worker start (cheap and idempotent): DNR rules, wake alarm, pushes.
    evaluate('worker-start');
    revive('worker-start');
  },
});
