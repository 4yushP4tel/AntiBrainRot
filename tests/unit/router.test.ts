import { describe, expect, it, vi } from 'vitest';
import { createRouter, type AppHandlers, type MessageSender } from '@/lib/background/router';

const ID = 'abcdefghijklmnopabcdefghijklmnop';
const YT_TAB: MessageSender = { id: ID, tab: { id: 7 }, frameId: 0, url: 'https://www.youtube.com/watch?v=x', origin: 'https://www.youtube.com' };
const OPTIONS: MessageSender = { id: ID, url: `chrome-extension://${ID}/options.html`, origin: `chrome-extension://${ID}` };
const OPTIONS_IN_TAB: MessageSender = { ...OPTIONS, tab: { id: 3 }, frameId: 0 };
const POPUP: MessageSender = { id: ID, url: `chrome-extension://${ID}/popup.html`, origin: `chrome-extension://${ID}` };

function setup(dev?: (cmd: unknown) => Promise<unknown>) {
  const handlers = {
    heartbeat: vi.fn(async (_req, tabId: number) => ({ beat: tabId })),
    getContentConfig: vi.fn(async () => 'config'),
    getStatus: vi.fn(async () => 'status'),
    saveSettings: vi.fn(async () => ({ ok: true })),
  } as unknown as AppHandlers & Record<keyof AppHandlers, ReturnType<typeof vi.fn>>;
  const route = createRouter({ extensionId: ID, optionsPath: '/options.html', handlers, dev });
  return { route, handlers };
}

describe('router: sender validation', () => {
  it('rejects messages from another extension or without an id', async () => {
    const { route, handlers } = setup();
    expect(await route({ type: 'getStatus' }, { ...POPUP, id: 'other' })).toEqual({ ok: false, error: 'foreign sender' });
    expect(await route({ type: 'getStatus' }, { url: POPUP.url })).toMatchObject({ ok: false });
    expect(handlers.getStatus).not.toHaveBeenCalled();
  });

  it('rejects when the router has no extension id', async () => {
    const route = createRouter({ extensionId: '', optionsPath: '/options.html', handlers: setup().handlers });
    expect(await route({ type: 'getStatus' }, { id: '' })).toMatchObject({ ok: false });
  });

  it('rejects malformed messages and unknown types', async () => {
    const { route } = setup();
    expect(await route(null, POPUP)).toMatchObject({ ok: false, error: 'message must be an object' });
    expect(await route('getStatus', POPUP)).toMatchObject({ ok: false });
    expect(await route({ type: 5 }, POPUP)).toMatchObject({ ok: false, error: 'message type must be a string' });
    expect(await route({ type: 'nope' }, POPUP)).toMatchObject({ ok: false, error: 'unknown request "nope"' });
  });

  it('answers getStatus / getContentConfig for any sender of this extension', async () => {
    const { route } = setup();
    expect(await route({ type: 'getStatus' }, YT_TAB)).toEqual({ ok: true, value: 'status' });
    expect(await route({ type: 'getContentConfig' }, YT_TAB)).toEqual({ ok: true, value: 'config' });
    expect(await route({ type: 'getStatus' }, POPUP)).toEqual({ ok: true, value: 'status' });
  });

  it('wraps handler errors in the reply', async () => {
    const { route, handlers } = setup();
    handlers.getStatus.mockRejectedValueOnce(new Error('disk full'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await route({ type: 'getStatus' }, POPUP)).toEqual({ ok: false, error: 'disk full' });
    handlers.getStatus.mockRejectedValueOnce('plain');
    expect(await route({ type: 'getStatus' }, POPUP)).toEqual({ ok: false, error: 'plain' });
  });
});

describe('router: heartbeat', () => {
  it('uses the tab id from the sender, never from the payload', async () => {
    const { route, handlers } = setup();
    const reply = await route({ type: 'heartbeat', visible: true, reason: 'interval', tabId: 999 }, YT_TAB);
    expect(reply).toEqual({ ok: true, value: { beat: 7 } });
    expect(handlers.heartbeat).toHaveBeenCalledWith({ type: 'heartbeat', visible: true, reason: 'interval' }, 7);
  });

  it.each([
    ['no tab (extension page)', POPUP],
    ['negative tab id', { ...YT_TAB, tab: { id: -1 } }],
    ['a sub frame', { ...YT_TAB, frameId: 3 }],
    ['a non-YouTube page', { ...YT_TAB, url: 'https://evil.example/' }],
    ['a look-alike host', { ...YT_TAB, url: 'https://notyoutube.com/' }],
  ])('rejects heartbeats from %s', async (_name, sender) => {
    const { route, handlers } = setup();
    expect(await route({ type: 'heartbeat', visible: true, reason: 'start' }, sender as MessageSender)).toMatchObject({ ok: false });
    expect(handlers.heartbeat).not.toHaveBeenCalled();
  });

  it('validates the payload', async () => {
    const { route } = setup();
    expect(await route({ type: 'heartbeat', visible: 'yes', reason: 'start' }, YT_TAB)).toMatchObject({ ok: false });
    expect(await route({ type: 'heartbeat', visible: true, reason: 'boom' }, YT_TAB)).toMatchObject({ ok: false });
    expect(await route({ type: 'heartbeat', visible: false, reason: 'pagehide' }, { ...YT_TAB, url: 'https://music.youtube.com/' })).toMatchObject({ ok: true });
  });
});

describe('router: saveSettings', () => {
  it('accepts it from the options page (popup-style and opened in a tab)', async () => {
    const { route, handlers } = setup();
    expect(await route({ type: 'saveSettings', settings: { a: 1 } }, OPTIONS)).toEqual({ ok: true, value: { ok: true } });
    expect(await route({ type: 'saveSettings', settings: { a: 1 } }, OPTIONS_IN_TAB)).toMatchObject({ ok: true });
    expect(handlers.saveSettings).toHaveBeenCalledWith({ a: 1 });
  });

  it.each([
    ['a content script in a YouTube tab', YT_TAB],
    ['the popup', POPUP],
    ['another extension options page', { ...OPTIONS, url: 'chrome-extension://other/options.html' }],
    ['a wrong origin', { ...OPTIONS, origin: 'https://www.youtube.com' }],
    ['an options page in a sub frame', { ...OPTIONS_IN_TAB, frameId: 2 }],
    ['a foreign extension id', { ...OPTIONS, id: 'other' }],
    ['no url', { id: ID }],
  ])('rejects it from %s', async (_name, sender) => {
    const { route, handlers } = setup();
    expect(await route({ type: 'saveSettings', settings: {} }, sender as MessageSender)).toMatchObject({ ok: false });
    expect(handlers.saveSettings).not.toHaveBeenCalled();
  });
});

describe('router: dev commands', () => {
  it('are unknown without a dev handler (production builds pass none)', async () => {
    const { route } = setup();
    expect(await route({ type: 'dev:reset' }, POPUP)).toEqual({ ok: false, error: 'unknown request "dev:reset"' });
  });

  it('go to the dev handler when there is one, still only from this extension', async () => {
    const dev = vi.fn(async () => 'dev-ok');
    const { route } = setup(dev);
    expect(await route({ type: 'dev:advanceClock', ms: 5 }, YT_TAB)).toEqual({ ok: true, value: 'dev-ok' });
    expect(dev).toHaveBeenCalledWith({ type: 'dev:advanceClock', ms: 5 });
    expect(await route({ type: 'dev:reset' }, { ...POPUP, id: 'other' })).toMatchObject({ ok: false });
    expect(dev).toHaveBeenCalledTimes(1);
  });
});
