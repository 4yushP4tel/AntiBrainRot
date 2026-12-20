// The single wake-up alarm (`abr-wake`): fires at the earliest of the cooldown end and the daily reset,
// so the background re-evaluates (unblocks, resets) even when no tab is beating. Status is also
// re-evaluated lazily on every message, so a late alarm never keeps anyone blocked.
import { browser, type Browser } from 'wxt/browser';

export const WAKE_ALARM = 'abr-wake';

/** The part of `chrome.alarms` used here (injectable for tests). */
export interface AlarmsApi {
  get(name: string): Promise<Browser.alarms.Alarm | undefined>;
  create(name: string, info: Browser.alarms.AlarmCreateInfo): Promise<void>;
}

/** Last `when` requested in this worker's life. Chrome may clamp/delay alarms, so `scheduledTime` can differ. */
let lastRequested: number | null = null;

/** Test seam: forget the last requested time (as after a service-worker restart). */
export function resetWakeMemory(): void {
  lastRequested = null;
}

/**
 * Creates or moves the `abr-wake` alarm to the REAL wall-clock time `when`. No-op (returns false) when the
 * alarm already exists for that time, so frequent re-evaluation never keeps pushing it into the future.
 * A time in the past fires as soon as Chrome allows.
 */
export async function scheduleWake(
  when: number,
  api: AlarmsApi = browser.alarms,
  wall: () => number = Date.now,
): Promise<boolean> {
  if (!Number.isFinite(when)) throw new Error(`scheduleWake: invalid time ${String(when)}`);
  const want = Math.round(when);
  const existing = await api.get(WAKE_ALARM);
  if (existing && (existing.scheduledTime === want || lastRequested === want)) return false;
  await api.create(WAKE_ALARM, { when: Math.max(want, wall() + 1) });
  lastRequested = want;
  return true;
}
