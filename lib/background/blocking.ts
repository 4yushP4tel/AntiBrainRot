// declarativeNetRequest dynamic rules. `buildRules` is pure (unit-tested); `syncRules` applies the difference.
// This module owns ALL of the extension's dynamic rules: any other dynamic rule id is removed on sync.
import { browser, type Browser } from 'wxt/browser';

export type DnrRule = Browser.declarativeNetRequest.Rule;
export type DnrUpdate = Browser.declarativeNetRequest.UpdateRuleOptions;

/** Rule ids. 1–2 are added by Step 5 (block YouTube page loads / embeds while blocked). */
export const RULE_IDS = Object.freeze({
  blockMainFrame: 1,
  blockSubFrame: 2,
  shortsRedirect: 3,
});

export interface RuleInputs {
  /** A limit is active (Step 5 adds the block rules for this case). */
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

/** The dynamic rules that should be installed for the given state, sorted by id. */
export function buildRules({ blocked, hideShorts }: RuleInputs): DnrRule[] {
  const rules: DnrRule[] = [];
  // Step 5: when `blocked`, push the block rules (ids 1–2) here. While blocked the Shorts redirect is
  // pointless (the block rule wins), so it is only installed when not blocked.
  if (hideShorts && !blocked) rules.push(shortsRedirectRule());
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
