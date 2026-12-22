// Background orchestration: every message, alarm and startup goes through `evaluateAndApply`, which runs
// inside the store's queue: load (sanitized) → optional update → evaluate → write → DNR rules → wake alarm
// → pushes. Browser APIs are injected so this is unit-testable.
import type { ContentConfig, HeartbeatReason, ToastPayload } from '@/types/content';
import type {
  BackgroundPush,
  HeartbeatResponse,
  PushStamp,
  SaveSettingsResponse,
  WarningCheck,
  WarningRecord,
} from '@/types/messages';
import type { BuildFlavor, Settings } from '@/types/settings';
import type { EvaluateResult, Phase, StatusSnapshot, UsageState } from '@/types/state';
import { applyHeartbeat, applyTabGone } from '@/lib/core/accounting';
import { timingFor } from '@/lib/core/constants';
import { applySettingsChange, computeStatus, evaluate, msUntilLimit } from '@/lib/core/evaluate';
import { sanitizeSettings } from '@/lib/core/settings';
import { warningToast } from '@/lib/shared/status-text';
import type { RuleInputs } from './blocking';
import type { BlockPush } from './enforce';
import { now as clockNow, toRealTime } from './clock';
import type { Store, StoreSnapshot } from './store';

/** Changes an update makes before evaluation (unset fields stay as loaded). */
export interface StateUpdate {
  settings?: Settings;
  usage?: UsageState;
  devClockOffsetMs?: number;
}

export type Update = (snapshot: StoreSnapshot) => StateUpdate;

/** An evaluation plus its ordering stamp (shared by the pushes it caused). */
export type Evaluation = EvaluateResult & { stamp: PushStamp };

export interface ControllerDeps {
  store: Store;
  flavor: BuildFlavor;
  /** Absolute URL of `blocked.html`. */
  blockedUrl: string;
  syncRules(inputs: RuleInputs): Promise<unknown>;
  /** Schedules the wake alarm at a REAL wall-clock time. */
  scheduleWake(whenReal: number): Promise<unknown>;
  /** Push to every YouTube tab (fire and forget; must keep call order, see `createPushQueue`). */
  pushToTabs(push: BackgroundPush): Promise<unknown>;
  /** Push to open extension pages (fire and forget; same queue as `pushToTabs`). */
  pushToPages(push: BackgroundPush): Promise<unknown>;
  /**
   * Called once per transition to blocked: send the `block` push and get every tab off YouTube (same queue
   * as the pushes; see lib/background/enforce.ts).
   */
  enforceBlock(push: BlockPush): Promise<unknown>;
  /** System notification for a warning (only called when `settings.warnings.systemNotification` is on). */
  showNotification(toast: ToastPayload): Promise<unknown>;
  /**
   * Whether the extension currently has access to the YouTube host patterns (`permissions.contains`; the
   * user can withhold it in Chrome's site access menu). Absent = always granted (tests). Failing = withheld.
   */
  siteAccess?(): Promise<boolean>;
  /** Called when site access is found withheld after it was not (the background notifies once). */
  onAccessWithheld?(): Promise<unknown>;
  /** Called when site access is back after it was withheld. */
  onAccessRestored?(): Promise<unknown>;
  /** Called once per transition from blocked to not blocked (e.g. unmute the tabs the block muted). */
  onUnblock?(): Promise<unknown>;
  /** Wall clock (tests). */
  wall?: () => number;
  /** Stamp epoch of this worker (tests); random by default. */
  epoch?: string;
}

