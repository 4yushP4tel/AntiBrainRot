import { describe, expect, it, vi } from 'vitest';
import {
  BLOCKED_PAGE_PATH,
  buildRules,
  diffRules,
  RULE_IDS,
  SHORTS_REGEX,
  SHORTS_SUBSTITUTION,
  syncRules,
  type DnrApi,
  type DnrRule,
  type DnrUpdate,
} from '@/lib/background/blocking';

const SHORTS_RULE: DnrRule = {
  id: 3,
  priority: 1,
  action: { type: 'redirect', redirect: { regexSubstitution: 'https://www.youtube.com/watch?v=\\2' } },
  condition: { regexFilter: '^https://(www|m)\\.youtube\\.com/shorts/([\\w-]+)', resourceTypes: ['main_frame'] },
};

const DOMAINS = ['youtube.com', 'youtu.be', 'youtube-nocookie.com'];
const BLOCKED = 'chrome-extension://abc/blocked.html';
const MAIN_FRAME_RULE: DnrRule = {
  id: 1,
  priority: 2,
  action: { type: 'redirect', redirect: { regexSubstitution: 'chrome-extension://abc/blocked.html?from=\\0' } },
  condition: {
    regexFilter: '^https?://.*',
    requestDomains: DOMAINS,
    excludedRequestDomains: ['accounts.youtube.com'],
    resourceTypes: ['main_frame'],
  },
};
/** The retired embed-blocking rule an older build may have left installed. */
const OLD_SUB_FRAME_RULE: DnrRule = {
  id: 2,
  priority: 2,
  action: { type: 'block' },
  condition: { requestDomains: DOMAINS, resourceTypes: ['sub_frame'] },
};

/** Applies the redirect regex the way DNR does (first match replaced, \N → group N). */
function redirect(url: string): string | null {
  const m = new RegExp(SHORTS_REGEX).exec(url);
  if (!m) return null;
  const sub = SHORTS_SUBSTITUTION.replace(/\\(\d)/g, (_, n: string) => m[Number(n)] ?? '');
  return url.slice(0, m.index) + sub + url.slice(m.index + m[0].length);
}

describe('buildRules', () => {
  it('site access withheld: only the plain block rule (no host access needed), whatever else is set', () => {
    const access: DnrRule = {
      id: 4,
      priority: 3,
      action: { type: 'block' },
      condition: { requestDomains: DOMAINS, excludedRequestDomains: ['accounts.youtube.com'], resourceTypes: ['main_frame'] },
    };
    for (const blocked of [true, false]) {
      for (const hideShorts of [true, false]) {
        expect(buildRules({ blocked, hideShorts, blockedUrl: BLOCKED, accessWithheld: true })).toEqual([access]);
      }
    }
    expect(RULE_IDS.accessWithheld).toBe(4);
    expect(buildRules({ blocked: false, hideShorts: true, blockedUrl: BLOCKED, accessWithheld: false })).toEqual([SHORTS_RULE]);
  });

  it('installs only the Shorts redirect (id 3) when Shorts are hidden and nothing is blocked', () => {
    expect(buildRules({ blocked: false, hideShorts: true, blockedUrl: BLOCKED })).toEqual([SHORTS_RULE]);
    expect(RULE_IDS).toEqual({ blockMainFrame: 1, shortsRedirect: 3, accessWithheld: 4 });
  });

  it('installs nothing when Shorts are allowed', () => {
    expect(buildRules({ blocked: false, hideShorts: false, blockedUrl: BLOCKED })).toEqual([]);
  });

  it.each([true, false])('while blocked (hideShorts %s): only the page-load redirect, no Shorts rule', (hideShorts) => {
    expect(buildRules({ blocked: true, hideShorts, blockedUrl: BLOCKED })).toEqual([MAIN_FRAME_RULE]);
    expect(BLOCKED_PAGE_PATH).toBe('/blocked.html');
  });

  it('never blocks embeds (no sub_frame rule in any state)', () => {
    for (const blocked of [true, false]) {
      for (const hideShorts of [true, false]) {
        const types = buildRules({ blocked, hideShorts, blockedUrl: BLOCKED }).flatMap((r) => r.condition.resourceTypes ?? []);
        expect(types).not.toContain('sub_frame');
      }
    }
  });

  it('the block rule outranks the Shorts rule', () => {
    const [main] = buildRules({ blocked: true, hideShorts: true, blockedUrl: BLOCKED });
    expect(main?.priority).toBeGreaterThan(SHORTS_RULE.priority ?? 1);
  });

  it('returns fresh objects every call', () => {
    const a = buildRules({ blocked: false, hideShorts: true, blockedUrl: BLOCKED });
    a[0]!.priority = 9;
    expect(buildRules({ blocked: false, hideShorts: true, blockedUrl: BLOCKED })).toEqual([SHORTS_RULE]);
  });

  it.each([
    ['https://www.youtube.com/shorts/abc_-1', 'https://www.youtube.com/watch?v=abc_-1'],
    ['https://m.youtube.com/shorts/XyZ', 'https://www.youtube.com/watch?v=XyZ'],
    ['https://www.youtube.com/shorts/abc?feature=share', 'https://www.youtube.com/watch?v=abc?feature=share'],
  ])('the regex redirects %s', (from, to) => {
    expect(redirect(from)).toBe(to);
  });

  it.each([
    'https://www.youtube.com/watch?v=abc',
    'https://www.youtube.com/@chan/shorts',
    'https://www.youtube.com/shorts/',
    'https://music.youtube.com/shorts/abc',
    'http://www.youtube.com/shorts/abc',
    'https://evil.com/?u=https://www.youtube.com/shorts/abc',
  ])('the regex leaves %s alone', (url) => {
    expect(redirect(url)).toBeNull();
  });
});

