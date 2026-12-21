import { describe, expect, it } from 'vitest';
import { BackgroundReplyError, createStampGate, isBackgroundPush, isContextInvalidated, sendRequest } from '@/lib/shared/messaging';
import { isExtensionPage, isCountedUrl } from '@/lib/shared/urls';

describe('sendRequest', () => {
  it('unwraps ok replies and throws on errors or missing replies', async () => {
    await expect(sendRequest({ type: 'getStatus' }, async () => ({ ok: true, value: 42 }))).resolves.toBe(42);
    await expect(sendRequest({ type: 'getStatus' }, async () => ({ ok: false, error: 'nope' }))).rejects.toThrow('nope');
    await expect(sendRequest({ type: 'getStatus' }, async () => ({ ok: false, error: 'x' }))).rejects.toBeInstanceOf(BackgroundReplyError);
    await expect(sendRequest({ type: 'getStatus' }, async () => undefined)).rejects.toThrow('No reply');
    await expect(sendRequest({ type: 'getStatus' }, async () => ({ value: 1 }))).rejects.toThrow('No reply');
  });
});

describe('isContextInvalidated', () => {
  it('recognises the invalidated-context error', () => {
    expect(isContextInvalidated(new Error('Extension context invalidated.'))).toBe(true);
    expect(isContextInvalidated('Error: Extension context invalidated')).toBe(true);
    expect(isContextInvalidated(new Error('Could not establish connection'))).toBe(false);
  });

  it('never treats a background reply error as invalidation, whatever its text', () => {
    expect(isContextInvalidated(new BackgroundReplyError('Extension context invalidated.'))).toBe(false);
    expect(new BackgroundReplyError('x').name).toBe('BackgroundReplyError');
  });
});

describe('isBackgroundPush', () => {
  const stamp = { epoch: 'e', seq: 1 };

  it('accepts the four push types with their payload object and a stamp', () => {
    expect(isBackgroundPush({ type: 'status', status: {}, stamp })).toBe(true);
    expect(isBackgroundPush({ type: 'warning', event: {}, stamp })).toBe(true);
    expect(isBackgroundPush({ type: 'block', block: {}, stamp })).toBe(true);
    expect(isBackgroundPush({ type: 'config', config: {}, stamp })).toBe(true);
  });

  it('rejects pushes without a valid stamp', () => {
    expect(isBackgroundPush({ type: 'status', status: {} })).toBe(false);
    expect(isBackgroundPush({ type: 'status', status: {}, stamp: { epoch: 1, seq: 1 } })).toBe(false);
    expect(isBackgroundPush({ type: 'status', status: {}, stamp: { epoch: 'e', seq: NaN } })).toBe(false);
    expect(isBackgroundPush({ type: 'status', status: {}, stamp: null })).toBe(false);
  });

  it('rejects requests, missing payloads and junk', () => {
    expect(isBackgroundPush({ type: 'getStatus' })).toBe(false);
    expect(isBackgroundPush({ type: 'status' })).toBe(false);
    expect(isBackgroundPush({ type: 'config', config: null })).toBe(false);
    expect(isBackgroundPush({ type: 'toString', toString: {} })).toBe(false);
    expect(isBackgroundPush(null)).toBe(false);
    expect(isBackgroundPush('status')).toBe(false);
  });
});

describe('createStampGate', () => {
  it('drops older stamps of the same epoch, accepts equal and newer ones', () => {
    const gate = createStampGate();
    expect(gate.seen).toBe(false);
    expect(gate.accept({ epoch: 'a', seq: 5 })).toBe(true);
    expect(gate.seen).toBe(true);
    expect(gate.accept({ epoch: 'a', seq: 4 })).toBe(false);
    expect(gate.accept({ epoch: 'a', seq: 5 })).toBe(true);
    expect(gate.accept({ epoch: 'a', seq: 9 })).toBe(true);
    expect(gate.accept({ epoch: 'a', seq: 6 })).toBe(false);
  });

  it('treats a new epoch (restarted worker) as newer and refuses malformed stamps', () => {
    const gate = createStampGate();
    expect(gate.accept({ epoch: 'a', seq: 50 })).toBe(true);
    expect(gate.accept({ epoch: 'b', seq: 1 })).toBe(true);
    expect(gate.accept({ epoch: 'b', seq: 0 })).toBe(false);
    expect(gate.accept(undefined)).toBe(false);
    expect(gate.accept({ epoch: 'b' })).toBe(false);
  });
});

describe('urls', () => {
  it('isCountedUrl', () => {
    expect(isCountedUrl('https://www.youtube.com/watch?v=1')).toBe(true);
    expect(isCountedUrl('https://youtube.com/')).toBe(true);
    expect(isCountedUrl('http://m.youtube.com/')).toBe(true);
    expect(isCountedUrl('https://youtube.com.evil.example/')).toBe(false);
    expect(isCountedUrl('https://fakeyoutube.com/')).toBe(false);
    expect(isCountedUrl('chrome-extension://youtube.com/')).toBe(false);
    expect(isCountedUrl('not a url')).toBe(false);
    expect(isCountedUrl(undefined)).toBe(false);
  });

  it('isExtensionPage', () => {
    expect(isExtensionPage('chrome-extension://abc/options.html', 'abc', '/options.html')).toBe(true);
    expect(isExtensionPage('chrome-extension://abc/options.html?x#y', 'abc', '/options.html')).toBe(true);
    expect(isExtensionPage('chrome-extension://abc/popup.html', 'abc', '/options.html')).toBe(false);
    expect(isExtensionPage('chrome-extension://abd/options.html', 'abc', '/options.html')).toBe(false);
    expect(isExtensionPage('https://abc/options.html', 'abc', '/options.html')).toBe(false);
    expect(isExtensionPage('::', 'abc', '/options.html')).toBe(false);
    expect(isExtensionPage(undefined, 'abc', '/options.html')).toBe(false);
    expect(isExtensionPage('chrome-extension://abc/options.html', '', '/options.html')).toBe(false);
  });
});
