// declarativeNetRequest dynamic rules. `buildRules` is pure (unit-tested); `syncRules` applies the difference.
// This module owns ALL of the extension's dynamic rules: any other dynamic rule id is removed on sync.
import { browser, type Browser } from 'wxt/browser';
import { BLOCKED_DOMAINS } from '@/lib/shared/urls';

export type DnrRule = Browser.declarativeNetRequest.Rule;
export type DnrUpdate = Browser.declarativeNetRequest.UpdateRuleOptions;

/** Rule ids: 1 and 2 exist only while a limit is active; 3 only while not blocked and Shorts are hidden. */
export const RULE_IDS = Object.freeze({
  blockMainFrame: 1,
  blockSubFrame: 2,
  shortsRedirect: 3,
});

export interface RuleInputs {
  /** A limit is active: page loads go to the blocked page and embeds are blocked. */
  blocked: boolean;
  /** `settings.hide.shorts`. */
  hideShorts: boolean;
}

/** `/shorts/<id>` page loads on www/m.youtube.com → `/watch?v=<id>`. RE2 syntax (DNR). */
export const SHORTS_REGEX = '^https://(www|m)\\.youtube\\.com/shorts/([\\w-]+)';
export const SHORTS_SUBSTITUTION = 'https://www.youtube.com/watch?v=\\2';

function shortsRedirectRule(): DnrRule {
  return {
    id: RULE_IDS.shortsRedirect,
    priority: 1,
    action: { type: 'redirect', redirect: { regexSubstitution: SHORTS_SUBSTITUTION } },
    condition: { regexFilter: SHORTS_REGEX, resourceTypes: ['main_frame'] },
  };
}

/** Path of the page every blocked YouTube page load is redirected to. */
export const BLOCKED_PAGE_PATH = '/blocked.html';

/**
 * Every top-level page load on youtube.com, youtu.be or youtube-nocookie.com (`requestDomains` also
 * matches every subdomain, e.g. www., m., music.) → the extension's blocked page. Priority 2, above the
 * Shorts rule.
 */
function blockMainFrameRule(): DnrRule {
  return {
    id: RULE_IDS.blockMainFrame,
    priority: 2,
    action: { type: 'redirect', redirect: { extensionPath: BLOCKED_PAGE_PATH } },
    condition: { requestDomains: [...BLOCKED_DOMAINS], resourceTypes: ['main_frame'] },
  };
}

/** YouTube embedded in any page (iframes on other sites, youtube-nocookie players) fails to load. */
function blockSubFrameRule(): DnrRule {
  return {
    id: RULE_IDS.blockSubFrame,
    priority: 2,
    action: { type: 'block' },
    condition: { requestDomains: [...BLOCKED_DOMAINS], resourceTypes: ['sub_frame'] },
  };
}

/** The dynamic rules that should be installed for the given state, sorted by id. */
export function buildRules({ blocked, hideShorts }: RuleInputs): DnrRule[] {
  const rules: DnrRule[] = [];
  if (blocked) rules.push(blockMainFrameRule(), blockSubFrameRule());
  // While blocked the Shorts redirect is pointless (every YouTube page load goes to the blocked page), so
  // it is only installed when not blocked; it comes back on unblock if Shorts are still hidden.
  else if (hideShorts) rules.push(shortsRedirectRule());
  return rules.sort((a, b) => a.id - b.id);
}

/** Order-independent JSON (rules from getDynamicRules may list keys in another order). */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );
}

/**
 * The update that turns `current` into `desired`, or null when nothing differs. A changed rule is
 * removed and re-added in the same (atomic) update.
 */
export function diffRules(current: readonly DnrRule[], desired: readonly DnrRule[]): DnrUpdate | null {
  const currentById = new Map(current.map((r) => [r.id, r]));
  const desiredIds = new Set(desired.map((r) => r.id));
  const addRules = desired.filter((r) => {
    const existing = currentById.get(r.id);
    return !existing || canonical(existing) !== canonical(r);
  });
  const removeRuleIds = [
    ...current.filter((r) => !desiredIds.has(r.id)).map((r) => r.id),
    ...addRules.filter((r) => currentById.has(r.id)).map((r) => r.id),
  ].sort((a, b) => a - b);
  if (!addRules.length && !removeRuleIds.length) return null;
  return { addRules, removeRuleIds };
}

/** The part of `chrome.declarativeNetRequest` used here (injectable for tests). */
export interface DnrApi {
  getDynamicRules(): Promise<DnrRule[]>;
  updateDynamicRules(options: DnrUpdate): Promise<void>;
}

let queue: Promise<unknown> = Promise.resolve();

/**
 * Makes the installed dynamic rules match `buildRules(inputs)`. Idempotent: reads the current rules and
 * only updates what differs. Calls are serialised, so concurrent syncs never race. Returns the update
 * that was applied (null if none was needed).
 */
export function syncRules(
  inputs: RuleInputs,
  dnr: DnrApi = browser.declarativeNetRequest,
): Promise<DnrUpdate | null> {
  const run = queue.then(async () => {
    const update = diffRules(await dnr.getDynamicRules(), buildRules(inputs));
    if (update) await dnr.updateDynamicRules(update);
    return update;
  });
  queue = run.catch(() => undefined);
  return run;
}
