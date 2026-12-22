// Background → content scripts / extension pages pushes. A tab without our content script (or no open
// extension page) simply rejects, which is expected and ignored.
//
// Pushes go through one promise queue (each push is fully sent before the next starts) and carry a
// `PushStamp`, so receivers can also drop anything older than what they already applied.
//
// `tabs.query({ url })` works without the `tabs` permission for URLs the extension has host
// permissions for (verified in tests/e2e/accounting.spec.ts), so no extra permission is needed.
import { browser } from 'wxt/browser';
import type { ToastPayload } from '@/types/content';
import type { BackgroundPush, TabPing } from '@/types/messages';
import { isCountedUrl, YOUTUBE_TAB_PATTERNS } from '@/lib/shared/urls';

export interface TabInfo {
  id?: number;
  /** Present for tabs on a URL covered by the host permissions. */
  url?: string;
  /** The URL a tab is navigating to (same visibility rule as `url`). */
  pendingUrl?: string;
  status?: string;
  discarded?: boolean;
  /** The selected tab of its window. */
  active?: boolean;
  /** Playing sound right now. */
  audible?: boolean;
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

/**
 * Every tab the content script may run in (empty when the query fails). Tabs on an exempt host
 * (accounts.youtube.com) are left out; a tab whose URL is not visible yet is kept.
 */
export async function youTubeTabs(api: Pick<NotifyApi, 'queryTabs'> = chromeNotifyApi): Promise<TabInfo[]> {
  try {
    return (await api.queryTabs([...YOUTUBE_TAB_PATTERNS])).filter((t) => t.url === undefined || isCountedUrl(t.url));
  } catch (error) {
    console.warn('[abr] tabs.query failed', error);
    return [];
  }
}

/** A tab that has not answered a message after this long counts as not answering (e.g. a frozen page). */
export const SEND_TIMEOUT_MS = 2_500;

/**
 * `api.sendToTab`, rejected after `ms` if the tab has not answered, so one frozen tab can never stall the
 * push queue (every later push waits for the current one).
 */
export function sendToTabWithin(
  api: Pick<NotifyApi, 'sendToTab'>,
  tabId: number,
  message: BackgroundPush | TabPing,
  ms: number = SEND_TIMEOUT_MS,
): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`tab ${tabId} did not answer within ${ms} ms`)), ms);
  });
  return Promise.race([Promise.resolve().then(() => api.sendToTab(tabId, message)), timeout]).finally(() => clearTimeout(timer));
}

/** Sends `push` to every YouTube tab. Resolves with the number of tabs that accepted it. */
export async function pushToYouTubeTabs(push: BackgroundPush, api: NotifyApi = chromeNotifyApi): Promise<number> {
  const tabs = await youTubeTabs(api);
  const results = await Promise.allSettled(
    tabs.filter((t) => typeof t.id === 'number').map((t) => sendToTabWithin(api, t.id as number, push)),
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
  /** Runs any other tab work (e.g. the block push) in the same order (`fallback` if it fails). */
  run<T>(task: () => Promise<T>, fallback: T): Promise<T>;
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
    run: enqueue,
  };
}

/** Id of the system notification (a new warning replaces the previous one). */
export const WARNING_NOTIFICATION_ID = 'abr-warning';

export interface NotificationsApi {
  create(id: string, options: { type: 'basic'; iconUrl: string; title: string; message: string; priority?: number }): Promise<unknown>;
  clear(id: string): Promise<unknown>;
}

/**
 * Shows a warning as a system notification: text only, no buttons (there is never "more time"). The
 * previous warning is cleared first: `create` with an id that still exists only UPDATES that notification,
 * which macOS does not show again as a banner.
 */
export async function showWarningNotification(
  toast: ToastPayload,
  api: NotificationsApi = browser.notifications as unknown as NotificationsApi,
  iconUrl: string = browser.runtime.getURL('/icon/128.png'),
): Promise<unknown> {
  await api.clear(WARNING_NOTIFICATION_ID).catch(() => undefined);
  return api.create(WARNING_NOTIFICATION_ID, { type: 'basic', iconUrl, title: toast.title, message: toast.body, priority: 1 });
}

/** `notifications.getPermissionLevel()`: 'granted' or 'denied' (Chrome's own setting, not the OS one). */
export function notificationPermissionLevel(): Promise<string> {
  return new Promise((resolve) => {
    try {
      const api = browser.notifications as unknown as { getPermissionLevel(callback: (level: string) => void): void };
      api.getPermissionLevel((level) => resolve(String(level)));
    } catch (error) {
      resolve(`unknown: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
}

/** Id of the one-time "site access withheld" notification. */
export const ACCESS_NOTIFICATION_ID = 'abr-access';

/** Tells the user once that YouTube is blocked because site access was withheld. */
export function showAccessNotification(
  title: string,
  message: string,
  api: Pick<NotificationsApi, 'create'> = browser.notifications as unknown as NotificationsApi,
  iconUrl: string = browser.runtime.getURL('/icon/128.png'),
): Promise<unknown> {
  return api.create(ACCESS_NOTIFICATION_ID, { type: 'basic', iconUrl, title, message, priority: 1 });
}
