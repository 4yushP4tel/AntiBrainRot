// Calls into the service worker's `__abrTest` hook (non-production builds only; see types/global.d.ts).
import type { Worker } from '@playwright/test';
import type { AbrTestState } from '../../../types/global';
import type { LimitSettings } from '../../../types/settings';
import type { StatusSnapshot } from '../../../types/state';

type Hook = NonNullable<typeof globalThis.__abrTest>;

async function hook(serviceWorker: Worker): Promise<void> {
  // The hook is installed synchronously in the worker's main(); wait in case the worker is still starting.
  await serviceWorker.evaluate(async () => {
    for (let i = 0; i < 50 && !globalThis.__abrTest; i++) await new Promise((r) => setTimeout(r, 20));
    if (!globalThis.__abrTest) throw new Error('__abrTest hook missing (production build?)');
  });
}

export async function getState(serviceWorker: Worker): Promise<AbrTestState> {
  await hook(serviceWorker);
  return serviceWorker.evaluate(() => (globalThis.__abrTest as Hook).getState());
}

export async function resetState(serviceWorker: Worker): Promise<StatusSnapshot> {
  await hook(serviceWorker);
  return serviceWorker.evaluate(() => (globalThis.__abrTest as Hook).reset());
}

export async function setLimits(serviceWorker: Worker, limits: Partial<LimitSettings>): Promise<StatusSnapshot> {
  await hook(serviceWorker);
  return serviceWorker.evaluate((l) => (globalThis.__abrTest as Hook).setLimits(l), limits);
}

export async function setUsage(
  serviceWorker: Worker,
  usage: { dailyUsedMs?: number; sessionUsedMs?: number },
): Promise<StatusSnapshot> {
  await hook(serviceWorker);
  return serviceWorker.evaluate((u) => (globalThis.__abrTest as Hook).setUsage(u), usage);
}

export async function advanceClock(serviceWorker: Worker, ms: number): Promise<StatusSnapshot> {
  await hook(serviceWorker);
  return serviceWorker.evaluate((m) => (globalThis.__abrTest as Hook).advanceClock(m), ms);
}

export async function fireAlarms(serviceWorker: Worker): Promise<StatusSnapshot> {
  await hook(serviceWorker);
  return serviceWorker.evaluate(() => (globalThis.__abrTest as Hook).fireAlarms());
}

/** Ids of the extension's open system notifications. */
export async function notificationIds(serviceWorker: Worker): Promise<string[]> {
  return serviceWorker.evaluate(async () => {
    const { chrome } = globalThis as unknown as { chrome: { notifications: { getAll(): Promise<Record<string, boolean>> } } };
    return Object.keys(await chrome.notifications.getAll());
  });
}
