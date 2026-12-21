// Global typing for test hooks. Only present in non-production builds (never in the prod bundle;
// scripts/check-prod-bundle.mjs fails the build if the hook name leaks).
import type { DevCommand, DevRulesInfo, ResponseOf } from './messages';
import type { BuildFlavor, LimitSettings, Settings } from './settings';
import type { StatusSnapshot, UsageState } from './state';

/** Everything the background has stored plus the status it derives (see `__abrTest.getState`). */
export interface AbrTestState {
  settings: Settings;
  usage: UsageState;
  /** Dev clock offset added to `Date.now()` (always 0 in production). */
  devClockOffsetMs: number;
  /** Background time (`Date.now()` + offset) when the state was read. */
  now: number;
  status: StatusSnapshot;
  /** Real (not offset) fire time of the `abr-wake` alarm, or null when none is set. */
  wakeAlarmAt: number | null;
}

export interface AbrTestHook {
  readonly flavor: BuildFlavor;
  /** Runs a dev command in the service worker (same handler as the runtime message router). */
  dev: <C extends DevCommand>(command: C) => Promise<ResponseOf<C['type']>>;
  getState: () => Promise<AbrTestState>;
  setUsage: (usage: { dailyUsedMs?: number; sessionUsedMs?: number }) => Promise<StatusSnapshot>;
  setLimits: (limits: Partial<LimitSettings>) => Promise<StatusSnapshot>;
  advanceClock: (ms: number) => Promise<StatusSnapshot>;
  /** Runs the wake-alarm handler now (as if `abr-wake` fired). */
  fireAlarms: () => Promise<StatusSnapshot>;
  /** Default settings, fresh usage, clock offset 0. */
  reset: () => Promise<StatusSnapshot>;
  /** Runs the orphaned-tab check now (ignores the once-per-session flag); resolves with the reloaded tab ids. */
  reviveTabs: () => Promise<number[]>;
  /** Installed DNR rules, applied phase and recent effect failures (same as the bridge command `rules`). */
  rules: () => Promise<DevRulesInfo>;
}

declare global {
  var __abrTest: AbrTestHook | undefined;
}
