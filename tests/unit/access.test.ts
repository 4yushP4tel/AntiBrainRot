import { describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { ACCESS_NOTICE_KEY, createAccessNotice, siteAccessGranted } from '@/lib/background/access';
import { ACCESS_WITHHELD_TEXT } from '@/lib/shared/status-text';

describe('site access', () => {
  it('checks all three YouTube host patterns', async () => {
    const contains = vi.fn(async () => false);
    expect(await siteAccessGranted({ contains })).toBe(false);
    expect(contains).toHaveBeenCalledWith({ origins: ['*://*.youtube.com/*', '*://youtu.be/*', '*://*.youtube-nocookie.com/*'] });
  });

  it('notifies once per browser session, and again after access came back', async () => {
    fakeBrowser.reset();
    const notify = vi.fn(async () => undefined);
    const session = fakeBrowser.storage.session as never;
    const notice = createAccessNotice(session, notify);
    await notice.withheld();
    await createAccessNotice(session, notify).withheld(); // a restarted worker
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith('Site access withheld', expect.stringContaining(ACCESS_WITHHELD_TEXT));
    expect((await fakeBrowser.storage.session.get(ACCESS_NOTICE_KEY))[ACCESS_NOTICE_KEY]).toBe(true);
    await notice.restored();
    await notice.withheld();
    expect(notify).toHaveBeenCalledTimes(2);
  });
});
