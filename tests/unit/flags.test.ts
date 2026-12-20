import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import type { HideSettings } from '@/types/settings';
import {
  applyHideFlags,
  getHideSettings,
  HIDE_TOKENS,
  OFF_ATTR,
  offAttrValue,
  offTokens,
  onHideSettingsChanged,
} from '@/lib/content/flags';
import { DEFAULT_SETTINGS, SETTINGS_STORAGE_KEY } from '@/lib/core/settings';

const ALL_ON: HideSettings = { thumbnails: true, shorts: true, homeFeed: true, related: true };
const ALL_OFF: HideSettings = { thumbnails: false, shorts: false, homeFeed: false, related: false };

function fakeRoot(initial: string | null = null) {
  const attrs = new Map<string, string>();
  if (initial !== null) attrs.set(OFF_ATTR, initial);
  return {
    attrs,
    getAttribute: vi.fn((n: string) => attrs.get(n) ?? null),
    setAttribute: vi.fn((n: string, v: string) => void attrs.set(n, v)),
    removeAttribute: vi.fn((n: string) => void attrs.delete(n)),
  };
}

describe('offTokens / offAttrValue', () => {
  it('has one CSS token per hide setting', () => {
    expect(HIDE_TOKENS).toEqual({ thumbnails: 'thumbs', shorts: 'shorts', homeFeed: 'home', related: 'related' });
    expect(Object.keys(HIDE_TOKENS).sort()).toEqual(Object.keys(DEFAULT_SETTINGS.hide).sort());
  });

  it('adds no token when everything is hidden (the fail-closed default)', () => {
    expect(offTokens(ALL_ON)).toEqual([]);
    expect(offAttrValue(ALL_ON)).toBeNull();
  });

  it('adds a token for each setting switched off, in a stable order', () => {
    expect(offTokens(ALL_OFF)).toEqual(['thumbs', 'shorts', 'home', 'related']);
    expect(offAttrValue({ ...ALL_ON, related: false, thumbnails: false })).toBe('thumbs related');
    expect(offAttrValue({ ...ALL_ON, homeFeed: false })).toBe('home');
  });

  it('only an explicit false switches hiding off', () => {
    const odd = { thumbnails: undefined, shorts: 0, homeFeed: 'no', related: null } as unknown as HideSettings;
    expect(offTokens(odd)).toEqual([]);
  });
});

describe('applyHideFlags', () => {
  it('sets, updates and removes the attribute', () => {
    const root = fakeRoot();
    applyHideFlags({ ...ALL_ON, shorts: false }, root);
    expect(root.attrs.get(OFF_ATTR)).toBe('shorts');
    applyHideFlags(ALL_OFF, root);
    expect(root.attrs.get(OFF_ATTR)).toBe('thumbs shorts home related');
    applyHideFlags(ALL_ON, root);
    expect(root.attrs.has(OFF_ATTR)).toBe(false);
  });

  it('removes tokens someone else wrote and does not touch a correct attribute', () => {
    const forged = fakeRoot('thumbs shorts');
    applyHideFlags(ALL_ON, forged);
    expect(forged.attrs.has(OFF_ATTR)).toBe(false);

    const ok = fakeRoot('home');
    applyHideFlags({ ...ALL_ON, homeFeed: false }, ok);
    expect(ok.setAttribute).not.toHaveBeenCalled();
    expect(ok.removeAttribute).not.toHaveBeenCalled();
  });
});

describe('getHideSettings / onHideSettingsChanged (chrome.storage.local, read-only)', () => {
  beforeEach(() => fakeBrowser.reset());

  it('defaults to everything hidden when nothing is stored', async () => {
    expect(await getHideSettings()).toEqual(ALL_ON);
  });

  it('reads the stored hide settings, failing closed per key', async () => {
    await fakeBrowser.storage.local.set({
      [SETTINGS_STORAGE_KEY]: { hide: { thumbnails: false, shorts: 'false', related: false } },
    });
    expect(await getHideSettings()).toEqual({ thumbnails: false, shorts: true, homeFeed: true, related: false });
  });

  it('fails closed when storage throws', async () => {
    vi.spyOn(fakeBrowser.storage.local, 'get').mockRejectedValueOnce(new Error('boom'));
    expect(await getHideSettings()).toEqual(ALL_ON);
  });

  it('reports changes of the settings key only, and can unsubscribe', async () => {
    const cb = vi.fn();
    const off = onHideSettingsChanged(cb);
    await fakeBrowser.storage.local.set({ other: 1 });
    expect(cb).not.toHaveBeenCalled();

    await fakeBrowser.storage.local.set({ [SETTINGS_STORAGE_KEY]: { hide: { homeFeed: false } } });
    expect(cb).toHaveBeenLastCalledWith({ ...ALL_ON, homeFeed: false });

    await fakeBrowser.storage.local.remove(SETTINGS_STORAGE_KEY);
    expect(cb).toHaveBeenLastCalledWith(ALL_ON);

    off();
    await fakeBrowser.storage.local.set({ [SETTINGS_STORAGE_KEY]: { hide: ALL_OFF } });
    expect(cb).toHaveBeenCalledTimes(2);
  });

  it('ignores other storage areas', async () => {
    const cb = vi.fn();
    onHideSettingsChanged(cb);
    await fakeBrowser.storage.sync.set({ [SETTINGS_STORAGE_KEY]: { hide: ALL_OFF } });
    expect(cb).not.toHaveBeenCalled();
  });
});
