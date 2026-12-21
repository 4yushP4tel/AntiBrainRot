import { expect, test, type ChromeApi } from './fixtures';

test('service worker starts and the extension id is found', async ({ serviceWorker, extensionId }) => {
  expect(extensionId).toMatch(/^[a-p]{32}$/);
  expect(serviceWorker.url()).toBe(`chrome-extension://${extensionId}/background.js`);

  const manifest = await serviceWorker.evaluate(() =>
    (globalThis as unknown as { chrome: ChromeApi }).chrome.runtime.getManifest(),
  );
  expect(manifest.name).toBe('AntiBrainRot (DEV)');
  expect(manifest.permissions).not.toContain('tabs');
  expect(manifest.permissions).not.toContain('scripting');
});

test('extension pages load', async ({ context, extensionId }) => {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/options.html`);
  await expect(page.locator('#app')).toContainText('AntiBrainRot options');
  // Not blocked: the blocked page says YouTube is available.
  await page.goto(`chrome-extension://${extensionId}/blocked.html`);
  await expect(page.getByTestId('available')).toHaveText('YouTube is available again');
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(page.locator('h1')).toHaveText('AntiBrainRot');
});
