import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import type { ContentConfig } from '@/types/content';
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
import { DEFAULT_SETTINGS } from '@/lib/core/settings';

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

describe('getHideSettings / onHideSettingsChanged (background messages, no storage)', () => {
  beforeEach(() => fakeBrowser.reset());

  const config = (hide: unknown): ContentConfig =>
    ({ hide, heartbeatMs: 2000, devBridge: true, blockedUrl: 'chrome-extension://x/blocked.html' }) as ContentConfig;

  it('asks the background for the content config', async () => {
    const request = vi.fn(async () => config({ ...ALL_ON, homeFeed: false }));
    expect(await getHideSettings(request)).toEqual({ ...ALL_ON, homeFeed: false });
    expect(request).toHaveBeenCalledOnce();
  });

  it('uses the getContentConfig request by default', async () => {
    fakeBrowser.runtime.onMessage.addListener((msg: unknown, _sender, sendResponse: (r: unknown) => void) => {
      expect(msg).toEqual({ type: 'getContentConfig' });
      sendResponse({ ok: true, value: config({ ...ALL_ON, related: false }) });
      return true;
    });
    expect(await getHideSettings()).toEqual({ ...ALL_ON, related: false });
  });

  it('fails closed per key on malformed data', async () => {
    expect(await getHideSettings(async () => config({ thumbnails: false, shorts: 'false', related: false }))).toEqual({
      thumbnails: false,
      shorts: true,
      homeFeed: true,
      related: false,
    });
  });

  it('fails closed when the background errors or is unreachable', async () => {
    expect(await getHideSettings(() => Promise.reject(new Error('boom')))).toEqual(ALL_ON);
    // fakeBrowser: no listener → sendMessage rejects.
    expect(await getHideSettings()).toEqual(ALL_ON);
  });

  it('never reads chrome.storage', async () => {
    const get = vi.spyOn(fakeBrowser.storage.local, 'get');
    await getHideSettings(async () => config(ALL_OFF));
    expect(get).not.toHaveBeenCalled();
  });

  it('reports config pushes from this extension only, and can unsubscribe', () => {
    const listeners = new Set<(m: unknown, s: { id?: string }) => void>();
    const events = { addListener: (l: never) => void listeners.add(l), removeListener: (l: never) => void listeners.delete(l) };
    const emit = (m: unknown, id = 'me') => listeners.forEach((l) => l(m, { id }));
    const cb = vi.fn();
    const off = onHideSettingsChanged(cb, events, 'me');

    const stamp = { epoch: 'e', seq: 1 };
    emit({ type: 'status', status: {}, stamp });
    emit({ type: 'config', config: config(ALL_OFF), stamp }, 'someone-else');
    emit({ type: 'config', stamp });
    emit({ type: 'config', config: config(ALL_OFF) }); // unstamped
    expect(cb).not.toHaveBeenCalled();

    emit({ type: 'config', config: config({ ...ALL_ON, homeFeed: false }), stamp });
    expect(cb).toHaveBeenLastCalledWith({ ...ALL_ON, homeFeed: false }, stamp);
    emit({ type: 'config', config: config({ homeFeed: 'no' }), stamp: { epoch: 'e', seq: 2 } });
    expect(cb).toHaveBeenLastCalledWith(ALL_ON, { epoch: 'e', seq: 2 });

    off();
    emit({ type: 'config', config: config(ALL_OFF), stamp });
    expect(cb).toHaveBeenCalledTimes(2);
  });

  it('listens on runtime.onMessage by default', async () => {
    const cb = vi.fn();
    onHideSettingsChanged(cb);
    const stamp = { epoch: 'e', seq: 3 };
    await fakeBrowser.runtime.onMessage.trigger({ type: 'config', config: config(ALL_OFF), stamp }, { id: fakeBrowser.runtime.id }, () => undefined);
    expect(cb).toHaveBeenCalledWith(ALL_OFF, stamp);
  });
});
