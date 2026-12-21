// Dev/e2e-only commands and the `__abrTest` service-worker hook. NEVER imported by production code paths:
// `entrypoints/background.ts` only references this module behind `import.meta.env.MODE !== 'production'`,
// so it is compiled out of the production bundle (scripts/check-prod-bundle.mjs verifies that).
import type { AbrTestHook, AbrTestState } from '@/types/global';
import type { DevCommand, DevRulesInfo, ResponseOf } from '@/types/messages';
import type { BuildFlavor, LimitSettings } from '@/types/settings';
import type { SessionState, StatusSnapshot } from '@/types/state';
import { applySettingsChange, computeStatus } from '@/lib/core/evaluate';
import { defaultSettings, sanitizeSettings } from '@/lib/core/settings';
import { idleSession, initialUsageState } from '@/lib/core/usage';
import { CODE_REVISION } from '@/lib/shared/revision';
import type { Controller } from './controller';
import type { Store } from './store';

export interface DevDeps {
  controller: Controller;
  store: Store;
  flavor: BuildFlavor;
  /** Real fire time of the wake alarm (null when none). */
  wakeAlarmAt(): Promise<number | null>;
  /** Reloads the extension (`runtime.reload`). */
  reload(): void;
  /** `reviveOrphanedTabs()` (lib/background/tabs.ts). */
  reviveTabs(): Promise<number[]>;
  /** `declarativeNetRequest.getDynamicRules()`. */
  dynamicRules(): Promise<unknown[]>;
  /** `notifications.getPermissionLevel()`. */
  notificationPermission(): Promise<string>;
}

type Obj = Record<string, unknown>;
const isDuration = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const LIMIT_KEYS: readonly (keyof LimitSettings)[] = ['dailyLimitMs', 'sessionLimitMs', 'cooldownMs'];

function optionalDuration(cmd: Obj, key: string): number | undefined {
  const v = cmd[key];
  if (v === undefined) return undefined;
  if (!isDuration(v)) throw new Error(`${String(cmd.type)}: ${key} must be a number >= 0`);
  return v;
}

/** Session state for a dev-set usage: counted "just now", so it neither looks like a break nor an old session. */
function devSession(prev: SessionState, usedMs: number, t: number): SessionState {
  if (usedMs === 0) return idleSession();
  return { usedMs, startedAt: prev.startedAt ?? t, lastActiveAt: t, cooldownStartedAt: null };
}

export function createDevHandler(deps: DevDeps): (command: DevCommand) => Promise<unknown> {
  const { controller, flavor } = deps;
  const status = async (p: Promise<{ status: StatusSnapshot }>) => (await p).status;

  return async (command) => {
    const cmd = command as unknown as Obj;
    switch (command.type) {
      case 'dev:advanceClock': {
        const ms = cmd.ms;
        if (typeof ms !== 'number' || !Number.isFinite(ms)) throw new Error('dev:advanceClock: ms must be a finite number');
        return status(controller.evaluateAndApply('dev', (s) => ({ devClockOffsetMs: s.devClockOffsetMs + ms })));
      }
      case 'dev:setUsage': {
        const daily = optionalDuration(cmd, 'dailyUsedMs');
        const session = optionalDuration(cmd, 'sessionUsedMs');
        return status(
          controller.evaluateAndApply('dev', (s) => ({
            usage: {
              ...s.usage,
              dailyUsedMs: daily ?? s.usage.dailyUsedMs,
              session: session === undefined ? s.usage.session : devSession(s.usage.session, session, s.now),
            },
          })),
        );
      }
      case 'dev:setLimits': {
        const limits = cmd.limits;
        if (typeof limits !== 'object' || limits === null) throw new Error('dev:setLimits: limits must be an object');
        const picked: Partial<LimitSettings> = {};
        for (const key of LIMIT_KEYS) {
          const v = (limits as Obj)[key];
          if (v !== undefined) picked[key] = v as number;
        }
        let errors: string[] = [];
        const result = await controller.evaluateAndApply('dev', (s) => {
          const checked = sanitizeSettings({ ...s.settings, limits: { ...s.settings.limits, ...picked } }, flavor);
          if (!checked.ok) {
            errors = checked.errors;
            return {};
          }
          return { settings: checked.settings, usage: applySettingsChange(s.usage, s.settings, checked.settings, s.now) };
        });
        if (errors.length) throw new Error(`dev:setLimits: ${errors.join('; ')}`);
        return result.status;
      }
      case 'dev:reset':
        return status(
          // Fresh state at the load time of this evaluation (real time, offset dropped). Taking a later
          // `wall()` would look like the clock going back and shift `dayResetsAt` before midnight.
          controller.evaluateAndApply('dev', (s) => ({
            settings: defaultSettings(),
            usage: initialUsageState(s.now - s.devClockOffsetMs),
            devClockOffsetMs: 0,
          })),
        );
      case 'dev:fireAlarms':
        return status(controller.evaluateAndApply('alarm'));
      case 'dev:rules': {
        const [current, rules, wakeAlarmAt, notificationPermission] = await Promise.all([
          controller.getStatus(),
          deps.dynamicRules(),
          deps.wakeAlarmAt(),
          deps.notificationPermission().catch((error: unknown) => `unknown: ${String(error)}`),
        ]);
        const info: DevRulesInfo = {
          revision: CODE_REVISION,
          phase: current.phase,
          rules,
          wakeAlarmAt,
          notificationPermission,
          ...controller.diagnostics(),
        };
        return info;
      }
      case 'dev:reload':
        setTimeout(() => deps.reload(), 100);
        return { ok: true } satisfies ResponseOf<'dev:reload'>;
      default:
        throw new Error(`unknown dev command "${String(cmd.type).slice(0, 40)}"`);
    }
  };
}

/** The `__abrTest` hook installed on the service-worker global (non-production only). */
export function createTestHook(deps: DevDeps, handle = createDevHandler(deps)): AbrTestHook {
  const dev = <C extends DevCommand>(command: C) => handle(command) as Promise<ResponseOf<C['type']>>;
  return {
    flavor: deps.flavor,
    dev,
    async getState(): Promise<AbrTestState> {
      const s = await deps.store.read();
      return {
        settings: s.settings,
        usage: s.usage,
        devClockOffsetMs: s.devClockOffsetMs,
        now: s.now,
        status: computeStatus(s.usage, s.settings, deps.flavor, s.now),
        wakeAlarmAt: await deps.wakeAlarmAt(),
      };
    },
    setUsage: (usage) => dev({ type: 'dev:setUsage', ...usage }),
    setLimits: (limits) => dev({ type: 'dev:setLimits', limits }),
    advanceClock: (ms) => dev({ type: 'dev:advanceClock', ms }),
    fireAlarms: () => dev({ type: 'dev:fireAlarms' }),
    reset: () => dev({ type: 'dev:reset' }),
    reviveTabs: () => deps.reviveTabs(),
    rules: () => dev({ type: 'dev:rules' }),
  };
}
