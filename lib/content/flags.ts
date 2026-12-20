// Hide flags on <html>. hide.css hides everything by default ("fails closed"); the content script only
// ADDS opt-out tokens to `html[data-abr-off]` for settings the user switched off.
import type { HideSettings } from '@/types/settings';
import { readStoredHideSettings, watchStoredHideSettings } from '@/lib/shared/settings-storage';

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
// Step 3 reads chrome.storage.local directly (read-only). Step 4 replaces these two functions with the
// background's config messages/pushes; nothing else in the content script touches the settings source.

/** Current hide settings (fails closed: everything hidden on error / missing data). */
export function getHideSettings(): Promise<HideSettings> {
  return readStoredHideSettings();
}

/** Subscribes to hide-setting changes. Returns an unsubscribe function. */
export function onHideSettingsChanged(cb: (hide: HideSettings) => void): () => void {
  return watchStoredHideSettings(cb);
}