describe('diffRules', () => {
  const other: DnrRule = { id: 7, action: { type: 'block' }, condition: { urlFilter: 'x' } };

  it('is null when the installed rules already match (key order ignored)', () => {
    const reordered = JSON.parse(
      JSON.stringify({ condition: SHORTS_RULE.condition, action: SHORTS_RULE.action, priority: 1, id: 3 }),
    ) as DnrRule;
    expect(diffRules([reordered], [SHORTS_RULE])).toBeNull();
    expect(diffRules([], [])).toBeNull();
  });

  it('adds missing rules', () => {
    expect(diffRules([], [SHORTS_RULE])).toEqual({ addRules: [SHORTS_RULE], removeRuleIds: [] });
  });

  it('removes rules that are no longer wanted, including unknown ids', () => {
    expect(diffRules([SHORTS_RULE, other], [])).toEqual({ addRules: [], removeRuleIds: [3, 7] });
  });

  it('blocking: Shorts rule out, block rule in (one update)', () => {
    expect(diffRules([SHORTS_RULE], buildRules({ blocked: true, hideShorts: true, blockedUrl: BLOCKED }))).toEqual({
      addRules: [MAIN_FRAME_RULE],
      removeRuleIds: [3],
    });
  });

  it('a retired rule 2 left in an existing profile is removed (blocked or not)', () => {
    expect(diffRules([MAIN_FRAME_RULE, OLD_SUB_FRAME_RULE], buildRules({ blocked: true, hideShorts: true, blockedUrl: BLOCKED }))).toEqual({
      addRules: [],
      removeRuleIds: [2],
    });
    expect(diffRules([OLD_SUB_FRAME_RULE, SHORTS_RULE], buildRules({ blocked: false, hideShorts: true, blockedUrl: BLOCKED }))).toEqual({
      addRules: [],
      removeRuleIds: [2],
    });
  });

  it('unblocking: block rule out, Shorts rule back only if Shorts are hidden', () => {
    const blocked = buildRules({ blocked: true, hideShorts: true, blockedUrl: BLOCKED });
    expect(diffRules(blocked, buildRules({ blocked: false, hideShorts: true, blockedUrl: BLOCKED }))).toEqual({
      addRules: [SHORTS_RULE],
      removeRuleIds: [1],
    });
    expect(diffRules(blocked, buildRules({ blocked: false, hideShorts: false, blockedUrl: BLOCKED }))).toEqual({
      addRules: [],
      removeRuleIds: [1],
    });
  });

  it('staying blocked while the Shorts setting changes needs no update', () => {
    expect(diffRules(buildRules({ blocked: true, hideShorts: true, blockedUrl: BLOCKED }), buildRules({ blocked: true, hideShorts: false, blockedUrl: BLOCKED }))).toBeNull();
  });

  it('replaces a changed rule atomically (remove + add of the same id)', () => {
    const stale = { ...SHORTS_RULE, priority: 2 };
    expect(diffRules([stale], [SHORTS_RULE])).toEqual({ addRules: [SHORTS_RULE], removeRuleIds: [3] });
  });
});

