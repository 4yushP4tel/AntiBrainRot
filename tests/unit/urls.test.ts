import { describe, expect, it } from 'vitest';
import {
  BLOCKABLE_TAB_PATTERNS,
  BLOCKED_DOMAINS,
  blockedPageUrl,
  isBlockableUrl,
  isExtensionPage,
  isCountedUrl,
  EXEMPT_TAB_PATTERNS,
  YOUTUBE_TAB_PATTERNS,
  returnUrlFromSearch,
} from '@/lib/shared/urls';

const BLOCKED = 'chrome-extension://abc/blocked.html';

describe('isBlockableUrl', () => {
  it.each([
    'https://www.youtube.com/watch?v=a',
    'https://youtube.com/',
    'http://m.youtube.com/',
    'https://music.youtube.com/',
    'https://youtu.be/abc',
    'https://www.youtube-nocookie.com/embed/x',
    'https://youtube-nocookie.com/embed/x',
  ])('%s is blockable', (url) => {
    expect(isBlockableUrl(url)).toBe(true);
  });

  it.each([
    undefined,
    null,
    '',
    'not a url',
    'https://example.com/?next=https://www.youtube.com/',
    'https://notyoutube.com/',
    'https://accounts.youtube.com/accounts/SetSID?continue=https://mail.google.com/',
    'http://accounts.youtube.com/',
    'https://youtube.com.evil.com/',
    'https://evilyoutu.be/',
    'ftp://www.youtube.com/',
    'javascript:alert(1)//youtube.com',
    BLOCKED,
  ])('%s is not blockable', (url) => {
    expect(isBlockableUrl(url)).toBe(false);
  });

  it('domains and tab patterns cover the same three sites', () => {
    expect(BLOCKED_DOMAINS).toEqual(['youtube.com', 'youtu.be', 'youtube-nocookie.com']);
    expect(BLOCKABLE_TAB_PATTERNS).toEqual(['*://*.youtube.com/*', '*://youtu.be/*', '*://*.youtube-nocookie.com/*']);
  });
});

describe('blockedPageUrl', () => {
  it('remembers a YouTube origin url, encoded', () => {
    const from = 'https://www.youtube.com/watch?v=a&t=10#x';
    const url = blockedPageUrl(BLOCKED, from);
    expect(url).toBe(`${BLOCKED}?from=${encodeURIComponent(from)}`);
    expect(new URL(url).searchParams.get('from')).toBe(from);
  });

  it.each([undefined, null, 'https://example.com/', 'javascript:alert(1)'])('drops a non-YouTube from (%s)', (from) => {
    expect(blockedPageUrl(BLOCKED, from)).toBe(BLOCKED);
  });
});

describe('returnUrlFromSearch', () => {
  it('returns a valid YouTube url (round trip with blockedPageUrl)', () => {
    const from = 'https://www.youtube.com/watch?v=a&list=b';
    expect(returnUrlFromSearch(new URL(blockedPageUrl(BLOCKED, from)).search)).toBe(from);
    expect(returnUrlFromSearch('?from=https%3A%2F%2Fyoutu.be%2Fabc')).toBe('https://youtu.be/abc');
  });

  it('reads the raw form the DNR redirect writes (everything after ?from=, its own ? and & included)', () => {
    expect(returnUrlFromSearch('?from=https://www.youtube.com/results?search_query=chess&sp=x')).toBe(
      'https://www.youtube.com/results?search_query=chess&sp=x',
    );
    expect(returnUrlFromSearch('?from=https://youtu.be/abc?t=5')).toBe('https://youtu.be/abc?t=5');
    expect(returnUrlFromSearch('?from=http://m.youtube.com/watch?v=a%20b')).toBe('http://m.youtube.com/watch?v=a%20b');
  });

  it.each([
    '?from=https://evil.com/?u=https://www.youtube.com/',
    '?from=https://www.youtube.com.evil.com/',
    '?from=javascript:alert(1)//https://www.youtube.com/',
    '?x=1&from=https://evil.com/',
  ])('rejects the raw form %s', (search) => {
    expect(returnUrlFromSearch(search)).toBeNull();
  });

  it.each([
    '',
    '?',
    '?from=',
    '?other=https%3A%2F%2Fwww.youtube.com%2F',
    '?from=javascript%3Aalert(1)',
    '?from=data%3Atext%2Fhtml%2C%3Cscript%3E',
    '?from=https%3A%2F%2Fevil.com%2F%3Fyoutube.com',
    '?from=https%3A%2F%2Fwww.youtube.com.evil.com%2F',
    '?from=%2F%2Fwww.youtube.com%2F',
    '?from=chrome-extension%3A%2F%2Fabc%2Foptions.html',
  ])('rejects %s', (search) => {
    expect(returnUrlFromSearch(search)).toBeNull();
  });
});

describe('existing helpers', () => {
  it('isCountedUrl covers youtube.com and youtube-nocookie.com pages (content-script hosts), never accounts.youtube.com', () => {
    expect(isCountedUrl('https://www.youtube.com/')).toBe(true);
    expect(isCountedUrl('https://www.youtube-nocookie.com/embed/x')).toBe(true);
    expect(isCountedUrl('https://youtube-nocookie.com/embed/x')).toBe(true);
    expect(isCountedUrl('https://youtu.be/a')).toBe(false);
    expect(isCountedUrl('https://accounts.youtube.com/accounts/SetSID?continue=https://mail.google.com/')).toBe(false);
    expect(isCountedUrl('https://studio.youtube.com/')).toBe(true);
    expect(YOUTUBE_TAB_PATTERNS).toEqual(['*://*.youtube.com/*', '*://*.youtube-nocookie.com/*']);
    expect(EXEMPT_TAB_PATTERNS).toEqual(['*://accounts.youtube.com/*']);
  });

  it('isExtensionPage', () => {
    expect(isExtensionPage(BLOCKED, 'abc', '/blocked.html')).toBe(true);
    expect(isExtensionPage(BLOCKED, 'abc', '/options.html')).toBe(false);
  });
});
