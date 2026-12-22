// Site access. The user can withhold the extension's host access to YouTube in Chrome's site access menu
// ("When you click the extension", or a site list without youtube.com). Without it the content script does
// not run (no hiding, no counting) and DNR redirects and `tabs.query({ url })` stop working, so the
// extension FAILS CLOSED: the controller checks access on every evaluation (worker start, permission
// changes, alarms...) and, while it is withheld, installs a plain DNR block rule (no host access needed)
// for every YouTube page load and tells the user once (popup, options page, one notification).
import { browser } from 'wxt/browser';
import { BLOCKABLE_TAB_PATTERNS } from '@/lib/shared/urls';
import { ACCESS_WITHHELD_HINT, ACCESS_WITHHELD_TEXT } from '@/lib/shared/status-text';
import { showAccessNotification } from './notify';

export interface PermissionsApi {
  contains(permissions: { origins: string[] }): Promise<boolean>;
}

/** Whether the extension has access to all three YouTube host patterns. */
export function siteAccessGranted(api: PermissionsApi = browser.permissions as unknown as PermissionsApi): Promise<boolean> {
  return api.contains({ origins: [...BLOCKABLE_TAB_PATTERNS] });
}

/** `chrome.storage.session` key: the notice was shown in this browser session (cleared when access returns). */
export const ACCESS_NOTICE_KEY = 'abrAccessNoticeShown';

export interface SessionArea {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(key: string): Promise<void>;
}

export interface AccessNotice {
  /** Notifies once per browser session (worker restarts do not repeat it). */
  withheld(): Promise<void>;
  /** Access is back: the next time it is withheld notifies again. */
  restored(): Promise<void>;
}

export function createAccessNotice(
  session: SessionArea = browser.storage.session as unknown as SessionArea,
  notify: (title: string, message: string) => Promise<unknown> = showAccessNotification,
): AccessNotice {
  return {
    async withheld() {
      if ((await session.get(ACCESS_NOTICE_KEY))[ACCESS_NOTICE_KEY] === true) return;
      await session.set({ [ACCESS_NOTICE_KEY]: true });
      await notify('Site access withheld', `${ACCESS_WITHHELD_TEXT}. ${ACCESS_WITHHELD_HINT}`);
    },
    async restored() {
      await session.remove(ACCESS_NOTICE_KEY);
    },
  };
}