function fakeDnr(initial: DnrRule[] = []) {
  let rules = structuredClone(initial);
  const updates: DnrUpdate[] = [];
  const api: DnrApi = {
    getDynamicRules: vi.fn(async () => structuredClone(rules)),
    updateDynamicRules: vi.fn(async (u: DnrUpdate) => {
      updates.push(u);
      const remove = new Set(u.removeRuleIds ?? []);
      const next = rules.filter((r) => !remove.has(r.id));
      for (const r of u.addRules ?? []) {
        if (next.some((n) => n.id === r.id)) throw new Error(`duplicate rule id ${r.id}`);
        next.push(structuredClone(r));
      }
      rules = next;
    }),
  };
  return { api, updates, rules: () => rules };
}

describe('syncRules', () => {
  it('installs, keeps and removes the Shorts rule, only writing when something differs', async () => {
    const dnr = fakeDnr();
    expect(await syncRules({ blocked: false, hideShorts: true, blockedUrl: BLOCKED }, dnr.api)).toEqual({
      addRules: [SHORTS_RULE],
      removeRuleIds: [],
    });
    expect(await syncRules({ blocked: false, hideShorts: true, blockedUrl: BLOCKED }, dnr.api)).toBeNull();
    expect(dnr.updates).toHaveLength(1);
    expect(dnr.rules()).toEqual([SHORTS_RULE]);

    await syncRules({ blocked: false, hideShorts: false, blockedUrl: BLOCKED }, dnr.api);
    expect(dnr.rules()).toEqual([]);
    expect(dnr.updates).toHaveLength(2);
  });

  it('serialises concurrent calls (no duplicate-id errors, last call wins)', async () => {
    const dnr = fakeDnr();
    const results = await Promise.all([
      syncRules({ blocked: false, hideShorts: true, blockedUrl: BLOCKED }, dnr.api),
      syncRules({ blocked: false, hideShorts: true, blockedUrl: BLOCKED }, dnr.api),
      syncRules({ blocked: false, hideShorts: false, blockedUrl: BLOCKED }, dnr.api),
      syncRules({ blocked: false, hideShorts: true, blockedUrl: BLOCKED }, dnr.api),
    ]);
    expect(results.filter(Boolean)).toHaveLength(3);
    expect(dnr.rules()).toEqual([SHORTS_RULE]);
  });

  it('block → unblock round trip leaves exactly the Shorts rule', async () => {
    const dnr = fakeDnr([SHORTS_RULE, OLD_SUB_FRAME_RULE]);
    await syncRules({ blocked: true, hideShorts: true, blockedUrl: BLOCKED }, dnr.api);
    expect(dnr.rules()).toEqual([MAIN_FRAME_RULE]);
    await syncRules({ blocked: false, hideShorts: true, blockedUrl: BLOCKED }, dnr.api);
    expect(dnr.rules()).toEqual([SHORTS_RULE]);
  });

  it('a failing incremental update falls back to replacing every dynamic rule', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const stale = { ...SHORTS_RULE, priority: 5 };
    const dnr = fakeDnr([stale, { id: 7, action: { type: 'block' }, condition: { urlFilter: 'x' } }]);
    vi.mocked(dnr.api.updateDynamicRules).mockRejectedValueOnce(new Error('Rule with id 3 is invalid'));
    expect(await syncRules({ blocked: true, hideShorts: true, blockedUrl: BLOCKED }, dnr.api)).toEqual({
      removeRuleIds: [3, 7],
      addRules: [MAIN_FRAME_RULE],
    });
    expect(dnr.rules()).toEqual([MAIN_FRAME_RULE]);
    expect(warn).toHaveBeenCalled();
  });

  it('rejects when even the full replace fails, and later syncs still run', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const dnr = fakeDnr();
    vi.mocked(dnr.api.updateDynamicRules).mockRejectedValueOnce(new Error('quota')).mockRejectedValueOnce(new Error('quota'));
    await expect(syncRules({ blocked: false, hideShorts: true, blockedUrl: BLOCKED }, dnr.api)).rejects.toThrow('quota');
    await syncRules({ blocked: false, hideShorts: true, blockedUrl: BLOCKED }, dnr.api);
    expect(dnr.rules()).toEqual([SHORTS_RULE]);
  });

  it('rejects when the rules read back differ (an update that silently did nothing)', async () => {
    const dnr = fakeDnr();
    vi.mocked(dnr.api.updateDynamicRules).mockResolvedValueOnce(undefined);
    await expect(syncRules({ blocked: true, hideShorts: true, blockedUrl: BLOCKED }, dnr.api)).rejects.toThrow('DNR rules not applied (wanted ids [1])');
    await syncRules({ blocked: true, hideShorts: true, blockedUrl: BLOCKED }, dnr.api);
    expect(dnr.rules().map((r) => r.id)).toEqual([1]);
  });
});
