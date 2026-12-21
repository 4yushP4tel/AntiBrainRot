// Background → content scripts / extension pages pushes. A tab without our content script (or no open
// extension page) simply rejects, which is expected and ignored.
//
// Pushes go through one promise queue (each push is fully sent before the next starts) and carry a
// `PushStamp`, so receivers can also drop anything older than what they already applied.
//
// `tabs.query({ url })` works without the `tabs` permission for URLs the extension has host
// permissions for (verified in tests/e2e/accounting.spec.ts), so no extra permission is needed.
import { browser } from 'wxt/browser';
import type { BackgroundPush, TabPing } from '@/types/messages';
import { YOUTUBE_TAB_PATTERNS } from '@/lib/shared/urls';

export interface TabInfo {
  id?: number;
  status?: string;
  discarded?: boolean;
}

export interface NotifyApi {
  queryTabs(urlPatterns: string[]): Promise<TabInfo[]>;
  sendToTab(tabId: number, message: BackgroundPush | TabPing): Promise<unknown>;
  /** runtime.sendMessage: reaches open extension pages (popup, options, blocked page). */
  sendToPages(message: BackgroundPush): Promise<unknown>;
}

export const chromeNotifyApi: NotifyApi = {
  queryTabs: (url) => browser.tabs.query({ url }),
  sendToTab: (tabId, message) => browser.tabs.sendMessage(tabId, message),
  sendToPages: (message) => browser.runtime.sendMessage(message),
};

/** Every YouTube tab (empty when the query fails). */
export async function youTubeTabs(api: Pick<NotifyApi, 'queryTabs'> = chromeNotifyApi): Promise<TabInfo[]> {
  try {
    return await api.queryTabs([...YOUTUBE_TAB_PATTERNS]);
  } catch (error) {
    console.warn('[abr] tabs.query failed', error);
    return [];
  }
}

/** Sends `push` to every YouTube tab. Resolves with the number of tabs that accepted it. */
export async function pushToYouTubeTabs(push: BackgroundPush, api: NotifyApi = chromeNotifyApi): Promise<number> {
  const tabs = await youTubeTabs(api);
  const results = await Promise.allSettled(
    tabs.filter((t) => typeof t.id === 'number').map((t) => api.sendToTab(t.id as number, push)),
  );
  return results.filter((r) => r.status === 'fulfilled').length;
}

/** Sends `push` to the open extension pages (ignored when none is open). */
export async function pushToPages(push: BackgroundPush, api: NotifyApi = chromeNotifyApi): Promise<boolean> {
  try {
    await api.sendToPages(push);
    return true;
  } catch {
    return false;
  }
}

export interface PushQueue {
  toTabs(push: BackgroundPush): Promise<number>;
  toPages(push: BackgroundPush): Promise<boolean>;
}

/** Sends pushes strictly in the order they were queued (tabs and pages share one queue). */
export function createPushQueue(api: NotifyApi = chromeNotifyApi): PushQueue {
  let queue: Promise<unknown> = Promise.resolve();
  const enqueue = <T>(task: () => Promise<T>, fallback: T): Promise<T> => {
    const run = queue.then(task).catch(() => fallback);
    queue = run;
    return run;
  };
  return {
    toTabs: (push) => enqueue(() => pushToYouTubeTabs(push, api), 0),
    toPages: (push) => enqueue(() => pushToPages(push, api), false),
  };
}
