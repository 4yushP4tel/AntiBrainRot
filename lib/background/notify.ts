// Background → content scripts / extension pages pushes. Fire-and-forget: a tab without our content
// script (or no open extension page) simply rejects, which is expected and ignored.
//
// `tabs.query({ url })` works without the `tabs` permission for URLs the extension has host
// permissions for (verified in tests/e2e/accounting.spec.ts), so no extra permission is needed.
import { browser } from 'wxt/browser';
import type { BackgroundPush } from '@/types/messages';
import type { StatusSnapshot } from '@/types/state';
import { YOUTUBE_TAB_PATTERNS } from '@/lib/shared/urls';

export interface NotifyApi {
  queryTabs(urlPatterns: string[]): Promise<{ id?: number }[]>;
  sendToTab(tabId: number, message: BackgroundPush): Promise<unknown>;
  /** runtime.sendMessage: reaches open extension pages (popup, options, blocked page). */
  sendToPages(message: BackgroundPush): Promise<unknown>;
}

export const chromeNotifyApi: NotifyApi = {
  queryTabs: (url) => browser.tabs.query({ url }),
  sendToTab: (tabId, message) => browser.tabs.sendMessage(tabId, message),
  sendToPages: (message) => browser.runtime.sendMessage(message),
};

/** Sends `push` to every YouTube tab. Resolves with the number of tabs that accepted it. */
export async function pushToYouTubeTabs(push: BackgroundPush, api: NotifyApi = chromeNotifyApi): Promise<number> {
  let tabs: { id?: number }[];
  try {
    tabs = await api.queryTabs([...YOUTUBE_TAB_PATTERNS]);
  } catch (error) {
    console.warn('[abr] tabs.query failed', error);
    return 0;
  }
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

/** Pushes the status to YouTube tabs and extension pages. */
export async function broadcastStatus(status: StatusSnapshot, api: NotifyApi = chromeNotifyApi): Promise<void> {
  const push: BackgroundPush = { type: 'status', status };
  await Promise.all([pushToYouTubeTabs(push, api), pushToPages(push, api)]);
}
