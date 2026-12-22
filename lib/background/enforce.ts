// Getting every tab off YouTube when a limit is hit, and keeping it off while blocked.
//
// - `blockOpenTabs`: on the transition to blocked, every tab on a blocked domain gets the stamped `block`
//   push. A live content script answers with a `BlockAck`, pauses and mutes its videos and replaces the
//   page with the blocked page itself (keeping `?from=`). Any tab that does not answer (no content script:
//   orphaned, discarded, still loading, youtu.be / youtube-nocookie top level) is navigated there with
//   `tabs.update`.
// - `redirectRemainingTabs`: a sweep shortly after, for a page that acknowledged but did not leave.
// - `guardNavigation`: the `tabs.onUpdated` fallback for navigations DNR did not catch (bfcache, YouTube's
//   own service worker, SPA navigations in a tab whose content script is gone).
//
// Every path re-checks the CURRENT status first (`stillBlocked`, a fresh read-only evaluation): work queued
// behind other pushes may run after the block was lifted, and a tab is only ever sent to the blocked page
// while a limit is active right now. A tab whose URL we cannot see is never navigated.
//
// No `tabs` permission is needed: `tabs.query({ url })` and `tab.url` / `changeInfo.url` are available
// for URLs covered by the host permissions, and `tabs.update` to the extension's own page needs no
// permission at all (verified in tests/e2e/blocking.spec.ts).
import { browser } from 'wxt/browser';
import type { BackgroundPush, BlockAck } from '@/types/messages';
import { BLOCKABLE_TAB_PATTERNS, blockedPageUrl, isBlockableUrl } from '@/lib/shared/urls';
import { chromeNotifyApi, sendToTabWithin, type NotifyApi, type TabInfo } from './notify';

export type BlockPush = Extract<BackgroundPush, { type: 'block' }>;

/** Delay of the sweep after a block (enough for an acknowledging page to have left). */
export const SWEEP_DELAY_MS = 2_000;

export interface EnforceApi extends Pick<NotifyApi, 'sendToTab'> {
  queryTabs(urlPatterns: string[]): Promise<TabInfo[]>;
  updateTab(tabId: number, url: string): Promise<unknown>;
}

export const chromeEnforceApi: EnforceApi = {
  queryTabs: chromeNotifyApi.queryTabs,
  sendToTab: chromeNotifyApi.sendToTab,
  updateTab: (tabId, url) => browser.tabs.update(tabId, { url }),
};

export const isBlockAck = (reply: unknown): reply is BlockAck =>
  typeof reply === 'object' && reply !== null && typeof (reply as BlockAck).blocked === 'boolean';

export interface BlockOutcome {
  /** Tabs whose live content script answered (it leaves by itself, or knows a newer unblocked status). */
  acked: number[];
  /** Tabs sent to the blocked page with `tabs.update`. */
  redirected: number[];
}

async function blockableTabs(api: Pick<EnforceApi, 'queryTabs'>): Promise<(TabInfo & { id: number })[]> {
  let tabs: TabInfo[];
  try {
    tabs = await api.queryTabs([...BLOCKABLE_TAB_PATTERNS]);
  } catch (error) {
    console.warn('[abr] tabs.query failed', error);
    return [];
  }
  return tabs.filter((t): t is TabInfo & { id: number } => typeof t.id === 'number');
}

/** Where a tab is (or is going): the only URL a redirect may remember as `?from=`. */
const tabUrl = (tab: TabInfo): string | undefined => (isBlockableUrl(tab.url) ? tab.url : tab.pendingUrl);

async function redirect(api: Pick<EnforceApi, 'updateTab'>, tabId: number, blockedUrl: string, from: string | undefined) {
  if (!isBlockableUrl(from)) return false; // never navigate a tab we cannot see is on a blocked domain
  try {
    await api.updateTab(tabId, blockedPageUrl(blockedUrl, from));
    return true;
  } catch {
    return false; // closed meanwhile
  }
}

/**
 * Sends `push` to every tab on a blocked domain; the ones that do not acknowledge are navigated away. Does
 * nothing unless `stillBlocked()` (checked first, and again before each `tabs.update`) says blocked.
 */
export async function blockOpenTabs(
  push: BlockPush,
  blockedUrl: string,
  stillBlocked: () => Promise<boolean>,
  api: EnforceApi = chromeEnforceApi,
): Promise<BlockOutcome> {
  const outcome: BlockOutcome = { acked: [], redirected: [] };
  if (!(await stillBlocked())) return outcome;
  await Promise.all(
    (await blockableTabs(api)).map(async (tab) => {
      let reply: unknown;
      try {
        reply = await sendToTabWithin(api, tab.id, push);
      } catch {
        reply = undefined; // no (live) content script, or it did not answer in time (frozen page)
      }
      if (isBlockAck(reply)) outcome.acked.push(tab.id);
      else if ((await stillBlocked()) && (await redirect(api, tab.id, blockedUrl, tabUrl(tab)))) outcome.redirected.push(tab.id);
    }),
  );
  outcome.acked.sort((a, b) => a - b);
  outcome.redirected.sort((a, b) => a - b);
  return outcome;
}

