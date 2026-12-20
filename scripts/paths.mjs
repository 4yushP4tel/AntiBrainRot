// Single source of truth for build output locations.
// Every script, config and test that needs an output dir imports from here.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const OUTPUT_DIR = path.join(ROOT, '.output');

/** Production build (`npm run build`). */
export const PROD_DIR = path.join(OUTPUT_DIR, 'chrome-mv3');
/** Dev build written by the `wxt` dev server (`npm run dev`, `npm run dev:real`). */
export const DEV_DIR = path.join(OUTPUT_DIR, 'chrome-mv3-dev');
/** E2E build (`npm run build:e2e`, i.e. `wxt build --mode e2e`). */
export const E2E_DIR = path.join(OUTPUT_DIR, 'chrome-mv3-e2e');

/** Persistent browser profiles (git-ignored). */
export const PROFILES_DIR = path.join(ROOT, '.profiles');

/**
 * Extension dir loaded by Playwright / launch scripts.
 * `ABR_EXT_DIR` overrides it (absolute or relative to the repo root).
 */
export function extensionDir(defaultDir = E2E_DIR) {
  const override = process.env.ABR_EXT_DIR;
  return override ? path.resolve(ROOT, override) : defaultDir;
}
