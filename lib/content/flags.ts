// Hide flags on <html>. hide.css hides everything by default ("fails closed"); the content script only
// ADDS opt-out tokens to `html[data-abr-off]` for settings the user switched off.
import { browser } from 'wxt/browser';
import type { ContentConfig } from '@/types/content';
import type { PushStamp } from '@/types/messages';
import type { HideSettings } from '@/types/settings';
import { readHideSettings } from '@/lib/core/settings';
import { isBackgroundPush, sendRequest } from '@/lib/shared/messaging';

export const OFF_ATTR = 'data-abr-off';

export type HideToken = 'thumbs' | 'shorts' | 'home' | 'related';

/** Setting → CSS token. Keep in sync with hide.css and docs/SELECTORS.md. */
export const HIDE_TOKENS: Readonly<Record<keyof HideSettings, HideToken>> = Object.freeze({
  thumbnails: 'thumbs',
  shorts: 'shorts',
  homeFeed: 'home',
  related: 'related',
});

/** Tokens for the settings that are switched off (only an explicit `false` turns hiding off). */
export function offTokens(hide: HideSettings): HideToken[] {
  return (Object.keys(HIDE_TOKENS) as (keyof HideSettings)[])
    .filter((key) => hide[key] === false)
    .map((key) => HIDE_TOKENS[key]);
}

/** The value `data-abr-off` should have, or null when nothing is switched off (attribute removed). */
export function offAttrValue(hide: HideSettings): string | null {
  const tokens = offTokens(hide);
  return tokens.length ? tokens.join(' ') : null;
}

type FlagTarget = Pick<Element, 'getAttribute' | 'setAttribute' | 'removeAttribute'>;

/** Writes the opt-out tokens onto `root` (default `<html>`). No-op if the attribute is already right. */
export function applyHideFlags(hide: HideSettings, root: FlagTarget = document.documentElement): void {
  const value = offAttrValue(hide);
  if (root.getAttribute(OFF_ATTR) === value) return;
  if (value === null) root.removeAttribute(OFF_ATTR);
  else root.setAttribute(OFF_ATTR, value);
}

// ---- Settings source ----
// The content script never touches chrome.storage: the background answers `getContentConfig` and pushes
// `config` whenever the settings change. These two functions are the only settings source it uses.

/** Current hide settings from the background (fails closed: everything hidden on error / malformed data). */
export async function getHideSettings(
  request: () => Promise<ContentConfig> = () => sendRequest({ type: 'getContentConfig' }),
): Promise<HideSettings> {
  try {
    return readHideSettings(await request());
  } catch {
    return readHideSettings(undefined);
  }
}

type PushListener = (message: unknown, sender: { id?: string }) => void;
export interface PushEvents {
  addListener(listener: PushListener): void;
  removeListener(listener: PushListener): void;
}

/**
 * Subscribes to `config` pushes from the background. `cb` also gets the push's ordering stamp (see
 * `createStampGate`). Returns an unsubscribe function.
 */
export function onHideSettingsChanged(
  cb: (hide: HideSettings, stamp: PushStamp) => void,
  events: PushEvents = browser.runtime.onMessage as unknown as PushEvents,
  extensionId: string = browser.runtime.id,
): () => void {
  const listener: PushListener = (message, sender) => {
    if (sender.id !== extensionId || !isBackgroundPush(message) || message.type !== 'config') return;
    cb(readHideSettings(message.config), message.stamp);
  };
  events.addListener(listener);
  return () => events.removeListener(listener);
}
