import { defineBackground } from '#imports';
import { browser } from 'wxt/browser';
import { SETTINGS_STORAGE_KEY } from '@/lib/core/settings';
import { BLOCKED_PAGE_PATH, syncRules } from '@/lib/background/blocking';
import { scheduleWake, WAKE_ALARM } from '@/lib/background/alarms';
import { FLAVOR } from '@/lib/background/clock';
import { createController } from '@/lib/background/controller';
import { createDevHandler, createTestHook, type DevDeps } from '@/lib/background/dev';
import {
  blockOpenTabs,
  chromeEnforceApi,
  createTabEvictor,
  guardNavigation,
  redirectRemainingTabs,
  SWEEP_DELAY_MS,
  type BlockPush,
} from '@/lib/background/enforce';
import { createAccessNotice, siteAccessGranted } from '@/lib/background/access';
import { createPushQueue, notificationPermissionLevel, showWarningNotification } from '@/lib/background/notify';
import { isBlockableUrl } from '@/lib/shared/urls';
import { createRouter, type DevHandler, type MessageSender } from '@/lib/background/router';
import { createStore, restrictStorageToTrustedContexts } from '@/lib/background/store';
import { reviveOrphanedTabs, reviveOrphanedTabsOnce } from '@/lib/background/tabs';

const OPTIONS_PATH = '/options.html';

export default defineBackground({
  type: 'module',
  main() {
    const store = createStore({ flavor: FLAVOR });
    const pushes = createPushQueue();
    const blockedUrl = browser.runtime.getURL(BLOCKED_PAGE_PATH);
    const isBlocked = async () => (await controller.getStatus()).phase === 'blocked';
    const tabGone = (tabId: number) =>
      controller.tabGone(tabId).catch((error: unknown) => console.error('[abr] tab-gone failed', error));

    // Transition to blocked: block push (content scripts pause + leave), tabs.update for the rest, then a
    // sweep for any page that did not leave. Tabs that left YouTube stop counting at once.
    const enforceBlock = (push: BlockPush) =>
      pushes.run(async () => {
        const { acked, redirected } = await blockOpenTabs(push, blockedUrl, isBlocked);
        for (const id of [...acked, ...redirected]) void tabGone(id);
        setTimeout(() => {
          void redirectRemainingTabs(blockedUrl, isBlocked).catch((error: unknown) =>
            console.error('[abr] block sweep failed', error),
          );
        }, SWEEP_DELAY_MS);
        return acked.length + redirected.length;
      }, 0);

    const accessNotice = createAccessNotice();
    const evictor = createTabEvictor(blockedUrl);
    /**
     * Any message from a top-level YouTube page while blocked means that page did not leave (a page script
     * cancelled the navigation, or "Leave site?" was answered with Stay): move and mute it from here.
     */
    const evictIfBlocked = (sender: MessageSender) => {
      const tabId = sender.tab?.id;
      if (typeof tabId !== 'number' || sender.frameId !== 0 || !isBlockableUrl(sender.url)) return;
      void isBlocked()
        .then((blocked) => (blocked ? evictor.evict(tabId, sender.url) : false))
        .then((moved) => {
          if (moved) void tabGone(tabId);
        })
        .catch((error: unknown) => console.error('[abr] evict failed', error));
    };
    const controller = createController({
      store,
      flavor: FLAVOR,
      blockedUrl,
      syncRules,
      scheduleWake: (when) => scheduleWake(when),
      pushToTabs: (push) => pushes.toTabs(push),
      pushToPages: (push) => pushes.toPages(push),
      enforceBlock,
      showNotification: (toast) => showWarningNotification(toast),
      siteAccess: () => siteAccessGranted(),
      onAccessWithheld: () => accessNotice.withheld(),
      onAccessRestored: () => accessNotice.restored(),
      onUnblock: () => evictor.unblocked(),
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
        dynamicRules: () => browser.declarativeNetRequest.getDynamicRules(),
        notificationPermission: () => notificationPermissionLevel(),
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
      void route(message, sender as MessageSender).then((reply) => {
        sendResponse(reply);
        evictIfBlocked(sender as MessageSender);
      });
      return true;
    });
    browser.alarms.onAlarm.addListener((alarm) => {
      if (alarm.name === WAKE_ALARM) evaluate('alarm');
    });
    // YouTube tabs left without a live content script (install/update/reload/re-enable) are reloaded once,
    // but only AFTER an evaluation has brought the DNR rules up to date: dynamic rules survive a reload,
    // so a block that expired while the extension was being reloaded can still have its redirect rule
    // installed, and reloading a tab before that rule is removed sent it to the blocked page.
    const revive = (trigger: string) =>
      void controller
        .evaluateAndApply(trigger)
        .catch((error: unknown) => console.error(`[abr] ${trigger} failed`, error))
        .then(() => reviveOrphanedTabsOnce())
        .then((reloaded) => {
          if (reloaded?.length) console.log(`[abr] reloaded ${reloaded.length} orphaned YouTube tab(s) (${trigger})`);
        })
        .catch((error: unknown) => console.error('[abr] tab revive failed', error));
    browser.runtime.onInstalled.addListener(({ reason }) => {
      if (reason === 'install' || reason === 'update') revive('installed');
      else evaluate('installed');
    });
    browser.runtime.onStartup.addListener(() => evaluate('startup'));
    // Site access granted or withheld in Chrome's menu: fail closed (block rule) or lift it at once.
    browser.permissions.onAdded.addListener(() => evaluate('permissions-added'));
    browser.permissions.onRemoved.addListener(() => evaluate('permissions-removed'));
    // Fallback for navigations DNR does not catch (bfcache, YouTube's service worker, SPA navigations).
    browser.tabs.onUpdated.addListener((tabId, changeInfo) => {
      if (!changeInfo.url) return;
      if (changeInfo.url.startsWith(blockedUrl)) void evictor.left(tabId); // arrived: unmute if we muted it
      void guardNavigation(tabId, changeInfo.url, {
        isBlocked,
        blockedUrl,
        updateTab: chromeEnforceApi.updateTab,
        tabGone,
      }).catch((error: unknown) => console.error('[abr] navigation guard failed', error));
    });
    browser.tabs.onRemoved.addListener((tabId) => {
      void evictor.left(tabId);
      void controller.tabGone(tabId).catch((error: unknown) => console.error('[abr] tab-removed failed', error));
    });
    // Settings written by this worker (saveSettings) or by hand/tests: re-apply and push the new config.
    browser.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && SETTINGS_STORAGE_KEY in changes) evaluate('settings-changed');
    });

    void restrictStorageToTrustedContexts().then((result) => {
      console.log(`[abr] background started (mode: ${FLAVOR}, storage access level: ${result})`);
    });
    // Every service-worker start (cheap and idempotent): DNR rules, wake alarm, pushes; then the revive.
    revive('worker-start');
  },
});