/**
 * Navigates every tab still on a blocked domain to the blocked page, if `stillBlocked()` (checked before
 * each tab) says blocked. Resolves with their ids.
 */
export async function redirectRemainingTabs(
  blockedUrl: string,
  stillBlocked: () => Promise<boolean>,
  api: EnforceApi = chromeEnforceApi,
): Promise<number[]> {
  const ids: number[] = [];
  for (const tab of await blockableTabs(api)) {
    // Only tabs we can see are on a blocked domain (a tab whose url is hidden from us is left alone).
    if (!(await stillBlocked())) break;
    if (await redirect(api, tab.id, blockedUrl, tabUrl(tab))) ids.push(tab.id);
  }
  return ids;
}

export interface GuardDeps {
  isBlocked(): Promise<boolean>;
  blockedUrl: string;
  updateTab(tabId: number, url: string): Promise<unknown>;
  /** Forget the tab for accounting (it no longer shows YouTube). */
  tabGone(tabId: number): Promise<unknown>;
}

/**
 * `tabs.onUpdated` fallback: a tab that navigated to a blocked domain while blocked is sent to the blocked
 * page. Resolves with whether it was redirected.
 */
export async function guardNavigation(tabId: number, url: string | undefined, deps: GuardDeps): Promise<boolean> {
  if (!isBlockableUrl(url) || !(await deps.isBlocked())) return false;
  const done = await redirect(deps, tabId, deps.blockedUrl, url);
  await deps.tabGone(tabId);
  return done;
}

/** A blocked tab that keeps talking to the background is navigated (and muted) at most this often. */
export const EVICT_INTERVAL_MS = 3_000;

export interface EvictApi {
  updateTab(tabId: number, url: string): Promise<unknown>;
  setMuted(tabId: number, muted: boolean): Promise<unknown>;
  /** The tab's current URL (undefined when it is gone or not visible to us). */
  tabUrl(tabId: number): Promise<string | undefined>;
  /** Tabs Chrome says this extension muted (survives a worker restart, unlike the in-memory list). */
  mutedByUs?(): Promise<number[]>;
}

export const chromeEvictApi: EvictApi = {
  updateTab: (tabId, url) => browser.tabs.update(tabId, { url }),
  setMuted: (tabId, muted) => browser.tabs.update(tabId, { muted }),
  tabUrl: async (tabId) => (await browser.tabs.get(tabId)).url,
  mutedByUs: async () =>
    (await browser.tabs.query({}))
      .filter((t) => t.mutedInfo?.muted === true && t.mutedInfo.extensionId === browser.runtime.id)
      .map((t) => t.id)
      .filter((id): id is number => typeof id === 'number'),
};

export interface TabEvictor {
  /**
   * A tab on a blocked domain sent a message while blocked, so it did not leave (a page script cancelled
   * the content script's navigation, or "Leave site?" was answered with Stay): navigate it to the blocked
   * page from the background and mute it. Rate-limited per tab (`EVICT_INTERVAL_MS`).
   */
  evict(tabId: number, url: string | undefined): Promise<boolean>;
  /** A tab reached the blocked page (or closed): unmute it if we muted it. */
  left(tabId: number): Promise<void>;
  /** The block is over: unmute every tab we muted (only those, and only if still on YouTube or our page). */
  unblocked(): Promise<void>;
  /** Tabs currently muted by us (diagnostics/tests). */
  readonly muted: readonly number[];
}

export function createTabEvictor(
  blockedUrl: string,
  api: EvictApi = chromeEvictApi,
  clock: () => number = Date.now,
): TabEvictor {
  const lastEvict = new Map<number, number>();
  const muted = new Set<number>();

  async function unmute(tabId: number): Promise<void> {
    if (!muted.delete(tabId)) return;
    await api.setMuted(tabId, false).catch(() => undefined);
  }

  return {
    async evict(tabId, url) {
      if (!isBlockableUrl(url)) return false;
      const now = clock();
      if (now - (lastEvict.get(tabId) ?? Number.NEGATIVE_INFINITY) < EVICT_INTERVAL_MS) return false;
      lastEvict.set(tabId, now);
      try {
        await api.setMuted(tabId, true);
        muted.add(tabId);
      } catch {
        // closed meanwhile
      }
      return redirect(api, tabId, blockedUrl, url);
    },
    async left(tabId) {
      lastEvict.delete(tabId);
      await unmute(tabId);
    },
    async unblocked() {
      lastEvict.clear();
      // Also tabs muted by an earlier worker (the in-memory list is lost when the worker restarts).
      for (const id of (await api.mutedByUs?.().catch(() => [])) ?? []) muted.add(id);
      for (const tabId of [...muted]) {
        const url = await api.tabUrl(tabId).catch(() => undefined);
        if (url === undefined) muted.delete(tabId);
        else if (isBlockableUrl(url) || url.startsWith(blockedUrl)) await unmute(tabId);
        else muted.delete(tabId); // somewhere else now: leave its mute state to the user
      }
    },
    get muted() {
      return [...muted];
    },
  };
}