export interface Controller {
  /** Evaluates (after applying `update`, if any) and applies the result. `trigger` names the cause (debugging). */
  evaluateAndApply(trigger: string, update?: Update): Promise<Evaluation>;
  heartbeat(tabId: number, visible: boolean, reason: HeartbeatReason): Promise<HeartbeatResponse>;
  tabGone(tabId: number): Promise<Evaluation>;
  /**
   * Read-only status (no write, no DNR/alarm work), for frequent polling. Falls back to a full
   * evaluation when the result differs from what was last applied (e.g. a late alarm), so a stale block
   * is lifted lazily.
   */
  getStatus(): Promise<StatusSnapshot>;
  getContentConfig(): Promise<ContentConfig>;
  saveSettings(settings: unknown): Promise<SaveSettingsResponse>;
  contentConfig(settings: Settings): ContentConfig;
  /** Effect failures and the applied phase (dev diagnostics; nothing secret). */
  diagnostics(): ControllerDiagnostics;
}

/** An effect (DNR, alarm, push, notification) that failed; kept for the dev `rules` diagnostics. */
export interface EffectError {
  what: string;
  message: string;
  at: number;
}

export interface ControllerDiagnostics {
  /** Phase applied last in this worker's life (null before the first evaluation). */
  lastPhase: Phase | null;
  /** Most recent effect failures, newest last (at most `MAX_EFFECT_ERRORS`). */
  errors: EffectError[];
  /** Evaluations whose effects ran in this worker's life. */
  evaluations: number;
  /** Most recent warnings emitted, newest last (at most `MAX_WARNING_RECORDS`). */
  warningLog: WarningRecord[];
  lastWarningCheck: WarningCheck | null;
}

/** An effect that has not settled after this long is reported as failed, so it never stalls the others. */
export const EFFECT_TIMEOUT_MS = 10_000;
export const MAX_EFFECT_ERRORS = 10;
export const MAX_WARNING_RECORDS = 10;

/** What makes a status push worth sending (not the counters, which change on every beat; `counting` flips rarely). */
const statusKey = (s: StatusSnapshot): string =>
  JSON.stringify([s.phase, s.block, s.settings, s.counting, s.siteAccessWithheld]);

