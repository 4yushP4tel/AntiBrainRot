// After the extension is installed, updated, reloaded or re-enabled, YouTube tabs that were already open
// either have no content script or an orphaned one (its extension context is gone), and YouTube is a
// single-page app that may never reload by itself, so those tabs would never be counted. Once per browser
// session of this extension version, the background pings every loaded YouTube tab and reloads the ones
// that cannot answer. Tabs that answer are left alone; no `tabs` permission is needed.
// A tab the user is looking at (the selected tab of its window) or listening to (audible) is never
// reloaded, so an update does not interrupt a video: it is counted again after its next full page load
// (reload it, or open YouTube in a new tab). This undercounts on purpose rather than cut a video off.
import { browser } from 'wxt/browser';
import type { TabPing } from '@/types/messages';
import { chromeNotifyApi, youTubeTabs, type NotifyApi } from './notify';

/** `chrome.storage.session` key: cleared by Chrome whenever the extension is reloaded, updated or disabled. */
export const TABS_CHECKED_KEY = 'abrTabsChecked';

export const PING: TabPing = Object.freeze({ type: 'abr-ping' });

export interface ReviveApi extends Pick<NotifyApi, 'queryTabs' | 'sendToTab'> {
  reloadTab(tabId: number): Promise<void>;
}

export const chromeReviveApi: ReviveApi = {
  queryTabs: chromeNotifyApi.queryTabs,
  sendToTab: chromeNotifyApi.sendToTab,
  reloadTab: (tabId) => browser.tabs.reload(tabId),
};

/**
 * Reloads every fully loaded, non-discarded YouTube tab whose content script does not answer a ping,
 * unless it is the selected tab of its window or audible (see the top of this file).
 * (A tab still loading gets a fresh content script anyway; a discarded tab loads one when it is used.)
 * Resolves with the ids of the reloaded tabs.
 */
export async function reviveOrphanedTabs(api: ReviveApi = chromeReviveApi): Promise<number[]> {
  const tabs = (await youTubeTabs(api)).filter(
    (t): t is { id: number } =>
      typeof t.id === 'number' &&
      t.status === 'complete' &&
      t.discarded !== true &&
      t.active !== true &&
      t.audible !== true,
  );
  const results = await Promise.all(
    tabs.map(async ({ id }) => {
      try {
        await api.sendToTab(id, PING);
        return null; // a receiver exists
      } catch {
        try {
          await api.reloadTab(id);
          return id;
        } catch {
          return null; // tab closed meanwhile
        }
      }
    }),
  );
  return results.filter((id): id is number => id !== null);
}

export interface SessionAreaLike {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

/** Runs `reviveOrphanedTabs` once per extension session (flag in `storage.session`). */
export async function reviveOrphanedTabsOnce(
  session: SessionAreaLike = browser.storage.session,
  api: ReviveApi = chromeReviveApi,
): Promise<number[] | null> {
  if ((await session.get(TABS_CHECKED_KEY))[TABS_CHECKED_KEY] === true) return null;
  await session.set({ [TABS_CHECKED_KEY]: true });
  return reviveOrphanedTabs(api);
}
