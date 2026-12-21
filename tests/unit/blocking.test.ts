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
const MAIN_FRAME_RULE: DnrRule = {
  id: 1,
  priority: 2,
  action: { type: 'redirect', redirect: { extensionPath: '/blocked.html' } },
  condition: { requestDomains: DOMAINS, resourceTypes: ['main_frame'] },
};
const SUB_FRAME_RULE: DnrRule = {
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
  it('installs only the Shorts redirect (id 3) when Shorts are hidden and nothing is blocked', () => {
    expect(buildRules({ blocked: false, hideShorts: true })).toEqual([SHORTS_RULE]);
    expect(RULE_IDS).toEqual({ blockMainFrame: 1, blockSubFrame: 2, shortsRedirect: 3 });
  });

  it('installs nothing when Shorts are allowed', () => {
    expect(buildRules({ blocked: false, hideShorts: false })).toEqual([]);
  });

  it.each([true, false])('while blocked (hideShorts %s): page loads redirect, embeds blocked, no Shorts rule', (hideShorts) => {
    expect(buildRules({ blocked: true, hideShorts })).toEqual([MAIN_FRAME_RULE, SUB_FRAME_RULE]);
    expect(BLOCKED_PAGE_PATH).toBe('/blocked.html');
  });

  it('the block rules outrank the Shorts rule', () => {
    const [main] = buildRules({ blocked: true, hideShorts: true });
    expect(main?.priority).toBeGreaterThan(SHORTS_RULE.priority ?? 1);
  });

  it('returns fresh objects every call', () => {
    const a = buildRules({ blocked: false, hideShorts: true });
    a[0]!.priority = 9;
    expect(buildRules({ blocked: false, hideShorts: true })).toEqual([SHORTS_RULE]);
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

  it('blocking: Shorts rule out, block rules in (one update)', () => {
    expect(diffRules([SHORTS_RULE], buildRules({ blocked: true, hideShorts: true }))).toEqual({
      addRules: [MAIN_FRAME_RULE, SUB_FRAME_RULE],
      removeRuleIds: [3],
    });
  });

  it('unblocking: block rules out, Shorts rule back only if Shorts are hidden', () => {
    const blocked = buildRules({ blocked: true, hideShorts: true });
    expect(diffRules(blocked, buildRules({ blocked: false, hideShorts: true }))).toEqual({
      addRules: [SHORTS_RULE],
      removeRuleIds: [1, 2],
    });
    expect(diffRules(blocked, buildRules({ blocked: false, hideShorts: false }))).toEqual({
      addRules: [],
      removeRuleIds: [1, 2],
    });
  });

  it('staying blocked while the Shorts setting changes needs no update', () => {
    expect(diffRules(buildRules({ blocked: true, hideShorts: true }), buildRules({ blocked: true, hideShorts: false }))).toBeNull();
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
    expect(await syncRules({ blocked: false, hideShorts: true }, dnr.api)).toEqual({
      addRules: [SHORTS_RULE],
      removeRuleIds: [],
    });
    expect(await syncRules({ blocked: false, hideShorts: true }, dnr.api)).toBeNull();
    expect(dnr.updates).toHaveLength(1);
    expect(dnr.rules()).toEqual([SHORTS_RULE]);

    await syncRules({ blocked: false, hideShorts: false }, dnr.api);
    expect(dnr.rules()).toEqual([]);
    expect(dnr.updates).toHaveLength(2);
  });

  it('serialises concurrent calls (no duplicate-id errors, last call wins)', async () => {
    const dnr = fakeDnr();
    const results = await Promise.all([
      syncRules({ blocked: false, hideShorts: true }, dnr.api),
      syncRules({ blocked: false, hideShorts: true }, dnr.api),
      syncRules({ blocked: false, hideShorts: false }, dnr.api),
      syncRules({ blocked: false, hideShorts: true }, dnr.api),
    ]);
    expect(results.filter(Boolean)).toHaveLength(3);
    expect(dnr.rules()).toEqual([SHORTS_RULE]);
  });

  it('block → unblock round trip leaves exactly the Shorts rule', async () => {
    const dnr = fakeDnr([SHORTS_RULE]);
    await syncRules({ blocked: true, hideShorts: true }, dnr.api);
    expect(dnr.rules().map((r) => r.id).sort()).toEqual([1, 2]);
    await syncRules({ blocked: false, hideShorts: true }, dnr.api);
    expect(dnr.rules()).toEqual([SHORTS_RULE]);
  });

  it('rejects when the API fails, and later syncs still run', async () => {
    const dnr = fakeDnr();
    vi.mocked(dnr.api.updateDynamicRules).mockRejectedValueOnce(new Error('quota'));
    await expect(syncRules({ blocked: false, hideShorts: true }, dnr.api)).rejects.toThrow('quota');
    await syncRules({ blocked: false, hideShorts: true }, dnr.api);
    expect(dnr.rules()).toEqual([SHORTS_RULE]);
  });
});
