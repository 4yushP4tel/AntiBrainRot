// Background orchestration: every message, alarm and startup goes through `evaluateAndApply`, which runs
// inside the store's queue: load (sanitized) → optional update → evaluate → write → DNR rules → wake alarm
// → pushes. Browser APIs are injected so this is unit-testable.
import type { ContentConfig, HeartbeatReason } from '@/types/content';
import type { BackgroundPush, HeartbeatResponse, SaveSettingsResponse } from '@/types/messages';
import type { BuildFlavor, Settings } from '@/types/settings';
import type { EvaluateResult, StatusSnapshot, UsageState } from '@/types/state';
import { applyHeartbeat, applyTabGone } from '@/lib/core/accounting';
import { timingFor } from '@/lib/core/constants';
import { applySettingsChange, evaluate, msUntilLimit } from '@/lib/core/evaluate';
import { sanitizeSettings } from '@/lib/core/settings';
import type { RuleInputs } from './blocking';
import { now as clockNow, toRealTime } from './clock';
import type { Store, StoreSnapshot } from './store';

/** Changes an update makes before evaluation (unset fields stay as loaded). */
export interface StateUpdate {
  settings?: Settings;
  usage?: UsageState;
  devClockOffsetMs?: number;
}

export type Update = (snapshot: StoreSnapshot) => StateUpdate;

export interface ControllerDeps {
  store: Store;
  flavor: BuildFlavor;
  /** Absolute URL of `blocked.html`. */
  blockedUrl: string;
  syncRules(inputs: RuleInputs): Promise<unknown>;
  /** Schedules the wake alarm at a REAL wall-clock time. */
  scheduleWake(whenReal: number): Promise<unknown>;
  /** Push to every YouTube tab (fire and forget). */
  pushToTabs(push: BackgroundPush): Promise<unknown>;
  /** Push to open extension pages (fire and forget). */
  pushToPages(push: BackgroundPush): Promise<unknown>;
  /** Wall clock (tests). */
  wall?: () => number;
}

export interface Controller {
  /** Evaluates (after applying `update`, if any) and applies the result. `trigger` names the cause (debugging). */
  evaluateAndApply(trigger: string, update?: Update): Promise<EvaluateResult>;
  heartbeat(tabId: number, visible: boolean, reason: HeartbeatReason): Promise<HeartbeatResponse>;
  tabGone(tabId: number): Promise<EvaluateResult>;
  getStatus(): Promise<StatusSnapshot>;
  getContentConfig(): Promise<ContentConfig>;
  saveSettings(settings: unknown): Promise<SaveSettingsResponse>;
  contentConfig(settings: Settings): ContentConfig;
}

/** What makes a status push worth sending (not the counters, which change on every beat). */
const statusKey = (s: StatusSnapshot): string => JSON.stringify([s.phase, s.block, s.settings]);

export function createController(deps: ControllerDeps): Controller {
  const { store, flavor } = deps;
  const wall = deps.wall ?? Date.now;
  const { heartbeatMs } = timingFor(flavor);
  // Last pushed values in this worker's life (a restarted worker pushes once more: harmless).
  let lastStatusKey: string | null = null;
  let lastConfigKey: string | null = null;

  const contentConfig = (settings: Settings): ContentConfig => ({
    hide: { ...settings.hide },
    heartbeatMs,
    devBridge: flavor !== 'production',
    blockedUrl: deps.blockedUrl,
  });

  const quietly = (what: string, p: Promise<unknown>): Promise<unknown> =>
    p.catch((error: unknown) => console.error(`[abr] ${what} failed`, error));

  async function applyEffects(result: EvaluateResult, settings: Settings, offsetMs: number): Promise<void> {
    const { status } = result;
    await quietly('DNR sync', deps.syncRules({ blocked: status.phase === 'blocked', hideShorts: settings.hide.shorts }));
    await quietly('wake alarm', deps.scheduleWake(toRealTime(result.nextWakeAt, offsetMs, flavor)));

    const config = contentConfig(settings);
    const configKey = JSON.stringify(config);
    if (configKey !== lastConfigKey) {
      lastConfigKey = configKey;
      void quietly('config push', deps.pushToTabs({ type: 'config', config }));
    }
    const key = statusKey(status);
    if (key !== lastStatusKey) {
      lastStatusKey = key;
      void quietly('status push', deps.pushToTabs({ type: 'status', status }));
      void quietly('status push (pages)', deps.pushToPages({ type: 'status', status }));
    }
    // Step 5 shows these (toast / notification); the ledger already recorded them as fired.
    for (const event of result.warnings) void quietly('warning push', deps.pushToTabs({ type: 'warning', event }));
  }

  function evaluateAndApply(_trigger: string, update?: Update): Promise<EvaluateResult> {
    return store.mutate(async (snapshot) => {
      const changes = update ? update(snapshot) : {};
      const settings = changes.settings ?? snapshot.settings;
      const usage = changes.usage ?? snapshot.usage;
      const offsetMs = changes.devClockOffsetMs ?? snapshot.devClockOffsetMs;
      const t = offsetMs === snapshot.devClockOffsetMs ? snapshot.now : clockNow(offsetMs, flavor, wall);
      const result = evaluate(usage, settings, flavor, t);
      return {
        settings: changes.settings,
        usage: result.state,
        devClockOffsetMs: changes.devClockOffsetMs,
        result,
        after: () => applyEffects(result, settings, offsetMs),
      };
    });
  }

  async function heartbeat(tabId: number, visible: boolean, reason: HeartbeatReason): Promise<HeartbeatResponse> {
    const result = await evaluateAndApply(`heartbeat:${reason}`, (s) => ({
      usage: applyHeartbeat(s.usage, { tabId, visible, now: s.now }, s.settings, flavor),
    }));
    return {
      status: result.status,
      config: contentConfig(result.status.settings),
      msUntilLimit: visible ? msUntilLimit(result.status) : null,
    };
  }

  const tabGone = (tabId: number) =>
    evaluateAndApply('tab-removed', (s) => ({ usage: applyTabGone(s.usage, tabId, s.now, s.settings, flavor) }));

  async function getStatus(): Promise<StatusSnapshot> {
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

  return { evaluateAndApply, heartbeat, tabGone, getStatus, getContentConfig, saveSettings, contentConfig };
}
