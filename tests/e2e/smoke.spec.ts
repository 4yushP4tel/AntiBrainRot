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
  for (const name of ['options', 'blocked']) {
    await page.goto(`chrome-extension://${extensionId}/${name}.html`);
    await expect(page.locator('#app')).toContainText(`AntiBrainRot ${name}`);
  }
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(page.locator('h1')).toHaveText('AntiBrainRot');
});
