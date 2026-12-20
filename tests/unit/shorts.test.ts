import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { shortsIdFromPath, SHORTS_POLL_MS, startShortsRedirect, watchUrlForShorts } from '@/lib/content/shorts';

describe('shortsIdFromPath / watchUrlForShorts', () => {
  it.each([
    ['/shorts/abc', 'abc'],
    ['/shorts/a-B_9/', 'a-B_9'],
    ['/shorts/', null],
    ['/shorts', null],
    ['/@chan/shorts', null],
    ['/shorts/abc/extra', null],
    ['/watch', null],
  ])('%s → %s', (path, id) => {
    expect(shortsIdFromPath(path)).toBe(id);
  });

  it('builds a same-origin watch URL and drops the rest', () => {
    expect(watchUrlForShorts('https://www.youtube.com/shorts/abc?feature=share#t')).toBe(
      'https://www.youtube.com/watch?v=abc',
    );
    expect(watchUrlForShorts('https://m.youtube.com/shorts/xyz')).toBe('https://m.youtube.com/watch?v=xyz');
    expect(watchUrlForShorts('https://www.youtube.com/watch?v=abc')).toBeNull();
    expect(watchUrlForShorts('not a url')).toBeNull();
  });
});

function fakeWindow(href: string, { withNavigation = true } = {}) {
  const win = new EventTarget() as EventTarget & Record<string, unknown>;
  const location = {
    href,
    replace: vi.fn((url: string) => {
      location.href = url;
    }),
  };
  Object.assign(win, {
    document: new EventTarget(),
    location,
    setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
    setInterval: (fn: () => void, ms?: number) => setInterval(fn, ms),
    clearInterval: (id: ReturnType<typeof setInterval>) => clearInterval(id),
  });
  if (withNavigation) win.navigation = new EventTarget();
  return { win: win as unknown as Window, location, navigation: win.navigation as EventTarget | undefined };
}

describe('startShortsRedirect', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('redirects a Shorts page immediately when enabled', () => {
    const { win, location } = fakeWindow('https://www.youtube.com/shorts/abc');
    startShortsRedirect({ isEnabled: () => true, win });
    expect(location.replace).toHaveBeenCalledWith('https://www.youtube.com/watch?v=abc');
  });

  it('does nothing while disabled, and redirects once check() runs after enabling', () => {
    let enabled = false;
    const { win, location } = fakeWindow('https://www.youtube.com/shorts/abc');
    const r = startShortsRedirect({ isEnabled: () => enabled, win });
    vi.advanceTimersByTime(5 * SHORTS_POLL_MS);
    expect(location.replace).not.toHaveBeenCalled();
    enabled = true;
    r.check();
    expect(location.replace).toHaveBeenCalledOnce();
  });

  it('catches yt-navigate-finish', () => {
    const { win, location } = fakeWindow('https://www.youtube.com/');
    startShortsRedirect({ isEnabled: () => true, win });
    location.href = 'https://www.youtube.com/shorts/nav1';
    win.document.dispatchEvent(new Event('yt-navigate-finish'));
    expect(location.replace).toHaveBeenCalledWith('https://www.youtube.com/watch?v=nav1');
  });

  it('checks right after a Navigation API navigate event', () => {
    const { win, location, navigation } = fakeWindow('https://www.youtube.com/');
    startShortsRedirect({ isEnabled: () => true, win });
    navigation!.dispatchEvent(new Event('navigate'));
    location.href = 'https://www.youtube.com/shorts/nav2';
    vi.advanceTimersByTime(0);
    expect(location.replace).toHaveBeenCalledWith('https://www.youtube.com/watch?v=nav2');
  });

  it('falls back to polling (also without the Navigation API) and redirects only once', () => {
    const { win, location } = fakeWindow('https://www.youtube.com/', { withNavigation: false });
    startShortsRedirect({ isEnabled: () => true, win });
    location.replace.mockImplementation(() => undefined); // navigation pending: URL unchanged
    location.href = 'https://www.youtube.com/shorts/poll';
    vi.advanceTimersByTime(SHORTS_POLL_MS);
    vi.advanceTimersByTime(3 * SHORTS_POLL_MS);
    expect(location.replace).toHaveBeenCalledOnce();
  });

  it('retries after a back/forward-cache restore', () => {
    const { win, location } = fakeWindow('https://www.youtube.com/shorts/bf');
    location.replace.mockImplementation(() => undefined);
    startShortsRedirect({ isEnabled: () => true, win });
    win.dispatchEvent(new Event('pageshow'));
    expect(location.replace).toHaveBeenCalledTimes(2);
  });

  it('stop() removes every trigger', () => {
    const { win, location, navigation } = fakeWindow('https://www.youtube.com/');
    const r = startShortsRedirect({ isEnabled: () => true, win });
    r.stop();
    location.href = 'https://www.youtube.com/shorts/late';
    win.document.dispatchEvent(new Event('yt-navigate-finish'));
    navigation!.dispatchEvent(new Event('navigate'));
    win.dispatchEvent(new Event('pageshow'));
    vi.advanceTimersByTime(5 * SHORTS_POLL_MS);
    expect(location.replace).not.toHaveBeenCalled();
  });
});
