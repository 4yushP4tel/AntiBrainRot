// declarativeNetRequest dynamic rules. `buildRules` is pure (unit-tested); `syncRules` applies the difference.
// This module owns ALL of the extension's dynamic rules: any other dynamic rule id is removed on sync.
import { browser, type Browser } from 'wxt/browser';
import { BLOCKED_DOMAINS, EXEMPT_HOSTS } from '@/lib/shared/urls';

export type DnrRule = Browser.declarativeNetRequest.Rule;
export type DnrUpdate = Browser.declarativeNetRequest.UpdateRuleOptions;

/**
 * Rule ids: 1 exists only while a limit is active; 3 only while not blocked and Shorts are hidden; 4 only
 * while the user has withheld site access (then it is the only rule). Id 2 (an old embed-blocking rule) is
 * retired: embeds on other sites are never blocked, and `syncRules` removes a rule 2 left in an existing
 * profile like any other id it does not want.
 */
export const RULE_IDS = Object.freeze({
  blockMainFrame: 1,
  shortsRedirect: 3,
  accessWithheld: 4,
});

export interface RuleInputs {
  /** A limit is active: top-level YouTube page loads go to the blocked page (embeds keep working). */
  blocked: boolean;
  /** Absolute URL of the blocked page (`runtime.getURL(BLOCKED_PAGE_PATH)`). */
  blockedUrl: string;
  /** `settings.hide.shorts`. */
  hideShorts: boolean;
  /** Site access to YouTube is withheld (see `accessWithheldRule`). */
  accessWithheld?: boolean;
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

/** Matches the whole URL of any http(s) page load (RE2; `\0` in the substitution is the full URL). */
export const BLOCK_REGEX = '^https?://.*';

/**
 * Every top-level page load on youtube.com, youtu.be or youtube-nocookie.com (`requestDomains` also
 * matches every subdomain, e.g. www., m., music.) → the extension's blocked page, with the URL the tab
 * was loading as `?from=` (unencoded: the blocked page reads everything after `?from=`). Knowing it lets
 * the blocked page send the tab straight back if a fresh check says nothing is blocked (a rule left behind
 * by a block that expired while the worker was not running, e.g. during an extension reload). Exempt hosts
 * (accounts.youtube.com, Google sign-in) are excluded. Priority 2, above the Shorts rule.
 */
function blockMainFrameRule(blockedUrl: string): DnrRule {
  return {
    id: RULE_IDS.blockMainFrame,
    priority: 2,
    action: { type: 'redirect', redirect: { regexSubstitution: `${blockedUrl}?from=\\0` } },
    condition: {
      regexFilter: BLOCK_REGEX,
      requestDomains: [...BLOCKED_DOMAINS],
      excludedRequestDomains: [...EXEMPT_HOSTS],
      resourceTypes: ['main_frame'],
    },
  };
}

/**
 * Fail closed when the user withholds site access (puzzle menu: "When you click the extension", or a site
 * list without YouTube): redirects (rule 1, Shorts) and the content script need host access, a plain BLOCK
 * rule does not. Every top-level page load on the three YouTube domains (accounts.youtube.com excepted:
 * Google sign-in) is blocked until access returns. Priority 3, above everything else.
 */
function accessWithheldRule(): DnrRule {
  return {
    id: RULE_IDS.accessWithheld,
    priority: 3,
    action: { type: 'block' },
    condition: { requestDomains: [...BLOCKED_DOMAINS], excludedRequestDomains: [...EXEMPT_HOSTS], resourceTypes: ['main_frame'] },
  };
}

/** The dynamic rules that should be installed for the given state, sorted by id. */
export function buildRules({ blocked, hideShorts, blockedUrl, accessWithheld = false }: RuleInputs): DnrRule[] {
  // Without site access no redirect works: the block rule alone.
  if (accessWithheld) return [accessWithheldRule()];
  const rules: DnrRule[] = [];
  // Only top-level page loads: YouTube embedded in other sites (sub_frame) is never blocked or counted.
  if (blocked) rules.push(blockMainFrameRule(blockedUrl));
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

/** Ids of `rules`, sorted. */
const idsOf = (rules: readonly DnrRule[]) => rules.map((r) => r.id).sort((a, b) => a - b);

async function applyAndVerify(dnr: DnrApi, desired: DnrRule[]): Promise<DnrUpdate | null> {
  const current = await dnr.getDynamicRules();
  const update = diffRules(current, desired);
  if (!update) return null;
  try {
    await dnr.updateDynamicRules(update);
  } catch (error) {
    // An installed rule the incremental update trips over (e.g. left by an older build): replace everything.
    console.warn('[abr] DNR update failed, replacing all dynamic rules', error);
    const replace: DnrUpdate = { removeRuleIds: idsOf(current), addRules: desired };
    await dnr.updateDynamicRules(replace);
    return replace;
  }
  return update;
}

/**
 * Makes the installed dynamic rules match `buildRules(inputs)`. Idempotent: reads the current rules and
 * only updates what differs (falling back to replacing all of them if that update fails), then reads the
 * rules back and rejects if they still differ, so a silent DNR failure is reported. Calls are serialised,
 * so concurrent syncs never race. Resolves with the update that was applied (null if none was needed).
 */
export function syncRules(
  inputs: RuleInputs,
  dnr: DnrApi = browser.declarativeNetRequest,
): Promise<DnrUpdate | null> {
  const run = queue.then(async () => {
    const desired = buildRules(inputs);
    const update = await applyAndVerify(dnr, desired);
    if (update && diffRules(await dnr.getDynamicRules(), desired)) {
      throw new Error(`DNR rules not applied (wanted ids [${idsOf(desired).join(', ')}])`);
    }
    return update;
  });
  queue = run.catch(() => undefined);
  return run;
}
