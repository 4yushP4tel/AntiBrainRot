// Persistent background state in chrome.storage.local, behind a promise queue.
// Only the background writes storage. Everything is sanitized on load (storage is untrusted: it may be
// corrupted, from an older version, or edited by hand), and `mutate` runs strictly one after another so
// concurrent heartbeats never lose an update.
import { browser } from 'wxt/browser';
import type { BuildFlavor, Settings } from '@/types/settings';
import type { UsageState } from '@/types/state';
import { defaultSettings, sanitizeSettings, SETTINGS_STORAGE_KEY } from '@/lib/core/settings';
import { sanitizeUsageState } from '@/lib/core/usage';
import { effectiveOffset, now as clockNow } from './clock';

export const USAGE_STORAGE_KEY = 'usage';
/** Dev clock offset (ms). Read and written only in non-production builds. */
export const DEV_CLOCK_OFFSET_KEY = 'devClockOffsetMs';

/** The part of `chrome.storage.local` the store needs (injectable for tests). */
export interface StorageAreaLike {
  get(keys: string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

export interface StoreSnapshot {
  settings: Settings;
  usage: UsageState;
  /** Always 0 in production. */
  devClockOffsetMs: number;
  /** Background time at load (`Date.now()` + offset). */
  now: number;
  /** False when stored settings were present but invalid (defaults are used instead). */
  settingsValid: boolean;
}

export interface StoreChange<R> {
  settings?: Settings;
  usage?: UsageState;
  devClockOffsetMs?: number;
  result: R;
  /** Runs inside the queue after the write succeeded (side effects that must stay in order). */
  after?: () => unknown;
}

export interface Store {
  readonly flavor: BuildFlavor;
  /**
   * Loads a sanitized snapshot, runs `fn`, writes the keys `fn` returned (only those whose value changed)
   * and resolves with `fn`'s result. Calls run strictly in order; a failing call does not block later ones.
   */
  mutate<R>(fn: (snapshot: StoreSnapshot) => StoreChange<R> | Promise<StoreChange<R>>): Promise<R>;
  /** A sanitized snapshot (queued like `mutate`, writes nothing). */
  read(): Promise<StoreSnapshot>;
}

export interface StoreOptions {
  flavor: BuildFlavor;
  area?: StorageAreaLike;
  /** Wall clock (tests). */
  wall?: () => number;
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Stored settings → valid settings (missing → defaults; invalid → defaults, flagged). */
export function loadSettings(raw: unknown, flavor: BuildFlavor): { settings: Settings; valid: boolean } {
  if (raw === undefined) return { settings: defaultSettings(), valid: true };
  const result = sanitizeSettings(raw, flavor);
  return result.ok ? { settings: result.settings, valid: true } : { settings: defaultSettings(), valid: false };
}

export function createStore({ flavor, area = browser.storage.local, wall = Date.now }: StoreOptions): Store {
  const keys = flavor === 'production' ? [SETTINGS_STORAGE_KEY, USAGE_STORAGE_KEY] : [SETTINGS_STORAGE_KEY, USAGE_STORAGE_KEY, DEV_CLOCK_OFFSET_KEY];
  let queue: Promise<unknown> = Promise.resolve();

  async function load(): Promise<{ snapshot: StoreSnapshot; raw: Record<string, unknown> }> {
    const raw = await area.get(keys);
    const devClockOffsetMs = effectiveOffset(raw[DEV_CLOCK_OFFSET_KEY], flavor);
    const t = clockNow(devClockOffsetMs, flavor, wall);
    const { settings, valid } = loadSettings(raw[SETTINGS_STORAGE_KEY], flavor);
    const usage = sanitizeUsageState(raw[USAGE_STORAGE_KEY], t);
    return { snapshot: { settings, usage, devClockOffsetMs, now: t, settingsValid: valid }, raw };
  }

  function mutate<R>(fn: (snapshot: StoreSnapshot) => StoreChange<R> | Promise<StoreChange<R>>): Promise<R> {
    const run = queue.then(async () => {
      const { snapshot, raw } = await load();
      const change = await fn(snapshot);
      const items: Record<string, unknown> = {};
      if (change.settings !== undefined && !same(change.settings, raw[SETTINGS_STORAGE_KEY])) {
        items[SETTINGS_STORAGE_KEY] = change.settings;
      }
      if (change.usage !== undefined && !same(change.usage, raw[USAGE_STORAGE_KEY])) {
        items[USAGE_STORAGE_KEY] = change.usage;
      }
      if (flavor !== 'production' && change.devClockOffsetMs !== undefined) {
        const offset = effectiveOffset(change.devClockOffsetMs, flavor);
        if (offset !== snapshot.devClockOffsetMs || raw[DEV_CLOCK_OFFSET_KEY] === undefined) items[DEV_CLOCK_OFFSET_KEY] = offset;
      }
      if (Object.keys(items).length) await area.set(items);
      await change.after?.();
      return change.result;
    });
    queue = run.catch(() => undefined);
    return run;
  }

  return {
    flavor,
    mutate,
    read: () => mutate((snapshot) => ({ result: snapshot })),
  };
}

export type AccessLevelResult = 'restricted' | 'unsupported' | `failed: ${string}`;

/**
 * Restricts `chrome.storage.local` to trusted contexts (extension pages + service worker), so content
 * scripts cannot read (or write) it. Content scripts get everything from the background by message.
 * Guarded: older Chrome versions (and some storage areas) do not support it.
 */
export async function restrictStorageToTrustedContexts(
  area: unknown = browser.storage.local,
): Promise<AccessLevelResult> {
  const setAccessLevel = (area as { setAccessLevel?: (o: { accessLevel: string }) => Promise<void> }).setAccessLevel;
  if (typeof setAccessLevel !== 'function') return 'unsupported';
  try {
    await setAccessLevel.call(area, { accessLevel: 'TRUSTED_CONTEXTS' });
    return 'restricted';
  } catch (error) {
    return `failed: ${error instanceof Error ? error.message : String(error)}`;
  }
}
