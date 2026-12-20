// Read-only access to the stored settings, shared by the background and the content script.
// Only the background ever WRITES storage (Step 4 adds the store); nothing here writes.
import { browser } from 'wxt/browser';
import type { HideSettings } from '@/types/settings';
import { readHideSettings, SETTINGS_STORAGE_KEY } from '@/lib/core/settings';

/** Current hide settings; storage errors or missing/malformed data fail closed (everything hidden). */
export async function readStoredHideSettings(): Promise<HideSettings> {
  try {
    const items = await browser.storage.local.get(SETTINGS_STORAGE_KEY);
    return readHideSettings(items[SETTINGS_STORAGE_KEY]);
  } catch {
    return readHideSettings(undefined);
  }
}

/** Calls `cb` with the new hide settings whenever the stored settings change. Returns an unsubscribe function. */
export function watchStoredHideSettings(cb: (hide: HideSettings) => void): () => void {
  const listener = (changes: Record<string, { newValue?: unknown }>, area: string) => {
    if (area !== 'local' || !(SETTINGS_STORAGE_KEY in changes)) return;
    cb(readHideSettings(changes[SETTINGS_STORAGE_KEY]?.newValue));
  };
  browser.storage.onChanged.addListener(listener);
  return () => browser.storage.onChanged.removeListener(listener);
}
