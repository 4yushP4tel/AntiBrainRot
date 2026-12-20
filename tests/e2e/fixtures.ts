import { test as base, chromium, expect, type BrowserContext, type Worker } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import type { browser } from 'wxt/browser';
import { extensionDir } from '../../scripts/paths.mjs';

/** Type of the `chrome` global inside extension contexts (use in `serviceWorker.evaluate`). */
export type ChromeApi = typeof browser;

export interface ExtensionFixtures {
  context: BrowserContext;
  serviceWorker: Worker;
  extensionId: string;
}

/** Absolute path of the unpacked extension under test (e2e build unless ABR_EXT_DIR is set). */
export const EXTENSION_DIR = extensionDir();

export const test = base.extend<ExtensionFixtures>({
  // Extensions only load in a persistent context; '' = fresh temporary profile per test.
  context: async ({ headless }, use) => {
    if (!fs.existsSync(path.join(EXTENSION_DIR, 'manifest.json'))) {
      throw new Error(`No built extension at ${EXTENSION_DIR}. Run \`npm run build:e2e\` first.`);
    }
    const context = await chromium.launchPersistentContext('', {
      channel: 'chromium',
      headless,
      args: [`--disable-extensions-except=${EXTENSION_DIR}`, `--load-extension=${EXTENSION_DIR}`],
    });
    await use(context);
    await context.close();
  },
  serviceWorker: async ({ context }, use) => {
    let [worker] = context.serviceWorkers();
    worker ??= await context.waitForEvent('serviceworker');
    await use(worker);
  },
  extensionId: async ({ serviceWorker }, use) => {
    const id = serviceWorker.url().split('/')[2];
    if (!id) throw new Error(`Could not parse extension id from ${serviceWorker.url()}`);
    await use(id);
  },
});

export { expect };
