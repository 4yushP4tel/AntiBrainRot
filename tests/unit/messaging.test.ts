import { describe, expect, it } from 'vitest';
import { isBackgroundPush, isContextInvalidated, sendRequest } from '@/lib/shared/messaging';
import { isExtensionPage, isYouTubeUrl } from '@/lib/shared/urls';

describe('sendRequest', () => {
  it('unwraps ok replies and throws on errors or missing replies', async () => {
    await expect(sendRequest({ type: 'getStatus' }, async () => ({ ok: true, value: 42 }))).resolves.toBe(42);
    await expect(sendRequest({ type: 'getStatus' }, async () => ({ ok: false, error: 'nope' }))).rejects.toThrow('nope');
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
});

describe('isBackgroundPush', () => {
  it('accepts the four push types with their payload object', () => {
    expect(isBackgroundPush({ type: 'status', status: {} })).toBe(true);
    expect(isBackgroundPush({ type: 'warning', event: {} })).toBe(true);
    expect(isBackgroundPush({ type: 'block', block: {} })).toBe(true);
    expect(isBackgroundPush({ type: 'config', config: {} })).toBe(true);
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

describe('urls', () => {
  it('isYouTubeUrl', () => {
    expect(isYouTubeUrl('https://www.youtube.com/watch?v=1')).toBe(true);
    expect(isYouTubeUrl('https://youtube.com/')).toBe(true);
    expect(isYouTubeUrl('http://m.youtube.com/')).toBe(true);
    expect(isYouTubeUrl('https://youtube.com.evil.example/')).toBe(false);
    expect(isYouTubeUrl('https://fakeyoutube.com/')).toBe(false);
    expect(isYouTubeUrl('chrome-extension://youtube.com/')).toBe(false);
    expect(isYouTubeUrl('not a url')).toBe(false);
    expect(isYouTubeUrl(undefined)).toBe(false);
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
