// Calls into the service worker's `__abrTest` hook (non-production builds only; see types/global.d.ts).
import type { BrowserContext, Worker } from '@playwright/test';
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

/** `promise`, or `fallback` after `ms` (a call into a stopped worker never settles). */
function within<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([promise.catch(() => fallback), new Promise<T>((r) => setTimeout(() => r(fallback), ms))]);
}

/**
 * Stops the extension's service worker (as Chrome does after 30 s idle) and resolves with the fresh worker
 * the next event starts. `wake` causes that event; by default an extension page is opened (its status
 * request starts the worker).
 */
export async function restartWorker(context: BrowserContext, extensionId: string, wake?: () => Promise<unknown>): Promise<Worker> {
  for (const w of context.serviceWorkers()) await within(w.evaluate(() => void Object.assign(globalThis, { abrOld: 1 })), 1_000, undefined);
  const page = context.pages()[0] ?? (await context.newPage());
  const cdp = await context.newCDPSession(page);
  const { targetInfos } = await cdp.send('Target.getTargets');
  for (const t of targetInfos.filter((t) => t.type === 'service_worker' && t.url.includes(extensionId))) {
    await cdp.send('Target.closeTarget', { targetId: t.targetId });
  }
  await cdp.detach();
  const doWake =
    wake ??
    (async () => {
      const p = await context.newPage();
      await p.goto(`chrome-extension://${extensionId}/popup.html`).catch(() => undefined);
      await p.waitForTimeout(300);
      await p.close();
    });
  const fresh = async (): Promise<Worker | null> => {
    for (const w of context.serviceWorkers()) {
      const old = await within(w.evaluate(() => (globalThis as { abrOld?: number }).abrOld ?? 0), 500, -1);
      if (old === 0) return w;
    }
    return null;
  };
  for (let i = 0; i < 60; i++) {
    if (i % 10 === 0) await within(doWake(), 3_000, undefined);
    const w = await fresh();
    if (w) return w;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('service worker did not restart');
}