export function createController(deps: ControllerDeps): Controller {
  const { store, flavor } = deps;
  const wall = deps.wall ?? Date.now;
  const { heartbeatMs } = timingFor(flavor);
  // Last pushed values in this worker's life (a restarted worker pushes once more: harmless).
  let lastStatusKey: string | null = null;
  let lastConfigKey: string | null = null;
  /**
   * Phase applied last in this worker's life. A worker that starts while blocked (null → blocked) enforces
   * the block once more, which is harmless (no YouTube tab should be open) and catches tabs that slipped through.
   */
  let lastPhase: Phase | null = null;
  /** Site access as last checked (null before the first check in this worker's life). */
  let accessWithheld: boolean | null = null;
  const withAccess = (status: StatusSnapshot): StatusSnapshot => ({ ...status, siteAccessWithheld: accessWithheld === true });

  async function checkAccess(): Promise<boolean> {
    if (!deps.siteAccess) return false;
    try {
      return !(await deps.siteAccess());
    } catch (error) {
      console.error('[abr] site access check failed (treated as withheld)', error);
      return true;
    }
  }
  const epoch = deps.epoch ?? Math.random().toString(36).slice(2);
  let seq = 0;

  const contentConfig = (settings: Settings): ContentConfig => ({
    hide: { ...settings.hide },
    heartbeatMs,
    devBridge: flavor !== 'production',
    blockedUrl: deps.blockedUrl,
  });

  const errors: EffectError[] = [];
  let evaluations = 0;
  const warningLog: WarningRecord[] = [];
  let lastWarningCheck: WarningCheck | null = null;
  const failure = (error: unknown) => `failed: ${error instanceof Error ? error.message : String(error)}`;

  /**
   * Runs one effect in isolation: a synchronous throw, a rejection or a hang (after `EFFECT_TIMEOUT_MS`)
   * is logged with an `[abr]` prefix and recorded, and never stops the other effects.
   */
  function quietly(what: string, run: () => Promise<unknown>): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let effect: Promise<unknown>;
    try {
      effect = Promise.resolve(run());
    } catch (error) {
      effect = Promise.reject(error);
    }
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`timed out after ${EFFECT_TIMEOUT_MS} ms`)), EFFECT_TIMEOUT_MS);
    });
    return Promise.race([effect, timeout]).then(
      () => clearTimeout(timer),
      (error: unknown) => {
        clearTimeout(timer);
        const message = error instanceof Error ? error.message : String(error);
        errors.push({ what, message, at: wall() });
        if (errors.length > MAX_EFFECT_ERRORS) errors.shift();
        console.error(`[abr] ${what} failed: ${message}`, error);
      },
    );
  }

  async function applyEffects(result: Evaluation, settings: Settings, offsetMs: number, trigger: string): Promise<void> {
    const { status, stamp } = result;
    evaluations++;
    lastWarningCheck = {
      at: wall(),
      trigger,
      phase: status.phase,
      effectiveMs: status.remaining.effectiveMs,
      watching: result.watching,
      thresholdsMs: [...settings.warnings.thresholdsMs],
      ledger: { ...result.state.warnings, firedMs: [...result.state.warnings.firedMs] },
      emitted: result.warnings.length,
    };
    // Each effect is isolated (see `quietly`): a failing or hanging one never skips the others.
    // Rules and the alarm first (so an unblock has lifted the rules before the pages hear about it).
    await Promise.all([
      quietly('DNR sync', () =>
        deps.syncRules({
          blocked: status.phase === 'blocked',
          hideShorts: settings.hide.shorts,
          blockedUrl: deps.blockedUrl,
          accessWithheld: status.siteAccessWithheld,
        }),
      ),
      quietly('wake alarm', () => deps.scheduleWake(toRealTime(result.nextWakeAt, offsetMs, flavor))),
    ]);

    const config = contentConfig(settings);
    const configKey = JSON.stringify(config);
    if (configKey !== lastConfigKey) {
      lastConfigKey = configKey;
      void quietly('config push', () => deps.pushToTabs({ type: 'config', config, stamp }));
    }
    const key = statusKey(status);
    if (key !== lastStatusKey) {
      lastStatusKey = key;
      void quietly('status push', () => deps.pushToTabs({ type: 'status', status, stamp }));
      void quietly('status push (pages)', () => deps.pushToPages({ type: 'status', status, stamp }));
    }
    const enteredBlock = status.phase === 'blocked' && lastPhase !== 'blocked';
    const leftBlock = status.phase !== 'blocked' && lastPhase === 'blocked';
    lastPhase = status.phase;
    if (leftBlock && deps.onUnblock) void quietly('unblock', () => deps.onUnblock!());
    if (enteredBlock && status.block) {
      const block = status.block;
      void quietly('block', () => deps.enforceBlock({ type: 'block', block, stamp }));
    }

    // The ledger already recorded these as fired, so each shows once (toast and/or system notification).
    for (const event of result.warnings) {
      const toast = warningToast(event, settings);
      const record: WarningRecord = {
        at: wall(),
        trigger,
        event: { ...event },
        title: toast.title,
        toastTabs: settings.warnings.inPageToast ? 'pending' : 'off',
        notification: settings.warnings.systemNotification ? 'pending' : 'off',
      };
      warningLog.push(record);
      if (warningLog.length > MAX_WARNING_RECORDS) warningLog.shift();
      console.log(`[abr] warning: ${toast.title} (${trigger})`);
      if (settings.warnings.inPageToast) {
        void quietly('warning push', async () => {
          try {
            const tabs = await deps.pushToTabs({ type: 'warning', event, toast, stamp });
            record.toastTabs = typeof tabs === 'number' ? tabs : String(tabs);
          } catch (error) {
            record.toastTabs = failure(error);
            throw error;
          }
        });
      }
      if (settings.warnings.systemNotification) {
        void quietly('notification', async () => {
          try {
            await deps.showNotification(toast);
            record.notification = 'shown';
          } catch (error) {
            record.notification = failure(error);
            throw error;
          }
        });
      }
    }
  }

  function evaluateAndApply(trigger: string, update?: Update): Promise<Evaluation> {
    return store.mutate(async (snapshot) => {
      const changes = update ? update(snapshot) : {};
      const settings = changes.settings ?? snapshot.settings;
      const usage = changes.usage ?? snapshot.usage;
      const offsetMs = changes.devClockOffsetMs ?? snapshot.devClockOffsetMs;
      const t = offsetMs === snapshot.devClockOffsetMs ? snapshot.now : clockNow(offsetMs, flavor, wall);
      const withheld = await checkAccess();
      const before = accessWithheld;
      accessWithheld = withheld;
      if (withheld && before !== true && deps.onAccessWithheld) void quietly('site access notice', () => deps.onAccessWithheld!());
      if (!withheld && before === true && deps.onAccessRestored) void quietly('site access restored', () => deps.onAccessRestored!());
      const evaluated = evaluate(usage, settings, flavor, t);
      const result: Evaluation = { ...evaluated, status: withAccess(evaluated.status), stamp: { epoch, seq: ++seq } };
      return {
        settings: changes.settings,
        usage: result.state,
        devClockOffsetMs: changes.devClockOffsetMs,
        result,
        after: () => applyEffects(result, settings, offsetMs, trigger),
      };
    });
  }

  async function heartbeat(tabId: number, visible: boolean, reason: HeartbeatReason): Promise<HeartbeatResponse> {
    const result = await evaluateAndApply(`heartbeat:${reason}`, (s) => ({
      usage: applyHeartbeat(s.usage, { tabId, visible, now: s.now }, s.settings, flavor),
    }));
    // A "blocked" answer makes the tab leave for the blocked page: stop counting it right away (its
    // pagehide beat is often lost on that cross-process navigation).
    if (result.status.phase === 'blocked') {
      void tabGone(tabId).catch((error: unknown) => console.error('[abr] tab-gone failed', error));
    }
    return {
      status: result.status,
      config: contentConfig(result.status.settings),
      msUntilLimit: visible ? msUntilLimit(result.status) : null,
      stamp: result.stamp,
    };
  }

  const tabGone = (tabId: number) =>
    evaluateAndApply('tab-removed', (s) => ({ usage: applyTabGone(s.usage, tabId, s.now, s.settings, flavor) }));

  async function getStatus(): Promise<StatusSnapshot> {
    const s = await store.read();
    // Site access is re-checked on every read (cheap): a change Chrome reported no event for is applied too.
    const accessUnchanged = (await checkAccess()) === accessWithheld;
    const status = withAccess(computeStatus(s.usage, s.settings, flavor, s.now));
    if (accessUnchanged && statusKey(status) === lastStatusKey) return status;
    return (await evaluateAndApply('getStatus')).status;
  }

  async function getContentConfig(): Promise<ContentConfig> {
    const result = await evaluateAndApply('getContentConfig');
    return contentConfig(result.status.settings);
  }

  async function saveSettings(raw: unknown): Promise<SaveSettingsResponse> {
    const checked = sanitizeSettings(raw, flavor);
    if (!checked.ok) return { ok: false, errors: checked.errors };
    const next = checked.settings;
    const result = await evaluateAndApply('saveSettings', (s) => ({
      settings: next,
      usage: applySettingsChange(s.usage, s.settings, next, s.now),
    }));
    return { ok: true, status: result.status };
  }

  const diagnostics = (): ControllerDiagnostics => ({
    lastPhase,
    errors: errors.map((e) => ({ ...e })),
    evaluations,
    warningLog: warningLog.map((r) => ({ ...r, event: { ...r.event } })),
    lastWarningCheck: lastWarningCheck && { ...lastWarningCheck },
  });

  return { evaluateAndApply, heartbeat, tabGone, getStatus, getContentConfig, saveSettings, contentConfig, diagnostics };
}
