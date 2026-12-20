// Global typing for test hooks. Only present in non-production builds (never in the prod bundle;
// scripts/check-prod-bundle.mjs fails the build if the hook name leaks). Step 4 extends this.
import type { DevCommand, ResponseOf } from './messages';
import type { BuildFlavor } from './settings';

export interface AbrTestHook {
  readonly flavor: BuildFlavor;
  /** Runs a dev command in the service worker (same handler as the runtime message router). */
  dev?: <C extends DevCommand>(command: C) => Promise<ResponseOf<C['type']>>;
}

declare global {
  var __abrTest: AbrTestHook | undefined;
}
